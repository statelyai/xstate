import { z } from 'zod';
import { createAsyncLogic, createMachine, setup } from '../src/index.ts';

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
});
