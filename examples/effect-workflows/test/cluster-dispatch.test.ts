// @vitest-environment node
import * as SqliteClient from '@effect/sql-sqlite-node/SqliteClient';
import { Effect, Layer, ManagedRuntime } from 'effect';
import { SqlClient } from 'effect/sql';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dispatchHost, ledgerHost } from '../src/cluster-dispatch.ts';
import {
  ClusterCheckpointStore,
  type ClusterCheckpoint
} from '../src/cluster-host.ts';
import { clusterCheckpointSqlLayer } from '../src/cluster-host-sql.ts';
import type {
  Command,
  Observation
} from './fixtures/cluster-dispatch-worker.ts';
import { freePort, openClusterWorker } from './fixtures/cluster-process.ts';

it('rolls back the checkpoint and outgoing message together, then deduplicates replay after a crash', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'xstate-cluster-dispatch-'));
  const filename = join(directory, 'cluster.sqlite');
  const reader = ManagedRuntime.make(
    clusterCheckpointSqlLayer.pipe(
      Layer.provideMerge(
        SqliteClient.layer({ filename, busyTimeout: '5 seconds' })
      )
    )
  );
  const dispatch = dispatchHost.read('dispatch');
  const ledger = ledgerHost.read('ledger');
  const deliveries = Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    return yield* sql<{ id: string; processed: number; shard_id: string }>`
      SELECT CAST(id AS TEXT) AS id, processed, shard_id
      FROM cluster_messages WHERE tag = 'Deliver'
    `;
  });
  const workers: ReturnType<typeof openClusterWorker<Command, Observation>>[] =
    [];
  async function startWorker(mode: string) {
    const worker = openClusterWorker<Command, Observation>(
      './cluster-dispatch-worker.ts',
      [filename, String(await freePort()), mode]
    );
    workers.push(worker);
    await worker.waitFor('ready');
    return worker;
  }

  try {
    const first = await startWorker('rollback');
    first.send({ type: 'start' });
    await first.waitFor('started');
    const before = await reader.runPromise(dispatch.snapshot);
    const ledgerBefore = await reader.runPromise(ledger.snapshot);
    expect(before?.snapshot.status).toBe('active');
    expect(ledgerBefore?.snapshot).toMatchObject({ context: { count: 0 } });

    first.send({ type: 'dispatch' });
    await first.waitFor('beforeCommit');
    expect(await reader.runPromise(dispatch.snapshot)).toEqual(before);
    expect(await reader.runPromise(deliveries)).toEqual([]);
    await first.kill();
    expect(first.child.signalCode).toBe('SIGKILL');
    expect(await reader.runPromise(ledger.snapshot)).toEqual(ledgerBefore);
    expect(await reader.runPromise(dispatch.snapshot)).toEqual(before);
    expect(await reader.runPromise(deliveries)).toEqual([]);

    const second = await startWorker('unacknowledged');
    await second.waitFor('beforeReply');
    const committed = await reader.runPromise(dispatch.snapshot);
    expect(committed?.snapshot.status).toBe('done');
    const applied = await reader.runPromise(ledger.snapshot);
    expect(applied?.snapshot).toMatchObject({ context: { count: 1 } });
    const pending = await reader.runPromise(deliveries);
    expect(pending).toHaveLength(1);
    expect(pending[0].processed).toBe(0);
    expect(pending[0].shard_id).toBe('ledger:1');
    await second.kill();
    expect(second.child.signalCode).toBe('SIGKILL');

    const third = await startWorker('normal');
    third.send({ type: 'observeReply', id: pending[0].id });
    expect((await third.waitFor('reply')).value).toEqual({
      _tag: 'Success',
      value: applied?.nextTransitionIndex
    });
    expect(await reader.runPromise(ledger.snapshot)).toEqual(applied);
    expect(await reader.runPromise(deliveries)).toEqual([
      { ...pending[0], processed: 1 }
    ]);

    third.send({ type: 'dispatch' });
    expect((await third.waitFor('dispatched')).revision).toBe(
      committed?.nextTransitionIndex
    );
    expect(await reader.runPromise(dispatch.snapshot)).toEqual(committed);
    expect(await reader.runPromise(deliveries)).toHaveLength(1);
  } finally {
    await Promise.all(workers.map((worker) => worker.kill()));
    await reader.dispose();
    await rm(directory, { recursive: true, force: true });
  }
}, 120_000);

it('returns a terminal failed delivery without changing an unstarted recipient', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'xstate-cluster-dispatch-'));
  const filename = join(directory, 'cluster.sqlite');
  const reader = ManagedRuntime.make(
    clusterCheckpointSqlLayer.pipe(
      Layer.provideMerge(
        SqliteClient.layer({ filename, busyTimeout: '5 seconds' })
      )
    )
  );
  const ledger = ledgerHost.read('ledger');
  const deliveries = Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    return yield* sql<{ id: string; processed: number }>`
      SELECT CAST(id AS TEXT) AS id, processed
      FROM cluster_messages WHERE tag = 'Deliver'
    `;
  });
  const worker = openClusterWorker<Command, Observation>(
    './cluster-dispatch-worker.ts',
    [filename, String(await freePort()), 'normal']
  );

  try {
    await worker.waitFor('ready');
    expect(await reader.runPromise(ledger.snapshot)).toBeUndefined();

    worker.send({ type: 'startDispatch' });
    await worker.waitFor('started');
    worker.send({ type: 'dispatch' });
    await worker.waitFor('dispatched');

    await vi.waitFor(async () => {
      expect(await reader.runPromise(deliveries)).toHaveLength(1);
    });
    const [delivery] = await reader.runPromise(deliveries);
    worker.send({ type: 'observeReply', id: delivery.id });
    const reply = await worker.waitFor('reply');
    expect(reply.value).toMatchObject({ _tag: 'Failure' });
    expect(JSON.stringify(reply.value)).toContain(
      'The workflow has not started.'
    );

    expect(await reader.runPromise(ledger.snapshot)).toBeUndefined();
    expect(await reader.runPromise(deliveries)).toEqual([
      { ...delivery, processed: 1 }
    ]);
  } finally {
    await worker.kill();
    await reader.dispose();
    await rm(directory, { recursive: true, force: true });
  }
}, 120_000);

it('requires the checkpoint transaction and rejects stale revisions', async () => {
  const runtime = ManagedRuntime.make(
    clusterCheckpointSqlLayer.pipe(
      Layer.provideMerge(SqliteClient.layer({ filename: ':memory:' }))
    )
  );
  try {
    await runtime.runPromise(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const store = yield* ClusterCheckpointStore;
        const initial: ClusterCheckpoint = {
          version: '1',
          checkpoint: {
            snapshot: { status: 'active', output: undefined, error: undefined },
            nextTransitionIndex: 1,
            inbox: []
          },
          receipts: { start: 1 }
        };
        const insert = store.commit('Type', 'entity', undefined, initial);
        expect(String(yield* Effect.flip(insert))).toContain(
          'shared SQL client'
        );
        expect(yield* store.load('Type', 'entity')).toBeUndefined();

        yield* sql.withTransaction(insert);
        const next = {
          ...initial,
          checkpoint: { ...initial.checkpoint, nextTransitionIndex: 2 }
        };
        const update = store.commit('Type', 'entity', 1, next);
        yield* sql.withTransaction(update);
        expect(
          String(yield* Effect.flip(sql.withTransaction(update)))
        ).toContain('Checkpoint revision changed.');
        expect(
          (yield* store.load('Type', 'entity'))?.checkpoint.nextTransitionIndex
        ).toBe(2);
      })
    );
  } finally {
    await runtime.dispose();
  }
});
