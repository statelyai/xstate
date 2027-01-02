// @vitest-environment happy-dom

import { setTimeout as sleep } from 'node:timers/promises';
import {
  ActorLogic,
  AnyActorRef,
  AnyEventObject,
  assign,
  createActor,
  createMachine,
  emit,
  fromCallback,
  fromPromise,
  fromTransition,
  setup,
  spawnChild
} from '../src';

// mocked reportUnhandledError due to unknown issue with vitest and global error
// handlers not catching thrown errors
// see: https://github.com/vitest-dev/vitest/issues/6292
vi.mock('../src/reportUnhandledError.ts', () => {
  return {
    reportUnhandledError: (err: unknown) => {
      setTimeout(() => {
        dispatchEvent(new ErrorEvent('error', { error: err }));
      });
    }
  };
});

const cleanups: (() => void)[] = [];
function installGlobalOnErrorHandler(handler: (ev: ErrorEvent) => void) {
  window.addEventListener('error', handler);
  cleanups.push(() => window.removeEventListener('error', handler));
}

afterEach(() => {
  cleanups.forEach((cleanup) => cleanup());
  cleanups.length = 0;
});

describe('error handling', () => {
  // https://github.com/statelyai/xstate/issues/4004
  it('does not cause an infinite loop when an error is thrown in subscribe', () => {
    const { resolve, promise } = Promise.withResolvers<void>();
    const machine = createMachine({
      id: 'machine',
      initial: 'initial',
      context: {
        count: 0
      },
      states: {
        initial: {
          on: { activate: 'active' }
        },
        active: {}
      }
    });

    const spy = vi.fn().mockImplementation(() => {
      throw new Error('no_infinite_loop_when_error_is_thrown_in_subscribe');
    });

    const actor = createActor(machine).start();

    actor.subscribe(spy);
    actor.send({ type: 'activate' });

    expect(spy).toHaveBeenCalledTimes(1);

    installGlobalOnErrorHandler((ev) => {
      ev.preventDefault();
      expect(ev.error.message).toEqual(
        'no_infinite_loop_when_error_is_thrown_in_subscribe'
      );
      resolve();
    });

    return promise;
  });

  it(`doesn't crash the actor when an error is thrown in subscribe`, () => {
    const { resolve, promise } = Promise.withResolvers<void>();
    const spy = vi.fn();

    const machine = createMachine({
      id: 'machine',
      initial: 'initial',
      context: {
        count: 0
      },
      states: {
        initial: {
          on: { activate: 'active' }
        },
        active: {
          on: {
            do: {
              actions: spy
            }
          }
        }
      }
    });

    const subscriber = vi.fn().mockImplementationOnce(() => {
      throw new Error('doesnt_crash_actor_when_error_is_thrown_in_subscribe');
    });

    const actor = createActor(machine).start();

    actor.subscribe(subscriber);
    actor.send({ type: 'activate' });

    expect(subscriber).toHaveBeenCalledTimes(1);
    expect(actor.getSnapshot().status).toEqual('active');

    installGlobalOnErrorHandler((ev) => {
      ev.preventDefault();
      expect(ev.error.message).toEqual(
        'doesnt_crash_actor_when_error_is_thrown_in_subscribe'
      );

      actor.send({ type: 'do' });
      expect(spy).toHaveBeenCalledTimes(1);

      resolve();
    });

    return promise;
  });

  it(`doesn't notify error listener when an error is thrown in subscribe`, () => {
    const { resolve, promise } = Promise.withResolvers<void>();
    const machine = createMachine({
      id: 'machine',
      initial: 'initial',
      context: {
        count: 0
      },
      states: {
        initial: {
          on: { activate: 'active' }
        },
        active: {}
      }
    });

    const nextSpy = vi.fn().mockImplementation(() => {
      throw new Error(
        'doesnt_notify_error_listener_when_error_is_thrown_in_subscribe'
      );
    });
    const errorSpy = vi.fn();

    const actor = createActor(machine).start();

    actor.subscribe({
      next: nextSpy,
      error: errorSpy
    });
    actor.send({ type: 'activate' });

    expect(nextSpy).toHaveBeenCalledTimes(1);
    expect(errorSpy).toHaveBeenCalledTimes(0);

    installGlobalOnErrorHandler((ev) => {
      ev.preventDefault();
      expect(ev.error.message).toEqual(
        'doesnt_notify_error_listener_when_error_is_thrown_in_subscribe'
      );
      resolve();
    });

    return promise;
  });

  it('unhandled sync errors thrown when starting a child actor should be reported globally', () => {
    const { resolve, promise } = Promise.withResolvers<void>();
    const machine = createMachine({
      initial: 'pending',
      states: {
        pending: {
          invoke: {
            src: fromCallback(() => {
              throw new Error('unhandled_sync_error_in_actor_start');
            }),
            onDone: 'success'
          }
        },
        success: {
          type: 'final'
        }
      }
    });

    createActor(machine).start();

    installGlobalOnErrorHandler((ev) => {
      ev.preventDefault();
      expect(ev.error.message).toEqual('unhandled_sync_error_in_actor_start');
      resolve();
    });

    return promise;
  });

  it('unhandled rejection of a promise actor should be reported globally in absence of error listener', () => {
    const { resolve, promise } = Promise.withResolvers<void>();
    const machine = createMachine({
      initial: 'pending',
      states: {
        pending: {
          invoke: {
            src: fromPromise(() =>
              Promise.reject(
                new Error(
                  'unhandled_rejection_in_promise_actor_without_error_listener'
                )
              )
            ),
            onDone: 'success'
          }
        },
        success: {
          type: 'final'
        }
      }
    });

    createActor(machine).start();

    installGlobalOnErrorHandler((ev) => {
      ev.preventDefault();
      expect(ev.error.message).toEqual(
        'unhandled_rejection_in_promise_actor_without_error_listener'
      );
      resolve();
    });

    return promise;
  });

  it.each([
    ['a transition action', { EV: { actions: 'fail' } }],
    ['a guard', { EV: { guard: 'fail' } }]
  ] as const)('should stop child actors when %s throws', (_description, on) => {
    const calls: string[] = [];
    const fail = () => {
      throw new Error('oops');
    };
    const grandchild = fromCallback(() => () => {
      calls.push('grandchild stopped');
    });
    const machine = setup({
      actors: {
        callback: fromCallback(() => () => {
          calls.push('child stopped');
        }),
        nested: createMachine({ invoke: { src: grandchild } })
      },
      actions: { fail },
      guards: { fail }
    }).createMachine({
      invoke: [
        { id: 'callback', src: 'callback' },
        { id: 'nested', src: 'nested' }
      ],
      on
    });

    const actorRef = createActor(machine);
    actorRef.subscribe({
      error: (err) => {
        calls.push(`observed ${(err as Error).message.includes('oops')}`);
      }
    });
    actorRef.start();
    const children = Object.values(actorRef.getSnapshot().children);
    actorRef.send({ type: 'EV' });

    expect(calls).toEqual([
      'child stopped',
      'grandchild stopped',
      'observed true'
    ]);
    expect(actorRef.getSnapshot().status).toBe('error');
    expect(actorRef.getSnapshot().children).toEqual({});
    expect(children.map((child) => child!.getSnapshot().status)).toEqual([
      'stopped',
      'stopped'
    ]);
  });

  it('should stop child actors when an initial entry action throws', () => {
    const cleanup = vi.fn();
    const error = vi.fn();
    const machine = createMachine({
      invoke: { src: fromCallback(() => cleanup) },
      entry: () => {
        throw new Error('oops');
      }
    });

    const actorRef = createActor(machine);
    actorRef.subscribe({ error });
    actorRef.start();

    expect(error).toHaveBeenCalledTimes(1);
    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(actorRef.getSnapshot().children).toEqual({});
  });

  it('should stop the remaining children and keep the original error when a child cleanup throws', () => {
    const cleanup = vi.fn();
    const error = vi.fn();
    const failure = new Error('oops');
    const machine = createMachine({
      invoke: [
        {
          src: fromCallback(() => () => {
            throw new Error('cleanup failed');
          })
        },
        { src: fromCallback(() => cleanup) }
      ],
      on: {
        EV: {
          actions: () => {
            throw failure;
          }
        }
      }
    });

    const actorRef = createActor(machine);
    actorRef.subscribe({ error });
    actorRef.start();
    actorRef.send({ type: 'EV' });

    expect(error).toHaveBeenCalledTimes(1);
    expect(error).toHaveBeenCalledWith(failure);
    expect(cleanup).toHaveBeenCalledTimes(1);
  });

  it("should release a child's systemId before the parent handles the error", () => {
    const errors: unknown[] = [];
    const session = setup({
      actors: {
        socket: fromCallback(({ receive, sendBack }) => {
          receive(() => sendBack({ type: 'MESSAGE' }));
        })
      }
    }).createMachine({
      invoke: { src: 'socket', systemId: 'socket' },
      on: {
        MESSAGE: {
          actions: () => {
            throw new Error('oops');
          }
        }
      }
    });
    const machine = createMachine({
      initial: 'connected',
      states: {
        connected: {
          invoke: {
            id: 'session',
            src: session,
            onError: {
              target: 'reconnected',
              actions: ({ event }) => errors.push(event.error)
            }
          }
        },
        reconnected: { invoke: { id: 'session', src: session } }
      }
    });

    const actorRef = createActor(machine).start();
    const socket = actorRef.system.get('socket');
    // the socket is still processing this event when the session errors
    socket.send({ type: 'PING' });

    expect(errors).toEqual([new Error('oops')]);
    expect(socket.getSnapshot().status).toBe('stopped');
    expect(actorRef.system.get('socket')).not.toBe(socket);
    expect(actorRef.getSnapshot().children.session!.getSnapshot().status).toBe(
      'active'
    );
  });

  it('should release the systemId of an actor spawned in the initial context when a guard throws during startup', () => {
    let shouldThrow = true;
    const session = createMachine({
      context: ({ spawn }) => ({
        ref: spawn(
          fromCallback(() => {}),
          { systemId: 'logger' }
        )
      }),
      always: {
        guard: () => {
          if (shouldThrow) {
            throw new Error('oops');
          }
          return false;
        },
        target: '.never'
      },
      initial: 'idle',
      states: { idle: {}, never: {} }
    });
    const machine = createMachine({
      initial: 'on',
      states: {
        on: { invoke: { src: session, onError: 'failed' } },
        failed: { on: { RETRY: 'on' } }
      }
    });

    const actorRef = createActor(machine).start();
    expect(actorRef.getSnapshot().value).toBe('failed');
    expect(actorRef.system.get('logger')).toBeUndefined();

    shouldThrow = false;
    actorRef.send({ type: 'RETRY' });

    expect(actorRef.getSnapshot().value).toBe('on');
    expect(actorRef.system.get('logger')).toBeDefined();
  });

  it('should keep the parent reachable while its children are cleaned up after an error', () => {
    const parents: unknown[] = [];
    const machine = createMachine({
      invoke: {
        src: fromCallback(({ system }) => () => {
          parents.push(system.get('root'));
        })
      },
      on: {
        EV: {
          actions: () => {
            throw new Error('oops');
          }
        }
      }
    });

    const actorRef = createActor(machine, { systemId: 'root' });
    actorRef.subscribe({ error: () => {} });
    actorRef.start();
    actorRef.send({ type: 'EV' });

    expect(parents).toEqual([actorRef]);
    expect(actorRef.system.get('root')).toBeUndefined();
  });

  it('should report the original error when a nested actor source is not implemented', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const error = vi.fn();
    const failure = new Error('oops');
    const machine = createMachine({
      invoke: {
        id: 'child',
        src: createMachine({
          on: { SPAWN: { actions: spawnChild('missing') } }
        })
      },
      on: {
        EV: {
          actions: () => {
            throw failure;
          }
        }
      }
    });

    const actorRef = createActor(machine);
    actorRef.subscribe({ error });
    actorRef.start();
    actorRef.getSnapshot().children.child!.send({ type: 'SPAWN' });
    actorRef.send({ type: 'EV' });

    expect(error).toHaveBeenCalledTimes(1);
    expect(error).toHaveBeenCalledWith(failure);
    warn.mockRestore();
  });

  it('should stop a child that has spawned an actor with an unimplemented source', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const error = vi.fn();
    const child = createMachine({
      on: { SPAWN: { actions: spawnChild('missing') } }
    });
    const machine = createMachine({
      initial: 'a',
      states: {
        a: { invoke: { id: 'child', src: child }, on: { NEXT: 'b' } },
        b: {}
      }
    });

    const actorRef = createActor(machine);
    actorRef.subscribe({ error });
    actorRef.start();
    actorRef.getSnapshot().children.child!.send({ type: 'SPAWN' });
    actorRef.send({ type: 'NEXT' });

    expect(error).not.toHaveBeenCalled();
    expect(actorRef.getSnapshot().value).toBe('b');
    warn.mockRestore();
  });

  it('should report the original error and stop the other children when stopping a child throws', async () => {
    const cleanup = vi.fn();
    const error = vi.fn();
    const failure = new Error('oops');
    const inspectFailure = new Error('inspect');
    const { resolve, promise } = Promise.withResolvers<unknown>();
    installGlobalOnErrorHandler((ev) => resolve(ev.error));
    const machine = createMachine({
      invoke: [
        { id: 'first', src: fromCallback(() => {}) },
        { src: fromCallback(() => cleanup) }
      ],
      on: {
        EV: {
          actions: () => {
            throw failure;
          }
        }
      }
    });

    let first: AnyActorRef | undefined;
    const actorRef = createActor(machine, {
      inspect: (ev) => {
        if (
          ev.type === '@xstate.snapshot' &&
          ev.actorRef === first &&
          ev.snapshot.status === 'stopped'
        ) {
          throw inspectFailure;
        }
      }
    });
    actorRef.subscribe({ error });
    actorRef.start();
    first = actorRef.getSnapshot().children.first;
    actorRef.send({ type: 'EV' });

    expect(error).toHaveBeenCalledTimes(1);
    expect(error).toHaveBeenCalledWith(failure);
    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(await promise).toBe(inspectFailure);
  });

  it.each([[null], [['a']], [{ a: { b: 1 } }]])(
    "should not read unrelated `children` (%j) in a custom logic's snapshot as actors",
    (children) => {
      const cleanup = vi.fn();
      const error = vi.fn();
      const failure = new Error('oops');
      const snapshot = {
        status: 'active' as const,
        output: undefined,
        error: undefined,
        children
      };
      const custom: ActorLogic<typeof snapshot, AnyEventObject> = {
        transition: (state) => state,
        getInitialSnapshot: () => snapshot,
        getPersistedSnapshot: (state) => state
      };
      const machine = createMachine({
        invoke: [{ src: custom }, { src: fromCallback(() => cleanup) }],
        on: {
          EV: {
            actions: () => {
              throw failure;
            }
          }
        }
      });

      const actorRef = createActor(machine);
      actorRef.subscribe({ error });
      actorRef.start();
      actorRef.send({ type: 'EV' });

      expect(error).toHaveBeenCalledTimes(1);
      expect(error).toHaveBeenCalledWith(failure);
      expect(cleanup).toHaveBeenCalledTimes(1);
    }
  );

  it('should stop other invoked actors when an invoked actor errors without a handler', async () => {
    const cleanup = vi.fn();
    const error = new Error('oops');
    const { resolve, promise } = Promise.withResolvers<unknown>();
    const errorSpy = vi.fn(resolve);

    const machine = createMachine({
      invoke: [
        {
          src: fromCallback(() => cleanup)
        },
        {
          src: fromPromise(() => Promise.reject(error))
        }
      ]
    });

    const actorRef = createActor(machine);
    actorRef.subscribe({ error: errorSpy });
    actorRef.start();

    expect(await promise).toBe(error);

    expect(actorRef.getSnapshot().status).toBe('error');
    expect(actorRef.getSnapshot().error).toBe(error);
    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(errorSpy).toHaveBeenCalledWith(error);
    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(Object.keys(actorRef.getSnapshot().children)).toHaveLength(0);
  });

  it('should stop invoked actors of a state when an invoked actor errors without a handler', async () => {
    const cleanup = vi.fn();
    const error = new Error('oops');
    const { resolve, promise } = Promise.withResolvers<unknown>();
    const errorSpy = vi.fn(resolve);

    const machine = createMachine({
      initial: 'working',
      states: {
        working: {
          invoke: [
            {
              src: fromCallback(() => cleanup)
            },
            {
              src: fromPromise(() => Promise.reject(error))
            }
          ]
        }
      }
    });

    const actorRef = createActor(machine);
    actorRef.subscribe({ error: errorSpy });
    actorRef.start();

    expect(await promise).toBe(error);

    expect(actorRef.getSnapshot().status).toBe('error');
    expect(actorRef.getSnapshot().error).toBe(error);
    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(errorSpy).toHaveBeenCalledWith(error);
    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(Object.keys(actorRef.getSnapshot().children)).toHaveLength(0);
  });

  it('should stop spawned actors when an invoked actor errors without a handler', async () => {
    const cleanup = vi.fn();
    const error = new Error('oops');
    const { resolve, promise } = Promise.withResolvers<unknown>();
    const errorSpy = vi.fn(resolve);

    const machine = createMachine({
      context: ({ spawn }) => ({
        child: spawn(
          fromCallback(() => cleanup),
          { id: 'spawned' }
        )
      }),
      invoke: {
        src: fromPromise(() => Promise.reject(error))
      }
    });

    const actorRef = createActor(machine);
    actorRef.subscribe({ error: errorSpy });
    actorRef.start();
    const child = actorRef.getSnapshot().context.child;
    expect(child.getSnapshot().status).toBe('active');

    expect(await promise).toBe(error);

    expect(actorRef.getSnapshot().status).toBe('error');
    expect(actorRef.getSnapshot().error).toBe(error);
    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(errorSpy).toHaveBeenCalledWith(error);
    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(child.getSnapshot().status).toBe('stopped');
    expect(Object.keys(actorRef.getSnapshot().children)).toHaveLength(0);
  });

  it('unhandled rejection of a promise actor should be reported to the existing error listener of its parent', async () => {
    const errorSpy = vi.fn();

    const machine = createMachine({
      initial: 'pending',
      states: {
        pending: {
          invoke: {
            src: fromPromise(() =>
              Promise.reject(
                new Error(
                  'unhandled_rejection_in_promise_actor_with_parent_listener'
                )
              )
            ),
            onDone: 'success'
          }
        },
        success: {
          type: 'final'
        }
      }
    });

    const actorRef = createActor(machine);
    actorRef.subscribe({
      error: errorSpy
    });
    actorRef.start();

    await sleep(0);

    expect(errorSpy.mock.calls).toMatchInlineSnapshot(`
      [
        [
          [Error: unhandled_rejection_in_promise_actor_with_parent_listener],
        ],
      ]
    `);
  });

  it('unhandled rejection of a promise actor should be reported to the existing error listener of its grandparent', async () => {
    const errorSpy = vi.fn();

    const child = createMachine({
      initial: 'pending',
      states: {
        pending: {
          invoke: {
            src: fromPromise(() =>
              Promise.reject(
                new Error(
                  'unhandled_rejection_in_promise_actor_with_grandparent_listener'
                )
              )
            ),
            onDone: 'success'
          }
        },
        success: {
          type: 'final'
        }
      }
    });

    const machine = createMachine({
      initial: 'pending',
      states: {
        pending: {
          invoke: {
            src: child,
            onDone: 'success'
          }
        },
        success: {
          type: 'final'
        }
      }
    });

    const actorRef = createActor(machine);
    actorRef.subscribe({
      error: errorSpy
    });
    actorRef.start();

    await sleep(0);

    expect(errorSpy.mock.calls).toMatchInlineSnapshot(`
      [
        [
          [Error: unhandled_rejection_in_promise_actor_with_grandparent_listener],
        ],
      ]
    `);
  });

  it('handled sync errors thrown when starting a child actor should not be reported globally', () => {
    const { resolve, reject, promise } = Promise.withResolvers<void>();
    const machine = createMachine({
      initial: 'pending',
      states: {
        pending: {
          invoke: {
            src: fromCallback(() => {
              throw new Error('handled_sync_error_in_actor_start');
            }),
            onError: 'failed'
          }
        },
        failed: {
          type: 'final'
        }
      }
    });

    createActor(machine).start();

    installGlobalOnErrorHandler(() => {
      reject(new Error('Fail'));
    });

    setTimeout(() => {
      resolve();
    }, 10);

    return promise;
  });

  it('handled sync errors thrown when starting a child actor should be reported globally when not all of its own observers come with an error listener', () => {
    const { resolve, promise } = Promise.withResolvers<void>();
    const machine = createMachine({
      initial: 'pending',
      states: {
        pending: {
          invoke: {
            src: fromCallback(() => {
              throw new Error('handled_sync_error_in_actor_start');
            }),
            onError: 'failed'
          }
        },
        failed: {
          type: 'final'
        }
      }
    });

    const actorRef = createActor(machine);
    const childActorRef = Object.values(actorRef.getSnapshot().children)[0];
    childActorRef.subscribe({
      error: function preventUnhandledErrorListener() {}
    });
    childActorRef.subscribe(() => {});
    actorRef.start();

    installGlobalOnErrorHandler((ev) => {
      ev.preventDefault();
      expect(ev.error.message).toEqual('handled_sync_error_in_actor_start');
      resolve();
    });

    return promise;
  });

  it('handled sync errors thrown when starting a child actor should not be reported globally when all of its own observers come with an error listener', () => {
    const { resolve, reject, promise } = Promise.withResolvers<void>();
    const machine = createMachine({
      initial: 'pending',
      states: {
        pending: {
          invoke: {
            src: fromCallback(() => {
              throw new Error('handled_sync_error_in_actor_start');
            }),
            onError: 'failed'
          }
        },
        failed: {
          type: 'final'
        }
      }
    });

    const actorRef = createActor(machine);
    const childActorRef = Object.values(actorRef.getSnapshot().children)[0];
    childActorRef.subscribe({
      error: function preventUnhandledErrorListener() {}
    });
    childActorRef.subscribe({
      error: function preventUnhandledErrorListener() {}
    });
    actorRef.start();

    installGlobalOnErrorHandler(() => {
      reject(new Error('Fail'));
    });

    setTimeout(() => {
      resolve();
    }, 10);

    return promise;
  });

  it('unhandled sync errors thrown when starting a child actor should be reported twice globally when not all of its own observers come with an error listener and when the root has no error listener of its own', () => {
    const { resolve, promise } = Promise.withResolvers<void>();
    const machine = createMachine({
      initial: 'pending',
      states: {
        pending: {
          invoke: {
            src: fromCallback(() => {
              throw new Error('handled_sync_error_in_actor_start');
            })
          }
        }
      }
    });

    const actorRef = createActor(machine);
    const childActorRef = Object.values(actorRef.getSnapshot().children)[0];
    childActorRef.subscribe({
      error: function preventUnhandledErrorListener() {}
    });
    childActorRef.subscribe({});
    actorRef.start();

    const actual: string[] = [];

    installGlobalOnErrorHandler((ev) => {
      ev.preventDefault();
      actual.push(ev.error.message);

      if (actual.length === 2) {
        expect(actual).toEqual([
          'handled_sync_error_in_actor_start',
          'handled_sync_error_in_actor_start'
        ]);
        resolve();
      }
    });

    return promise;
  });

  it(`handled sync errors shouldn't notify the error listener`, () => {
    const machine = createMachine({
      initial: 'pending',
      states: {
        pending: {
          invoke: {
            src: fromCallback(() => {
              throw new Error('handled_sync_error_in_actor_start');
            }),
            onError: 'failed'
          }
        },
        failed: {
          type: 'final'
        }
      }
    });

    const errorSpy = vi.fn();

    const actorRef = createActor(machine);
    actorRef.subscribe({
      error: errorSpy
    });
    actorRef.start();

    expect(errorSpy).toHaveBeenCalledTimes(0);
  });

  it(`unhandled sync errors should notify the root error listener`, () => {
    const machine = createMachine({
      initial: 'pending',
      states: {
        pending: {
          invoke: {
            src: fromCallback(() => {
              throw new Error(
                'unhandled_sync_error_in_actor_start_with_root_error_listener'
              );
            }),
            onDone: 'success'
          }
        },
        success: {
          type: 'final'
        }
      }
    });

    const errorSpy = vi.fn();

    const actorRef = createActor(machine);
    actorRef.subscribe({
      error: errorSpy
    });
    actorRef.start();

    expect(errorSpy.mock.calls).toMatchInlineSnapshot(`
      [
        [
          [Error: unhandled_sync_error_in_actor_start_with_root_error_listener],
        ],
      ]
    `);
  });

  it(`unhandled sync errors should not notify the global listener when the root error listener is present`, () => {
    const { resolve, reject, promise } = Promise.withResolvers<void>();
    const machine = createMachine({
      initial: 'pending',
      states: {
        pending: {
          invoke: {
            src: fromCallback(() => {
              throw new Error(
                'unhandled_sync_error_in_actor_start_with_root_error_listener'
              );
            }),
            onDone: 'success'
          }
        },
        success: {
          type: 'final'
        }
      }
    });

    const errorSpy = vi.fn();

    const actorRef = createActor(machine);
    actorRef.subscribe({
      error: errorSpy
    });
    actorRef.start();

    expect(errorSpy).toHaveBeenCalledTimes(1);

    installGlobalOnErrorHandler(() => {
      reject(new Error('Fail'));
    });

    setTimeout(() => {
      resolve();
    }, 10);

    return promise;
  });

  it(`handled sync errors thrown when starting an actor shouldn't crash the parent`, () => {
    const spy = vi.fn();

    const machine = createMachine({
      initial: 'pending',
      states: {
        pending: {
          invoke: {
            src: fromCallback(() => {
              throw new Error('handled_sync_error_in_actor_start');
            }),
            onError: 'failed'
          }
        },
        failed: {
          on: {
            do: {
              actions: spy
            }
          }
        }
      }
    });

    const actorRef = createActor(machine);
    actorRef.start();

    expect(actorRef.getSnapshot().status).toBe('active');

    actorRef.send({ type: 'do' });
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it(`unhandled sync errors thrown when starting an actor should crash the parent`, () => {
    const { resolve, promise } = Promise.withResolvers<void>();
    const machine = createMachine({
      initial: 'pending',
      states: {
        pending: {
          invoke: {
            src: fromCallback(() => {
              throw new Error('unhandled_sync_error_in_actor_start');
            })
          }
        }
      }
    });

    const actorRef = createActor(machine);
    actorRef.start();

    expect(actorRef.getSnapshot().status).toBe('error');

    installGlobalOnErrorHandler((ev) => {
      ev.preventDefault();
      expect(ev.error.message).toEqual('unhandled_sync_error_in_actor_start');
      resolve();
    });

    return promise;
  });

  it(`error thrown by the error listener should be reported globally`, () => {
    const { resolve, promise } = Promise.withResolvers<void>();
    const machine = createMachine({
      initial: 'pending',
      states: {
        pending: {
          invoke: {
            src: fromCallback(() => {
              throw new Error('handled_sync_error_in_actor_start');
            })
          }
        }
      }
    });

    const actorRef = createActor(machine);
    actorRef.subscribe({
      error: () => {
        throw new Error('error_thrown_by_error_listener');
      }
    });
    actorRef.start();

    installGlobalOnErrorHandler((ev) => {
      ev.preventDefault();
      expect(ev.error.message).toEqual('error_thrown_by_error_listener');
      resolve();
    });

    return promise;
  });

  it(`error should be reported globally if not every observer comes with an error listener`, () => {
    const { resolve, promise } = Promise.withResolvers<void>();
    const machine = createMachine({
      initial: 'pending',
      states: {
        pending: {
          invoke: {
            src: fromCallback(() => {
              throw new Error(
                'error_thrown_when_not_every_observer_comes_with_an_error_listener'
              );
            })
          }
        }
      }
    });

    const actorRef = createActor(machine);
    actorRef.subscribe({
      error: function preventUnhandledErrorListener() {}
    });
    actorRef.subscribe(() => {});
    actorRef.start();

    installGlobalOnErrorHandler((ev) => {
      ev.preventDefault();
      expect(ev.error.message).toEqual(
        'error_thrown_when_not_every_observer_comes_with_an_error_listener'
      );
      resolve();
    });
    return promise;
  });

  it(`uncaught error and an error thrown by the error listener should both be reported globally when not every observer comes with an error listener`, () => {
    const { resolve, promise } = Promise.withResolvers<void>();
    const machine = createMachine({
      initial: 'pending',
      states: {
        pending: {
          invoke: {
            src: fromCallback(() => {
              throw new Error(
                'error_thrown_when_not_every_observer_comes_with_an_error_listener'
              );
            })
          }
        }
      }
    });

    const actorRef = createActor(machine);
    actorRef.subscribe({
      error: () => {
        throw new Error('error_thrown_by_error_listener');
      }
    });
    actorRef.subscribe(() => {});
    actorRef.start();

    let actual: string[] = [];

    installGlobalOnErrorHandler((ev) => {
      ev.preventDefault();
      actual.push(ev.error.message);

      if (actual.length === 2) {
        expect(actual).toEqual([
          'error_thrown_by_error_listener',
          'error_thrown_when_not_every_observer_comes_with_an_error_listener'
        ]);
        resolve();
      }
    });

    return promise;
  });

  it('error thrown in initial custom entry action should error the actor', () => {
    const machine = createMachine({
      entry: () => {
        throw new Error('error_thrown_in_initial_entry_action');
      }
    });

    const errorSpy = vi.fn();

    const actorRef = createActor(machine);
    actorRef.subscribe({
      error: errorSpy
    });
    actorRef.start();

    const snapshot = actorRef.getSnapshot();
    expect(snapshot.status).toBe('error');
    expect(snapshot.error).toMatchInlineSnapshot(
      `[Error: error_thrown_in_initial_entry_action]`
    );
    expect(errorSpy.mock.calls).toMatchInlineSnapshot(`
      [
        [
          [Error: error_thrown_in_initial_entry_action],
        ],
      ]
    `);
  });

  it('error thrown when resolving initial builtin entry action should error the actor immediately', () => {
    const machine = createMachine({
      entry: assign(() => {
        throw new Error('error_thrown_when_resolving_initial_entry_action');
      })
    });

    const errorSpy = vi.fn();

    const actorRef = createActor(machine);

    const snapshot = actorRef.getSnapshot();
    expect(snapshot.status).toBe('error');
    expect(snapshot.error).toMatchInlineSnapshot(
      `[Error: error_thrown_when_resolving_initial_entry_action]`
    );

    actorRef.subscribe({
      error: errorSpy
    });
    actorRef.start();

    expect(errorSpy.mock.calls).toMatchInlineSnapshot(`
      [
        [
          [Error: error_thrown_when_resolving_initial_entry_action],
        ],
      ]
    `);
  });

  it('error thrown by a custom entry action when transitioning should error the actor', () => {
    const machine = createMachine({
      initial: 'a',
      states: {
        a: {
          on: {
            NEXT: 'b'
          }
        },
        b: {
          entry: () => {
            throw new Error(
              'error_thrown_in_a_custom_entry_action_when_transitioning'
            );
          }
        }
      }
    });

    const errorSpy = vi.fn();

    const actorRef = createActor(machine);
    actorRef.subscribe({
      error: errorSpy
    });
    actorRef.start();
    actorRef.send({ type: 'NEXT' });

    const snapshot = actorRef.getSnapshot();
    expect(snapshot.status).toBe('error');
    expect(snapshot.error).toMatchInlineSnapshot(
      `[Error: error_thrown_in_a_custom_entry_action_when_transitioning]`
    );
    expect(errorSpy.mock.calls).toMatchInlineSnapshot(`
      [
        [
          [Error: error_thrown_in_a_custom_entry_action_when_transitioning],
        ],
      ]
    `);
  });

  it(`shouldn't execute deferred initial actions that come after an action that errors`, () => {
    const spy = vi.fn();

    const machine = createMachine({
      entry: [
        () => {
          throw new Error('error_thrown_in_initial_entry_action');
        },
        spy
      ]
    });

    const actorRef = createActor(machine);
    actorRef.subscribe({ error: function preventUnhandledErrorListener() {} });
    actorRef.start();

    expect(spy).toHaveBeenCalledTimes(0);
  });

  it('should error the parent on errored initial state of a child', async () => {
    const immediateFailure = fromTransition((_) => undefined, undefined);
    immediateFailure.getInitialSnapshot = () => ({
      status: 'error',
      output: undefined,
      error: 'immediate error!',
      context: undefined
    });

    const machine = createMachine(
      {
        invoke: {
          src: 'failure'
        }
      },
      {
        actors: {
          failure: immediateFailure
        }
      }
    );

    const actorRef = createActor(machine);
    actorRef.subscribe({ error: function preventUnhandledErrorListener() {} });
    actorRef.start();

    const snapshot = actorRef.getSnapshot();

    expect(snapshot.status).toBe('error');
    expect(snapshot.error).toBe('immediate error!');
  });

  it('should error when a guard throws when transitioning', () => {
    const spy = vi.fn();
    const machine = createMachine({
      initial: 'a',
      states: {
        a: {
          on: {
            NEXT: {
              guard: () => {
                throw new Error('error_thrown_in_guard_when_transitioning');
              },
              target: 'b'
            }
          }
        },
        b: {}
      }
    });

    const actorRef = createActor(machine);
    actorRef.subscribe({
      error: spy
    });
    actorRef.start();
    actorRef.send({ type: 'NEXT' });

    const snapshot = actorRef.getSnapshot();
    expect(snapshot.status).toBe('error');
    expect(snapshot.error).toMatchInlineSnapshot(`
      [Error: Unable to evaluate guard in transition for event 'NEXT' in state node '(machine).a':
      error_thrown_in_guard_when_transitioning]
    `);
  });

  it('actor continues to work normally after emit callback errors', async () => {
    const machine = setup({
      types: {
        emitted: {} as { type: 'emitted'; foo: string }
      }
    }).createMachine({
      on: {
        someEvent: {
          actions: emit({ type: 'emitted', foo: 'bar' })
        }
      }
    });

    const actor = createActor(machine).start();
    let errorThrown = false;

    actor.on('emitted', () => {
      errorThrown = true;
      throw new Error('oops');
    });

    // Send first event - should trigger error but actor should remain active
    actor.send({ type: 'someEvent' });
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(errorThrown).toBe(true);
    expect(actor.getSnapshot().status).toEqual('active');

    // Send second event - should work normally without error
    const event = await new Promise<AnyEventObject>((res) => {
      actor.on('emitted', res);
      actor.send({ type: 'someEvent' });
    });

    expect(event.foo).toBe('bar');
    expect(actor.getSnapshot().status).toEqual('active');
  });
});
