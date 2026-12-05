import * as SqliteClient from '@effect/sql-sqlite-node/SqliteClient';
import { Effect, Layer, ManagedRuntime } from 'effect';
import {
  EntityAddress,
  EntityId,
  EntityType,
  MessageStorage,
  Sharding
} from 'effect/cluster';
import { SqlClient } from 'effect/sql';
import { ClusterCheckpointStore } from '../../src/cluster-host.ts';
import { clusterCheckpointSqlLayer } from '../../src/cluster-host-sql.ts';
import {
  orderHost,
  reservationHost,
  reservationId
} from '../../src/cluster-order.ts';
import {
  DurableDelivery,
  deliverRpc,
  saveClusterRequest
} from '../../src/cluster-schema.ts';
import { clusterRunner } from './cluster-runner.ts';

export type Command =
  | { type: 'start' }
  | { type: 'reserve'; attempt: number }
  | { type: 'cancel' }
  | { type: 'confirm'; attempt: number }
  | { type: 'late' };

export type Observation =
  | { type: 'ready' }
  | { type: 'started' }
  | { type: 'cancellationRequested' }
  | { type: 'resultQueued' }
  | { type: 'reserved'; attempt: number }
  | { type: 'childPending' }
  | { type: 'childCommitted' }
  | { type: 'parentCommitted' }
  | { type: 'error'; error: string };

const [filename, port, mode] = process.argv.slice(2);
const observe = (message: Observation) => process.send?.(message);

const checkpoints = Layer.effect(
  ClusterCheckpointStore,
  Effect.gen(function* () {
    const store = yield* ClusterCheckpointStore;
    const sql = yield* SqlClient.SqlClient;
    return {
      ...store,
      load: (type, id) => {
        if (mode === 'queued' && type === 'XStateReservation') {
          return Effect.sync(() => observe({ type: 'childPending' })).pipe(
            Effect.andThen(Effect.never)
          );
        }
        return store.load(type, id);
      },
      commit: (type, id, expected, next) =>
        store.commit(type, id, expected, next).pipe(
          Effect.tap(() => {
            if (
              mode === 'child' &&
              type === 'XStateReservation' &&
              expected === undefined
            ) {
              return sql.afterCommit(
                Effect.sync(() => observe({ type: 'childCommitted' })).pipe(
                  Effect.andThen(Effect.never)
                )
              );
            }
            if (
              mode === 'parent' &&
              type === 'XStateOrder' &&
              next.checkpoint.snapshot.status === 'done'
            ) {
              return sql.afterCommit(
                Effect.sync(() => observe({ type: 'parentCommitted' })).pipe(
                  Effect.andThen(Effect.never)
                )
              );
            }
            return Effect.void;
          })
        )
    };
  })
).pipe(Layer.provide(clusterCheckpointSqlLayer));

const holdResult = Layer.effect(
  MessageStorage.MessageStorage,
  Effect.gen(function* () {
    const storage = yield* MessageStorage.MessageStorage;
    const sql = yield* SqlClient.SqlClient;
    return {
      ...storage,
      saveRequest: (message) =>
        storage.saveRequest(message).pipe(
          Effect.tap(() => {
            if (
              mode !== 'holdResult' ||
              message.envelope.tag !== 'Deliver' ||
              message.envelope.address.entityType !== 'XStateOrder'
            )
              return Effect.void;
            return sql`
          UPDATE cluster_messages SET deliver_at = ${Date.now() + 5000}
          WHERE id = ${String(message.envelope.requestId)}
        `.pipe(
              Effect.asVoid,
              Effect.orDie,
              Effect.andThen(
                sql.afterCommit(
                  Effect.sync(() => observe({ type: 'resultQueued' }))
                )
              )
            );
          })
        )
    };
  })
);
const runtime = ManagedRuntime.make(
  Layer.merge(orderHost.toLayer(), reservationHost.toLayer()).pipe(
    Layer.provide(Layer.merge(checkpoints, holdResult)),
    Layer.provideMerge(clusterRunner(Number(port), ['default', 'inventory'])),
    Layer.provide(SqliteClient.layer({ filename, busyTimeout: '5 seconds' }))
  )
);
const reportError = (error: unknown) =>
  observe({ type: 'error', error: String(error) });

const handle = Effect.fn(function* (command: Command) {
  const order = (yield* orderHost.client)('order');
  switch (command.type) {
    case 'start':
      yield* order.start({ orderId: 'order' });
      observe({ type: 'started' });
      return;
    case 'reserve':
      yield* order.send(`reserve-${command.attempt}`, { type: 'RESERVE' });
      observe({ type: 'reserved', attempt: command.attempt });
      return;
    case 'cancel':
      yield* order.send('cancel-1', { type: 'CANCEL' });
      observe({ type: 'cancellationRequested' });
      return;
    case 'confirm': {
      const reservation = (yield* reservationHost.client)(
        reservationId('order', command.attempt)
      );
      yield* reservation.send('confirm', { type: 'CONFIRM' });
      return;
    }
    case 'late': {
      const storage = yield* MessageStorage.MessageStorage;
      const sharding = yield* Sharding.Sharding;
      const target = orderHost.target('order', {
        type: 'RESERVED',
        attempt: 1
      });
      const entityId = EntityId.make(target.entityId);
      yield* saveClusterRequest({
        rpc: deliverRpc,
        tag: deliverRpc._tag,
        payload: new DurableDelivery({
          messageId: 'old-reservation-result',
          event: target.event
        }),
        address: EntityAddress.make({
          entityId,
          entityType: EntityType.make(target.entityType),
          shardId: sharding.getShardId(entityId, target.shardGroup)
        }),
        storage,
        sharding
      });
    }
  }
});

process.on('message', (command: Command) => {
  void runtime.runPromise(handle(command)).catch(reportError);
});
void runtime
  .runPromise(Effect.void)
  .then(() => observe({ type: 'ready' }))
  .catch(reportError);
