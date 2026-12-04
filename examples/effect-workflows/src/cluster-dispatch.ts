import { Schema } from 'effect';
import { setup, types } from 'xstate';
import { createClusterHost, sendClusterMessage } from './cluster-host.ts';

const record = Schema.Struct({ type: Schema.Literal('RECORD') });
const dispatch = Schema.Struct({ type: Schema.Literal('DISPATCH') });
const input = Schema.Struct({ recipientId: Schema.NonEmptyString });

export const ledgerHost = createClusterHost({
  type: 'XStateLedger',
  shardGroup: 'ledger',
  machine: setup({
    schemas: {
      input: types<null>(),
      context: types<{ count: number }>(),
      events: { RECORD: types<void>() },
      output: types<undefined>()
    }
  }).createMachine({
    id: 'cluster-ledger',
    version: '1',
    context: { count: 0 },
    initial: 'receiving',
    states: {
      receiving: {
        on: {
          RECORD: ({ context }) => ({ context: { count: context.count + 1 } })
        }
      }
    }
  }),
  input: Schema.Null,
  event: record,
  output: Schema.Undefined
});

export const dispatchHost = createClusterHost({
  type: 'XStateDispatch',
  machine: setup({
    schemas: {
      input: types<typeof input.Type>(),
      context: types<typeof input.Type>(),
      events: { DISPATCH: types<void>() },
      output: types<undefined>()
    },
    actions: { sendClusterMessage }
  }).createMachine({
    id: 'cluster-dispatch',
    version: '1',
    context: ({ input }) => input,
    initial: 'waiting',
    states: {
      waiting: {
        on: {
          DISPATCH: ({ actions, context }, enqueue) => {
            enqueue(
              actions.sendClusterMessage,
              ledgerHost.target(context.recipientId, { type: 'RECORD' })
            );
            return { target: 'dispatched' };
          }
        }
      },
      dispatched: { type: 'final' }
    }
  }),
  input,
  event: dispatch,
  output: Schema.Undefined
});
