import { interval } from 'rxjs';
import {
  ActorRefFrom,
  createActor,
  createMachine,
  createObservableLogic,
  createAsyncLogic,
  createCallbackLogic
} from '../src';
import { z } from 'zod';

// TODO: deprecate syncSnapshot
describe('spawnChild action', () => {
  it('can spawn', () => {
    const actor = createActor(
      createMachine({
        entry: (_, enq) => {
          enq.spawn(createAsyncLogic({ run: () => Promise.resolve(42) }), {
            id: 'child'
          });
        }
      })
    );

    actor.start();

    expect(actor.getSnapshot().children.child).toBeDefined();
  });

  it('can spawn from named actor', () => {
    const fetchNum = createAsyncLogic({
      run: ({ input }: { input: number }) => Promise.resolve(input * 2)
    });
    const actor = createActor(
      createMachine({
        // types: {
        //   actors: {} as {
        //     src: 'fetchNum';
        //     logic: typeof fetchNum;
        //   }
        // },
        entry: (_, enq) => {
          enq.spawn(fetchNum, { id: 'child', input: 21 });
        }
      }).provide({
        actors: { fetchNum }
      })
    );

    actor.start();

    expect(actor.getSnapshot().children.child).toBeDefined();
  });

  it('should accept `syncSnapshot` option', async () => {
    const { promise, resolve } = Promise.withResolvers<void>();
    const observableLogic = createObservableLogic(() => interval(10));
    const observableMachine = createMachine({
      schemas: {
        context: z.object({
          observableRef: z.custom<ActorRefFrom<typeof observableLogic>>()
        })
      },
      id: 'observable',
      initial: 'idle',
      context: {
        observableRef: undefined! as ActorRefFrom<typeof observableLogic>
      },
      states: {
        idle: {
          entry: (_: unknown, enq: any) => {
            enq.spawn(observableLogic, {
              id: 'int',
              syncSnapshot: true
            });
          },
          on: {
            'xstate.snapshot.actor': {
              matches: { actorId: 'int' },
              to: ({ event }: { event: { snapshot: { context: number } } }) => {
                if (event.snapshot.context === 5) {
                  return {
                    target: 'success'
                  };
                }
              }
            }
          }
        },
        success: {
          type: 'final'
        }
      } as any
    });

    const observableService = createActor(observableMachine);
    observableService.subscribe({
      complete: () => {
        resolve();
      }
    });

    observableService.start();
    await promise;
  });

  it('should handle a dynamic id', () => {
    const spy = vi.fn();

    const childMachine = createMachine({
      on: {
        FOO: (_, enq) => {
          enq(spy);
        }
      }
    });

    const machine = createMachine({
      schemas: {
        context: z.object({
          childId: z.string()
        })
      },
      context: {
        childId: 'myChild'
      },
      entry: ({ context }, enq) => {
        const child = enq.spawn(childMachine, { id: context.childId });

        enq.sendTo(child, {
          type: 'FOO'
        });
      }
    });

    createActor(machine).start();

    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('does not start a child that is spawned and stopped in the same entry', () => {
    const started = vi.fn();

    const machine = createMachine({
      entry: (_, enq) => {
        const child = enq.spawn(
          createCallbackLogic(() => {
            started();
          }),
          { id: 'child' }
        );
        enq.stop(child);
      }
    });

    const actor = createActor(machine).start();

    // The appended start effect no-ops at runtime because the child was already
    // stopped in the same transition, so its callback logic never runs.
    expect(started).not.toHaveBeenCalled();
    expect(actor.getSnapshot().children.child).toBeUndefined();
  });

  it('does not start a child that is spawned in one microstep and stopped in a later microstep of the same macrostep', () => {
    const started = vi.fn();

    const machine = createMachine({
      context: {} as { child: any },
      initial: 'a',
      states: {
        a: {
          entry: (_, enq) => {
            const child = enq.spawn(
              createCallbackLogic(() => {
                started();
              }),
              { id: 'child' }
            );
            return { context: { child } };
          },
          always: { target: 'b' }
        },
        b: {
          entry: ({ context }, enq) => {
            enq.stop(context.child);
          }
        }
      }
    });

    const actor = createActor(machine).start();

    // All starts are deferred to the end of the macrostep's effects, while
    // stops execute at their authored positions — so the child is stopped
    // before its deferred start runs, and that start is a no-op.
    expect(started).not.toHaveBeenCalled();
    expect(actor.getSnapshot().value).toBe('b');
    expect(actor.getSnapshot().children.child).toBeUndefined();
  });

  it('keeps a child spawned on entry when a child state with an invoke is entered in the same microstep', () => {
    const pinged = vi.fn();
    const machine = createMachine({
      initial: 'idle',
      states: {
        idle: {
          on: { open: { target: 'editor' } }
        },
        editor: {
          entry: (_, enq) => {
            enq.spawn(
              createMachine({
                on: {
                  ping: (_, enq) => {
                    enq(pinged);
                  }
                }
              }),
              { id: 'autosave' }
            );
          },
          initial: 'loading',
          states: {
            loading: {
              invoke: { id: 'loader', src: createMachine({}) }
            }
          },
          on: {
            save: (_, enq) => {
              enq.sendTo('autosave', { type: 'ping' });
            }
          }
        }
      }
    });

    const actor = createActor(machine).start();
    actor.send({ type: 'open' });

    expect(Object.keys(actor.getSnapshot().children)).toEqual([
      'autosave',
      'loader'
    ]);
    const autosave = actor.getSnapshot().children.autosave;

    actor.send({ type: 'save' });
    expect(pinged).toHaveBeenCalledTimes(1);

    actor.stop();
    expect(autosave?.getSnapshot().status).toBe('stopped');
  });

  it('does not bring back a child stopped on entry when a child state with an invoke is entered in the same microstep', () => {
    const machine = createMachine({
      context: ({ spawn }) => ({
        autosave: spawn(createMachine({}), { id: 'autosave' })
      }),
      initial: 'editing',
      states: {
        editing: {
          on: { close: { target: 'closed' } }
        },
        closed: {
          entry: ({ children }, enq) => {
            enq.stop(children.autosave);
          },
          initial: 'archiving',
          states: {
            archiving: {
              invoke: { id: 'archiver', src: createMachine({}) }
            }
          }
        }
      }
    });

    const actor = createActor(machine).start();
    const autosave = actor.getSnapshot().children.autosave;
    actor.send({ type: 'close' });

    expect(autosave?.getSnapshot().status).toBe('stopped');
    expect(Object.keys(actor.getSnapshot().children)).toEqual(['archiver']);
  });

  it('passes a child spawned on entry to the entry functions of the states entered after it', () => {
    const seen = vi.fn();
    const machine = createMachine({
      initial: 'idle',
      states: {
        idle: {
          on: { open: { target: 'editor' } }
        },
        editor: {
          entry: (_, enq) => {
            enq.spawn(createMachine({}), { id: 'autosave' });
          },
          initial: 'loading',
          states: {
            loading: {
              invoke: { id: 'loader', src: createMachine({}) },
              entry: ({ children }, _enq) => {
                seen(Object.keys(children));
              }
            }
          }
        }
      }
    });

    createActor(machine).start().send({ type: 'open' });

    expect(seen).toHaveBeenCalledTimes(1);
    expect(seen).toHaveBeenCalledWith(['autosave', 'loader']);
  });

  it.each(['stop', 'finish'])(
    'cleans up all children on %s without rescanning their keys',
    (end) => {
      const cleanup = vi.fn();
      const ids = Array.from({ length: 64 }, (_, i) => `worker-${i}`);
      const machine = createMachine({
        actors: { child: createCallbackLogic(() => cleanup) },
        initial: 'idle',
        states: {
          idle: { on: { begin: { target: 'running' } } },
          running: {
            entry: (_, enq) => {
              for (const id of ids) enq.spawn('child', { id, registryKey: id });
              return { children: { slot: undefined } };
            },
            on: { finish: { target: 'done' } }
          },
          done: { type: 'final' }
        }
      });
      const actor = createActor(machine).start();
      actor.send({ type: 'begin' });
      const before = actor.getSnapshot();
      expect(actor.system.get(ids[0])).toBe(before.children[ids[0]]);
      const keys = vi.spyOn(Object, 'keys');
      let scans = 0;
      try {
        if (end === 'stop') actor.stop();
        else actor.send({ type: 'finish' });
        scans = keys.mock.results.filter(
          ({ value }) => Array.isArray(value) && value.includes('worker-63')
        ).length;
      } finally {
        keys.mockRestore();
      }
      expect(scans).toBeLessThanOrEqual(1);
      expect(cleanup).toHaveBeenCalledTimes(ids.length);
      expect(Object.keys(before.children)).toEqual(['slot', ...ids]);
      expect(actor.getSnapshot().children).toStrictEqual({ slot: undefined });
      for (const id of ids) expect(actor.system.get(id)).toBeUndefined();
    }
  );

  it('spawns and stops many children in one transition without touching the previous snapshot', () => {
    const child = createMachine({});
    const machine = createMachine({
      actors: { child },
      on: {
        spawn: (_, enq) => {
          for (let i = 0; i < 50; i++) {
            enq.spawn('child', { id: `child-${i}` });
          }
        },
        stopEven: ({ children }, enq) => {
          for (let i = 0; i < 50; i += 2) {
            enq.stop(children[`child-${i}`]);
          }
        }
      }
    });
    const actor = createActor(machine).start();

    const before = actor.getSnapshot();
    actor.send({ type: 'spawn' });
    const spawned = actor.getSnapshot();

    expect(Object.keys(before.children)).toEqual([]);
    expect(Object.keys(spawned.children)).toEqual(
      Array.from({ length: 50 }, (_, i) => `child-${i}`)
    );

    actor.send({ type: 'stopEven' });

    expect(Object.keys(spawned.children)).toHaveLength(50);
    expect(Object.keys(actor.getSnapshot().children)).toEqual(
      Array.from({ length: 25 }, (_, i) => `child-${2 * i + 1}`)
    );
  });

  it('keeps a child with id "__proto__" spawned in initial entry as an own key', () => {
    const cleanup = vi.fn();
    const machine = createMachine({
      actors: { child: createCallbackLogic(() => cleanup) },
      entry: (_, enq) => {
        enq.spawn('child', { id: '__proto__' });
      }
    });
    const actor = createActor(machine).start();
    const { children } = actor.getSnapshot();

    expect(Object.keys(children)).toEqual(['__proto__']);
    expect(Object.getPrototypeOf(children)).toBe(Object.prototype);
    expect(() => actor.getPersistedSnapshot()).not.toThrow();

    actor.stop();

    expect(cleanup).toHaveBeenCalledTimes(1);
  });
});
