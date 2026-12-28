import { of } from 'rxjs';
import { z } from 'zod';
import { createCallbackLogic } from '../src/actors/callback.ts';
import {
  AnyActor,
  ActorRef,
  Snapshot,
  createActor,
  createStepLogic,
  createMachine,
  createSystem,
  createEventObservableLogic,
  createObservableLogic,
  createAsyncLogic,
  transition
} from '../src/index.ts';
import { ActorSystem } from '../src/system.ts';

describe('system', () => {
  it('should register an invoked actor', () => {
    const { resolve, promise } = Promise.withResolvers<void>();
    type MySystem = ActorSystem<{
      actors: {
        receiver: ActorRef<Snapshot<unknown>, { type: 'HELLO' }>;
      };
    }>;

    const machine = createMachine({
      id: 'parent',
      initial: 'a',
      states: {
        a: {
          invoke: [
            {
              src: createCallbackLogic(({ receive }) => {
                receive((event) => {
                  expect(event.type).toBe('HELLO');
                  resolve();
                });
              }),
              registryKey: 'receiver'
            },
            {
              src: createMachine({
                id: 'childmachine',
                entry: ({ system }) => {
                  const receiver = (system as MySystem)?.get('receiver');

                  if (receiver) {
                    receiver.send({ type: 'HELLO' });
                  }
                }
              })
            }
          ]
        }
      }
    });

    createActor(machine).start();

    return promise;
  });

  it('should register an invoked actor with a registryKey', () => {
    const machine = createMachine({
      id: 'parent',
      invoke: {
        src: createMachine({}),
        registryKey: 'receiver'
      }
    });

    const actor = createActor(machine);

    expect(actor.system.get('receiver')).toBeDefined();
  });

  it('projects nested registry keys before the root actor starts', () => {
    const child = createMachine({
      invoke: {
        id: 'grandchild',
        src: createMachine({}),
        registryKey: 'grandchild'
      }
    });
    const machine = createMachine({
      invoke: { id: 'child', src: child }
    });

    const actor = createActor(machine);
    const grandchild = actor.getSnapshot().children.child!.getSnapshot()
      .children.grandchild;

    expect(actor.system.get('grandchild')).toBe(grandchild);
  });

  it('refreshes registry changes made before the root actor starts', () => {
    let registeredActor: AnyActor | undefined;
    const machine = createMachine({
      on: {
        CHECK: ({ system }) => {
          registeredActor = system.get('child');
        }
      }
    });
    const actor = createActor(machine);
    const child = actor.system.createActorRef(createMachine({}), {
      parent: actor,
      registryKey: 'child'
    });

    actor.start();
    transition(machine, actor.getSnapshot(), { type: 'CHECK' });

    expect(registeredActor).toBe(child);
  });

  it('createSystem should own the runtime actor system', () => {
    const child = createMachine({});
    const machine = createMachine({
      invoke: {
        src: child,
        registryKey: 'receiver'
      }
    });
    const system = createSystem({
      registry: {
        root: machine,
        receiver: child
      }
    });

    expect(system.get('root')).toBeUndefined();

    const actor = system.createActor(machine, { registryKey: 'root' });

    expect(system.get('root')).toBe(actor);
    expect(system.get('receiver')).toBe(actor.system.get('receiver'));
    expect(system.getAll()).toEqual(actor.system.getAll());
  });

  it('cancels a pending inspection observer while it is being registered', () => {
    const system = createSystem();
    const canceled = vi.fn();
    const active = vi.fn();
    const subscription = system.inspect({
      get next() {
        subscription.unsubscribe();
        return canceled;
      }
    });
    system.inspect(active);

    const first = system.createActor(createMachine({})).start();
    const firstCount = active.mock.calls.length;
    const second = system.createActor(createMachine({})).start();

    expect(canceled).not.toHaveBeenCalled();
    expect(firstCount).toBeGreaterThan(0);
    expect(active.mock.calls.length).toBeGreaterThan(firstCount);
    first.stop();
    second.stop();
  });

  it('transition functions can access the actor system', () => {
    const { resolve, promise } = Promise.withResolvers<void>();
    const receiver = createCallbackLogic<{ type: 'HELLO' }>(({ receive }) => {
      receive((event) => {
        if (event.type === 'HELLO') {
          resolve();
        }
      });
    });

    const system = createSystem({
      registry: {
        receiver
      }
    });
    const machine = system.setup().createMachine({
      context: ({ spawn }) => {
        spawn(receiver, { registryKey: 'receiver' });
        return {};
      },
      on: {
        PING: ({ system }, enq) => {
          enq.sendTo(system.get('receiver'), { type: 'HELLO' });
        }
      }
    });

    system.createActor(machine).start().send({ type: 'PING' });

    return promise;
  });

  it('should register a spawned actor', () => {
    const { resolve, promise } = Promise.withResolvers<void>();
    type MySystem = ActorSystem<{
      actors: {
        receiver: ActorRef<Snapshot<unknown>, { type: 'HELLO' }>;
      };
    }>;

    const machine = createMachine({
      // types: {} as {
      //   context: {
      //     ref: CallbackActorRef<EventObject, unknown>;
      //     machineRef?: ActorRefFrom<AnyStateMachine>;
      //   };
      // },
      schemas: {
        context: z.object({
          ref: z.any(),
          machineRef: z.any()
        })
      },
      id: 'parent',
      context: ({ spawn }) => ({
        ref: spawn(
          createCallbackLogic(({ receive }) => {
            receive((event) => {
              expect(event.type).toBe('HELLO');
              resolve();
            });
          }),
          { registryKey: 'receiver' }
        )
      }),
      on: {
        toggle: (_, enq) => ({
          context: {
            machineRef: enq.spawn(
              createMachine({
                id: 'childmachine',
                entry: ({ system }) => {
                  const receiver = (system as MySystem)?.get('receiver');

                  if (receiver) {
                    receiver.send({ type: 'HELLO' });
                  } else {
                    throw new Error('no');
                  }
                }
              })
            )
          }
        })
      }
    });

    const actor = createActor(machine).start();

    actor.send({ type: 'toggle' });

    return promise;
  });

  it('system can be immediately accessed outside the actor', () => {
    const machine = createMachine({
      invoke: {
        registryKey: 'someChild',
        src: createMachine({})
      }
    });

    // no .start() here is important for the test
    const actor = createActor(machine);

    expect(actor.system.get('someChild')).toBeDefined();
  });

  it('root actor can be given the registryKey', () => {
    const machine = createMachine({});
    const actor = createActor(machine, { registryKey: 'test0' });
    expect(actor.system.get('test0')).toBe(actor);
  });

  it('should remove invoked actor from receptionist if stopped', () => {
    const machine = createMachine({
      initial: 'active',
      states: {
        active: {
          invoke: {
            src: createMachine({}),
            registryKey: 'test1'
          },
          on: {
            toggle: { target: 'inactive' }
          }
        },
        inactive: {}
      }
    });

    const actor = createActor(machine).start();

    expect(actor.system.get('test1')).toBeDefined();

    actor.send({ type: 'toggle' });

    expect(actor.system.get('test1')).toBeUndefined();
  });

  it('should remove spawned actor from receptionist if stopped', () => {
    const childMachine = createMachine({});
    const machine = createMachine({
      // types: {} as {
      //   context: {
      //     ref: ActorRefFrom<typeof childMachine>;
      //   };
      // },
      schemas: {
        context: z.object({
          ref: z.any()
        })
      },
      context: ({ spawn }) => ({
        ref: spawn(childMachine, {
          registryKey: 'test2'
        })
      }),
      on: {
        // toggle: {
        //   actions: stopChild(({ context }) => context.ref)
        // }
        toggle: ({ context }, enq) => ({
          context: {
            ref: enq.stop(context.ref)
          }
        })
      }
    });

    const actor = createActor(machine).start();

    expect(actor.system.get('test2')).toBeDefined();

    actor.send({ type: 'toggle' });

    expect(actor.system.get('test2')).toBeUndefined();
  });

  it.each([undefined, 'worker'])(
    'reuses a stopped child registry key (id: %s)',
    (id) => {
      const stopped = vi.fn();
      const started = vi.fn(() => stopped);
      const worker = createCallbackLogic(started);
      const options = {
        registryKey: 'worker',
        ...(id !== undefined && { id })
      };
      const machine = createMachine({
        actors: { worker },
        context: ({ spawn, actors }) => ({
          ref: spawn(actors.worker, options)
        }),
        on: {
          restart: ({ context }, enq) => {
            enq.stop(context.ref);
            return { context: { ref: enq.spawn(worker, options) } };
          },
          duplicate: (_, enq) => {
            enq.spawn(worker, { registryKey: 'worker' });
          }
        }
      });
      const error = vi.fn();
      const actor = createActor(machine);
      actor.subscribe({ error });
      actor.start();
      try {
        const initial = actor.getSnapshot();
        const [planned] = transition(machine, initial, { type: 'restart' });
        expect(planned.context.ref).not.toBe(initial.context.ref);
        expect(actor.system.get('worker')).toBe(initial.context.ref);
        expect(started).toHaveBeenCalledTimes(1);
        expect(stopped).not.toHaveBeenCalled();

        for (let i = 0; i < 2; i++) {
          const original = actor.getSnapshot().context.ref;
          expect(actor.system.get('worker')).toBe(original);
          actor.send({ type: 'restart' });
          expect(error).not.toHaveBeenCalled();
          const replacement = actor.getSnapshot().context.ref;
          expect(actor.getSnapshot().status).toBe('active');
          expect(replacement).not.toBe(original);
          expect(actor.system.get('worker')).toBe(replacement);
          expect(Object.values(actor.getSnapshot().children)).toEqual([
            replacement
          ]);
          expect(original.getSnapshot().status).toBe('stopped');
          expect(started).toHaveBeenCalledTimes(i + 2);
          expect(stopped).toHaveBeenCalledTimes(i + 1);
        }

        actor.send({ type: 'duplicate' });
        expect(error).toHaveBeenCalledWith(
          expect.objectContaining({
            message: expect.stringContaining(
              "registry key 'worker' already exists"
            )
          })
        );
        expect(actor.getSnapshot().status).toBe('error');
      } finally {
        actor.stop();
      }
    }
  );

  it('keeps registry keys reserved when a conflicting transition only plans a stop', () => {
    const worker = createCallbackLogic(() => {});
    const machine = createMachine({
      context: ({ spawn }) => ({
        ref: spawn(worker, { registryKey: 'worker' })
      }),
      initial: 'both',
      states: {
        both: {
          type: 'parallel',
          states: {
            first: {
              on: {
                GO: (_, enq) => {
                  enq.spawn(worker, { registryKey: 'worker' });
                  return { target: '#out' };
                }
              }
            },
            second: {
              on: {
                GO: ({ context }, enq) => {
                  enq.stop(context.ref);
                  enq.spawn(worker, { registryKey: 'worker' });
                  return { target: '#out' };
                }
              }
            }
          }
        },
        out: { id: 'out' }
      }
    });
    const error = vi.fn();
    const actor = createActor(machine);
    actor.subscribe({ error });
    actor.start();
    try {
      actor.send({ type: 'GO' });
      expect(error).toHaveBeenCalledWith(
        expect.objectContaining({
          message: expect.stringContaining(
            "registry key 'worker' already exists"
          )
        })
      );
    } finally {
      actor.stop();
    }
  });

  it.each([undefined, 'reserved'])(
    'can stop a reserved invoke before allocating another child (key: %s)',
    (key) => {
      const started = vi.fn();
      const reserved = createCallbackLogic(started);
      const replacement = createCallbackLogic(started);
      const machine = createMachine({
        invoke: { id: 'reserved', src: reserved, registryKey: 'reserved' },
        entry: ({ children }, enq) => {
          enq.stop(children.reserved);
          enq.spawn(replacement, {
            id: 'other',
            ...(key && { registryKey: key })
          });
        }
      });
      const error = vi.fn();
      const actor = createActor(machine);
      actor.subscribe({ error });
      actor.start();
      try {
        expect(error).not.toHaveBeenCalled();
        expect(actor.getSnapshot().status).toBe('active');
        expect(actor.getSnapshot().children.other).toBeDefined();
        expect(actor.system.get('reserved')).toBe(
          key ? actor.getSnapshot().children.other : undefined
        );
        expect(started).toHaveBeenCalledTimes(1);
      } finally {
        actor.stop();
      }
    }
  );

  it('keeps a replaced descendant address live until its parent stops', () => {
    const leaf = createCallbackLogic(() => {});
    const worker = createMachine({
      invoke: { id: 'leaf', src: leaf, registryKey: 'leaf' }
    });
    const observed = vi.fn();
    const machine = createMachine({
      context: ({ spawn }) => ({ ref: spawn(worker, { id: 'old' }) }),
      on: {
        restart: ({ context, system }, enq) => {
          const original = system.get('leaf')!;
          enq(() => observed(system._getByAddress?.(original.address)?.id));
          enq.stop(context.ref);
          enq.spawn(worker, { id: 'new' });
        }
      }
    });
    const actor = createActor(machine).start();
    try {
      const original = actor.system.get('leaf')!;
      expect(actor.system._getByAddress?.(original.address)).toBe(original);
      actor.send({ type: 'restart' });
      const replacement = actor.system.get('leaf')!;
      expect(observed).toHaveBeenCalledExactlyOnceWith(original.id);
      expect(actor.system._getByAddress?.(original.address)).toBeUndefined();
      expect(replacement).not.toBe(original);
      expect(actor.system._getByAddress?.(replacement.address)).toBe(
        replacement
      );
    } finally {
      actor.stop();
    }
  });

  it('keeps an unclaimed descendant key available until its parent stops', () => {
    const leaf = createMachine({});
    const worker = createMachine({
      invoke: { src: leaf, registryKey: 'leaf' }
    });
    const observed = vi.fn();
    const machine = createMachine({
      context: ({ spawn }) => ({ ref: spawn(worker) }),
      on: {
        replace: ({ context, system }, enq) => {
          enq(() => observed(system.get('leaf')));
          enq.stop(context.ref);
          enq.spawn(leaf, { id: 'other' });
        }
      }
    });
    const actor = createActor(machine).start();
    try {
      const original = actor.system.get('leaf');
      expect(original).toBeDefined();
      actor.send({ type: 'replace' });
      expect(observed).toHaveBeenCalledExactlyOnceWith(original);
      expect(actor.system.get('leaf')).toBeUndefined();
      expect(actor.getSnapshot().status).toBe('active');
    } finally {
      actor.stop();
    }
  });

  it('should throw an error if an actor with the registry key already exists', () => {
    const machine = createMachine({
      initial: 'inactive',
      states: {
        inactive: {
          on: {
            toggle: { target: 'active' }
          }
        },
        active: {
          invoke: [
            {
              src: createMachine({}),
              registryKey: 'test1'
            },
            {
              src: createMachine({}),
              registryKey: 'test1'
            }
          ]
        }
      }
    });

    const errorSpy = vi.fn();

    const actorRef = createActor(machine, { registryKey: 'test1' });
    actorRef.subscribe({
      error: errorSpy
    });
    actorRef.start();
    actorRef.send({ type: 'toggle' });

    expect(errorSpy.mock.calls).toMatchInlineSnapshot(`
      [
        [
          [Error: Actor with registry key 'test1' already exists.],
        ],
      ]
    `);
  });

  it.skip('should cleanup stopped actors', () => {
    const machine = createMachine({
      // types: {
      //   context: {} as {
      //     ref: AnyActorRef;
      //   }
      // },
      schemas: {
        context: z.object({
          ref: z.any()
        })
      },
      context: ({ spawn }) => ({
        ref: spawn(createAsyncLogic({ run: () => Promise.resolve() }), {
          registryKey: 'test11'
        })
      }),
      on: {
        // stop: {
        //   actions: stopChild(({ context }) => context.ref)
        // },
        stop: ({ context }, enq) => {
          enq.stop(context.ref);
        },
        // start: {
        //   actions: spawnChild(
        //     createAsyncLogic(() => Promise.resolve()),
        //     {
        //       registryKey: 'test11'
        //     }
        //   )
        // }
        start: (_, enq) => {
          // This currently double-creates the actor:
          // 1. when getting transition result
          // 2. when actually executing it
          // Since it's set in the system twice, it triggers the error currently
          enq.spawn(createAsyncLogic({ run: () => Promise.resolve() }), {
            registryKey: 'test11'
          });
        }
      }
    });

    const actor = createActor(machine).start();

    actor.send({ type: 'stop' });

    expect(() => {
      actor.send({ type: 'start' });
    }).not.toThrow();
  });

  it('should be accessible in inline custom actions', () => {
    const machine = createMachine({
      invoke: {
        src: createMachine({}),
        registryKey: 'test3'
      },
      entry: ({ system }) => {
        expect(system?.get('test3')).toBeDefined();
      }
    });

    createActor(machine).start();
  });

  it('should be accessible in referenced custom actions', () => {
    const machine = createMachine({
      actions: {
        myAction: (system) => {
          expect(system.get('test4')).toBeDefined();
        }
      },
      invoke: {
        src: createMachine({}),
        registryKey: 'test4'
      },
      entry: ({ system, actions }, enq) => {
        enq(actions.myAction, system);
      }
    });

    createActor(machine).start();
  });

  it('should be accessible in sendTo actions', () => {
    const machine = createMachine({
      invoke: {
        src: createMachine({}),
        registryKey: 'test5'
      },
      initial: 'a',
      states: {
        a: {
          // entry: sendTo(
          //   ({ system }) => {
          //     expect(system.get('test5')).toBeDefined();
          //     return system.get('test5');
          //   },
          //   { type: 'FOO' }
          // )
          entry: ({ system }, enq) => {
            expect(system?.get('test5')).toBeDefined();
            enq.sendTo(system?.get('test5'), { type: 'FOO' });
          }
        }
      }
    });

    createActor(machine).start();
  });

  it('should be accessible in promise logic', () => {
    expect.assertions(2);
    const machine = createMachine({
      invoke: [
        {
          src: createMachine({}),
          registryKey: 'test6'
        },
        {
          src: createAsyncLogic({
            run: ({ system }) => {
              expect(system.get('test6')).toBeDefined();
              return Promise.resolve();
            }
          })
        }
      ]
    });

    const actor = createActor(machine).start();

    expect(actor.system.get('test6')).toBeDefined();
  });

  it('should be accessible in custom logic', () => {
    expect.assertions(2);
    const machine = createMachine({
      invoke: [
        {
          src: createMachine({}),
          registryKey: 'test7'
        },

        {
          src: createStepLogic({
            context: 0,
            run: ({ event, system }) => {
              if (event.type === 'xstate.init') {
                return;
              }
              expect(system.get('test7')).toBeDefined();
              return { context: 0 };
            }
          }),
          registryKey: 'reducer'
        }
      ]
    });

    const actor = createActor(machine).start();

    expect(actor.system.get('test7')).toBeDefined();

    // The assertion won't be checked until the transition function gets an event
    actor.system.get('reducer')!.send({ type: 'a' });
  });

  it('should be accessible in observable logic', () => {
    expect.assertions(2);
    const machine = createMachine({
      invoke: [
        {
          src: createMachine({}),
          registryKey: 'test8'
        },

        {
          src: createObservableLogic(({ system }) => {
            expect(system.get('test8')).toBeDefined();
            return of(0);
          })
        }
      ]
    });

    const actor = createActor(machine).start();

    expect(actor.system.get('test8')).toBeDefined();
  });

  it('should be accessible in event observable logic', () => {
    expect.assertions(2);
    const machine = createMachine({
      invoke: [
        {
          src: createMachine({}),
          registryKey: 'test9'
        },

        {
          src: createEventObservableLogic(({ system }) => {
            expect(system.get('test9')).toBeDefined();
            return of({ type: 'a' });
          })
        }
      ]
    });

    const actor = createActor(machine).start();

    expect(actor.system.get('test9')).toBeDefined();
  });

  it('should be accessible in callback logic', () => {
    expect.assertions(2);
    const machine = createMachine({
      invoke: [
        {
          src: createMachine({}),
          registryKey: 'test10'
        },
        {
          src: createCallbackLogic(({ system }) => {
            expect(system.get('test10')).toBeDefined();
          })
        }
      ]
    });

    const actor = createActor(machine).start();

    expect(actor.system.get('test10')).toBeDefined();
  });

  it('should gracefully handle re-registration of a `registryKey` during a reentering transition', () => {
    const spy = vi.fn();

    let counter = 0;

    const machine = createMachine({
      initial: 'listening',
      states: {
        listening: {
          invoke: {
            registryKey: 'listener',
            src: createCallbackLogic(({ receive }) => {
              const localId = counter++;

              receive((event) => {
                spy(localId, event);
              });

              return () => {};
            })
          }
        }
      },
      on: {
        RESTART: {
          target: '.listening'
        }
      }
    });

    const actorRef = createActor(machine).start();

    actorRef.send({ type: 'RESTART' });
    actorRef.system.get('listener')!.send({ type: 'a' });

    expect(spy.mock.calls).toEqual([
      [
        1,
        {
          type: 'a'
        }
      ]
    ]);
  });

  it('should be able to send an event to an ancestor with a registered `registryKey` from an initial entry action', () => {
    const spy = vi.fn();

    const child = createMachine({
      // entry: sendTo(({ system }) => system.get('myRoot'), {
      //   type: 'EV'
      // })
      entry: ({ system }, enq) => {
        enq.sendTo(system?.get('myRoot'), { type: 'EV' });
      }
    });

    const machine = createMachine({
      invoke: {
        src: child
      },
      on: {
        // EV: {
        //   actions: spy
        // }
        EV: (_, enq) => {
          enq(spy);
        }
      }
    });
    createActor(machine, { registryKey: 'myRoot' }).start();

    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('registry key should be accessible on the actor', () => {
    const machine = createMachine({});
    const actor = createActor(machine, { registryKey: 'test' });
    expect(actor.registryKey).toBe('test');
  });

  it('should give a list of runnings actors', () => {
    const machine = createMachine({
      id: 'root',
      initial: 'happy path',
      states: {
        'happy path': {
          // entry: [spawnChild(createMachine({}), { registryKey: 'child1' })],
          entry: (_, enq) => {
            enq.spawn(createMachine({}), { registryKey: 'child1' });
          },
          invoke: {
            src: createMachine({}),
            registryKey: 'child2'
          },
          on: {
            stopChild1: { target: 'sad path' }
          }
        },
        'sad path': {
          // entry: stopChild(({ system }) => system.get('child1'))
          entry: ({ system }, enq) => {
            enq.stop(system?.get('child1'));
          }
        }
      }
    });

    const actor = createActor(machine).start();

    expect(actor.system.getAll()).toEqual({
      child1: actor.system.get('child1'),
      child2: actor.system.get('child2')
    });

    actor.send({ type: 'stopChild1' });

    expect(actor.system.getAll()).toEqual({});
  });

  it.each([undefined, 'worker'])(
    'releases registered descendants when replacing a stopped child (key: %s)',
    (registryKey) => {
      const leaf = createMachine({});
      const branch = createMachine({
        invoke: { src: leaf, id: 'leaf', registryKey: 'leaf' }
      });
      const worker = createMachine({
        invoke: { src: branch, id: 'branch' }
      });
      const options = { id: 'worker', ...(registryKey && { registryKey }) };
      const checked = vi.fn(() => true);
      const observed = vi.fn();
      const parent = createMachine({
        actors: { worker },
        context: ({ spawn, actors }) => ({
          ref: spawn(actors.worker, options)
        }),
        invoke: { src: leaf, registryKey: 'other' },
        on: {
          restart: ({ context }, enq) => {
            enq.stop(context.ref);
            return {
              context: { ref: enq.spawn(worker, options) },
              ensures: { registry: checked }
            };
          }
        }
      });
      const error = vi.fn();
      const root = createActor(parent);
      root.subscribe({ error });
      root.start();
      checked.mockImplementation(() => {
        observed(root.system.get('leaf'), root.system.get('other'));
        return true;
      });
      try {
        const initial = root.getSnapshot();
        const original = root.system.get('leaf');
        const other = root.system.get('other');
        expect(original).toBeDefined();
        expect(other).toBeDefined();
        const [planned] = transition(parent, initial, { type: 'restart' });
        expect(planned.context.ref).not.toBe(initial.context.ref);
        expect(root.system.get('leaf')).toBe(original);
        expect(root.system.get('other')).toBe(other);

        root.send({ type: 'restart' });
        expect(error).not.toHaveBeenCalled();
        const replacement = root.getSnapshot().context.ref;
        expect(root.getSnapshot().status).toBe('active');
        expect(replacement).not.toBe(initial.context.ref);
        const newLeaf = replacement.getSnapshot().children.branch?.getSnapshot()
          .children.leaf;
        expect(newLeaf).toBeDefined();
        expect(root.system.get('leaf')).toBe(newLeaf);
        expect(newLeaf).not.toBe(original);
        expect(original?.getSnapshot().status).toBe('stopped');
        expect(root.system.get('other')).toBe(other);
        if (registryKey) expect(root.system.get(registryKey)).toBe(replacement);
        expect(observed).toHaveBeenLastCalledWith(original, other);

        checked.mockImplementation(() => {
          observed(root.system.get('leaf'), root.system.get('other'));
          return false;
        });
        root.send({ type: 'restart' });
        expect(error).toHaveBeenCalledWith(
          expect.objectContaining({ kind: 'ensures', assertion: 'registry' })
        );
        expect(observed).toHaveBeenLastCalledWith(newLeaf, other);
        expect(root.system.get('leaf')).toBeUndefined();
        expect(root.system.get('other')).toBeUndefined();
      } finally {
        root.stop();
      }
    }
  );
});
