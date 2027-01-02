import { assertEvent } from '../src/assert.ts';
/**
 * Type-level regression tests for open GitHub issues that are fixed (or made
 * moot) in v6. Each test reproduces the reported pattern with v6 APIs.
 */
import { z } from 'zod';
import {
  createActor,
  createAsyncLogic,
  createMachine,
  createObservableLogic,
  setup,
  types,
  type ActorRefFrom,
  type AnyActorLogic,
  type ObservableSnapshot
} from '../src/index.ts';
import { restoreActor } from '../src/persist/index.ts';

function expectType<T>(_v: T) {}
type Equals<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2
    ? true
    : false;
function expectTrue<_T extends true>() {}

describe('types', () => {
  it('#4915 createActor does not require input when restoring a snapshot', () => {
    const machine = setup({
      schemas: {
        input: z.object({ id: z.string() }),
        context: z.object({ id: z.string() })
      }
    }).createMachine({
      context: ({ input }) => ({ id: input.id })
    });

    const actor = createActor(machine, { input: { id: 'a' } }).start();
    const persisted = actor.getPersistedSnapshot();

    const restored = restoreActor(machine, persisted).start();
    expect(restored.getSnapshot().context.id).toBe('a');
  });

  it('#4855 generic actor stubs in setup keep invoke inference', () => {
    function createGenericMachine<Input, Output>() {
      return setup({
        schemas: {
          events: {
            trigger: types<{ input: Input }>()
          }
        },
        actors: {
          resolver: createAsyncLogic({
            run: async (_args: { input: Input }): Promise<Output> => {
              throw new Error('not implemented');
            }
          })
        }
      }).createMachine({
        initial: 'idle',
        on: {
          trigger: { target: '.resolving' }
        },
        states: {
          idle: {},
          resolving: {
            invoke: {
              src: 'resolver',
              input: ({ event }) => {
                assertEvent(event, 'trigger');
                return event.input;
              },
              onDone: ({ event }) => {
                expectType<Output>(event.output);
                return { target: 'valid' };
              },
              onError: { target: 'invalid' }
            }
          },
          valid: {},
          invalid: {}
        }
      });
    }

    const machine = createGenericMachine<{ in: string }, { out: string }>();
    expect(machine).toBeDefined();
  });

  it('#4925 snapshot.value includes compound state values', () => {
    const machine = setup({}).createMachine({
      initial: 'a',
      states: {
        a: {
          initial: 'x',
          states: { x: {}, y: {} }
        },
        b: {}
      }
    });

    const value = createActor(machine).getSnapshot().value;
    value satisfies typeof value;

    const compound: typeof value = { a: 'x' };
    const atomic: typeof value = 'b';
    // @ts-expect-error - 'z' is not a child of 'a'
    const invalid: typeof value = { a: 'z' };

    expect([compound, atomic, invalid]).toHaveLength(3);
  });

  it('#4913 each invoked child ref is typed with its own events', () => {
    const childA = createMachine({
      schemas: { events: { onlyA: types<{}>() } }
    });
    const childB = createMachine({
      schemas: { events: { onlyB: types<{}>() } }
    });

    // Reported pattern: events unique to one child are no longer rejected
    const untyped = setup({
      actors: { childA, childB }
    }).createMachine({
      invoke: [
        { id: 'a', src: 'childA' },
        { id: 'b', src: 'childB' }
      ]
    });
    createActor(untyped).getSnapshot().children.a?.send({ type: 'onlyA' });

    // With `schemas.children`, each ref gets exactly its own events
    const typed = setup({
      actors: { childA, childB },
      schemas: {
        children: {
          a: types<ActorRefFrom<typeof childA>>(),
          b: types<ActorRefFrom<typeof childB>>()
        }
      }
    }).createMachine({
      invoke: [
        { id: 'a', src: 'childA' },
        { id: 'b', src: 'childB' }
      ]
    });
    const children = createActor(typed).getSnapshot().children;

    children.a?.send({ type: 'onlyA' });
    children.b?.send({ type: 'onlyB' });
    // @ts-expect-error - onlyB belongs to child b
    children.a?.send({ type: 'onlyB' });
  });

  it('#5375 after keys must be declared delays', () => {
    const s = setup({
      delays: { someDelay: 10000 }
    });

    s.createMachine({
      initial: 'sleep',
      states: {
        sleep: { after: { someDelay: { target: 'awake' } } },
        awake: {}
      }
    });

    s.createMachine({
      initial: 'sleep',
      states: {
        sleep: {
          after: {
            // @ts-expect-error - slotDuration222 is not a declared delay
            slotDuration222: { target: 'awake' }
          }
        },
        awake: {}
      }
    });
  });

  it('#4802 enq.spawn accepts dynamic logic when actors are declared', () => {
    const known = createMachine({});
    const dynamicLogic = createMachine({}) as AnyActorLogic;

    setup({ actors: { known } }).createMachine({
      entry: (_, enq) => {
        enq.spawn('known');
        enq.spawn(dynamicLogic);
      }
    });
  });

  it('#4853 unknown keys in a transition object are rejected', () => {
    setup({
      schemas: {
        events: { RUN: types<{}>() },
        context: types<{}>()
      }
    }).createMachine({
      context: {},
      initial: 'idle',
      states: {
        idle: {
          on: {
            // @ts-expect-error - `thing` is not a transition property
            RUN: { thing: 'stop' }
          }
        },
        stop: {}
      }
    });
  });

  it('#5024 spawned child input sees the narrowed event', () => {
    const child = createMachine({
      schemas: { input: z.object({ n: z.number() }) }
    });

    setup({
      schemas: {
        events: {
          foo: types<{ value: string }>(),
          bar: types<{}>()
        }
      },
      actors: { child }
    }).createMachine({
      on: {
        foo: ({ event }, enq) => {
          enq.spawn('child', { input: { n: event.value.length } });
        }
      }
    });
  });

  it('#4725 sendTo accepts a plain event object with payload', () => {
    const childMachine = createMachine({
      schemas: {
        events: { notify: types<{ data: string }>() }
      }
    });

    setup({
      schemas: { events: { someEvent: types<{}>() } },
      actors: { childMachine }
    }).createMachine({
      invoke: { src: 'childMachine', registryKey: 'childMachine' },
      on: {
        someEvent: ({ system }, enq) => {
          enq.sendTo(system.get('childMachine'), {
            type: 'notify',
            data: 'error'
          });
        }
      }
    });
  });

  it('#5880 onSnapshot types event.snapshot from the invoked source', () => {
    const watchItems = createObservableLogic<string[], { topic: string }>({
      run: () => ({ subscribe: () => ({ unsubscribe: () => {} }) })
    });

    const s = setup({ actors: { watchItems } });
    s.createMachine({
      invoke: s.createInvoke({
        src: 'watchItems',
        input: { topic: 'news' },
        onSnapshot: ({ event }) => {
          expectType<ObservableSnapshot<string[], { topic: string }>>(
            event.snapshot
          );
          // @ts-expect-error - the snapshot is not `any`
          const wrong: number = event.snapshot;
          void wrong;
        }
      })
    });

    // A logic value as `src` still compiles and keeps an untyped snapshot
    setup({ actors: { watchItems } }).createMachine({
      invoke: {
        src: watchItems,
        input: { topic: 'news' },
        onSnapshot: ({ event }) => {
          void event.snapshot;
        }
      }
    });

    setup({ actors: { watchItems } }).createMachine({
      invoke: {
        src: ({ actors }) => actors.watchItems,
        input: { topic: 'news' },
        onSnapshot: ({ event }) => {
          void event.snapshot;
        }
      }
    });
  });

  it('#5900 a created invoke keeps the registered source name on `src`', () => {
    const watchItems = createObservableLogic<string[], { topic: string }>({
      run: () => ({ subscribe: () => ({ unsubscribe: () => {} }) })
    });

    const s = setup({ actors: { watchItems } });
    const inv = s.createInvoke({
      src: 'watchItems',
      input: { topic: 'news' }
    });

    // The configuration is returned unchanged, so `src` is still the name.
    expect(inv.src).toBe('watchItems');
    expectType<'watchItems'>(inv.src);
    // @ts-expect-error - `src` is the name, not actor logic
    const logic: typeof watchItems = inv.src;
    void logic;

    // `input` stays tied to the registered actor.
    // @ts-expect-error - `{ count: number }` is not the registered input
    s.createInvoke({ src: 'watchItems', input: { count: 1 } });
  });

  it('#5990 invoke.src with registered logic object preserves contextual input mapper return type with onDone', () => {
    const validate = createAsyncLogic({
      run: async ({ input }: { input: { type: 'VALIDATE'; id: string } }) => ({
        ok: input.id.length > 0
      })
    });
    const other = createAsyncLogic({
      run: async ({ input }: { input: { kind: 'OTHER'; count: number } }) => ({
        n: input.count
      })
    });
    const ping = createAsyncLogic({
      run: async () => 'pong'
    });
    const literalInput = createAsyncLogic({
      run: async ({ input }: { input: 'START' | 'STOP' }) => input === 'START'
    });
    const tupleInput = createAsyncLogic({
      run: async ({ input }: { input: [string, number] }) =>
        input[0].length + input[1]
    });
    const unregistered = createAsyncLogic({
      run: async ({ input }: { input: { custom: string } }) =>
        input.custom.length
    });

    const s = setup({
      schemas: { context: z.object({ id: z.string() }) },
      actors: { validate, other, ping, literalInput, tupleInput }
    });

    s.createMachine({
      context: { id: 'x' },
      initial: 'a',
      states: {
        a: {
          invoke: [
            // Registered logic object + input mapper + function onDone
            {
              src: validate,
              input: ({ context }) => {
                expectTrue<Equals<typeof context, { id: string }>>();
                return { type: 'VALIDATE', id: context.id };
              },
              onDone: ({ event }) => {
                expectTrue<Equals<typeof event.output, { ok: boolean }>>();
                return { target: 'b' };
              },
              onError: { target: 'b' }
            },
            // Registered string key + input mapper + function onDone
            {
              src: 'validate',
              input: ({ context }) => {
                expectTrue<Equals<typeof context, { id: string }>>();
                return { type: 'VALIDATE', id: context.id };
              },
              onDone: ({ event }) => {
                expectTrue<Equals<typeof event.output, { ok: boolean }>>();
                return { target: 'b' };
              }
            },
            // Registered logic object + static input + function onDone
            {
              src: validate,
              input: { type: 'VALIDATE', id: 'x' },
              onDone: ({ event }) => {
                expectTrue<Equals<typeof event.output, { ok: boolean }>>();
                return { target: 'b' };
              }
            },
            // Registered logic object + input mapper without onDone / with object onDone
            {
              src: validate,
              input: ({ context }) => ({ type: 'VALIDATE', id: context.id })
            },
            {
              src: validate,
              input: ({ context }) => ({ type: 'VALIDATE', id: context.id }),
              onDone: { target: 'b' }
            },
            // Primitive literal and tuple input mappers with logic object src
            {
              src: literalInput,
              input: () => 'START',
              onDone: ({ event }) => {
                expectTrue<Equals<typeof event.output, boolean>>();
                return { target: 'b' };
              }
            },
            {
              src: tupleInput,
              input: ({ context }) => [context.id, 1],
              onDone: ({ event }) => {
                expectTrue<Equals<typeof event.output, number>>();
                return { target: 'b' };
              }
            },
            // Unregistered inline logic still contextually types mapper args
            {
              src: unregistered,
              input: ({ context }) => {
                expectTrue<Equals<typeof context, { id: string }>>();
                return { custom: context.id };
              },
              onDone: { target: 'b' }
            }
          ]
        },
        b: {}
      }
    });

    // Single-actor setup with dynamic src resolvers
    const single = setup({
      schemas: { context: z.object({ id: z.string() }) },
      actors: { validate }
    });
    single.createMachine({
      context: { id: 'x' },
      initial: 'a',
      states: {
        a: {
          invoke: [
            {
              src: ({ actors }) => actors.validate,
              input: ({ context }) => {
                expectTrue<Equals<typeof context, { id: string }>>();
                return { type: 'VALIDATE', id: context.id };
              },
              onDone: ({ event }) => {
                expectTrue<Equals<typeof event.output, { ok: boolean }>>();
                return { target: 'b' };
              }
            },
            {
              src: () => 'validate',
              input: ({ context }) => {
                expectTrue<Equals<typeof context, { id: string }>>();
                return { type: 'VALIDATE', id: context.id };
              },
              onDone: ({ event }) => {
                expectTrue<Equals<typeof event.output, { ok: boolean }>>();
                return { target: 'b' };
              }
            }
          ]
        },
        b: {}
      }
    });

    // Explicit schemas.children (InlineChildInvokeConfig)
    const withChildren = setup({
      schemas: {
        context: z.object({ id: z.string() }),
        children: {
          v: types<ActorRefFrom<typeof validate>>(),
          u: types<ActorRefFrom<typeof unregistered>>()
        }
      },
      actors: { validate }
    });
    withChildren.createMachine({
      context: { id: 'x' },
      initial: 'a',
      states: {
        a: {
          invoke: [
            {
              id: 'v',
              src: validate,
              input: ({ context }) => {
                expectTrue<Equals<typeof context, { id: string }>>();
                return { type: 'VALIDATE', id: context.id };
              },
              onDone: ({ event }) => {
                expectTrue<Equals<typeof event.output, { ok: boolean }>>();
                return { target: 'b' };
              }
            },
            {
              id: 'u',
              src: unregistered,
              input: ({ context }) => {
                expectTrue<Equals<typeof context, { id: string }>>();
                return { custom: context.id };
              },
              onDone: { target: 'b' }
            }
          ]
        },
        b: {}
      }
    });

    // Standalone createMachine with actors registered directly
    createMachine({
      actors: { validate, other, ping },
      context: { id: 'x' },
      initial: 'a',
      states: {
        a: {
          invoke: [
            {
              src: validate,
              input: ({ context }) => {
                expectTrue<Equals<typeof context, { id: string }>>();
                return { type: 'VALIDATE', id: context.id };
              },
              onDone: ({ event }) => {
                expectTrue<Equals<typeof event.output, { ok: boolean }>>();
                return { target: 'b' };
              }
            },
            {
              src: unregistered,
              input: ({ context }) => {
                expectTrue<Equals<typeof context, { id: string }>>();
                return { custom: context.id };
              },
              onDone: { target: 'b' }
            }
          ]
        },
        b: {}
      }
    });

    if (false) {
      single.createMachine({
        context: { id: 'x' },
        initial: 'a',
        states: {
          a: {
            // @ts-expect-error wrong literal type in input mapper for registered logic
            invoke: {
              src: validate,
              input: ({ context }) => ({ type: 'WRONG', id: context.id }),
              onDone: () => ({ target: 'b' })
            }
          },
          b: {}
        }
      });

      single.createMachine({
        context: { id: 'x' },
        initial: 'a',
        states: {
          a: {
            // @ts-expect-error wrong literal type in input mapper for registered key
            invoke: {
              src: 'validate',
              input: ({ context }) => ({ type: 'WRONG', id: context.id }),
              onDone: () => ({ target: 'b' })
            }
          },
          b: {}
        }
      });

      single.createMachine({
        context: { id: 'x' },
        initial: 'a',
        states: {
          a: {
            // @ts-expect-error missing required input for registered logic
            invoke: {
              src: validate,
              onDone: () => ({ target: 'b' })
            }
          },
          b: {}
        }
      });

      // @ts-expect-error unknown target in onDone
      single.createMachine({
        context: { id: 'x' },
        initial: 'a',
        states: {
          a: {
            invoke: {
              src: validate,
              input: ({ context }) => ({ type: 'VALIDATE', id: context.id }),
              onDone: () => ({ target: 'missing' })
            }
          },
          b: {}
        }
      });
    }
  });
});
