import * as NodeClusterSocket from '@effect/platform-node/NodeClusterSocket';
import * as SqliteClient from '@effect/sql-sqlite-node/SqliteClient';
import { Effect, Layer, ManagedRuntime, Option } from 'effect';
import { RunnerAddress } from 'effect/cluster';
import { SqlClient } from 'effect/sql';
import {
  ClusterWorkflow,
  workflowLayer,
  type WorkflowStore
} from '../../src/cluster.ts';

export type Observation =
  | { type: 'ready' }
  | { type: 'work'; jobId: string }
  | { type: 'timer'; at: number; delay: number }
  | { type: 'commit'; state: unknown; at: number; result: unknown }
  | { type: 'error'; error: string };

const [filename, port, workMode, delay] = process.argv.slice(2);
const observe = (observation: Observation) => process.send!(observation);

const workflow = Layer.unwrap(
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      CREATE TABLE IF NOT EXISTS xstate_workflows (
        id TEXT PRIMARY KEY,
        revision INTEGER NOT NULL,
        record TEXT NOT NULL
      )
    `;
    const store: WorkflowStore = {
      async load(id) {
        const [row] = await Effect.runPromise(
          sql<{
            record: string;
          }>`SELECT record FROM xstate_workflows WHERE id = ${id}`
        );
        return row && JSON.parse(row.record);
      },
      async commit(id, expected, next) {
        const revision = next.checkpoint.nextTransitionIndex;
        const record = JSON.stringify(next);
        const rows = await Effect.runPromise(
          expected === undefined
            ? sql`
                INSERT INTO xstate_workflows (id, revision, record)
                VALUES (${id}, ${revision}, ${record})
                ON CONFLICT (id) DO NOTHING RETURNING revision
              `
            : sql`
                UPDATE xstate_workflows SET revision = ${revision}, record = ${record}
                WHERE id = ${id} AND revision = ${expected} RETURNING revision
              `
        );
        if (rows.length !== 1) throw new Error('Checkpoint revision changed.');
        const snapshot = next.checkpoint.snapshot as {
          value?: unknown;
          context?: { result?: unknown };
        };
        observe({
          type: 'commit',
          state: snapshot.value,
          result: snapshot.context?.result,
          at: Date.now()
        });
      }
    };
    return workflowLayer({
      store,
      completionDelay: Number(delay),
      work: (jobId) =>
        Effect.sync(() => observe({ type: 'work', jobId })).pipe(
          Effect.andThen(
            workMode === 'block' ? Effect.never : Effect.succeed('receipt')
          )
        ),
      clock: {
        now: Date.now,
        schedule(delay, fire) {
          observe({ type: 'timer', at: Date.now(), delay });
          const timer = setTimeout(fire, delay);
          return () => clearTimeout(timer);
        }
      }
    });
  })
);

const runtime = ManagedRuntime.make(
  workflow.pipe(
    Layer.provideMerge(
      NodeClusterSocket.layer({
        storage: 'sql',
        shardingConfig: {
          runnerAddress: Option.some(
            RunnerAddress.make('127.0.0.1', Number(port))
          ),
          shardsPerGroup: 1,
          shardLockRefreshInterval: '200 millis',
          shardLockExpiration: '800 millis',
          entityMessagePollInterval: '100 millis',
          refreshAssignmentsInterval: '100 millis',
          runnerHealthCheckInterval: '100 millis'
        }
      })
    ),
    Layer.provide(SqliteClient.layer({ filename, busyTimeout: '5 seconds' }))
  )
);

function reportError(error: unknown) {
  observe({
    type: 'error',
    error:
      error instanceof Error ? (error.stack ?? error.message) : String(error)
  });
}

process.once('message', (jobId: string) => {
  void runtime
    .runPromise(
      Effect.flatMap(ClusterWorkflow.client, (client) =>
        client(jobId).Run({ requestId: 'start-1' }, { discard: true })
      )
    )
    .catch(reportError);
});
void runtime
  .runPromise(Effect.void)
  .then(() => observe({ type: 'ready' }))
  .catch(reportError);
