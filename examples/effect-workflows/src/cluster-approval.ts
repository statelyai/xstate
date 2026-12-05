import { Schema } from 'effect';
import { setup, types } from 'xstate';
import { createClusterHost } from './cluster-host.ts';

const input = Schema.Struct({ reviewId: Schema.NonEmptyString });
const approve = Schema.Struct({
  type: Schema.Literal('APPROVE'),
  reviewer: Schema.NonEmptyString
});
const receipt = Schema.Struct({
  reviewId: Schema.NonEmptyString,
  reviewer: Schema.NonEmptyString
});

export function approvalHost(delay = 60_000) {
  const machine = setup({
    schemas: {
      input: types<typeof input.Type>(),
      context: types<{ reviewId: string; reviewer: string }>(),
      events: { APPROVE: types<{ reviewer: string }>() },
      output: types<typeof receipt.Type>()
    },
    delays: { reviewWindow: delay }
  }).createMachine({
    id: 'cluster-approval',
    version: '1',
    context: ({ input }) => ({ reviewId: input.reviewId, reviewer: '' }),
    output: ({ context }) => context,
    initial: 'reviewing',
    states: {
      reviewing: {
        on: {
          APPROVE: ({ event }) => ({
            target: 'waiting',
            context: { reviewer: event.reviewer }
          })
        }
      },
      waiting: { after: { reviewWindow: { target: 'completed' } } },
      completed: { type: 'final' }
    }
  });

  return createClusterHost({
    type: 'XStateApproval',
    machine,
    input,
    event: approve,
    output: receipt
  });
}
