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

const outcome = Schema.Union([reserved, released]);
const reservationSnapshot = Schema.Struct({ context: reservationInput });
const readReservationInput = (snapshot: unknown) =>
  Schema.decodeUnknownSync(reservationSnapshot)(snapshot).context;

// The parent persists this actor's input. The Cluster host runs the real
// reservation on its own shard and delivers the result to this invocation.
const remoteReservation = setup({
  schemas: {
    input: types<typeof reservationInput.Type>(),
    context: types<typeof reservationInput.Type>(),
    output: types<typeof outcome.Type>()
  }
}).createMachine({
  context: ({ input }) => input,
  initial: 'pending',
  states: { pending: {} }
});

function reservationCommand(
  input: typeof reservationInput.Type,
  type: 'BEGIN' | 'CANCEL'
) {
  return reservationHost.target(
    reservationId(input.orderId, input.attempt),
    { type },
    { start: input }
  );
}

export const orderHost = createClusterHost({
  type: orderType,
  input: orderInput,
  event: orderEvent,
  output: Schema.Int,
  invocation: {
    id: 'reservation',
    source: 'remoteReservation',
    start: (input) =>
      reservationCommand(
        Schema.decodeUnknownSync(reservationInput)(input),
        'BEGIN'
      ),
    cancel: (snapshot) =>
      reservationCommand(readReservationInput(snapshot), 'CANCEL'),
    completion: (event, snapshot) => {
      if (
        (event.type === 'RESERVED' || event.type === 'RELEASED') &&
        event.attempt === readReservationInput(snapshot).attempt
      ) {
        return { output: event };
      }
      return undefined;
    }
  },
  machine: setup({
    actors: { remoteReservation },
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
    version: '2',
    context: ({ input }) => ({ ...input, attempt: 0 }),
    output: ({ context }) => context.attempt,
    initial: 'idle',
    states: {
      idle: {
        on: {
          RESERVE: ({ context }) => ({
            target: 'reserving',
            context: { attempt: context.attempt + 1 }
          })
        }
      },
      reserving: {
        invoke: {
          id: 'reservation',
          src: 'remoteReservation',
          input: ({ context }) => context,
          onDone: ({ event }) =>
            event.output.type === 'RESERVED'
              ? { target: 'confirmed' }
              : { target: 'idle' }
        },
        initial: 'waiting',
        states: {
          waiting: {
            on: {
              CANCEL: ({ context, actions }, enqueue) => {
                enqueue(
                  actions.sendClusterMessage,
                  reservationCommand(context, 'CANCEL')
                );
                return { target: 'cancelling' };
              }
            }
          },
          cancelling: {}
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
