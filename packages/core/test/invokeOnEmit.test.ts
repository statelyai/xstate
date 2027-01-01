import {
  _hotSwapActorLogic,
  createActor,
  createCallbackLogic,
  createMachine,
  initialSystemTransition,
  setup,
  systemTransition,
  types
} from '../src';
import { restoreActor } from '../src/persist/index.ts';

describe('invoke.onEmit', () => {
  it('reconnects before child startup without replaying parent entry', () => {
    const entered = vi.fn();
    const ticker = createCallbackLogic<
      { type: 'next' },
      undefined,
      { type: 'tick'; count: number } | { type: 'ignored' }
    >(({ emit, receive }) => {
      emit({ type: 'ignored' });
      emit({ type: 'tick', count: 1 });
      receive(() => emit({ type: 'tick', count: 2 }));
    });
    const machine = createMachine({
      actors: { ticker },
      context: { count: 0 },
      initial: 'running',
      states: {
        running: {
          entry: (_, enq) => {
            enq(() => entered());
          },
          invoke: {
            id: 'ticker',
            src: 'ticker',
            onEmit: {
              tick: ({ context, event }) => {
                expectTypeOf(event).toEqualTypeOf<{
                  type: 'tick';
                  count: number;
                }>();
                return { context: { count: context.count + event.count } };
              }
            }
          }
        }
      }
    });
    let actor = createActor(machine).start();
    expect(actor.getSnapshot().context.count).toBe(1);
    for (const expected of [2, 5]) {
      const saved = JSON.parse(JSON.stringify(actor.getPersistedSnapshot()));
      actor.stop();
      actor = restoreActor(machine, saved).start();
      expect(actor.getSnapshot().context.count).toBe(expected);
      actor.getSnapshot().children.ticker!.send({ type: 'next' });
      expect(actor.getSnapshot().context.count).toBe(expected + 2);
      expect(entered).toHaveBeenCalledTimes(1);
    }
    actor.stop();
  });

  it('isolates inline siblings and disconnects on exit', () => {
    const emitters: Array<() => void> = [];
    const child = createCallbackLogic(({ emit }) => {
      emitters.push(() => emit({ type: 'ping' }));
    });
    const machine = createMachine({
      context: { source: '' },
      initial: 'watching',
      states: {
        watching: {
          invoke: [
            {
              id: 'left',
              src: child,
              onEmit: { ping: () => ({ context: { source: 'left' } }) }
            },
            {
              id: 'right',
              src: child,
              onEmit: { ping: () => ({ context: { source: 'right' } }) }
            }
          ],
          on: { leave: { target: 'idle' } }
        },
        idle: {}
      }
    });
    const original = createActor(machine).start();
    const saved = JSON.parse(JSON.stringify(original.getPersistedSnapshot()));
    original.stop();
    const restored = restoreActor(machine, saved).start();
    emitters[3]();
    expect(restored.getSnapshot().context.source).toBe('right');
    emitters[2]();
    expect(restored.getSnapshot().context.source).toBe('left');
    restored.send({ type: 'leave' });
    emitters[3]();
    expect(restored.getSnapshot().context.source).toBe('left');
    restored.stop();
  });

  const pinger = createMachine({
    schemas: { emitted: { ping: types<{}>(), pong: types<{}>() } },
    on: {
      ping: (_, enq) => enq.emit({ type: 'ping' }),
      pong: (_, enq) => enq.emit({ type: 'pong' })
    }
  });

  it('ignores undefined handlers', () => {
    const actor = createActor(
      createMachine({
        actors: { pinger },
        context: { pongs: 0 },
        invoke: {
          id: 'child',
          src: 'pinger',
          onEmit: {
            ping: undefined,
            pong: ({ context }) => ({ context: { pongs: context.pongs + 1 } })
          }
        }
      })
    ).start();
    actor.getSnapshot().children.child!.send({ type: 'ping' });
    expect(actor.getSnapshot().status).toBe('active');
    actor.getSnapshot().children.child!.send({ type: 'pong' });
    expect(actor.getSnapshot().context.pongs).toBe(1);
    actor.stop();
  });

  it('relays an event whose type is `*` once', () => {
    const child = createCallbackLogic<
      { type: 'go' },
      undefined,
      { type: '*' } | { type: 'other' }
    >(({ emit, receive }) => {
      receive(() => {
        emit({ type: '*' });
        emit({ type: 'other' });
      });
    });
    const actor = createActor(
      createMachine({
        actors: { child },
        context: { count: 0 },
        invoke: {
          id: 'child',
          src: 'child',
          onEmit: {
            '*': ({ context }) => ({ context: { count: context.count + 1 } })
          }
        }
      })
    ).start();
    actor.getSnapshot().children.child!.send({ type: 'go' });
    expect(actor.getSnapshot().context.count).toBe(1);
    actor.stop();
  });

  it('gives returned postconditions the emitted event', () => {
    const seen: string[] = [];
    const actor = createActor(
      createMachine({
        actors: { pinger },
        invoke: {
          id: 'child',
          src: 'pinger',
          onEmit: {
            ping: () => ({
              ensures: {
                same: ({ event }) => {
                  seen.push(event.type);
                  return event.type === 'ping';
                }
              }
            })
          }
        }
      })
    ).start();
    actor.getSnapshot().children.child!.send({ type: 'ping' });
    expect(actor.getSnapshot().status).toBe('active');
    expect(seen).toEqual(['ping']);
    actor.stop();
  });

  describe('when active states share an invoke ID', () => {
    // Separate keys, because parallel regions overwrite each other's patches.
    type Log = { first: string[]; second: string[] };
    const region = (name: keyof Log, events: Array<'ping' | 'pong'>) => ({
      invoke: {
        id: 'slot',
        src: 'pinger' as const,
        onEmit: Object.fromEntries(
          events.map((type) => [
            type,
            ({ context }: { context: Log }) => ({
              context: { [name]: [...context[name], type] }
            })
          ])
        )
      }
    });
    const machine = createMachine({
      id: 'root',
      actors: { pinger },
      schemas: { context: types<Log>() },
      context: { first: [], second: [] },
      type: 'parallel',
      states: {
        first: {
          ...region('first', ['ping']),
          on: { halt: ({ children }, enq) => enq.stop(children.slot) }
        },
        second: {
          initial: 'idle',
          states: {
            idle: { on: { start: { target: 'running' } } },
            running: region('second', ['ping', 'pong'])
          }
        }
      }
    });
    const start = () => {
      const actor = createActor(machine).start();
      actor.send({ type: 'halt' });
      actor.send({ type: 'start' });
      return actor;
    };
    const emitBoth = (actor: ReturnType<typeof start>) => {
      actor.getSnapshot().children.slot!.send({ type: 'ping' });
      actor.getSnapshot().children.slot!.send({ type: 'pong' });
    };

    it('runs only the handlers of the invoking state', () => {
      const actor = start();
      emitBoth(actor);
      expect(actor.getSnapshot().context).toEqual({
        first: [],
        second: ['ping', 'pong']
      });
      actor.stop();
    });

    it('reconnects the handlers of the invoking state', () => {
      let actor = start();
      for (let i = 0; i < 2; i++) {
        const saved = JSON.parse(JSON.stringify(actor.getPersistedSnapshot()));
        actor.stop();
        actor = restoreActor(machine, saved).start();
      }
      emitBoth(actor);
      expect(actor.getSnapshot().context).toEqual({
        first: [],
        second: ['ping', 'pong']
      });
      expect(_hotSwapActorLogic(actor, machine.provide({}))).toBe(true);
      emitBoth(actor);
      expect(actor.getSnapshot().context).toEqual({
        first: [],
        second: ['ping', 'pong', 'ping', 'pong']
      });
      actor.stop();
    });

    it('runs only the handlers of the invoking state in a pure system', () => {
      const logic = { root: machine, actors: { pinger } };
      let [system] = initialSystemTransition(logic);
      for (const [target, type] of [
        ['root', 'halt'],
        ['root', 'start'],
        ['root/slot', 'ping'],
        ['root/slot', 'pong']
      ]) {
        [system] = systemTransition(
          logic,
          JSON.parse(JSON.stringify(system)),
          target,
          { type }
        );
      }
      expect(system.actors.root.snapshot.context).toEqual({
        first: [],
        second: ['ping', 'pong']
      });
    });
  });

  it('relays in pure system transitions like live actors', () => {
    const machine = createMachine({
      id: 'root',
      actors: { pinger },
      context: { pings: 0 },
      invoke: {
        id: 'child',
        src: 'pinger',
        onEmit: {
          ping: ({ context }) => ({ context: { pings: context.pings + 1 } })
        }
      }
    });
    const logic = { root: machine, actors: { pinger } };
    let [system] = initialSystemTransition(logic);
    const live = createActor(machine).start();
    for (const type of ['ping', 'pong', 'ping'] as const) {
      [system] = systemTransition(
        logic,
        JSON.parse(JSON.stringify(system)),
        'root/child',
        { type }
      );
      live.getSnapshot().children.child!.send({ type });
    }
    expect(system.actors.root.snapshot.context).toEqual({ pings: 2 });
    expect(live.getSnapshot().context).toEqual({ pings: 2 });
    live.stop();
  });

  describe('hot swap', () => {
    const received = vi.fn();
    const make = (handlers: Array<'ping' | 'pong'>, child = pinger) =>
      createMachine({
        id: 'parent',
        actors: { pinger: child },
        invoke: {
          id: 'child',
          src: 'pinger',
          ...(handlers.length && {
            onEmit: Object.fromEntries(
              handlers.map((type) => [
                type,
                (_: unknown, enq: any) => enq(received, type)
              ])
            )
          })
        }
      });
    const emitBoth = (actor: any) => {
      received.mockClear();
      actor.getSnapshot().children.child.send({ type: 'ping' });
      actor.getSnapshot().children.child.send({ type: 'pong' });
      return received.mock.calls.map(([type]) => type);
    };

    it('follows handlers added, changed or removed on a retained child', () => {
      const actor = createActor(make([])).start();
      const child = actor.getSnapshot().children.child;
      expect(_hotSwapActorLogic(actor, make(['ping']))).toBe(true);
      expect(emitBoth(actor)).toEqual(['ping']);
      expect(_hotSwapActorLogic(actor, make(['ping', 'pong']))).toBe(true);
      expect(emitBoth(actor)).toEqual(['ping', 'pong']);
      expect(_hotSwapActorLogic(actor, make([]))).toBe(true);
      expect(emitBoth(actor)).toEqual([]);
      expect(actor.getSnapshot().children.child).toBe(child);
      actor.stop();
    });

    it('refuses to add handlers to a restored child of unknown origin', () => {
      const original = createActor(make([])).start();
      const snapshot = original.getPersistedSnapshot();
      original.stop();
      const actor = restoreActor(make([]), snapshot).start();
      // The snapshot does not say whether the child was invoked or spawned.
      expect(_hotSwapActorLogic(actor, make(['ping']))).toBe(false);
      expect(_hotSwapActorLogic(actor, make([]))).toBe(true);
      actor.stop();
    });

    it.each(['retained', 'restarted'])(
      'keeps handlers added to a restored, %s child with onRejection',
      (mode) => {
        const makeRejecting = (handlers: Array<'ping'>, child = pinger) =>
          createMachine({
            id: 'parent',
            actors: { pinger: child },
            invoke: {
              id: 'child',
              src: 'pinger',
              onRejection: () => {},
              ...(handlers.length && {
                onEmit: {
                  ping: (_: unknown, enq: any) => enq(received, 'ping')
                }
              })
            }
          });
        const restore = (actor: any, machine: any) => {
          const snapshot = actor.getPersistedSnapshot();
          actor.stop();
          return restoreActor(machine, snapshot).start();
        };
        const initial = makeRejecting([]);
        const updated = makeRejecting(
          ['ping'],
          mode === 'retained'
            ? pinger
            : (pinger.provide({}) as unknown as typeof pinger)
        );

        let actor = restore(createActor(initial).start(), initial);
        const child = actor.getSnapshot().children.child;
        expect(_hotSwapActorLogic(actor, updated)).toBe(true);
        expect(actor.getSnapshot().children.child === child).toBe(
          mode === 'retained'
        );
        expect(emitBoth(actor)).toEqual(['ping']);

        actor = restore(actor, updated);
        expect(emitBoth(actor)).toEqual(['ping']);
        actor.stop();
      }
    );

    it.each(['parent', 'nested'] as const)(
      'refuses to add %s handlers to a restored child that two active states could have invoked',
      (handling) => {
        const makeShared = (handlingState?: 'parent' | 'nested') => {
          const invoke = (state: 'parent' | 'nested') => ({
            id: 'child',
            src: 'pinger' as const,
            ...(state === 'nested' && { onRejection: () => {} }),
            ...(state === handlingState && {
              onEmit: { ping: (_: unknown, enq: any) => enq(received, 'ping') }
            })
          });
          return createMachine({
            id: 'parent',
            actors: { pinger },
            invoke: invoke('parent'),
            on: { halt: ({ children }, enq) => enq.stop(children.child) },
            initial: 'idle',
            states: {
              idle: { on: { start: { target: 'nested' } } },
              nested: { invoke: invoke('nested') }
            }
          });
        };
        const machine = makeShared();
        const original = createActor(machine).start();
        original.send({ type: 'halt' });
        original.send({ type: 'start' });
        const saved = original.getPersistedSnapshot();
        original.stop();
        const actor = restoreActor(machine, saved).start();
        const snapshot = actor.getSnapshot();

        expect(_hotSwapActorLogic(actor, makeShared(handling))).toBe(false);
        expect(actor.getSnapshot()).toBe(snapshot);
        expect(actor.logic).toBe(machine);
        expect(emitBoth(actor)).toEqual([]);
        // Without handlers to connect, the invoking state does not matter.
        expect(_hotSwapActorLogic(actor, makeShared())).toBe(true);
        actor.stop();
      }
    );

    it('relays startup and later emissions of a restarted child', () => {
      const actor = createActor(make(['ping'])).start();
      const replacement = createMachine({
        schemas: { emitted: { ping: types<{}>(), pong: types<{}>() } },
        entry: (_, enq) => enq.emit({ type: 'ping' }),
        on: {
          ping: (_, enq) => enq.emit({ type: 'ping' }),
          pong: (_, enq) => enq.emit({ type: 'pong' })
        }
      }) as unknown as typeof pinger;
      received.mockClear();
      expect(_hotSwapActorLogic(actor, make(['ping'], replacement))).toBe(true);
      expect(received).toHaveBeenCalledTimes(1);
      expect(emitBoth(actor)).toEqual(['ping']);
      actor.stop();
    });
  });

  it('types handlers from the source passed to createInvoke', () => {
    const ticker = createCallbackLogic<
      { type: 'next' },
      undefined,
      { type: 'tick'; count: number }
    >(({ emit }) => emit({ type: 'tick', count: 3 }));
    const s = setup({
      schemas: { context: types<{ count: number }>() },
      states: {
        running: { schemas: { input: types<{ step: number }>() } }
      }
    });
    const machine = s.createMachine({
      context: { count: 0 },
      initial: { target: 'running', input: { step: 2 } },
      states: {
        running: {
          invoke: s.createInvoke({
            id: 'ticker',
            src: ticker,
            onEmit: {
              tick: ({ event, input }) => {
                expectTypeOf(event).toEqualTypeOf<{
                  type: 'tick';
                  count: number;
                }>();
                expectTypeOf(input).toEqualTypeOf<{ step: number }>();
                return { context: { count: event.count * input.step } };
              }
            }
          })
        }
      }
    });
    const actor = createActor(machine).start();
    expect(actor.getSnapshot().context.count).toBe(6);
    actor.stop();
  });
});
