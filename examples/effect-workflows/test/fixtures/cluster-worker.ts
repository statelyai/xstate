import * as NodeClusterSocket from '@effect/platform-node/NodeClusterSocket';
import * as SqliteClient from '@effect/sql-sqlite-node/SqliteClient';
import { Effect, Layer, ManagedRuntime, Option } from 'effect';
import {
  EntityAddress,
  EntityId,
  MessageStorage,
  RunnerAddress,
  Sharding,
  Snowflake
} from 'effect/cluster';
import { SqlClient } from 'effect/sql';
import {
  ClusterWorkflow,
  workflowLayer,
  type WorkflowStore
} from '../../src/cluster.ts';

type Wake = NonNullable<Parameters<WorkflowStore['commit']>[2]['wake']>;

export type Observation =
  | { type: 'ready' }
  | { type: 'request'; requestId: string }
  | { type: 'reply'; exit: unknown }
  | { type: 'wakeReply'; jobId: string; wake: Wake; exit: unknown }
  | { type: 'wakePresent'; present: boolean }
  | { type: 'rollback'; jobId: string; wake: Wake }
  | { type: 'evicted' }
  | { type: 'work'; jobId: string }
  | { type: 'timer'; at: number; delay: number }
  | {
      type: 'commit';
      jobId: string;
      wake?: Wake;
      state: unknown;
      at: number;
      result: unknown;
      revision: number;
    }
  | { type: 'error'; error: string };

export type Command =
  | { type: 'submit'; jobId: string }
  | { type: 'observeReply'; requestId: string }
  | { type: 'start'; jobId: string }
  | { type: 'change'; jobId: string; action: 'cancel' | 'replace' }
  | { type: 'observeWake'; jobId: string; wake: Wake }
  | { type: 'inspectWake'; jobId: string; wake: Wake }
  | { type: 'observeEviction' };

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
    const messages = yield* MessageStorage.MessageStorage;
    const durableTimers = workMode === 'durable' || workMode === 'rollback';
    const store: WorkflowStore = {
      async load(id) {
        const [row] = await Effect.runPromise(
          sql<{
            record: string;
          }>`SELECT record FROM xstate_workflows WHERE id = ${id}`
        );
        return row && JSON.parse(row.record);
      },
      commit: (id, expected, next) => commit(id, expected, next),
      ...(durableTimers && { commitWithWake: commit })
    };
    async function commit(
      id: string,
      expected: number | undefined,
      next: Parameters<WorkflowStore['commit']>[2],
      wake?: Effect.Effect<void, unknown>
    ) {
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
      const write =
        expected === undefined
          ? sql`
                INSERT INTO xstate_workflows (id, revision, record)
                VALUES (${id}, ${revision}, ${record})
                ON CONFLICT (id) DO NOTHING RETURNING revision
              `
          : sql`
                UPDATE xstate_workflows SET revision = ${revision}, record = ${record}
                WHERE id = ${id} AND revision = ${expected} RETURNING revision
              `;
      const save = Effect.gen(function* () {
        const rows = yield* write;
        if (rows.length !== 1) {
          return yield* Effect.fail(new Error('Checkpoint revision changed.'));
        }
        if (wake) {
          yield* wake;
          if (workMode === 'rollback') {
            if (!next.wake) {
              return yield* Effect.die(
                new Error('Expected the checkpoint to identify its wake-up.')
              );
            }
            observe({ type: 'rollback', jobId: id, wake: next.wake });
            return yield* Effect.fail(
              new Error('Injected failure after the wake write.')
            );
          }
        }
      });
      await Effect.runPromise(wake ? messages.withTransaction(save) : save);
      const view = snapshot as {
        value?: unknown;
        context?: { result?: unknown };
      };
      observe({
        type: 'commit',
        jobId: id,
        wake: next.wake,
        state: view.value,
        result: view.context?.result,
        revision,
        at: Date.now()
      });
    }
    return workflowLayer({
      store,
      completionDelay: Number(delay),
      ...(durableTimers && {
        durableTimerThreshold: 100,
        maxIdleTime: '20 millis' as const
      }),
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

const findRequest = Effect.fn(function* (
  jobId: string,
  tag: string,
  id: string
) {
  const storage = yield* MessageStorage.MessageStorage;
  const entityId = EntityId.make(jobId);
  const shardId = yield* ClusterWorkflow.getShardId(entityId);
  return Option.getOrThrow(
    yield* storage.requestIdForPrimaryKey({
      address: EntityAddress.make({
        entityType: ClusterWorkflow.type,
        entityId,
        shardId
      }),
      tag,
      id
    })
  );
});

const hasRequest = Effect.fn(function* (
  jobId: string,
  tag: string,
  id: string
) {
  const storage = yield* MessageStorage.MessageStorage;
  const entityId = EntityId.make(jobId);
  const shardId = yield* ClusterWorkflow.getShardId(entityId);
  return Option.isSome(
    yield* storage.requestIdForPrimaryKey({
      address: EntityAddress.make({
        entityType: ClusterWorkflow.type,
        entityId,
        shardId
      }),
      tag,
      id
    })
  );
});

const awaitReply = Effect.fn(function* (id: Snowflake.Snowflake) {
  const storage = yield* MessageStorage.MessageStorage;
  for (;;) {
    const replies = yield* storage.repliesForUnfiltered([id]);
    const terminal = replies.find((reply) => reply._tag === 'WithExit');
    if (terminal) return terminal.exit;
    yield* Effect.sleep('50 millis');
  }
});

const handle = Effect.fn(function* (command: Command) {
  switch (command.type) {
    case 'submit': {
      const client = yield* ClusterWorkflow.client;
      const id = 'start-1';
      yield* client(command.jobId).Run({ requestId: id }, { discard: true });
      const requestId = yield* findRequest(command.jobId, 'Run', id);
      observe({ type: 'request', requestId: String(requestId) });
      return;
    }
    case 'start': {
      const client = yield* ClusterWorkflow.client;
      yield* client(command.jobId).Start({ requestId: 'start-1' });
      return;
    }
    case 'change': {
      const client = yield* ClusterWorkflow.client;
      yield* client(command.jobId).ChangeTimer({ action: command.action });
      return;
    }
    case 'observeReply': {
      const exit = yield* awaitReply(Snowflake.Snowflake(command.requestId));
      observe({ type: 'reply', exit });
      return;
    }
    case 'observeWake': {
      const { jobId, wake } = command;
      const id = yield* findRequest(
        jobId,
        'Wake',
        JSON.stringify([wake.occurrence, wake.dueAt])
      );
      const exit = yield* awaitReply(id);
      observe({ type: 'wakeReply', jobId, wake, exit });
      return;
    }
    case 'inspectWake': {
      const { jobId, wake } = command;
      const present = yield* hasRequest(
        jobId,
        'Wake',
        JSON.stringify([wake.occurrence, wake.dueAt])
      );
      observe({ type: 'wakePresent', present });
      return;
    }
    case 'observeEviction': {
      const sharding = yield* Sharding.Sharding;
      while ((yield* sharding.activeEntityCount) !== 0) {
        yield* Effect.sleep('50 millis');
      }
      observe({ type: 'evicted' });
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
