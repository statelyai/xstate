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
  mode: 'block' | 'finish' | 'legacy',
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
        true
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
          { timeout: type === 'ready' ? 45_000 : 12_000, interval: 20 }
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
