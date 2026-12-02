// @vitest-environment node
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Command, Observation } from './fixtures/cluster-worker.ts';

async function freePort() {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('Expected a TCP address.');
  }
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
  return address.port;
}

function openWorker(
  database: string,
  port: number,
  mode: 'block' | 'finish' | 'legacy' | 'durable' | 'rollback',
  delay: number
) {
  const child = fork(
    fileURLToPath(new URL('./fixtures/cluster-worker.ts', import.meta.url)),
    [database, String(port), mode, String(delay)],
    {
      cwd: fileURLToPath(new URL('..', import.meta.url)),
      execArgv: ['--import', 'tsx'],
      stdio: ['ignore', 'pipe', 'pipe', 'ipc']
    }
  );
  const messages: Observation[] = [];
  let output = '';
  let failure: Error | undefined;
  for (const stream of [child.stdout, child.stderr]) {
    stream!.setEncoding('utf8').on('data', (data) => {
      output = (output + data).slice(-4000);
    });
  }
  child.on('message', (message: Observation) => messages.push(message));
  const exited = new Promise<void>((resolve) => {
    child.once('exit', () => resolve());
    child.once('error', (error) => {
      failure = error;
      resolve();
    });
  });

  return {
    child,
    messages,
    send(command: Command) {
      child.send(command);
    },
    async waitFor<T extends Observation['type']>(
      type: T,
      predicate: (message: Extract<Observation, { type: T }>) => boolean = () =>
        true,
      timeout = type === 'ready' ? 45_000 : 12_000
    ) {
      return vi
        .waitUntil(
          () => {
            const error = messages.find((message) => message.type === 'error');
            if (error) throw new Error(error.error);
            if (failure) throw failure;
            if (child.exitCode !== null || child.signalCode !== null) {
              throw new Error(
                `Worker exited with ${child.signalCode ?? child.exitCode}.`
              );
            }
            return messages.find(
              (message): message is Extract<Observation, { type: T }> =>
                message.type === type &&
                predicate(message as Extract<Observation, { type: T }>)
            );
          },
          { timeout, interval: 20 }
        )
        .catch((error) => {
          throw new Error(`Expected worker to report ${type}. ${output}`, {
            cause: error
          });
        });
    },
    async kill() {
      child.kill('SIGKILL');
      await exited;
    }
  };
}

it.each(['work', 'timer', 'legacy timer'] as const)(
  'automatically recovers after a worker is killed during %s',
  async (phase) => {
    const isTimer = phase !== 'work';
    const directory = await mkdtemp(join(tmpdir(), 'xstate-cluster-recovery-'));
    const database = join(directory, 'cluster.sqlite');
    const jobId = 'job-1';
    const delay = isTimer ? 4000 : 1000;
    let first: ReturnType<typeof openWorker> | undefined;
    let second: ReturnType<typeof openWorker> | undefined;
    try {
      const firstPort = await freePort();
      first = openWorker(
        database,
        firstPort,
        phase === 'legacy timer' ? 'legacy' : isTimer ? 'finish' : 'block',
        delay
      );
      await first.waitFor('ready');
      first.send({ type: 'submit', jobId });
      const { requestId } = await first.waitFor('request');
      expect(await first.waitFor('work')).toEqual({ type: 'work', jobId });

      const secondPort = await freePort();
      let deadline: number | undefined;
      if (isTimer) {
        await first.waitFor('commit', ({ state }) => state === 'waiting');
        const timer = await first.waitFor('timer');
        deadline = timer.at + timer.delay;
        expect(Date.now()).toBeLessThan(deadline);
      }
      await first.kill();
      expect(first.child.signalCode).toBe('SIGKILL');
      expect(
        first.messages.some(
          (message) =>
            message.type === 'commit' && message.state === 'completed'
        )
      ).toBe(false);

      second = openWorker(database, secondPort, 'finish', 1000);
      await second.waitFor('ready');
      second.send({ type: 'observeReply', requestId });
      const completed = await second.waitFor(
        'commit',
        ({ state }) => state === 'completed'
      );
      expect(completed.result).toBe('receipt');
      expect(await second.waitFor('reply')).toEqual({
        type: 'reply',
        exit: {
          _tag: 'Success',
          value: {
            state: 'completed',
            revision: completed.revision,
            result: 'receipt'
          }
        }
      });
      if (deadline === undefined) {
        expect(await second.waitFor('work')).toEqual({ type: 'work', jobId });
      } else {
        expect(second.messages.some((message) => message.type === 'work')).toBe(
          false
        );
        const restored = await second.waitFor('timer');
        expect(
          Math.abs(restored.delay - Math.max(0, deadline - restored.at))
        ).toBeLessThan(50);
        expect(completed.at).toBeGreaterThanOrEqual(deadline - 50);
      }
    } finally {
      await Promise.all([first?.kill(), second?.kill()]);
      await rm(directory, { recursive: true, force: true });
    }
  },
  120_000
);

it('parks long timers and ignores stale wake-ups on a replacement worker', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'xstate-cluster-timers-'));
  const database = join(directory, 'cluster.sqlite');
  let first: ReturnType<typeof openWorker> | undefined;
  let second: ReturnType<typeof openWorker> | undefined;
  try {
    const delay = 14_000;
    first = openWorker(database, await freePort(), 'durable', delay);
    await first.waitFor('ready');
    const jobIds = ['unchanged', 'cancelled', 'replaced'];
    for (const jobId of jobIds) first.send({ type: 'start', jobId });
    const waiting = await Promise.all(
      jobIds.map((id) =>
        first!.waitFor(
          'commit',
          ({ jobId, state }) => jobId === id && state === 'waiting'
        )
      )
    );
    const [original, cancelled, replaced] = waiting.map(({ wake }) => {
      if (!wake) throw new Error('Expected a persisted wake-up.');
      return wake;
    });
    expect(Math.abs(original.dueAt - (waiting[0].at + delay))).toBeLessThan(
      250
    );
    first.send({ type: 'change', jobId: 'cancelled', action: 'cancel' });
    await first.waitFor('commit', ({ state }) => state === 'cancelled');

    await new Promise((resolve) => setTimeout(resolve, 750));
    first.send({ type: 'change', jobId: 'replaced', action: 'replace' });
    const replacement = await first.waitFor(
      'commit',
      ({ jobId, wake }) =>
        jobId === 'replaced' &&
        wake !== undefined &&
        wake.occurrence !== replaced.occurrence
    );
    if (!replacement.wake) throw new Error('Expected a replacement wake-up.');
    expect(replacement.wake.dueAt).toBeGreaterThan(replaced.dueAt);
    expect(first.messages.some(({ type }) => type === 'timer')).toBe(false);
    first.send({ type: 'observeEviction' });
    await first.waitFor('evicted');
    expect(Date.now()).toBeLessThan(
      Math.min(original.dueAt, cancelled.dueAt, replaced.dueAt)
    );

    const secondPort = await freePort();
    await first.kill();
    second = openWorker(database, secondPort, 'durable', 1000);
    await second.waitFor('ready');
    expect(Date.now()).toBeLessThan(
      Math.min(original.dueAt, cancelled.dueAt, replaced.dueAt)
    );
    const expectedWakes = [
      { jobId: 'unchanged', wake: original, applied: true },
      { jobId: 'cancelled', wake: cancelled, applied: false },
      { jobId: 'replaced', wake: replaced, applied: false },
      { jobId: 'replaced', wake: replacement.wake, applied: true }
    ];
    for (const { jobId, wake } of expectedWakes) {
      second.send({ type: 'observeWake', jobId, wake });
    }
    for (const { jobId, wake, applied } of expectedWakes) {
      const reply = await second.waitFor(
        'wakeReply',
        (reply) =>
          reply.jobId === jobId && reply.wake.occurrence === wake.occurrence,
        Math.max(12_000, wake.dueAt - Date.now() + 2_000)
      );
      expect(reply.exit).toEqual({ _tag: 'Success', value: applied });
      if (!applied) continue;
      const completed = await second.waitFor(
        'commit',
        (commit) => commit.jobId === jobId && commit.state === 'completed'
      );
      expect(completed.at).toBeGreaterThanOrEqual(wake.dueAt);
      expect(completed.at - wake.dueAt).toBeLessThan(1500);
      expect(completed.result).toBe('receipt');
    }
    expect(
      second.messages.filter(({ type }) => type === 'commit')
    ).toHaveLength(2);
    expect(
      second.messages.some(({ type }) => type === 'work' || type === 'timer')
    ).toBe(false);
  } finally {
    await Promise.all([first?.kill(), second?.kill()]);
    await rm(directory, { recursive: true, force: true });
  }
}, 120_000);

it('rolls back a checkpoint and its wake-up in one transaction', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'xstate-cluster-rollback-'));
  const database = join(directory, 'cluster.sqlite');
  let first: ReturnType<typeof openWorker> | undefined;
  let second: ReturnType<typeof openWorker> | undefined;
  try {
    first = openWorker(database, await freePort(), 'rollback', 14_000);
    await first.waitFor('ready');
    first.send({ type: 'start', jobId: 'rollback' });
    const rollback = await vi.waitUntil(
      () =>
        first!.messages.find(
          (message) =>
            message.type === 'rollback' && message.jobId === 'rollback'
        ),
      { timeout: 12_000, interval: 20 }
    );
    if (rollback.type !== 'rollback') {
      throw new Error('Expected the injected rollback observation.');
    }
    first.send({
      type: 'inspectWake',
      jobId: 'rollback',
      wake: rollback.wake
    });
    const wakeInspection = await vi.waitUntil(
      () => first!.messages.find((message) => message.type === 'wakePresent'),
      { timeout: 12_000, interval: 20 }
    );
    expect(wakeInspection.present).toBe(false);

    await first.kill();
    second = openWorker(database, await freePort(), 'durable', 1000);
    await second.waitFor('ready');
    second.send({ type: 'start', jobId: 'rollback' });
    expect(await second.waitFor('work')).toEqual({
      type: 'work',
      jobId: 'rollback'
    });
  } finally {
    await Promise.all([first?.kill(), second?.kill()]);
    await rm(directory, { recursive: true, force: true });
  }
}, 120_000);
