import { z } from 'zod';
import {
  createAsyncLogic,
  createMachine,
  createSystem,
  setup,
  types,
  type ActorRefFrom
} from '../src/index.ts';

const steps = {
  a: createMachine({
    schemas: { input: z.object({ index: z.number() }), output: z.string() }
  }),
  b: createMachine({
    schemas: {
      input: z.object({ index: z.number() }),
      context: z.object({ n: z.number() })
    },
    context: { n: 1 }
  }),
  summary: createMachine({ initial: 'open', states: { open: {} } })
};
const save = createAsyncLogic({
  schemas: { input: z.object({ id: z.string() }) },
  run: async ({ input }) => input.id
});
const schemas = {
  context: z.object({
    steps: z.array(z.enum(['a', 'b', 'summary'])),
    index: z.number()
  })
};
const context = { steps: ['a' as const], index: 0 };

const cart = createMachine({
  schemas: { context: z.object({ total: z.number() }) },
  context: { total: 0 }
});

describe('invoke src functions choosing between actors', () => {
  it('accepts registered keys and logic', () => {
    const s = setup({ schemas, actors: { ...steps, save } });
    s.createMachine({
      context,
      invoke: {
        src: ({ context }) => context.steps[context.index]!,
        input: ({ context }) => ({ index: context.index }),
        onDone: { target: '.done' }
      },
      states: { done: {} },
      initial: 'done'
    });
    s.createMachine({
      context,
      invoke: {
        src: ({ actors, context }) => actors[context.steps[context.index]!],
        input: { index: 0 }
      }
    });
    s.createMachine({
      context,
      initial: 'step',
      states: {
        step: {
          invoke: {
            src: ({ context }) => context.steps[context.index]!,
            input: { index: 0 }
          }
        }
      }
    });
  });

  it('checks input against every actor that can be returned', () => {
    const s = setup({ schemas, actors: { ...steps, save } });
    s.createMachine({
      context,
      // @ts-expect-error `index` must be a number
      invoke: {
        src: ({ context }) => context.steps[context.index]!,
        input: { index: 'first' }
      }
    });
    s.createMachine({
      context,
      // @ts-expect-error `a` and `b` require input
      invoke: { src: ({ context }) => context.steps[context.index]! }
    });
    s.createMachine({
      context,
      // @ts-expect-error `a` and `save` need different inputs
      invoke: {
        src: ({ context }) => (context.index ? 'a' : 'save'),
        input: { index: 0 }
      }
    });
    s.createMachine({
      context,
      // @ts-expect-error a resolver for one actor still checks its input
      invoke: { src: ({ actors }) => actors.save, input: { index: 0 } }
    });
    s.createMachine({
      context,
      // @ts-expect-error unknown key
      invoke: { src: ({ context }) => (context.index ? 'summary' : 'missing') }
    });
  });

  it('accepts unregistered logic', () => {
    const open = { x: steps.summary, y: createMachine({}) };
    const src = ({ context }: { context: { index: number } }) =>
      open[context.index ? 'x' : 'y'];
    setup({ schemas }).createMachine({ context, invoke: { src } });
    setup({ schemas }).createMachine({
      context,
      invoke: { src: ({ context }) => open[context.index ? 'x' : 'y'] }
    });
    setup({ schemas }).createMachine({
      context,
      invoke: {
        src: ({ context }) => steps[context.steps[context.index]!],
        input: ({ context }) => ({ index: context.index })
      }
    });
    setup({ schemas, actors: { save } }).createMachine({
      context,
      invoke: { src: ({ context }) => open[context.index ? 'x' : 'y'] }
    });
  });

  it('is not loosened by an unrelated actor that accepts any input', () => {
    const logger = createMachine({ schemas: { input: types<any>() } });
    const s = setup({ schemas, actors: { ...steps, logger } });
    s.createMachine({
      context,
      // @ts-expect-error `index` must be a number
      invoke: {
        src: ({ context }) => (context.index ? 'a' : 'summary'),
        input: { index: 'first' }
      }
    });
    s.createMachine({
      context,
      // @ts-expect-error `index` must be a number
      invoke: {
        src: ({ context }) => (context.index ? 'a' : 'summary'),
        input: () => ({ index: 'first' })
      }
    });
    s.createMachine({
      context,
      invoke: {
        src: ({ context }) => (context.index ? 'a' : 'logger'),
        input: { index: 0 }
      }
    });
  });

  it('checks the registry key against every actor that can be returned', () => {
    const s = createSystem({ registry: { cart } }).setup({
      schemas,
      actors: { cart, b: steps.b }
    });
    s.createMachine({
      context,
      invoke: { src: () => 'cart', registryKey: 'cart' }
    });
    s.createMachine({
      context,
      invoke: {
        src: ({ context }) => (context.index ? 'b' : 'cart'),
        input: { index: 0 },
        // @ts-expect-error `b` is not the actor declared for `cart`
        registryKey: 'cart'
      }
    });
    s.createMachine({
      context,
      invoke: {
        src: ({ actors, context }) => (context.index ? actors.b : actors.cart),
        input: { index: 0 },
        // @ts-expect-error `b` is not the actor declared for `cart`
        registryKey: 'cart'
      }
    });
  });

  it('checks the id against every actor that can be returned', () => {
    const actors = { cart, b: steps.b };
    const input = { index: 0 };
    setup({
      schemas: {
        ...schemas,
        children: {
          step: types<
            ActorRefFrom<typeof cart> | ActorRefFrom<typeof steps.b>
          >()
        }
      },
      actors
    }).createMachine({
      context,
      invoke: {
        id: 'step',
        src: ({ context }) => (context.index ? 'cart' : 'b'),
        input
      }
    });
    setup({
      schemas: {
        ...schemas,
        children: { step: types<ActorRefFrom<typeof steps.b>>() }
      },
      actors: { b: steps.b, cart }
    }).createMachine({
      context,
      // @ts-expect-error the other actor does not match the `step` child
      invoke: {
        id: 'step',
        src: ({ context }) => (context.index ? 'b' : 'cart'),
        input
      }
    });
  });

  it('ignores registered actors the function cannot return when checking the id', () => {
    const { a, b } = steps;
    const s = setup({
      schemas: {
        ...schemas,
        children: {
          step: types<ActorRefFrom<typeof a> | ActorRefFrom<typeof b>>()
        }
      },
      actors: { a, b, cart }
    });
    const input = { index: 0 };
    s.createMachine({
      context,
      invoke: {
        id: 'step',
        src: ({ context }) => (context.index ? 'a' : 'b'),
        input
      }
    });
    s.createMachine({
      context,
      invoke: {
        id: 'step',
        src: ({ context }) => (context.index ? a : b),
        input: ({ context }) => ({ index: context.index })
      }
    });
    s.createMachine({
      context,
      // @ts-expect-error `cart` does not match the `step` child
      invoke: {
        id: 'step',
        src: ({ context }) => (context.index ? 'a' : 'cart'),
        input
      }
    });
    s.createMachine({
      context,
      // @ts-expect-error `other` is not a declared child
      invoke: { id: 'other', src: () => 'a', input }
    });
  });

  it('accepts unregistered logic matching a declared child', () => {
    const x = createMachine({
      schemas: { context: types<{ x: string }>() },
      context: { x: '' }
    });
    const y = createMachine({
      schemas: { context: types<{ y: number }>() },
      context: { y: 0 }
    });
    const z = createMachine({
      schemas: { context: types<{ z: boolean }>() },
      context: { z: true }
    });
    const s = setup({
      schemas: {
        ...schemas,
        children: {
          one: types<ActorRefFrom<typeof x>>(),
          either: types<ActorRefFrom<typeof x> | ActorRefFrom<typeof y>>()
        }
      },
      actors: { cart }
    });
    s.createMachine({ context, invoke: { id: 'one', src: () => x } });
    s.createMachine({
      context,
      invoke: {
        id: 'either',
        src: ({ context }) => (context.index ? x : y)
      }
    });
    s.createMachine({
      context,
      // @ts-expect-error `z` does not match the `one` child
      invoke: { id: 'one', src: () => z }
    });
    s.createMachine({
      context,
      invoke: {
        id: 'one',
        src: () => x,
        // @ts-expect-error unregistered logic cannot take input
        input: { anything: 1 }
      }
    });
  });

  it('checks annotated onDone arguments against the possible outputs', () => {
    const x = createMachine({
      schemas: { output: z.object({ n: z.number() }) }
    });
    const y = createMachine({
      schemas: { output: z.object({ n: z.number(), t: z.string() }) }
    });
    const s = setup({ schemas, actors: { x, y } });
    s.createMachine({
      context,
      initial: 'on',
      states: {
        on: {
          invoke: {
            src: ({ context }) => (context.index ? 'x' : 'y'),
            onDone: ({ output }: { output: { n: number } }) => {
              void output.n;
              return { target: 'done' };
            }
          }
        },
        done: {}
      }
    });
    s.createMachine({
      context,
      initial: 'on',
      states: {
        on: {
          // @ts-expect-error `n` is a number in both outputs
          invoke: {
            src: ({ context }) => (context.index ? 'x' : 'y'),
            onDone: ({ output }: { output: { n: string } }) => {
              void output.n;
              return { target: 'done' };
            }
          }
        },
        done: {}
      }
    });
  });

  it('infers onDone arguments when the declared child matches one actor', () => {
    const x = createMachine({
      schemas: { output: z.object({ n: z.number() }) }
    });
    const y = createMachine({
      schemas: {
        input: z.object({ index: z.number() }),
        output: z.object({ t: z.string() })
      }
    });
    const s = setup({
      schemas: {
        ...schemas,
        children: {
          one: types<ActorRefFrom<typeof x>>(),
          two: types<ActorRefFrom<typeof y>>()
        }
      },
      actors: { x, y }
    });
    s.createMachine({
      context,
      invoke: [
        {
          id: 'one',
          src: () => 'x',
          onDone: ({ output }) => {
            output.n satisfies number;
            // @ts-expect-error output is not `any`
            output.t;
          }
        },
        {
          id: 'two',
          src: () => y,
          input: ({ context }) => ({ index: context.index }),
          onDone: ({ event }) => {
            event.output.t satisfies string;
            // @ts-expect-error output is not `any`
            event.output.n;
          }
        }
      ]
    });
  });

  it('keeps invoke inference in generic functions with several actors', () => {
    function create<Input, Output>() {
      const generic = createAsyncLogic({
        run: async (_args: { input: Input }): Promise<Output> => {
          throw new Error('not implemented');
        }
      });
      return setup({
        schemas: {
          events: { trigger: types<{ input: Input }>() },
          children: { save: types<ActorRefFrom<typeof save>>() }
        },
        actors: { generic, save }
      }).createMachine({
        initial: 'idle',
        states: {
          idle: {
            invoke: {
              id: 'save',
              src: 'save',
              input: { id: '1' },
              onDone: ({ output }) => {
                output satisfies string;
                return { target: 'done' };
              }
            }
          },
          done: {}
        }
      });
    }
    expect(create).toBeDefined();
  });
});
