import { createMachine, types } from 'xstate';
import { expectTypeOf } from 'vitest';
import { createSut } from '../src/index.ts';
import { testPaths } from '../src/paths.ts';

const counter = createMachine({
  schemas: {
    context: types<{ count: number }>(),
    events: {
      ADD: types<{ amount: number }>(),
      RESET: types<{}>()
    }
  },
  context: { count: 0 },
  on: {
    ADD: ({ context, event }) => ({
      context: { count: context.count + event.amount }
    }),
    RESET: { context: { count: 0 } }
  }
});

it('drives a fresh session per path and forwards the step context', async () => {
  const cleanups = vi.fn();
  const snapshots: number[] = [];
  const sut = createSut(counter, {
    create: async () => {
      let count = 0;
      let pendingAmount = 0;
      return {
        events: {
          ADD: ({ amount }, { snapshot }) => {
            expectTypeOf(amount).toEqualTypeOf<number>();
            snapshots.push(snapshot.context.count);
            pendingAmount = amount;
          },
          RESET(_event, context) {
            this.ADD({ type: 'ADD', amount: -count }, context);
          }
        },
        settle: () => {
          count += pendingAmount;
          pendingAmount = 0;
        },
        read: () => count,
        dispose: cleanups
      };
    },
    projectModel: (snapshot) => snapshot.context.count
  });

  for (const amount of [2, 4]) {
    const { coverage } = await testPaths(counter, {
      fromEvents: [{ type: 'ADD', amount }, { type: 'RESET' }],
      sut
    });
    expect(coverage.sutComparisons).toBe(3);
  }
  expect(snapshots).toEqual([2, 0, 4, 0]);
  expect(cleanups).toHaveBeenCalledTimes(2);
});

it.each(['UNHANDLED', 'toString'])(
  'reports a missing own handler for %s',
  async (type) => {
    const machine = createMachine({});
    const sut = createSut(machine, { create: () => ({ events: {} }) });

    await expect(
      testPaths(machine, { fromEvents: [{ type }], sut })
    ).rejects.toMatchObject({
      cause: expect.objectContaining({
        message: `No SUT handler configured for event "${type}"`
      })
    });
  }
);

it('requires a handler for each declared event', () => {
  if (false) {
    createSut(counter, {
      // @ts-expect-error RESET needs a handler too.
      create: () => ({ events: { ADD: () => {} } })
    });
  }
});

it('compares observations from class adapters with their original receivers', async () => {
  class CounterSession {
    #count = 0;
    readonly events = {
      ADD: () => {},
      RESET: () => {}
    };

    read() {
      return this.#count;
    }
  }

  class CounterConfig {
    #offset = 0;

    create() {
      return new CounterSession();
    }

    projectModel(snapshot: { context: { count: number } }) {
      return snapshot.context.count + this.#offset;
    }
  }

  const sut = createSut(counter, new CounterConfig());
  await expect(
    testPaths(counter, { fromEvents: [{ type: 'ADD', amount: 1 }], sut })
  ).rejects.toMatchObject({
    cause: expect.objectContaining({
      sut: { model: 1, observed: 0 }
    })
  });
});
