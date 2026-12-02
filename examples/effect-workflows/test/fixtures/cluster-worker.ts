import * as NodeClusterSocket from '@effect/platform-node/NodeClusterSocket';
import * as SqliteClient from '@effect/sql-sqlite-node/SqliteClient';
import { Effect, Layer, ManagedRuntime, Option } from 'effect';
import {
  EntityAddress,
  EntityId,
  MessageStorage,
  RunnerAddress,
  Snowflake
} from 'effect/cluster';
import { SqlClient } from 'effect/sql';
import {
  ClusterWorkflow,
  workflowLayer,
  type WorkflowStore
} from '../../src/cluster.ts';

export type Observation =
  | { type: 'ready' }
  | { type: 'request'; requestId: string }
  | { type: 'reply'; exit: unknown }
  | { type: 'work'; jobId: string }
  | { type: 'timer'; at: number; delay: number }
  | {
      type: 'commit';
      state: unknown;
      at: number;
      result: unknown;
      revision: number;
    }
  | { type: 'error'; error: string };

export type Command =
  | { type: 'submit'; jobId: string }
  | { type: 'observeReply'; requestId: string };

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
        const { checkpoint } = next;
        const { snapshot } = checkpoint;
        const timers = snapshot.timers?.map((timer) =>
          timer.event.type === 'xstate.after'
            ? { ...timer, event: { ...timer.event, delay: timer.delay } }
            : timer
        );
        const record = JSON.stringify(
          workMode === 'legacy' && timers?.length
            ? {
                ...next,
                checkpoint: { ...checkpoint, snapshot: { ...snapshot, timers } }
              }
            : next
        );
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
        const view = snapshot as {
          value?: unknown;
          context?: { result?: unknown };
        };
        observe({
          type: 'commit',
          state: view.value,
          result: view.context?.result,
          revision,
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

const submit = Effect.fn(function* (jobId: string) {
  const client = yield* ClusterWorkflow.client;
  const storage = yield* MessageStorage.MessageStorage;
  const entityId = EntityId.make(jobId);
  const shardId = yield* ClusterWorkflow.getShardId(entityId);
  const address = EntityAddress.make({
    entityType: ClusterWorkflow.type,
    entityId,
    shardId
  });
  const id = 'start-1';
  yield* client(jobId).Run({ requestId: id }, { discard: true });
  const requestId = yield* storage.requestIdForPrimaryKey({
    address,
    tag: 'Run',
    id
  });
  observe({ type: 'request', requestId: String(Option.getOrThrow(requestId)) });
});

const observeReply = Effect.fn(function* (requestId: string) {
  const storage = yield* MessageStorage.MessageStorage;
  const id = Snowflake.Snowflake(requestId);
  for (;;) {
    const replies = yield* storage.repliesForUnfiltered([id]);
    const terminal = replies.find((reply) => reply._tag === 'WithExit');
    if (terminal) {
      observe({ type: 'reply', exit: terminal.exit });
      return;
    }
    yield* Effect.sleep('50 millis');
  }
});

process.once('message', (command: Command) => {
  const result =
    command.type === 'submit'
      ? runtime.runPromise(submit(command.jobId))
      : runtime.runPromise(observeReply(command.requestId));
  void result.catch(reportError);
});
void runtime
  .runPromise(Effect.void)
  .then(() => observe({ type: 'ready' }))
  .catch(reportError);
