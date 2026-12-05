import * as SqliteClient from '@effect/sql-sqlite-node/SqliteClient';
import { Effect, Layer, ManagedRuntime } from 'effect';
import { Sharding } from 'effect/cluster';
import { approvalHost } from '../../src/cluster-approval.ts';
import { clusterCheckpointSqlLayer } from '../../src/cluster-host-sql.ts';
import { clusterRunner } from './cluster-runner.ts';

export type Command =
  | { type: 'start'; reviewId: string }
  | { type: 'approve'; requestId: string; reviewer: string }
  | { type: 'observeEviction' };

export type Observation =
  | { type: 'ready' }
  | { type: 'evicted' }
  | { type: 'started'; revision: number }
  | { type: 'approved'; revision: number }
  | { type: 'rejected'; error: string }
  | { type: 'error'; error: string };

const [filename, port, delay] = process.argv.slice(2);
const host = approvalHost(Number(delay));
const runtime = ManagedRuntime.make(
  host
    .toLayer({ maxIdleTime: '20 millis' })
    .pipe(
      Layer.provideMerge(clusterCheckpointSqlLayer),
      Layer.provideMerge(clusterRunner(Number(port))),
      Layer.provide(SqliteClient.layer({ filename, busyTimeout: '5 seconds' }))
    )
);
const observe = (message: Observation) => process.send?.(message);
const reportError = (error: unknown) =>
  observe({ type: 'error', error: String(error) });

const handle = Effect.fn(function* (command: Command) {
  if (command.type === 'observeEviction') {
    const sharding = yield* Sharding.Sharding;
    while ((yield* sharding.activeEntityCount) !== 0) {
      yield* Effect.sleep('50 millis');
    }
    observe({ type: 'evicted' });
    return;
  }
  const client = (yield* host.client)('approval');
  if (command.type === 'start') {
    const revision = yield* client.start({ reviewId: command.reviewId });
    observe({ type: 'started', revision });
    return;
  }
  yield* client
    .send(command.requestId, { type: 'APPROVE', reviewer: command.reviewer })
    .pipe(
      Effect.match({
        onFailure: (error) =>
          observe({ type: 'rejected', error: String(error) }),
        onSuccess: (revision) => observe({ type: 'approved', revision })
      })
    );
});

process.on('message', (command: Command) => {
  void runtime.runPromise(handle(command)).catch(reportError);
});
void runtime
  .runPromise(Effect.void)
  .then(() => observe({ type: 'ready' }))
  .catch(reportError);
