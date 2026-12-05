import { Effect, Layer, Option } from 'effect';
import { SqlClient } from 'effect/sql';
import {
  ClusterCheckpointStore,
  type ClusterCheckpoint
} from './cluster-host.ts';

/** Run this DDL at deployment time when workers use a restricted SQL role. */
export const clusterCheckpointMigrations = Layer.effectDiscard(
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      CREATE TABLE IF NOT EXISTS xstate_cluster_checkpoints (
        entity_type TEXT NOT NULL,
        entity_id TEXT NOT NULL,
        revision INTEGER NOT NULL,
        record TEXT NOT NULL,
        PRIMARY KEY (entity_type, entity_id)
      )
    `;
  })
);

export const clusterCheckpointStorage = Layer.effect(
  ClusterCheckpointStore,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    return {
      load: (type, id) =>
        sql<{ record: string }>`
          SELECT record FROM xstate_cluster_checkpoints
          WHERE entity_type = ${type} AND entity_id = ${id}
        `.pipe(
          Effect.map(
            ([row]): ClusterCheckpoint | undefined =>
              row && JSON.parse(row.record)
          )
        ),
      commit: (type, id, expected, next) =>
        Effect.gen(function* () {
          if (
            Option.isNone(yield* Effect.serviceOption(sql.transactionService))
          ) {
            return yield* Effect.fail(
              new Error(
                'Checkpoint writes require a transaction on the shared SQL client.'
              )
            );
          }
          const revision = next.checkpoint.nextTransitionIndex;
          const record = JSON.stringify(next);
          const rows = yield* expected === undefined
            ? sql`
                INSERT INTO xstate_cluster_checkpoints (entity_type, entity_id, revision, record)
                VALUES (${type}, ${id}, ${revision}, ${record})
                ON CONFLICT (entity_type, entity_id) DO NOTHING RETURNING revision
              `
            : sql`
                UPDATE xstate_cluster_checkpoints SET revision = ${revision}, record = ${record}
                WHERE entity_type = ${type} AND entity_id = ${id} AND revision = ${expected}
                RETURNING revision
              `;
          if (rows.length !== 1)
            return yield* Effect.fail(
              new Error('Checkpoint revision changed.')
            );
        })
    };
  })
);

/** Use the same SqlClient layer for this store and Cluster message storage. */
export const clusterCheckpointSqlLayer = clusterCheckpointStorage.pipe(
  Layer.provide(clusterCheckpointMigrations)
);
