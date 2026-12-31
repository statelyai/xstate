import { vi } from 'vitest';
import { z } from 'zod';
import {
  advanceSystemTime,
  createMachine,
  createActor,
  createStepLogic,
  createAsyncLogic,
  createCallbackLogic,
  initialSystemTransition,
  systemTransition
} from '../src/index.ts';

function freeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) freeze(child);
  }
  return value;
}

it('branches complete system snapshots without retaining live actors', () => {
  const logic = {
    root: createMachine({
      id: 'root',
      initial: 'off',
      states: { off: { on: { TOGGLE: { target: 'on' } } }, on: {} }
    })
  };
  const [initial] = initialSystemTransition(logic);
  freeze(initial);
  const [next] = systemTransition(logic, initial, 'root', { type: 'TOGGLE' });
  expect(initial.actors.root.snapshot.value).toBe('off');
  expect(next.actors.root.snapshot.value).toBe('on');
  expect(
    systemTransition(logic, initial, 'root', { type: 'TOGGLE' })[0]
  ).toEqual(next);
  expect(JSON.parse(JSON.stringify(next))).toMatchObject({
    root: 'root',
    actors: { root: { snapshot: { value: 'on' } } }
  });
  expect(next.actors.root.snapshot).not.toHaveProperty('machine');
});

it('advances through an earlier transition that cancels the selected timer', () => {
  const logic = {
    root: createMachine({
      id: 'root',
      initial: 'waiting',
      states: {
        waiting: {
          after: { 2000: { target: 'done' }, 6000: { target: 'late' } }
        },
        done: {},
        late: {}
      }
    })
  };
  const [snapshot] = initialSystemTransition(logic);
  const late = Object.values(snapshot.timers).find(
    (timer) => timer.dueAt === 6000
  )!;
  const [next] = systemTransition(logic, freeze(snapshot), 'root', {
    type: 'xstate.timer',
    occurrence: late.occurrence
  });
  expect(next.now).toBe(6000);
  expect(next.actors.root.snapshot.value).toBe('done');
  expect(next.timers).toEqual([]);
});

it('starts newly created timers at their chronological firing time', () => {
  const logic = {
    root: createMachine({
      id: 'root',
      context: { trace: [] as string[] },
      initial: 'waiting',
      states: {
        waiting: {
          after: {
            2000: ({ context }, enq) => {
              enq.raise({ type: 'MID' }, { id: 'mid', delay: 1000 });
              return { context: { trace: [...context.trace, 'early'] } };
            },
            6000: ({ context }) => ({
              context: { trace: [...context.trace, 'late'] }
            })
          },
          on: {
            MID: ({ context }) => ({
              context: { trace: [...context.trace, 'middle'] }
            })
          }
        }
      }
    })
  };
  const [snapshot] = initialSystemTransition(logic);
  const [next] = advanceSystemTime(logic, freeze(snapshot), { time: 6000 });
  expect(next.actors.root.snapshot.context.trace).toEqual([
    'early',
    'middle',
    'late'
  ]);
  expect(next.now).toBe(6000);
  const [atTwo] = advanceSystemTime(logic, snapshot, { time: 2000 });
  expect(
    Object.values(atTwo.timers).find((timer) => timer.event.id === 'mid')?.dueAt
  ).toBe(3000);
  expect(advanceSystemTime(logic, atTwo, { time: 6000 })[0]).toEqual(next);
});

it('owns child state, immediate communication and completion notifications', () => {
  const child = createMachine({
    initial: 'waiting',
    states: {
      waiting: { on: { PING: { target: 'done' } } },
      done: { type: 'final', output: 42 }
    }
  });
  const logic = {
    root: createMachine({
      id: 'root',
      initial: 'active',
      states: {
        active: {
          invoke: { id: 'child', src: child, onDone: { target: 'success' } },
          on: {
            SEND: ({ children }, enq) =>
              enq.sendTo(children.child, { type: 'PING' })
          }
        },
        success: {}
      }
    })
  };
  const [snapshot] = initialSystemTransition(logic);
  expect(snapshot.actors['root/child'].started).toBe(true);
  expect(snapshot.actors.root.snapshot.children.child).toEqual({
    '@actor': 'root/child',
    incarnation: '1'
  });
  const [next] = systemTransition(logic, freeze(snapshot), 'root', {
    type: 'SEND'
  });
  expect(next.actors.root.snapshot.value).toBe('success');
  expect(next.actors['root/child'].snapshot.status).toBe('done');
  expect(next.messages).toEqual([]);
});

it.each(['initial', 'transition'])(
  'uses the entry patch for invoke input and retains entry refs on %s entry',
  (mode) => {
    const child = createMachine({
      schemas: { input: z.object({ consent: z.string() }) },
      context: ({ input }) => ({ ...input, received: 0 }),
      on: {
        PING: ({ context }) => ({
          context: { received: context.received + 1 }
        })
      }
    });
    const logic = {
      root: createMachine({
        id: 'root',
        context: { consent: 'unset' },
        initial: mode === 'initial' ? 'b' : 'a',
        states: {
          a: { on: { NEXT: { target: 'b' } } },
          b: {
            entry: ({ children }, enq) => {
              enq.sendTo(children.child!, { type: 'PING' });
              return { context: { consent: 'patched' } };
            },
            invoke: {
              id: 'child',
              src: child,
              input: ({ context }) => ({ consent: context.consent })
            }
          }
        }
      })
    };
    const [initial] = initialSystemTransition(logic);
    const snapshot =
      mode === 'initial'
        ? initial
        : systemTransition(logic, freeze(initial), 'root', { type: 'NEXT' })[0];

    expect(snapshot.actors['root/child'].input).toEqual({ consent: 'patched' });
    expect(snapshot.actors['root/child'].snapshot.context).toEqual({
      consent: 'patched',
      received: 1
    });
  }
);

it('discards an aborted invoke reservation before retrying its explicit id', () => {
  const child = createMachine({});
  const first = createMachine({
    invoke: { src: child, registryKey: 'nested' }
  });
  const logic = {
    root: createMachine({
      id: 'root',
      context: { retry: false },
      initial: 'invoking',
      onError: { target: '.failed' },
      states: {
        invoking: {
          invoke: [
            { id: 'first', src: first },
            {
              id: 'worker',
              src: child,
              registryKey: 'worker',
              input: ({ context }) => {
                if (!context.retry) {
                  throw new Error('input failed');
                }
              }
            }
          ]
        },
        failed: {
          entry: () => ({ context: { retry: true } }),
          on: { RETRY: { target: 'invoking' } }
        }
      }
    })
  };
  const [failed] = initialSystemTransition(logic);
  expect(failed.actors.root.snapshot.value).toBe('failed');
  expect(Object.keys(failed.actors)).toEqual(['root']);
  expect(failed.registry.nested).toBeUndefined();
  expect(failed.actors['root/worker']).toBeUndefined();
  expect(failed.registry.worker).toBeUndefined();

  const [retried] = systemTransition(logic, freeze(failed), 'root', {
    type: 'RETRY'
  });
  expect(retried.actors.root.snapshot.value).toBe('invoking');
  expect(retried.actors['root/worker'].started).toBe(true);
  expect(retried.registry.worker).toBeDefined();
  expect(retried.registry.nested).toBeDefined();
});

it.each([
  { mode: 'live', eventless: false },
  { mode: 'live', eventless: true },
  { mode: 'pure', eventless: false },
  { mode: 'pure', eventless: true }
])(
  'rolls back earlier entry allocations when a later invoke fails ($mode, eventless=$eventless)',
  ({ mode, eventless }) => {
    const child = createMachine({});
    const root = createMachine({
      id: 'root',
      context: { retry: false },
      initial: 'running',
      onError: { target: '.failed' },
      states: {
        running: {
          type: 'parallel',
          entry: (_, enq) => {
            enq.spawn(child, { id: 'parentSpawn', registryKey: 'parent' });
          },
          states: {
            first: {
              entry: (_, enq) => {
                enq.spawn(child, {
                  id: 'siblingSpawn',
                  registryKey: 'sibling'
                });
              }
            },
            second: {
              initial: eventless ? 'before' : 'invoking',
              states: {
                before: { always: { target: 'invoking' } },
                invoking: {
                  invoke: {
                    id: 'worker',
                    src: child,
                    input: ({ context }) => {
                      if (!context.retry) throw new Error('input failed');
                    }
                  }
                }
              }
            }
          }
        },
        failed: {
          entry: () => ({ context: { retry: true } }),
          on: { RETRY: { target: 'running' } }
        }
      }
    });
    if (mode === 'live') {
      const actor = createActor(root).start();
      expect(actor.getSnapshot().value).toBe('failed');
      expect(actor.system.get('parent')).toBeUndefined();
      expect(actor.system.get('sibling')).toBeUndefined();
      actor.send({ type: 'RETRY' });
      expect(actor.getSnapshot().matches('running')).toBe(true);
      expect(actor.system.get('parent')).toBeDefined();
      expect(actor.system.get('sibling')).toBeDefined();
      actor.stop();
      return;
    }
    const logic = { root };
    const [failed] = initialSystemTransition(logic);
    expect(failed.actors.root.snapshot.value).toBe('failed');
    expect(Object.keys(failed.actors)).toEqual(['root']);
    expect(failed.registry).toEqual({});
    const [retried] = systemTransition(logic, freeze(failed), 'root', {
      type: 'RETRY'
    });
    expect(retried.registry.parent).toBeDefined();
    expect(retried.registry.sibling).toBeDefined();
    expect(Object.values(retried.actors).every((actor) => actor.started)).toBe(
      true
    );
  }
);

it.each(['initialization', 'registry'])(
  'discards partial pure spawn reservations after an entry allocation failure (%s)',
  (phase) => {
    const broken = createMachine({
      entry: () => {
        if (phase === 'initialization') throw new Error('child entry failed');
      }
    });
    const good = createMachine({});
    const failedId = phase === 'initialization' ? 'broken' : 'duplicate';
    const root = createMachine({
      id: 'root',
      actors: { broken, good },
      initial: 'idle',
      entry: (_, enq) => {
        enq.spawn('broken', { id: 'broken', registryKey: 'broken' });
        if (phase === 'registry') {
          enq.spawn('broken', { id: 'duplicate', registryKey: 'broken' });
        }
      },
      onError: { target: '.failed' },
      states: {
        idle: {},
        failed: {
          entry: (_, enq) => {
            enq.spawn('good', { id: failedId });
          }
        }
      }
    });
    const [snapshot] = initialSystemTransition({ root });
    expect(snapshot.actors.root.snapshot.value).toBe('failed');
    expect(Object.keys(snapshot.actors)).toHaveLength(2);
    expect(snapshot.actors[`root/${failedId}`].started).toBe(true);
    expect(snapshot.registry).toEqual({});
  }
);

it.each([
  { runtime: 'live', path: 'spawn' },
  { runtime: 'live', path: 'invoke' },
  { runtime: 'pure', path: 'spawn' },
  { runtime: 'pure', path: 'invoke' }
])(
  'releases an unallocated explicit id after a registry conflict ($runtime, $path)',
  ({ runtime, path }) => {
    const leaf = createMachine({});
    const root = createMachine({
      id: 'root',
      actors: { leaf },
      context: ({ spawn }) => ({
        existing: spawn(leaf, { id: 'existing', registryKey: 'taken' })
      }),
      initial: 'attempt',
      onError: { target: '.recovered' },
      states: {
        attempt:
          path === 'spawn'
            ? {
                entry: (_, enq) => {
                  enq.spawn('leaf', { id: 'worker', registryKey: 'taken' });
                }
              }
            : { invoke: { id: 'worker', src: 'leaf', registryKey: 'taken' } },
        recovered: {
          entry: (_, enq) => {
            enq.spawn('leaf', { id: 'worker' });
          }
        }
      }
    });
    if (runtime === 'live') {
      const actor = createActor(root);
      const errors = vi.fn();
      actor.subscribe({ error: errors });
      actor.start();
      expect(errors).not.toHaveBeenCalled();
      expect(actor.getSnapshot().value).toBe('recovered');
      expect(actor.getSnapshot().children.worker).toBeDefined();
      expect(actor.system.get('taken')).toBe(
        actor.getSnapshot().context.existing
      );
      actor.stop();
      return;
    }
    const [snapshot] = initialSystemTransition({ root });
    expect(snapshot.actors.root.snapshot.value).toBe('recovered');
    expect(snapshot.actors['root/worker'].started).toBe(true);
    expect(snapshot.registry.taken['@actor']).toBe('root/existing');
    expect(Object.keys(snapshot.actors)).toHaveLength(3);
  }
);

it('orders timers across actors and applies a child send before a later parent timer', () => {
  const child = createMachine({
    initial: 'active',
    states: {
      active: {
        after: {
          2000: ({ parent }, enq) => enq.sendTo(parent!, { type: 'CANCEL' })
        }
      }
    }
  });
  const logic = {
    root: createMachine({
      id: 'root',
      initial: 'active',
      states: {
        active: {
          invoke: { id: 'child', src: child },
          after: { 6000: { target: 'late' } },
          on: { CANCEL: { target: 'done' } }
        },
        done: {},
        late: {}
      }
    })
  };
  const [snapshot] = initialSystemTransition(logic);
  const [next] = advanceSystemTime(logic, freeze(snapshot), { time: 6000 });
  expect(next.actors.root.snapshot.value).toBe('done');
  expect(next.actors['root/child'].snapshot.status).toBe('stopped');
  expect(next.timers).toEqual([]);
});

it('preserves unrelated deadlines and rejects stale occurrences after reentry', () => {
  const logic = {
    root: createMachine({
      id: 'root',
      initial: 'active',
      states: {
        active: {
          after: { 6000: { target: 'done' } },
          on: { NOOP: {}, REENTER: { target: 'active', reenter: true } }
        },
        done: {}
      }
    })
  };
  const [snapshot] = initialSystemTransition(logic);
  const original = Object.values(snapshot.timers)[0];
  const [atTwo] = advanceSystemTime(logic, snapshot, { time: 2000 });
  const [unchanged] = systemTransition(logic, atTwo, 'root', { type: 'NOOP' });
  expect(Object.values(unchanged.timers)[0]).toEqual(original);
  const [reentered] = systemTransition(logic, freeze(unchanged), 'root', {
    type: 'REENTER'
  });
  const replacement = Object.values(reentered.timers)[0];
  expect(replacement.event).toEqual({ ...original.event, occurrence: 1 });
  expect(replacement.occurrence).not.toBe(original.occurrence);
  expect(replacement.dueAt).toBe(8000);
  expect(() =>
    systemTransition(logic, reentered, 'root', {
      type: 'xstate.timer',
      occurrence: original.occurrence
    })
  ).toThrow('current timer occurrence');
});

it('restarts invoked actors on parent reentry without reusing incarnations', () => {
  const child = createMachine({
    initial: 'active',
    states: { active: { after: { 3000: { target: 'done' } } }, done: {} }
  });
  const logic = {
    root: createMachine({
      id: 'root',
      initial: 'active',
      states: {
        active: {
          invoke: { id: 'child', src: child },
          on: { REENTER: { target: 'active', reenter: true } }
        }
      }
    })
  };
  const [snapshot] = initialSystemTransition(logic);
  const [later] = advanceSystemTime(logic, snapshot, { time: 1000 });
  const [next] = systemTransition(logic, freeze(later), 'root', {
    type: 'REENTER'
  });
  expect(next.actors['root/child'].incarnation).not.toBe(
    snapshot.actors['root/child'].incarnation
  );
  expect(Object.values(next.timers)).toHaveLength(1);
  expect(Object.values(next.timers)[0].dueAt).toBe(4000);
});

it('compares deadlines rather than declared delays', () => {
  const logic = {
    root: createMachine({
      id: 'root',
      context: { trace: [] as string[] },
      entry: (_, enq) => enq.raise({ type: 'A' }, { delay: 6000, id: 'a' }),
      on: {
        SCHEDULE: (_, enq) =>
          enq.raise({ type: 'B' }, { delay: 2000, id: 'b' }),
        A: ({ context }) => ({ context: { trace: [...context.trace, 'a'] } }),
        B: ({ context }) => ({ context: { trace: [...context.trace, 'b'] } })
      }
    })
  };
  const [snapshot] = initialSystemTransition(logic);
  const [atFive] = advanceSystemTime(logic, snapshot, { time: 5000 });
  const [scheduled] = systemTransition(logic, atFive, 'root', {
    type: 'SCHEDULE'
  });
  const [next] = advanceSystemTime(logic, scheduled, { time: 7000 });
  expect(next.actors.root.snapshot.context.trace).toEqual(['a', 'b']);
});

it('consumes a guarded timer once and rejects raw after injection', () => {
  const logic = {
    root: createMachine({
      id: 'root',
      initial: 'active',
      states: { active: { after: { 1000: () => undefined } }, done: {} }
    })
  };
  const [snapshot] = initialSystemTransition(logic);
  const [next] = advanceSystemTime(logic, freeze(snapshot), { time: 1000 });
  expect(next.actors.root.snapshot.value).toBe('active');
  expect(next.actors.root.snapshot.timers).toEqual([]);
  expect(next.timers).toEqual([]);
  expect(() =>
    systemTransition(logic, snapshot, 'root', {
      type: 'xstate.after',
      delay: 1000,
      stateId: 'root.active'
    })
  ).toThrow('instead of injecting');
});

it('orders equal-deadline timers before newly scheduled zero-delay timers', () => {
  const logic = {
    root: createMachine({
      id: 'root',
      context: { trace: [] as string[] },
      entry: (_, enq) => {
        enq.raise({ type: 'A' }, { delay: 1000, id: 'a' });
        enq.raise({ type: 'B' }, { delay: 1000, id: 'b' });
      },
      on: {
        A: ({ context }, enq) => {
          enq.raise({ type: 'C' }, { delay: 0, id: 'c' });
          return { context: { trace: [...context.trace, 'a'] } };
        },
        B: ({ context }) => ({ context: { trace: [...context.trace, 'b'] } }),
        C: ({ context }) => ({ context: { trace: [...context.trace, 'c'] } })
      }
    })
  };
  const [snapshot] = initialSystemTransition(logic);
  expect(
    advanceSystemTime(logic, freeze(snapshot), { time: 1000 })[0].actors.root
      .snapshot.context.trace
  ).toEqual(['a', 'b', 'c']);
});

it('returns external work as data without executing it', () => {
  const action = vi.fn();
  const logic = {
    effects: { audit: action },
    root: createMachine({
      id: 'root',
      entry: (_, enq) => {
        enq(action, { message: 'hello' });
        enq.emit({ type: 'READY' });
      }
    })
  };
  const [snapshot, effects] = initialSystemTransition(logic);
  expect(action).not.toHaveBeenCalled();
  expect(effects).toHaveLength(2);
  expect(effects[0].type).toBe('audit');
  expect(effects[0].args).toEqual([{ message: 'hello' }]);
  expect(effects[1]).toMatchObject({ kind: 'emit', event: { type: 'READY' } });
  expect(snapshot.externalEffects[effects[0].id]).toEqual(effects[0]);
  expect(JSON.parse(JSON.stringify(effects))).toEqual(effects);
});

it('requires stable names for callable external actions', () => {
  const action = vi.fn();
  const logic = { root: createMachine({ entry: (_, enq) => enq(action) }) };
  expect(() => initialSystemTransition(logic)).toThrow('Register callable');
  expect(action).not.toHaveBeenCalled();
});

it('retains a replacement timer beyond a selected occurrence’s original deadline', () => {
  const logic = {
    root: createMachine({
      id: 'root',
      context: { count: 0 },
      entry: (_, enq) => {
        enq.raise({ type: 'RESET' }, { id: 'reset', delay: 2000 });
        enq.raise({ type: 'LATE' }, { id: 'late', delay: 6000 });
      },
      on: {
        RESET: (_, enq) => {
          enq.cancel('late');
          enq.raise({ type: 'LATE' }, { id: 'late', delay: 8000 });
        },
        LATE: ({ context }) => ({ context: { count: context.count + 1 } })
      }
    })
  };
  const [snapshot] = initialSystemTransition(logic);
  const selected = Object.values(snapshot.timers).find(
    (timer) => timer.event.id === 'late'
  )!;
  const [next] = systemTransition(logic, freeze(snapshot), 'root', {
    type: 'xstate.timer',
    occurrence: selected.occurrence
  });
  expect(next.now).toBe(6000);
  expect(next.actors.root.snapshot.context.count).toBe(0);
  expect(next.timers).toMatchObject([
    { event: { type: 'xstate.timer', id: 'late' }, dueAt: 10000 }
  ]);
  expect(
    advanceSystemTime(logic, next, { time: 10000 })[0].actors.root.snapshot
      .context.count
  ).toBe(1);
});

it('replays named pure listeners without live subscriptions and stops them with their owner', () => {
  const ready = (event: any) => ({
    type: 'READY' as const,
    value: event.value
  });
  const child = createMachine({
    schemas: { emitted: { ready: z.object({ value: z.number() }) } },
    entry: (_, enq) => enq.emit({ type: 'ready', value: 1 }),
    on: { PING: (_, enq) => enq.emit({ type: 'ready', value: 2 }) }
  });
  const logic = {
    mappers: { ready },
    actors: { child },
    root: createMachine({
      id: 'root',
      schemas: {
        events: { READY: z.object({ value: z.number() }), PING: z.object({}) }
      },
      context: { value: 0 },
      entry: (_, enq) => {
        const actor = enq.spawn(child, { id: 'child' });
        enq.listen(actor, 'ready', ready);
      },
      on: {
        READY: ({ event }) => ({ context: { value: event.value } }),
        PING: ({ children }, enq) =>
          enq.sendTo(children.child, { type: 'PING' })
      }
    })
  };
  const [snapshot] = initialSystemTransition(logic);
  expect(snapshot.actors.root.snapshot.context.value).toBe(1);
  const restored = JSON.parse(JSON.stringify(snapshot));
  const [next] = systemTransition(logic, freeze(restored), 'root', {
    type: 'PING'
  });
  expect(next.actors.root.snapshot.context.value).toBe(2);
  const [stopped] = systemTransition(logic, next, 'root', {
    type: 'xstate.stop'
  });
  expect(
    Object.values(stopped.actors).every(
      (actor) => actor.snapshot.status === 'stopped'
    )
  ).toBe(true);
});

it('maps pure child snapshots and completion through owned subscription actors', () => {
  type Mapped =
    | { type: 'SNAPSHOT'; value: number }
    | { type: 'DONE'; value: unknown };
  const mapSnapshot = (value: any): Mapped => ({
    type: 'SNAPSHOT' as const,
    value: value.context.count
  });
  const done = (value: unknown): Mapped => ({ type: 'DONE', value });
  const child = createMachine({
    context: { count: 0 },
    initial: 'active',
    states: {
      active: {
        on: {
          INC: ({ context }) => ({ context: { count: context.count + 1 } }),
          FINISH: { target: 'done' }
        }
      },
      done: { type: 'final', output: 42 }
    }
  });
  const logic = {
    mappers: { snapshot: mapSnapshot, done },
    actors: { child },
    root: createMachine({
      id: 'root',
      schemas: {
        events: {
          SNAPSHOT: z.object({ value: z.number() }),
          DONE: z.object({ value: z.unknown() })
        }
      },
      context: { count: -1, output: undefined as unknown },
      entry: (_, enq) => {
        const actor = enq.spawn(child, { id: 'child' });
        enq.subscribeTo(actor, { snapshot: mapSnapshot, done });
      },
      on: {
        SNAPSHOT: ({ context, event }) => ({
          context: { ...context, count: event.value }
        }),
        DONE: ({ context, event }) => ({
          context: { ...context, output: event.value }
        })
      }
    })
  };
  const [snapshot] = initialSystemTransition(logic);
  expect(snapshot.actors.root.snapshot.context.count).toBe(0);
  const [next] = systemTransition(
    logic,
    JSON.parse(JSON.stringify(snapshot)),
    'root/child',
    { type: 'INC' }
  );
  expect(next.actors.root.snapshot.context.count).toBe(1);
  const [completed] = systemTransition(logic, next, 'root/child', {
    type: 'FINISH'
  });
  expect(completed.actors.root.snapshot.context.output).toBe(42);
});

it.each(['done', 'error'] as const)(
  'delivers a child %s mapper before its parent terminal notification',
  (outcome) => {
    const mapResult = (value: unknown) => ({ type: 'RESULT' as const, value });
    const worker = createStepLogic({
      context: {},
      run: ({ event }) =>
        event.type === 'FINISH'
          ? outcome === 'done'
            ? { status: 'done', output: 42 }
            : { status: 'error', error: 'failure' }
          : undefined
    });
    const logic = {
      actors: { worker },
      mappers: { mapResult },
      root: createMachine({
        id: 'root',
        initial: 'active',
        context: { result: undefined as unknown },
        schemas: { events: { RESULT: z.object({ value: z.unknown() }) } },
        states: {
          active: {
            entry: (_, enq) => {
              const child = enq.spawn(worker, { id: 'worker' });
              enq.subscribeTo(child, { done: mapResult, error: mapResult });
            },
            on: {
              RESULT: ({ event }) => ({
                target: 'finished',
                context: { result: event.value }
              })
            }
          },
          finished: { type: 'final' }
        }
      })
    };
    const [snapshot] = initialSystemTransition(logic);
    const [finished] = systemTransition(
      logic,
      freeze(snapshot),
      'root/worker',
      { type: 'FINISH' }
    );
    expect(finished.actors.root.snapshot).toMatchObject({
      status: 'done',
      value: 'finished',
      context: { result: outcome === 'done' ? 42 : 'failure' }
    });
    const observer = Object.values(finished.actors).find(
      (actor) => actor.src === '@xstate.subscription'
    )!;
    expect(observer.parent?.['@actor']).toBe('root');
    expect(observer.snapshot.status).toBe('stopped');
  }
);

it.each(['done', 'error'] as const)(
  'publishes an initially %s child exactly once',
  (outcome) => {
    const mapResult = (value: unknown) => ({ type: 'RESULT' as const, value });
    const worker = createStepLogic({
      context: {},
      run: () =>
        outcome === 'done'
          ? { status: 'done', output: 42 }
          : { status: 'error', error: 'failure' }
    });
    const logic = {
      actors: { worker },
      mappers: { mapResult },
      root: createMachine({
        id: 'root',
        context: { results: [] as unknown[] },
        schemas: { events: { RESULT: z.object({ value: z.unknown() }) } },
        entry: (_, enq) => {
          const child = enq.spawn(worker, { id: 'worker' });
          enq.subscribeTo(child, { done: mapResult, error: mapResult });
        },
        on: {
          RESULT: ({ context, event }) => ({
            context: { results: [...context.results, event.value] }
          })
        }
      })
    };
    const [snapshot] = initialSystemTransition(logic);
    expect(snapshot.actors.root.snapshot.context.results).toEqual([
      outcome === 'done' ? 42 : 'failure'
    ]);
  }
);

it('preserves Error details from an initial pure subscription failure', () => {
  const mapError = (error: unknown) => ({ type: 'FAIL' as const, error });
  const worker = createStepLogic({
    context: {},
    run: () => ({ status: 'error', error: new Error('boom') })
  });
  const logic = {
    actors: { worker },
    mappers: { mapError },
    root: createMachine({
      id: 'root',
      context: { message: undefined as string | undefined },
      schemas: {
        events: { FAIL: z.object({ error: z.unknown() }) }
      },
      entry: (_, enq) => {
        const child = enq.spawn(worker, { id: 'worker' });
        enq.subscribeTo(child, { error: mapError });
      },
      on: {
        FAIL: ({ event }) => ({
          context: {
            message:
              event.error instanceof Error ? event.error.message : undefined
          }
        })
      }
    })
  };

  const [snapshot] = initialSystemTransition(logic);
  expect(snapshot.actors.root.snapshot.context.message).toBe('boom');
});

it('preserves attachment mailbox order when a worker emits', () => {
  const ready = (event: any) => ({
    type: 'READY' as const,
    value: event.value as string
  });
  const worker = createMachine({
    schemas: { emitted: { ready: z.object({ value: z.string() }) } },
    on: {
      WORK: (_, enq) => enq.emit({ type: 'ready', value: 'newer' })
    }
  });
  const logic = {
    actors: { worker },
    mappers: { ready },
    root: createMachine({
      id: 'root',
      context: { values: [] as string[] },
      schemas: { events: { READY: z.object({ value: z.string() }) } },
      entry: (_, enq) => {
        const actor = enq.spawn(worker, { id: 'worker' });
        enq.listen(actor, 'ready', ready);
      },
      on: {
        READY: ({ context, event }) => ({
          context: { values: [...context.values, event.value] }
        })
      }
    })
  };
  const [snapshot] = initialSystemTransition(logic);
  const pending: any = structuredClone(snapshot);
  const listener = Object.values(pending.actors as Record<string, any>).find(
    (actor) => actor.src === '@xstate.listener'
  )!;
  const workerRef = pending.actors['root/worker'];
  const listenerRef = {
    '@actor': listener.address,
    incarnation: listener.incarnation
  };
  pending.messages.push(
    {
      source: {
        '@actor': 'root',
        incarnation: pending.actors.root.incarnation
      },
      target: {
        '@actor': workerRef.address,
        incarnation: workerRef.incarnation
      },
      event: { type: 'WORK' },
      sequence: pending.counters.sequence++
    },
    {
      source: listenerRef,
      target: listenerRef,
      event: {
        type: 'xstate.attached.forward',
        event: { type: 'READY', value: 'older' }
      },
      sequence: pending.counters.sequence++
    }
  );

  const [next] = systemTransition(logic, freeze(pending), 'root', {
    type: 'UNKNOWN'
  });
  expect(next.actors.root.snapshot.context.values).toEqual(['older', 'newer']);
});

it('handles prototype-shaped root IDs and registry keys as ordinary data', () => {
  const logic = { root: createMachine({ on: { PING: {} } }) };
  const [snapshot] = initialSystemTransition(logic, {
    id: '__proto__',
    registryKey: '__proto__'
  });
  expect(snapshot.registry.__proto__).toEqual({
    '@actor': '__proto__',
    incarnation: '0'
  });
  const [next] = systemTransition(
    logic,
    JSON.parse(JSON.stringify(snapshot)),
    '__proto__',
    { type: 'PING' }
  );
  expect(next.actors.__proto__.snapshot.status).toBe('active');
});

it('rejects live actors and unserializable context without executing external work', () => {
  const logic = { root: createMachine({ context: { value: () => 42 } }) };
  expect(() => initialSystemTransition(logic)).toThrow('data');
  const live = { address: 'other', getSnapshot: () => ({ status: 'active' }) };
  expect(() =>
    initialSystemTransition({ root: createMachine({ context: { live } }) })
  ).toThrow('Live actors');
});

it('prevents an actor send from impersonating the system scheduler', () => {
  const logic = {
    root: createMachine({
      id: 'root',
      initial: 'waiting',
      states: {
        waiting: {
          after: { 1000: { target: 'done' } },
          on: {
            INJECT: ({ self }, enq) =>
              enq.sendTo(self, { type: 'xstate.timer', id: 'anything' } as any)
          }
        },
        done: {}
      }
    })
  };
  const [snapshot] = initialSystemTransition(logic);
  expect(() =>
    systemTransition(logic, freeze(snapshot), snapshot.root, {
      type: 'INJECT'
    })
  ).toThrow('Only the system scheduler');
});

it('acknowledges retirement commands after replacement without accepting stale results', () => {
  const worker = createAsyncLogic({ run: vi.fn(async () => 42) });
  const logic = {
    root: createMachine({
      id: 'root',
      initial: 'active',
      states: {
        active: {
          invoke: { id: 'worker', src: worker },
          on: { RESTART: { target: 'active', reenter: true } }
        }
      }
    })
  };
  const [snapshot, initialEffects] = initialSystemTransition(logic);
  const [restarted, effects] = systemTransition(
    logic,
    freeze(snapshot),
    'root',
    {
      type: 'RESTART'
    }
  );
  const cancellation = effects.find(
    (effect) => effect.type === '@xstate.cancelEffect'
  )!;
  for (const effectId of [initialEffects[0].id, cancellation.id]) {
    expect(() =>
      systemTransition(logic, restarted, 'root/worker', {
        type: 'xstate.system.effect.result',
        effectId,
        event: { type: 'xstate.async.resolve', data: 42 }
      })
    ).toThrow('stale');
  }
  const [acknowledged] = systemTransition(logic, restarted, 'root/worker', {
    type: 'xstate.system.effect.result',
    effectId: cancellation.id
  });
  expect(acknowledged.externalEffects).not.toHaveProperty(cancellation.id);
  expect(acknowledged.actors['root/worker'].snapshot.status).toBe('active');
});

it('names logger effects without running the logger during reduction', () => {
  const logic = {
    root: createMachine({ entry: (_, enq) => enq.log('hello', 42) })
  };
  const [, effects] = initialSystemTransition(logic);
  expect(effects).toMatchObject([{ type: '@xstate.log', args: ['hello', 42] }]);
});

it('restores a serialized snapshot with pending timers and child references', () => {
  const child = createMachine({
    initial: 'active',
    states: { active: { after: { 2000: { target: 'done' } } }, done: {} }
  });
  const logic = {
    root: createMachine({ id: 'root', invoke: { id: 'child', src: child } })
  };
  const [snapshot] = initialSystemTransition(logic);
  const [atOne] = advanceSystemTime(logic, snapshot, { time: 1000 });
  const restored = JSON.parse(JSON.stringify(atOne));
  expect(
    advanceSystemTime(logic, freeze(restored), { time: 2000 })[0].actors[
      'root/child'
    ].snapshot.value
  ).toBe('done');
});

it('keeps an ordinary matching event separate from its delayed delivery', () => {
  const logic = {
    root: createMachine({
      id: 'root',
      entry: (_, enq) =>
        enq.raise({ type: 'PING' }, { delay: 1000, id: 'ping' }),
      on: { PING: {} }
    })
  };
  const [snapshot] = initialSystemTransition(logic);
  const [next] = systemTransition(logic, freeze(snapshot), 'root', {
    type: 'PING'
  });
  expect(next.now).toBe(0);
  expect(next.timers).toEqual(snapshot.timers);
});

it('bounds zero-delay chains atomically without modifying the input snapshot', () => {
  const logic = {
    root: createMachine({
      id: 'root',
      initial: 'active',
      states: { active: { after: { 0: { target: 'active', reenter: true } } } }
    })
  };
  const [snapshot] = initialSystemTransition(logic);
  const before = JSON.stringify(snapshot);
  expect(() =>
    advanceSystemTime(logic, freeze(snapshot), { time: 6000, maxSteps: 10 })
  ).toThrow('maxSteps');
  expect(JSON.stringify(snapshot)).toBe(before);
  expect(() => advanceSystemTime(logic, snapshot, { time: -1 })).toThrow(
    'backwards'
  );
  expect(() => advanceSystemTime(logic, snapshot, { time: Infinity })).toThrow(
    'finite'
  );
});

it('processes pure non-machine actor logic without executing external effects', () => {
  const external = vi.fn();
  const logic = {
    root: createStepLogic({
      id: 'root',
      context: { count: 0 },
      run: ({ context, event }, enq) => {
        if (event.type === 'INC') {
          enq.effect(external);
          return { context: { count: context.count + 1 } };
        }
      }
    })
  };
  const [snapshot] = initialSystemTransition(logic);
  const [next, effects] = systemTransition(logic, freeze(snapshot), 'root', {
    type: 'INC'
  });
  expect(next.actors.root.snapshot.context.count).toBe(1);
  expect(effects).toHaveLength(1);
  expect(external).not.toHaveBeenCalled();
});

it('acknowledges external work and delivers its result as a correlated input', () => {
  const run = vi.fn(async () => 42);
  const logic = { root: createAsyncLogic({ id: 'root', timeout: '2s', run }) };
  const [snapshot, effects] = initialSystemTransition(logic);
  expect(run).not.toHaveBeenCalled();
  expect(Object.values(snapshot.timers)[0].dueAt).toBe(2000);
  const [next] = systemTransition(logic, freeze(snapshot), 'root', {
    type: 'xstate.system.effect.result',
    effectId: effects[0].id,
    event: { type: 'xstate.async.resolve', data: 42 }
  });
  expect(next.actors.root.snapshot.status).toBe('done');
  expect(next.actors.root.snapshot.output).toBe(42);
  expect(next.timers).toEqual([]);
  expect(next.externalEffects).toEqual({});
  expect(run).not.toHaveBeenCalled();
  expect(() =>
    systemTransition(logic, next, 'root', {
      type: 'xstate.system.effect.result',
      effectId: effects[0].id
    })
  ).toThrow('stale');
});

it('owns async timeouts and rejects results arriving after cancellation', () => {
  const run = vi.fn(async () => 42);
  const logic = { root: createAsyncLogic({ id: 'root', timeout: 2000, run }) };
  const [snapshot, effects] = initialSystemTransition(logic);
  const [next, cancellations] = advanceSystemTime(logic, freeze(snapshot), {
    time: 6000
  });
  expect(next.actors.root.snapshot.status).toBe('error');
  expect(next.actors.root.snapshot.error).toMatchObject({
    '@error': 'TimeoutError'
  });
  expect(cancellations).toContainEqual(
    expect.objectContaining({
      type: '@xstate.cancelEffect',
      params: { effectId: effects[0].id }
    })
  );
  expect(run).not.toHaveBeenCalled();
  expect(() =>
    systemTransition(logic, next, 'root', {
      type: 'xstate.system.effect.result',
      effectId: effects[0].id,
      event: { type: 'xstate.async.resolve', data: 42 }
    })
  ).toThrow('stale');
});

it('processes state and invoke timeouts in the same deadline order', () => {
  const child = createCallbackLogic(() => {});
  const logic = {
    root: createMachine({
      id: 'root',
      initial: 'active',
      states: {
        active: {
          timeout: 6000,
          onTimeout: { target: 'late' },
          invoke: {
            id: 'child',
            src: child,
            timeout: 2000,
            onTimeout: { target: 'done' }
          }
        },
        done: {},
        late: {}
      }
    })
  };
  const [snapshot] = initialSystemTransition(logic);
  const [next] = advanceSystemTime(logic, freeze(snapshot), { time: 6000 });
  expect(next.actors.root.snapshot.value).toBe('done');
  expect(next.actors['root/child'].snapshot.status).toBe('stopped');
  expect(next.timers).toEqual([]);
});

it('models delayed sends through the source timer before child completion', () => {
  const child = createMachine({
    initial: 'waiting',
    states: {
      waiting: { on: { PING: { target: 'done' } } },
      done: { type: 'final' }
    }
  });
  const logic = {
    root: createMachine({
      id: 'root',
      initial: 'active',
      states: {
        active: {
          invoke: { id: 'child', src: child, onDone: { target: 'done' } },
          on: {
            SEND: ({ children }, enq) =>
              enq.sendTo(
                children.child,
                { type: 'PING' },
                { delay: 1000, id: 'ping' }
              )
          }
        },
        done: {}
      }
    })
  };
  const [snapshot] = initialSystemTransition(logic);
  const [scheduled] = systemTransition(logic, snapshot, 'root', {
    type: 'SEND'
  });
  const [next] = advanceSystemTime(logic, freeze(scheduled), { time: 1000 });
  expect(next.actors.root.snapshot.value).toBe('done');
  expect(next.timers).toEqual([]);
});

it('stops an actor subtree and resolves registry lookups from snapshot data', () => {
  const child = createMachine({
    on: { PING: { context: { received: true } } },
    context: { received: false }
  });
  const logic = {
    root: createMachine({
      id: 'root',
      invoke: { id: 'child', src: child, registryKey: 'worker' },
      on: {
        SEND: ({ system }, enq) =>
          enq.sendTo(system.get('worker')!, { type: 'PING' })
      }
    })
  };
  const [snapshot] = initialSystemTransition(logic);
  const [next] = systemTransition(logic, freeze(snapshot), 'root', {
    type: 'SEND'
  });
  expect(next.actors['root/child'].snapshot.context.received).toBe(true);
  const [stopped] = systemTransition(logic, freeze(next), 'root', {
    type: 'xstate.stop'
  });
  expect(stopped.actors.root.snapshot.status).toBe('stopped');
  expect(stopped.actors['root/child'].snapshot.status).toBe('stopped');
  expect(stopped.registry).toEqual({});
});

it('preserves generated actor identity counters across independent branches', () => {
  const child = createMachine({});
  const logic = {
    root: createMachine({
      id: 'root',
      actors: { child },
      on: {
        SPAWN: ({ actors }, enq) => {
          enq.spawn(actors.child);
          enq.spawn(actors.child);
        }
      }
    })
  };
  const [snapshot] = initialSystemTransition(logic);
  const [left] = systemTransition(logic, freeze(snapshot), 'root', {
    type: 'SPAWN'
  });
  const [right] = systemTransition(logic, snapshot, 'root', { type: 'SPAWN' });
  expect(left).toEqual(right);
  expect(Object.keys(left.actors)).toEqual([
    'root',
    'root/child:0',
    'root/child:1'
  ]);
  const [later] = systemTransition(logic, freeze(left), 'root', {
    type: 'SPAWN'
  });
  expect(Object.keys(later.actors)).toContain('root/child:3');
});

it('restores history without live state-node references', () => {
  const logic = {
    root: createMachine({
      id: 'root',
      initial: 'active',
      states: {
        active: {
          initial: 'a',
          states: {
            a: { on: { NEXT: { target: 'b' } } },
            b: {},
            hist: { type: 'history', target: 'a' }
          },
          on: { EXIT: { target: 'idle' } }
        },
        idle: { on: { BACK: { target: 'active.hist' } } }
      }
    })
  };
  let [snapshot] = initialSystemTransition(logic);
  [snapshot] = systemTransition(logic, snapshot, 'root', { type: 'NEXT' });
  [snapshot] = systemTransition(logic, snapshot, 'root', { type: 'EXIT' });
  const [restored] = systemTransition(
    logic,
    freeze(JSON.parse(JSON.stringify(snapshot))),
    'root',
    { type: 'BACK' }
  );
  expect(restored.actors.root.snapshot.value).toEqual({ active: 'b' });
});

it('does not consult wall time, native timers or live actor instances', () => {
  const logic = {
    root: createMachine({
      id: 'root',
      initial: 'active',
      states: { active: { after: { 1000: { target: 'done' } } }, done: {} }
    })
  };
  const now = vi.spyOn(Date, 'now').mockImplementation(() => {
    throw new Error('wall clock read');
  });
  const timers = vi.spyOn(globalThis, 'setTimeout').mockImplementation(() => {
    throw new Error('native timer scheduled');
  });
  try {
    const [snapshot] = initialSystemTransition(logic);
    expect(
      advanceSystemTime(logic, freeze(snapshot), { time: 1000 })[0].actors.root
        .snapshot.value
    ).toBe('done');
  } finally {
    now.mockRestore();
    timers.mockRestore();
  }
});

it.each([undefined, 0, 20])(
  'keeps hydrated timer occurrences ahead of a counter of %s',
  (nextTimerOccurrence) => {
    const logic = {
      root: createMachine({
        id: 'root',
        initial: 'waiting',
        states: {
          waiting: {
            after: { 100: { target: 'done' } },
            on: { REPLACE: { target: 'waiting', reenter: true } }
          },
          done: {}
        }
      })
    };
    const [initial] = initialSystemTransition(logic);
    const original = Object.values(initial.timers)[0].event;
    const restored = JSON.parse(JSON.stringify(initial));
    restored.actors.root.snapshot.nextTimerOccurrence = nextTimerOccurrence;
    const [replaced] = systemTransition(logic, restored, 'root', {
      type: 'REPLACE'
    });
    const replacement = Object.values(replaced.timers)[0].event;
    expect(replacement).toEqual({
      ...original,
      occurrence: nextTimerOccurrence || 1
    });
    const [completed] = advanceSystemTime(logic, replaced, { time: 100 });
    expect(completed.actors.root.snapshot.value).toBe('done');
  }
);

it('relays child rejections to invoke onRejection and listeners like live actors', () => {
  const child = createMachine({
    id: 'child',
    on: {
      submit: ({ reject }) => reject([{ type: 'email.required' }])
    }
  });
  const rejected = (event: any) => ({
    type: 'LISTENED' as const,
    reason: event.rejections[0].reasons[0].type
  });
  const root = createMachine({
    id: 'root',
    actors: { child },
    context: { invoked: [] as string[], listened: [] as string[] },
    invoke: {
      src: 'child',
      id: 'child',
      onRejection: ({ context, event }) => ({
        context: {
          ...context,
          invoked: [...context.invoked, event.rejections[0].reasons[0].type]
        }
      })
    },
    entry: ({ children }, enq) => {
      enq.listen(children.child!, 'xstate.rejection', rejected);
    },
    on: {
      LISTENED: ({ context, event }: any) => ({
        context: { ...context, listened: [...context.listened, event.reason] }
      }),
      SUBMIT: ({ children }, enq) =>
        enq.sendTo(children.child!, { type: 'submit' })
    }
  });
  const logic = { mappers: { rejected }, actors: { child }, root };

  const [initial] = initialSystemTransition(logic);
  const restored = JSON.parse(JSON.stringify(initial));
  const [next] = systemTransition(logic, freeze(restored), 'root', {
    type: 'SUBMIT'
  });

  const live = createActor(root).start();
  live.send({ type: 'SUBMIT' });

  expect(next.actors.root.snapshot.context).toEqual({
    invoked: ['email.required'],
    listened: ['email.required']
  });
  expect(live.getSnapshot().context).toEqual(next.actors.root.snapshot.context);
  live.stop();
});

it('skips scheduling a superseded timer occurrence within the same transition', () => {
  const machine = createMachine({
    id: 'm',
    on: {
      GO: (_, enq) => {
        enq.raise({ type: 'FIRST' }, { id: 'shared', delay: 100 });
        enq.raise({ type: 'SECOND' }, { id: 'shared', delay: 5000 });
      }
    }
  });

  const [initial] = initialSystemTransition({ root: machine });
  const [next] = systemTransition({ root: machine }, initial, 'm', {
    type: 'GO'
  });

  expect(next.timers).toHaveLength(1);
  expect(next.timers[0]?.dueAt).toBe(5000);
  expect(next.counters.timer).toBe(1);
});

it('removes pending system timers when cancelling by a partial { event } TimerKey', () => {
  const partialKey = {
    event: { type: 'xstate.after', stateId: 'm.waiting' }
  };
  const machine = createMachine({
    id: 'm',
    initial: 'waiting',
    states: {
      waiting: {
        after: { 1000: { target: 'done' }, 2000: { target: 'late' } },
        on: {
          CANCEL: (_, enq) => {
            enq.cancel(partialKey);
          }
        }
      },
      done: {},
      late: {}
    }
  });

  const [initial] = initialSystemTransition({ root: machine });
  expect(initial.timers).toHaveLength(2);

  const [cancelled] = systemTransition({ root: machine }, initial, 'm', {
    type: 'CANCEL'
  });
  expect((cancelled.actors.m.snapshot as any).timers).toEqual([]);
  expect(cancelled.timers).toEqual([]);
});

it('matches invocation timeout sessionId when cancelling in systemTransition', () => {
  const worker = createMachine({ id: 'worker' });
  const machine = createMachine({
    id: 'm',
    actors: { worker },
    initial: 'working',
    states: {
      working: {
        invoke: {
          id: 'worker',
          src: 'worker',
          timeout: 1000,
          onTimeout: { target: 'timedOut' }
        },
        on: {
          CANCEL_WRONG: (_, enq) => {
            const wrongKey = {
              event: {
                type: 'xstate.timeout.actor',
                actorId: 'worker',
                sessionId: 'wrong:session'
              }
            };
            enq.cancel(wrongKey);
          },
          CANCEL_LIVE: ({ children }, enq) => {
            const liveKey = {
              event: {
                type: 'xstate.timeout.actor',
                actorId: 'worker',
                sessionId: children.worker.sessionId
              }
            };
            enq.cancel(liveKey);
          }
        }
      },
      timedOut: {}
    }
  });

  const [initial] = initialSystemTransition({ root: machine });
  expect(initial.timers).toHaveLength(1);

  const [afterWrong] = systemTransition({ root: machine }, initial, 'm', {
    type: 'CANCEL_WRONG'
  });
  expect((afterWrong.actors.m.snapshot as any).timers).toHaveLength(1);
  expect(afterWrong.timers).toHaveLength(1);

  const [afterLive] = systemTransition({ root: machine }, afterWrong, 'm', {
    type: 'CANCEL_LIVE'
  });
  expect((afterLive.actors.m.snapshot as any).timers).toEqual([]);
  expect(afterLive.timers).toEqual([]);
});

it('matches original invocation timeout sessionId and nested payloads for raw @xstate.cancel effects in systemTransition', () => {
  const customTimeoutLogic: any = {
    id: 'custom',
    initialTransition: (_input: any, actorScope: any) => {
      const event = {
        type: 'xstate.timeout.actor',
        actorId: 'worker',
        sessionId: 'child:1'
      };
      const snapshot = {
        status: 'active',
        context: { fired: 0 },
        output: undefined,
        error: undefined,
        timers: [
          {
            occurrence: 0,
            delay: 1000,
            type: '@xstate.raise',
            event,
            target: 'self'
          }
        ]
      };
      return [
        snapshot,
        [
          {
            kind: 'builtin',
            type: '@xstate.raise',
            source: actorScope.self,
            delay: 1000,
            occurrence: 0,
            event,
            args: []
          }
        ]
      ];
    },
    transition: (snapshot: any, event: any, actorScope: any) => {
      if (event.type === 'CANCEL') {
        return [
          snapshot,
          [
            {
              kind: 'builtin',
              type: '@xstate.cancel',
              source: actorScope.self,
              event: {
                type: 'xstate.timeout.actor',
                actorId: 'worker',
                sessionId: event.sessionId
              },
              args: []
            }
          ]
        ];
      }
      if (event.type === 'xstate.timer') {
        return [
          {
            ...snapshot,
            context: { fired: snapshot.context.fired + 1 },
            timers: []
          },
          []
        ];
      }
      return [snapshot, []];
    },
    getInitialSnapshot: () => ({
      status: 'active',
      context: { fired: 0 },
      output: undefined,
      error: undefined,
      timers: []
    }),
    getPersistedSnapshot: (s: any) => s
  };

  const [initial] = initialSystemTransition({ root: customTimeoutLogic });
  expect(initial.timers).toHaveLength(1);

  const [afterWrong] = systemTransition(
    { root: customTimeoutLogic },
    initial,
    'custom',
    { type: 'CANCEL', sessionId: 'child:2' }
  );
  expect(afterWrong.timers).toHaveLength(1);

  const [afterAdvanceWrong] = advanceSystemTime(
    { root: customTimeoutLogic },
    afterWrong,
    { time: 1000 }
  );
  expect((afterAdvanceWrong.actors.custom.snapshot as any).context.fired).toBe(
    1
  );

  const [afterMatch] = systemTransition(
    { root: customTimeoutLogic },
    initial,
    'custom',
    { type: 'CANCEL', sessionId: 'child:1' }
  );
  expect(afterMatch.timers).toEqual([]);

  const [afterAdvanceMatch] = advanceSystemTime(
    { root: customTimeoutLogic },
    afterMatch,
    { time: 1000 }
  );
  expect((afterAdvanceMatch.actors.custom.snapshot as any).context.fired).toBe(
    0
  );

  const nestedLogic: any = {
    id: 'nested',
    initialTransition: (_input: any, actorScope: any) => {
      const event = { type: 'DIRECT', meta: { a: 1, b: 2 } };
      const snapshot = {
        status: 'active',
        context: { fired: 0 },
        output: undefined,
        error: undefined,
        timers: [
          {
            occurrence: 0,
            delay: 500,
            type: '@xstate.raise',
            event,
            target: 'self'
          }
        ]
      };
      return [
        snapshot,
        [
          {
            kind: 'builtin',
            type: '@xstate.raise',
            source: actorScope.self,
            delay: 500,
            occurrence: 0,
            event,
            args: []
          }
        ]
      ];
    },
    transition: (snapshot: any, event: any, actorScope: any) => {
      if (event.type === 'CANCEL') {
        return [
          snapshot,
          [
            {
              kind: 'builtin',
              type: '@xstate.cancel',
              source: actorScope.self,
              event: { type: 'DIRECT', meta: event.meta },
              args: []
            }
          ]
        ];
      }
      if (event.type === 'xstate.timer') {
        return [
          {
            ...snapshot,
            context: { fired: snapshot.context.fired + 1 },
            timers: []
          },
          []
        ];
      }
      return [snapshot, []];
    },
    getInitialSnapshot: () => ({
      status: 'active',
      context: { fired: 0 },
      output: undefined,
      error: undefined,
      timers: []
    }),
    getPersistedSnapshot: (s: any) => s
  };

  const [nestedInit] = initialSystemTransition({ root: nestedLogic });
  expect(nestedInit.timers).toHaveLength(1);

  const [nestedWrong] = systemTransition(
    { root: nestedLogic },
    nestedInit,
    'nested',
    { type: 'CANCEL', meta: { a: 1, b: 3 } }
  );
  expect(nestedWrong.timers).toHaveLength(1);

  const [nestedMatched] = systemTransition(
    { root: nestedLogic },
    nestedWrong,
    'nested',
    { type: 'CANCEL', meta: { b: 2, a: 1 } }
  );
  expect(nestedMatched.timers).toEqual([]);
});
