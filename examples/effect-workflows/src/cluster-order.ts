import { Schema } from 'effect';
import { setup, types } from 'xstate';
import { createClusterHost, sendClusterMessage } from './cluster-host.ts';

const orderInput = Schema.Struct({ orderId: Schema.NonEmptyString });
const reservationInput = Schema.Struct({
  orderId: Schema.NonEmptyString,
  attempt: Schema.Int
});
const reserved = Schema.Struct({
  type: Schema.Literal('RESERVED'),
  attempt: Schema.Int
});
const released = Schema.Struct({
  type: Schema.Literal('RELEASED'),
  attempt: Schema.Int
});
const orderEvent = Schema.Union([
  Schema.Struct({ type: Schema.Literal('RESERVE') }),
  Schema.Struct({ type: Schema.Literal('CANCEL') }),
  reserved,
  released
]);
const reservationEvent = Schema.Union([
  Schema.Struct({ type: Schema.Literal('BEGIN') }),
  Schema.Struct({ type: Schema.Literal('CONFIRM') }),
  Schema.Struct({ type: Schema.Literal('CANCEL') })
]);
const orderType = 'XStateOrder';
export const reservationId = (orderId: string, attempt: number) =>
  JSON.stringify([orderId, attempt]);

export const reservationHost = createClusterHost({
  type: 'XStateReservation',
  shardGroup: 'inventory',
  input: reservationInput,
  event: reservationEvent,
  output: Schema.Undefined,
  machine: setup({
    schemas: {
      input: types<typeof reservationInput.Type>(),
      context: types<typeof reservationInput.Type & { starts: number }>(),
      events: {
        BEGIN: types<void>(),
        CONFIRM: types<void>(),
        CANCEL: types<void>()
      },
      output: types<undefined>()
    },
    actions: { sendClusterMessage }
  }).createMachine({
    id: 'cluster-reservation',
    version: '1',
    context: ({ input }) => ({ ...input, starts: 0 }),
    initial: 'idle',
    states: {
      idle: {
        on: {
          BEGIN: ({ context }) => ({
            target: 'reserving',
            context: { starts: context.starts + 1 }
          }),
          CANCEL: ({ actions, context }, enqueue) => {
            enqueue(
              actions.sendClusterMessage,
              reservationResult(context, 'RELEASED')
            );
            return { target: 'cancelled' };
          }
        }
      },
      reserving: {
        on: {
          CONFIRM: ({ actions, context }, enqueue) => {
            enqueue(
              actions.sendClusterMessage,
              reservationResult(context, 'RESERVED')
            );
            return { target: 'reserved' };
          },
          CANCEL: ({ actions, context }, enqueue) => {
            enqueue(
              actions.sendClusterMessage,
              reservationResult(context, 'RELEASED')
            );
            return { target: 'cancelled' };
          }
        }
      },
      reserved: { type: 'final' },
      cancelled: { type: 'final' }
    }
  })
});

export const orderHost = createClusterHost({
  type: orderType,
  input: orderInput,
  event: orderEvent,
  output: Schema.Int,
  machine: setup({
    schemas: {
      input: types<typeof orderInput.Type>(),
      context: types<typeof reservationInput.Type>(),
      events: {
        RESERVE: types<void>(),
        CANCEL: types<void>(),
        RESERVED: types<{ attempt: number }>(),
        RELEASED: types<{ attempt: number }>()
      },
      output: types<number>()
    },
    actions: { sendClusterMessage }
  }).createMachine({
    id: 'cluster-order',
    version: '1',
    context: ({ input }) => ({ ...input, attempt: 0 }),
    output: ({ context }) => context.attempt,
    initial: 'idle',
    states: {
      idle: {
        on: {
          RESERVE: ({ context, actions }, enqueue) => {
            const attempt = context.attempt + 1;
            const start = { orderId: context.orderId, attempt };
            enqueue(
              actions.sendClusterMessage,
              reservationHost.target(
                reservationId(context.orderId, attempt),
                { type: 'BEGIN' },
                { start }
              )
            );
            return { target: 'reserving', context: { attempt } };
          }
        }
      },
      reserving: {
        on: {
          CANCEL: ({ context, actions }, enqueue) => {
            enqueue(
              actions.sendClusterMessage,
              reservationHost.target(
                reservationId(context.orderId, context.attempt),
                { type: 'CANCEL' },
                { start: context }
              )
            );
            return { target: 'cancelling' };
          },
          RESERVED: ({ context, event }) =>
            event.attempt === context.attempt
              ? { target: 'confirmed' }
              : undefined
        }
      },
      cancelling: {
        on: {
          RELEASED: ({ context, event }) =>
            event.attempt === context.attempt ? { target: 'idle' } : undefined,
          RESERVED: ({ context, event }) =>
            event.attempt === context.attempt
              ? { target: 'confirmed' }
              : undefined
        }
      },
      confirmed: { type: 'final' }
    }
  })
});

function reservationResult(
  context: typeof reservationInput.Type,
  type: 'RESERVED' | 'RELEASED'
): Parameters<typeof sendClusterMessage>[0] {
  return orderHost.target(context.orderId, {
    type,
    attempt: context.attempt
  });
}
