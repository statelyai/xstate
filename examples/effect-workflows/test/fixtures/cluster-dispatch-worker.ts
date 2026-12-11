import * as SqliteClient from '@effect/sql-sqlite-node/SqliteClient';
import { Effect, Layer, ManagedRuntime } from 'effect';
import { MessageStorage, Snowflake } from 'effect/cluster';
import { SqlClient } from 'effect/sql';
import { dispatchHost, ledgerHost } from '../../src/cluster-dispatch.ts';
import { ClusterCheckpointStore } from '../../src/cluster-host.ts';
import { clusterCheckpointSqlLayer } from '../../src/cluster-host-sql.ts';
import { clusterRunner } from './cluster-runner.ts';

export type Command =
  | { type: 'start' }
  | { type: 'startDispatch' }
  | { type: 'dispatch' }
  | { type: 'observeReply'; id: string };

export type Observation =
  | { type: 'ready' }
  | { type: 'started' }
  | { type: 'beforeCommit' }
  | { type: 'beforeReply' }
  | { type: 'dispatched'; revision: number }
  | { type: 'reply'; value: unknown }
  | { type: 'error'; error: string };

const [filename, port, mode] = process.argv.slice(2);
const observe = (message: Observation) => process.send?.(message);

const messageStorage = Layer.effect(
  MessageStorage.MessageStorage,
  Effect.gen(function* () {
    const storage = yield* MessageStorage.MessageStorage;
    return {
      ...storage,
      saveRequest: (message) =>
        storage
          .saveRequest(message)
          .pipe(
            Effect.tap(() =>
              mode === 'rollback' && message.envelope.tag === 'Deliver'
                ? Effect.sync(() => observe({ type: 'beforeCommit' })).pipe(
                    Effect.andThen(Effect.never)
                  )
                : Effect.void
            )
          )
    };
  })
);

const checkpointStorage = Layer.effect(
  ClusterCheckpointStore,
  Effect.gen(function* () {
    const store = yield* ClusterCheckpointStore;
    const sql = yield* SqlClient.SqlClient;
    return {
      ...store,
      commit: (type, id, expected, next) =>
        store
          .commit(type, id, expected, next)
          .pipe(
            Effect.tap(() =>
              mode === 'unacknowledged' &&
              type === 'XStateLedger' &&
              expected !== undefined
                ? sql.afterCommit(
                    Effect.sync(() => observe({ type: 'beforeReply' })).pipe(
                      Effect.andThen(Effect.never)
                    )
                  )
                : Effect.void
            )
          )
    };
  })
).pipe(Layer.provide(clusterCheckpointSqlLayer));

const runtime = ManagedRuntime.make(
  Layer.merge(dispatchHost.toLayer(), ledgerHost.toLayer()).pipe(
    Layer.provide(Layer.merge(messageStorage, checkpointStorage)),
    Layer.provideMerge(clusterRunner(Number(port), ['default', 'ledger'])),
    Layer.provide(SqliteClient.layer({ filename, busyTimeout: '5 seconds' }))
  )
);
const reportError = (error: unknown) =>
  observe({ type: 'error', error: String(error) });

const handle = Effect.fn(function* (command: Command) {
  switch (command.type) {
    case 'start': {
      yield* (yield* ledgerHost.client)('ledger').start(null);
      yield* (yield* dispatchHost.client)('dispatch').start({
        recipientId: 'ledger'
      });
      observe({ type: 'started' });
      return;
    }
    case 'startDispatch': {
      yield* (yield* dispatchHost.client)('dispatch').start({
        recipientId: 'ledger'
      });
      observe({ type: 'started' });
      return;
    }
    case 'dispatch': {
      const revision = yield* (yield* dispatchHost.client)('dispatch').send(
        'dispatch-1',
        { type: 'DISPATCH' }
      );
      observe({ type: 'dispatched', revision });
      return;
    }
    case 'observeReply': {
      const storage = yield* MessageStorage.MessageStorage;
      const id = Snowflake.Snowflake(command.id);
      for (;;) {
        const replies = yield* storage.repliesForUnfiltered([id]);
        const reply = replies.find((item) => item._tag === 'WithExit');
        if (reply) {
          observe({ type: 'reply', value: reply.exit });
          return;
        }
        yield* Effect.sleep('50 millis');
      }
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
