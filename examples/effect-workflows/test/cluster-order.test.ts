// @vitest-environment node
import * as SqliteClient from '@effect/sql-sqlite-node/SqliteClient';
import { Effect, Layer, ManagedRuntime } from 'effect';
import { SqlClient } from 'effect/sql';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { clusterCheckpointSqlLayer } from '../src/cluster-host-sql.ts';
import {
  orderHost,
  reservationHost,
  reservationId
} from '../src/cluster-order.ts';
import type { Command, Observation } from './fixtures/cluster-order-worker.ts';
import { freePort, openClusterWorker } from './fixtures/cluster-process.ts';

it('replays child start and completion safely and rejects results from cancelled reservations', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'xstate-cluster-order-'));
  const filename = join(directory, 'cluster.sqlite');
  const reader = ManagedRuntime.make(
    clusterCheckpointSqlLayer.pipe(
      Layer.provideMerge(
        SqliteClient.layer({ filename, busyTimeout: '5 seconds' })
      )
    )
  );
  const order = orderHost.read('order');
  const firstReservation = reservationHost.read(reservationId('order', 1));
  const secondReservation = reservationHost.read(reservationId('order', 2));
  const deliveries = (type: string, id: string) =>
    reader.runPromise(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        return yield* sql<{ processed: number }>`
        SELECT processed FROM cluster_messages
        WHERE entity_type = ${type} AND entity_id = ${id} AND tag = 'Deliver'
        ORDER BY id
      `;
      })
    );
  const workers: ReturnType<typeof openClusterWorker<Command, Observation>>[] =
    [];
  async function startWorker(mode: string) {
    const worker = openClusterWorker<Command, Observation>(
      './cluster-order-worker.ts',
      [filename, String(await freePort()), mode]
    );
    workers.push(worker);
    await worker.waitFor('ready');
    return worker;
  }

  try {
    const first = await startWorker('queued');
    first.send({ type: 'start' });
    await first.waitFor('started');
    first.send({ type: 'reserve', attempt: 1 });
    await first.waitFor('childPending');
    const orderWithChild = await reader.runPromise(order.snapshot);
    expect(await reader.runPromise(firstReservation.snapshot)).toBeUndefined();
    expect(
      await deliveries('XStateReservation', reservationId('order', 1))
    ).toEqual([{ processed: 0 }]);
    await first.kill();

    const startingChild = await startWorker('child');
    await startingChild.waitFor('childCommitted');
    const started = await reader.runPromise(firstReservation.snapshot);
    expect(orderWithChild?.snapshot).toMatchObject({
      value: { reserving: 'waiting' },
      context: { attempt: 1 },
      children: { reservation: { src: 'remoteReservation' } }
    });
    expect(started?.snapshot).toMatchObject({
      value: 'reserving',
      context: { starts: 1 }
    });
    expect(
      await deliveries('XStateReservation', reservationId('order', 1))
    ).toEqual([{ processed: 0 }]);
    await startingChild.kill();

    const second = await startWorker('parent');
    await vi.waitFor(
      async () => {
        expect(
          await deliveries('XStateReservation', reservationId('order', 1))
        ).toEqual([{ processed: 1 }]);
      },
      { timeout: 8000 }
    );
    expect(await reader.runPromise(firstReservation.snapshot)).toEqual(started);
    second.send({ type: 'cancel' });
    await vi.waitFor(
      async () => {
        expect(
          (await reader.runPromise(firstReservation.snapshot))?.snapshot
        ).toMatchObject({ value: 'cancelled' });
      },
      { timeout: 8000 }
    );
    await vi.waitFor(
      async () => {
        expect(
          (await reader.runPromise(order.snapshot))?.snapshot
        ).toMatchObject({ value: 'idle' });
      },
      { timeout: 8000 }
    );
    second.send({ type: 'reserve', attempt: 2 });
    await second.waitFor('reserved', ({ attempt }) => attempt === 2);
    const replacement = await reader.runPromise(order.snapshot);
    expect(replacement?.snapshot).toMatchObject({
      value: { reserving: 'waiting' },
      context: { attempt: 2 }
    });

    second.send({ type: 'late' });
    await vi.waitFor(
      async () => {
        expect(await deliveries('XStateOrder', 'order')).toEqual([
          { processed: 1 },
          { processed: 1 }
        ]);
      },
      { timeout: 8000 }
    );
    expect(await reader.runPromise(order.snapshot)).toEqual(replacement);

    await vi.waitFor(
      async () => {
        expect(
          (await reader.runPromise(secondReservation.snapshot))?.snapshot
        ).toMatchObject({ value: 'reserving' });
      },
      { timeout: 8000 }
    );
    second.send({ type: 'confirm', attempt: 2 });
    await second.waitFor('parentCommitted');
    const completed = await reader.runPromise(order.snapshot);
    expect(completed?.snapshot).toMatchObject({
      value: 'confirmed',
      output: 2
    });
    expect(completed?.snapshot).toHaveProperty('children', {});
    expect(await deliveries('XStateOrder', 'order')).toEqual([
      { processed: 1 },
      { processed: 1 },
      { processed: 0 }
    ]);
    await second.kill();

    await startWorker('normal');
    await vi.waitFor(
      async () => {
        expect(await deliveries('XStateOrder', 'order')).toEqual([
          { processed: 1 },
          { processed: 1 },
          { processed: 1 }
        ]);
      },
      { timeout: 8000 }
    );
    expect(await reader.runPromise(order.snapshot)).toEqual(completed);
    expect(
      await deliveries('XStateReservation', reservationId('order', 2))
    ).toEqual([{ processed: 1 }]);
  } finally {
    await Promise.all(workers.map((worker) => worker.kill()));
    await reader.dispose();
    await rm(directory, { recursive: true, force: true });
  }
}, 120_000);

it('waits for the committed confirmation when cancellation arrives before its result', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'xstate-cluster-order-race-'));
  const filename = join(directory, 'cluster.sqlite');
  const reader = ManagedRuntime.make(
    clusterCheckpointSqlLayer.pipe(
      Layer.provide(SqliteClient.layer({ filename, busyTimeout: '5 seconds' }))
    )
  );
  const worker = openClusterWorker<Command, Observation>(
    './cluster-order-worker.ts',
    [filename, String(await freePort()), 'holdResult']
  );
  const order = orderHost.read('order');
  const read = () => reader.runPromise(order.snapshot);
  try {
    await worker.waitFor('ready');
    worker.send({ type: 'start' });
    await worker.waitFor('started');
    worker.send({ type: 'reserve', attempt: 1 });
    await worker.waitFor('reserved');
    const child = reservationHost.read(reservationId('order', 1));
    await vi.waitFor(
      async () => {
        expect(
          (await reader.runPromise(child.snapshot))?.snapshot
        ).toMatchObject({ value: 'reserving' });
      },
      { timeout: 8000 }
    );
    worker.send({ type: 'confirm', attempt: 1 });
    await worker.waitFor('resultQueued');
    worker.send({ type: 'cancel' });
    await worker.waitFor('cancellationRequested');
    expect((await read())?.snapshot).toMatchObject({
      value: { reserving: 'cancelling' }
    });
    expect((await reader.runPromise(child.snapshot))?.snapshot).toMatchObject({
      value: 'reserved'
    });
    await vi.waitFor(
      async () => {
        expect((await read())?.snapshot).toMatchObject({
          value: 'confirmed',
          output: 1
        });
      },
      { timeout: 8000 }
    );
  } finally {
    await worker.kill();
    await reader.dispose();
    await rm(directory, { recursive: true, force: true });
  }
}, 60_000);
