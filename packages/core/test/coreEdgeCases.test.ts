import { describe, expect, it, vi } from 'vitest';
import {
  createActor,
  createAsyncLogic,
  createMachine,
  setup,
  transition,
  type AnyActor,
  type AnyActorLogic,
  type AnyEventObject,
  type TimerKey
} from '../src/index.ts';
import { restoreActor } from '../src/persist/index.ts';

describe('core runtime edge cases', () => {
  it('honors event matches patterns on the fast path and falls back to wildcard', () => {
    const machine = createMachine({
      initial: 'idle',
      states: {
        idle: {
          on: {
            GO: {
              target: 'accepted',
              matches: { approved: true }
            },
            '*': {
              target: 'fallback'
            }
          }
        },
        accepted: {},
        fallback: {}
      }
    });

    const actor1 = createActor(machine).start();
    actor1.send({ type: 'GO', approved: false } as any);
    expect(actor1.getSnapshot().value).toBe('fallback');

    const actor2 = createActor(machine).start();
    actor2.send({ type: 'GO', approved: true } as any);
    expect(actor2.getSnapshot().value).toBe('accepted');
  });

  it('does not mutate the input snapshot when an entry function returns a context patch', () => {
    const machine = createMachine({
      initial: 'idle',
      context: { count: 0 },
      states: {
        idle: {
          on: { GO: { target: 'ready' } }
        },
        ready: {
          entry: () => ({ context: { count: 1 } })
        }
      }
    });

    const [idleSnap] = machine.initialTransition(undefined);
    const [readySnap] = transition(machine, idleSnap, { type: 'GO' });

    expect(idleSnap.value).toBe('idle');
    expect(idleSnap.context).toEqual({ count: 0 });
    expect(readySnap.value).toBe('ready');
    expect(readySnap.context).toEqual({ count: 1 });
  });

  it('allows a lone eventless always transition to spawn a child and inspect its snapshot', () => {
    const worker = createMachine({
      context: { next: 'done' as const },
      initial: 'ready',
      states: { ready: {} }
    });

    const parent = createMachine({
      initial: 'start',
      states: {
        start: {
          always: (_, enq) => {
            const ref = enq.spawn(worker);
            return { target: ref.getSnapshot().context.next };
          }
        },
        done: {}
      }
    });

    const actor = createActor(parent).start();
    expect(actor.getSnapshot().value).toBe('done');
  });

  it('computes nullish top-level final state output only once', () => {
    for (const value of [null, undefined] as const) {
      let calls = 0;
      const machine = createMachine({
        initial: 'active',
        states: {
          active: {
            on: { FINISH: { target: 'done' } }
          },
          done: {
            type: 'final',
            output: () => {
              calls++;
              return calls === 1 ? value : 'second-call';
            }
          }
        }
      });

      const actor = createActor(machine).start();
      actor.send({ type: 'FINISH' });

      expect(calls).toBe(1);
      expect(actor.getSnapshot().status).toBe('done');
      expect(actor.getSnapshot().output).toBe(value);
    }
  });

  it('reserves generated child IDs against explicit spawns in the same enqueue', () => {
    const worker = createMachine({
      id: 'worker',
      initial: 'idle',
      states: { idle: {} }
    });

    const colliding = setup({ actors: { worker } }).createMachine({
      initial: 'a',
      states: {
        a: {
          on: {
            SPAWN: (_, enq) => {
              enq.spawn('worker');
              enq.spawn('worker', { id: 'worker:0' });
            }
          }
        }
      }
    });

    const errSpy = vi.fn();
    const actor1 = createActor(colliding);
    actor1.subscribe({ error: errSpy });
    actor1.start();
    actor1.send({ type: 'SPAWN' });
    expect(errSpy).toHaveBeenCalledTimes(1);

    const distinct = setup({ actors: { worker } }).createMachine({
      initial: 'a',
      states: {
        a: {
          on: {
            SPAWN: (_, enq) => {
              enq.spawn('worker');
              enq.spawn('worker', { id: 'worker:1' });
            }
          }
        }
      }
    });

    const actor2 = createActor(distinct).start();
    actor2.send({ type: 'SPAWN' });
    expect(Object.keys(actor2.getSnapshot().children).sort()).toEqual([
      'worker:0',
      'worker:1'
    ]);
  });

  it('does not let a repeated stop of an old child release a replacement child ID claim', () => {
    const worker = createMachine({
      id: 'worker',
      initial: 'idle',
      states: { idle: {} }
    });

    const machine = setup({ actors: { worker } }).createMachine({
      initial: 'a',
      states: {
        a: {
          entry: (_, enq) => {
            enq.spawn('worker', { id: 'w' });
          },
          on: {
            REPLACE_AND_DUPLICATE: ({ children }, enq) => {
              const old = children.w!;
              enq.stop(old);
              enq.spawn('worker', { id: 'w' });
              enq.stop(old);
              enq.spawn('worker', { id: 'w' });
            },
            DOUBLE_STOP: ({ children }, enq) => {
              const old = children.w!;
              enq.stop(old);
              enq.stop(old);
            }
          }
        }
      }
    });

    const errSpy = vi.fn();
    const actor1 = createActor(machine);
    actor1.subscribe({ error: errSpy });
    actor1.start();
    actor1.send({ type: 'REPLACE_AND_DUPLICATE' });
    expect(errSpy).toHaveBeenCalledTimes(1);

    const actor2 = createActor(machine).start();
    actor2.send({ type: 'DOUBLE_STOP' });
    expect(actor2.getSnapshot().status).toBe('active');
  });

  it('ignores legacy _tags arrays in persisted snapshots and derives tags from active nodes', () => {
    const machine = createMachine({
      initial: 'active',
      states: {
        active: { tags: ['live'] }
      }
    });

    const actor = createActor(machine).start();
    const persisted = {
      ...(actor.getPersistedSnapshot() as Record<string, unknown>),
      _tags: ['legacy']
    };

    const restored = restoreActor(machine, persisted as any);
    expect(restored.getSnapshot().hasTag('live')).toBe(true);
    expect(restored.getSnapshot().hasTag('legacy')).toBe(false);
  });

  it('strips extra fields from persisted timers while preserving scheduledAt', () => {
    const machine = createMachine({
      initial: 'waiting',
      states: {
        waiting: {
          after: {
            5000: { target: 'done' }
          }
        },
        done: {}
      }
    });

    const actor = createActor(machine).start();
    const persisted = actor.getPersistedSnapshot() as any;
    persisted.timers[0] = {
      ...persisted.timers[0],
      scheduledAt: 12345,
      metadata: 'unexpected'
    };
    actor.stop();

    const restored = restoreActor(machine, persisted);
    const rePersisted = restored.getPersistedSnapshot() as any;
    expect(rePersisted.timers[0].scheduledAt).toBe(12345);
    expect(rePersisted.timers[0].metadata).toBeUndefined();
  });

  it('forwards opaque options to registered children during getPersistedSnapshot', () => {
    const receivedOptions: unknown[] = [];
    const childLogic: AnyActorLogic = {
      transition: (s) => [s, []],
      initialTransition: () => [
        { status: 'active', output: undefined, error: undefined },
        []
      ],
      getInitialSnapshot: () => ({
        status: 'active',
        output: undefined,
        error: undefined
      }),
      getPersistedSnapshot: (s, opts) => {
        receivedOptions.push(opts);
        return s;
      }
    };

    const machine = setup({ actors: { child: childLogic } }).createMachine({
      initial: 'a',
      states: {
        a: {
          invoke: { id: 'c', src: 'child' }
        }
      }
    });

    const actor = createActor(machine).start();
    expect(() =>
      machine.getPersistedSnapshot(actor.getSnapshot(), 'compact')
    ).not.toThrow();
    expect(receivedOptions).toEqual(['compact']);
  });

  it('cleans up children and releases registry keys from a snapshot committed during recovery', () => {
    const childLogic = createMachine({
      initial: 'idle',
      states: { idle: {} }
    });

    const machine = createMachine({
      initial: 'a',
      states: {
        a: {
          on: {
            BOOM: (_, enq) => {
              enq(() => {
                throw new Error('primary failure');
              });
              return { target: 'b' };
            }
          }
        },
        b: {
          onError: {
            target: 'c'
          }
        },
        c: {
          entry: (_, enq) => {
            enq.spawn(childLogic, { id: 'cChild', registryKey: 'sharedKey' });
            enq(() => {
              throw new Error('recovery failure');
            });
          }
        }
      }
    });

    const errSpy = vi.fn();
    const actor = createActor(machine);
    actor.subscribe({ error: errSpy });
    actor.start();
    actor.send({ type: 'BOOM' });

    expect(errSpy).toHaveBeenCalledTimes(1);
    expect(actor.getSnapshot().status).toBe('error');
    expect(actor.system.get('sharedKey')).toBeUndefined();
  });

  it('reads both specific and wildcard listener buckets before invoking emitted event handlers', () => {
    const calls: string[] = [];
    const machine = createMachine({
      initial: 'a',
      states: {
        a: {
          on: {
            FIRE: (_, enq) => {
              enq.emit({ type: 'ready' });
            }
          }
        }
      }
    });

    const actor = createActor(machine).start();
    let registeredWildcard = false;
    actor.on('ready', () => {
      calls.push('specific');
      if (!registeredWildcard) {
        registeredWildcard = true;
        actor.on('*', () => {
          calls.push('wildcard');
        });
      }
    });

    actor.send({ type: 'FIRE' });
    expect(calls).toEqual(['specific']);

    actor.send({ type: 'FIRE' });
    expect(calls).toEqual(['specific', 'specific', 'wildcard']);
  });

  it('resolves custom logic id prefix before reading actor ID counters', () => {
    const parent = createActor(
      createMachine({ initial: 'a', states: { a: {} } })
    ).start();

    let nestedCreated = false;
    let nestedId: string | undefined;
    const baseLogic: AnyActorLogic = {
      transition: (s) => [s, []],
      initialTransition: () => [
        { status: 'active', output: undefined, error: undefined },
        []
      ],
      getInitialSnapshot: () => ({
        status: 'active',
        output: undefined,
        error: undefined
      }),
      getPersistedSnapshot: (s) => s
    };

    const customLogic: AnyActorLogic = {
      ...baseLogic,
      get id() {
        if (!nestedCreated) {
          nestedCreated = true;
          const nested = parent.system.createActorRef(
            { ...baseLogic, id: 'worker' } as AnyActorLogic,
            { parent }
          );
          nestedId = nested.id;
        }
        return 'worker';
      }
    };

    const outer = parent.system.createActorRef(customLogic, { parent });
    expect(nestedId).toBe('worker:0');
    expect(outer.id).toBe('worker:1');
  });

  it('preserves step journaling for explicitly wrapped async actors and custom actor logic', async () => {
    let reserveCalls = 0;
    let releaseSecond!: () => void;
    const secondGate = new Promise<void>((res) => {
      releaseSecond = res;
    });

    const inner = createAsyncLogic({
      run: async (_, enq) => {
        const token = await enq.step('reserve', () => {
          reserveCalls++;
          return 'reserved-1';
        });
        await secondGate;
        return token;
      }
    });

    // Public-method wrapper that does not copy private properties
    const wrapped: AnyActorLogic = {
      transition: (s, e, scope) => inner.transition(s as any, e as any, scope),
      initialTransition: (input, scope) =>
        inner.initialTransition(input as any, scope),
      getInitialSnapshot: (scope, input) =>
        inner.getInitialSnapshot(scope, input as any),
      getPersistedSnapshot: (s, opts) =>
        inner.getPersistedSnapshot(s as any, opts),
      restoreSnapshot: (s, scope) => inner.restoreSnapshot!(s as any, scope),
      start: (s, scope, opts) => inner.start?.(s as any, scope, opts)
    };

    const actor1 = createActor(wrapped).start();
    await new Promise((r) => setTimeout(r, 10));
    expect(reserveCalls).toBe(1);

    const persisted = actor1.getPersistedSnapshot();
    actor1.stop();

    const actor2 = restoreActor(wrapped, persisted).start();
    releaseSecond();
    await new Promise((r) => setTimeout(r, 10));
    expect(reserveCalls).toBe(1);
    expect(actor2.getSnapshot().status).toBe('done');
    expect(actor2.getSnapshot().output).toBe('reserved-1');

    // Concurrent custom actor logic calls to system.runStep share the pending promise
    let customExecCalls = 0;
    let resolveCustom!: (v: string) => void;
    const customActor = createActor({
      transition: (s) => [s, []],
      initialTransition: () => [
        { status: 'active', output: undefined, error: undefined },
        []
      ],
      getInitialSnapshot: () => ({
        status: 'active',
        output: undefined,
        error: undefined
      }),
      getPersistedSnapshot: (s) => s
    }).start();

    const exec = () => {
      customExecCalls++;
      return new Promise<string>((r) => {
        resolveCustom = r;
      });
    };
    const p1 = customActor.system.runStep(customActor, 'k', exec);
    const p2 = customActor.system.runStep(customActor, 'k', exec);
    resolveCustom('ok');
    expect(await Promise.all([p1, p2])).toEqual(['ok', 'ok']);
    expect(customExecCalls).toBe(1);
  });

  it('preserves runtime receiver for spawnActor and captures runtime before timer inspection', () => {
    const childLogic = createMachine({
      initial: 'idle',
      states: { idle: {} }
    });
    const parentMachine = createMachine({
      initial: 'a',
      states: {
        a: {
          on: {
            SPAWN: (_, enq) => {
              enq.spawn(childLogic, { id: 'c1' });
            }
          }
        }
      }
    });

    const actor = createActor(parentMachine);
    const runtime = {
      spawned: [] as AnyActor[],
      scheduled: [] as TimerKey[],
      spawnActor(_parent: AnyActor | undefined, child: AnyActor) {
        this.spawned.push(child);
      },
      scheduleTimer(_source: AnyActor, key: TimerKey) {
        this.scheduled.push(key);
      }
    };
    actor.system.runtime = runtime;
    actor.start();
    actor.send({ type: 'SPAWN' });
    expect(runtime.spawned.map((c) => c.id)).toEqual(['c1']);

    // Clearing system.runtime inside a custom timers getter must not break scheduleTimer
    const fakeSource = {
      getSnapshot() {
        return {
          get timers() {
            actor.system.runtime = undefined;
            return [
              {
                id: 't1',
                occurrence: 0,
                delay: 10,
                type: '@xstate.sendTo',
                event: { type: 'PING' },
                target: 'self'
              }
            ];
          }
        };
      }
    } as unknown as AnyActor;

    actor.system.scheduleTimer(fakeSource, { id: 't1' }, 10);
    expect(runtime.scheduled).toEqual([{ id: 't1' }]);
  });

  it('ignores stopped snapshots in subscribeTo and captures the error mapper once', () => {
    let observerRef: any;
    const customActor = {
      id: 'custom',
      getSnapshot: () => ({ status: 'active' }),
      subscribe(obs: any) {
        observerRef = obs;
        return { unsubscribe: () => {} };
      }
    } as unknown as AnyActor;

    const received: AnyEventObject[] = [];
    let errorReads = 0;
    const mappers: any = {
      stopped: () => ({ type: 'SHOULD_NOT_FIRE' }),
      get error() {
        errorReads++;
        return errorReads === 1
          ? (err: unknown) => ({ type: 'GOT_ERR', err })
          : undefined;
      }
    };

    const machine = createMachine({
      initial: 'a',
      states: {
        a: {
          entry: (_, enq) => {
            enq.subscribeTo(customActor, mappers);
          },
          on: {
            '*': ({ event }) => {
              received.push(event);
            }
          }
        }
      }
    });

    createActor(machine).start();
    observerRef.next({ status: 'stopped' });
    observerRef.error(new Error('boom'));

    expect(received.map((e) => e.type)).toEqual(['GOT_ERR']);
  });

  it('does not forward extra options through context spawn()', () => {
    const child = createMachine({
      context: ({ input }: { input?: { n?: number } }) => ({
        n: input?.n ?? 0
      }),
      initial: 'a',
      states: { a: {}, b: {} }
    });

    const parent = createMachine({
      context: ({ spawn }) => {
        const opts = {
          id: 'c',
          input: { n: 5 },
          _deferInitialization: true
        } as any;
        return {
          child: spawn(child, opts)
        };
      },
      initial: 'idle',
      states: { idle: {} }
    });

    const actor = createActor(parent).start();
    expect(actor.getSnapshot().context.child.getSnapshot().context).toEqual({
      n: 5
    });
  });

  it('supports detached system.get and system.getAll lookups in pure transitions', () => {
    const worker = createMachine({
      initial: 'idle',
      states: { idle: {} }
    });
    let foundId: string | undefined;
    let allKeys: string[] = [];

    const parent = createMachine({
      initial: 'a',
      states: {
        a: {
          invoke: { id: 'w', src: worker, registryKey: 'worker' },
          on: {
            CHECK: ({ system }) => {
              const { get, getAll } = system;
              foundId = get('worker')?.id;
              allKeys = Object.keys(getAll());
              return { target: 'b' };
            }
          }
        },
        b: {}
      }
    });

    const [initialSnap] = parent.initialTransition(undefined);
    const [nextSnap] = transition(parent, initialSnap, { type: 'CHECK' });

    expect(nextSnap.value).toBe('b');
    expect(foundId).toBe('w');
    expect(allKeys).toEqual(['worker']);
  });

  it('emits domain events with a kind property and reflects mutations made before transition return', () => {
    const received: AnyEventObject[] = [];
    const machine = createMachine({
      initial: 'a',
      states: {
        a: {
          on: {
            FIRE: (_, enq) => {
              const ev = { type: 'NOTICE', kind: 'domain', count: 1 };
              enq.emit(ev);
              ev.count = 2;
            }
          }
        }
      }
    });

    const [initialSnap] = machine.initialTransition(undefined);
    const [, effects] = transition(machine, initialSnap, { type: 'FIRE' });
    expect(effects).toHaveLength(1);
    expect(effects[0].kind).toBe('emit');
    expect(effects[0].params).toEqual({ kind: 'domain', count: 2 });

    const actor = createActor(machine).start();
    actor.on('NOTICE', (ev) => received.push(ev));
    actor.send({ type: 'FIRE' });
    expect(received).toEqual([{ type: 'NOTICE', kind: 'domain', count: 2 }]);
  });
});
