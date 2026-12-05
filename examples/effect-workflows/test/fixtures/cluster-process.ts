import { fork } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';

export async function freePort() {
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

export function openClusterWorker<
  Command extends object,
  Observation extends { type: string }
>(script: string, args: string[]) {
  const child = fork(fileURLToPath(new URL(script, import.meta.url)), args, {
    cwd: fileURLToPath(new URL('../..', import.meta.url)),
    execArgv: ['--import', 'tsx'],
    stdio: ['ignore', 'pipe', 'pipe', 'ipc']
  });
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
            if (error && 'error' in error) throw new Error(String(error.error));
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
