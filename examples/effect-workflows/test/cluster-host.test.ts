// @vitest-environment node
import * as SqliteClient from '@effect/sql-sqlite-node/SqliteClient';
import { Effect, Layer, ManagedRuntime, Stream } from 'effect';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { approvalHost } from '../src/cluster-approval.ts';
import { clusterCheckpointSqlLayer } from '../src/cluster-host-sql.ts';
import type {
  Command,
  Observation
} from './fixtures/cluster-approval-worker.ts';
import { freePort, openClusterWorker } from './fixtures/cluster-process.ts';

const openWorker = (database: string, port: number, delay: number) =>
  openClusterWorker<Command, Observation>('./cluster-approval-worker.ts', [
    database,
    String(port),
    String(delay)
  ]);

it('commits typed events and reads a timer result across worker replacement without waking the entity', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'xstate-cluster-host-'));
  const filename = join(directory, 'cluster.sqlite');
  // The reader has SQL access and no Sharding service.
  const reader = ManagedRuntime.make(
    clusterCheckpointSqlLayer.pipe(
      Layer.provide(SqliteClient.layer({ filename, busyTimeout: '5 seconds' }))
    )
  );
  const approval = approvalHost().read('approval');
  const readSnapshot = () => reader.runPromise(approval.snapshot);
  let first: ReturnType<typeof openWorker> | undefined;
  let second: ReturnType<typeof openWorker> | undefined;
  const abort = new AbortController();
  try {
    const delay = 13_000;
    first = openWorker(filename, await freePort(), delay);
    await first.waitFor('ready');
    const changes: number[] = [];
    const watch = reader.runPromise(
      Stream.runForEach(approval.changes, (checkpoint) =>
        Effect.sync(() => {
          changes.push(checkpoint.nextTransitionIndex);
        })
      ),
      { signal: abort.signal }
    );
    const result = reader.runPromise(approval.join, { signal: abort.signal });
    void Promise.all([watch, result]).catch(() => {});

    expect(await readSnapshot()).toBeUndefined();
    first.send({ type: 'approve', requestId: 'approve-1', reviewer: 'Ada' });
    expect((await first.waitFor('rejected')).error).toContain(
      'The workflow has not started.'
    );
    expect(await readSnapshot()).toBeUndefined();

    first.send({ type: 'start', reviewId: 'review-7' });
    const started = await first.waitFor('started');
    expect((await readSnapshot())?.nextTransitionIndex).toBe(started.revision);
    await vi.waitFor(() => expect(changes).toEqual([started.revision]));

    first.send({ type: 'approve', requestId: 'invalid', reviewer: '' });
    await first.waitFor(
      'rejected',
      ({ error }) => !error.includes('The workflow has not started.')
    );
    expect((await readSnapshot())?.nextTransitionIndex).toBe(started.revision);

    first.send({ type: 'approve', requestId: 'approve-1', reviewer: 'Ada' });
    const accepted = await first.waitFor('approved');
    const waiting = await readSnapshot();
    expect(waiting?.nextTransitionIndex).toBe(accepted.revision);
    const timer = waiting?.snapshot.timers?.[0];
    if (timer?.scheduledAt === undefined)
      throw new Error('Expected a persisted timer.');
    const deadline = timer.scheduledAt + timer.delay;
    expect(timer.delay).toBe(delay);

    first.send({ type: 'observeEviction' });
    await first.waitFor('evicted');
    const port = await freePort();
    await first.kill();
    second = openWorker(filename, port, 500);
    await second.waitFor('ready');
    expect(Date.now()).toBeLessThan(deadline);
    await expect(result).resolves.toEqual({
      reviewId: 'review-7',
      reviewer: 'Ada'
    });
    expect(Date.now()).toBeGreaterThanOrEqual(deadline);
    await watch;
    const final = await readSnapshot();
    expect(final?.snapshot.status).toBe('done');
    expect(changes).toEqual([
      started.revision,
      accepted.revision,
      final?.nextTransitionIndex
    ]);

    second.send({ type: 'approve', requestId: 'approve-1', reviewer: 'Ada' });
    expect(await second.waitFor('approved')).toEqual(accepted);
    expect((await readSnapshot())?.nextTransitionIndex).toBe(
      final?.nextTransitionIndex
    );
  } finally {
    abort.abort();
    await Promise.all([first?.kill(), second?.kill(), reader.dispose()]);
    await rm(directory, { recursive: true, force: true });
  }
}, 120_000);
