// @vitest-environment node
import {
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Deferred, Duration, Effect, Layer, ManagedRuntime } from 'effect';
import {
  MessageStorage,
  RunnerHealth,
  Runners,
  RunnerStorage,
  Sharding,
  ShardingConfig,
  TestRunner
} from 'effect/cluster';
import { SimulatedClock } from 'xstate';
import {
  ClusterWorkflow,
  workflowLayer,
  type WorkflowStore
} from '../src/cluster.ts';
import { toWallDeadline } from '../src/cluster-persistence.ts';

it('converts logical timer deadlines to the Cluster wall clock', () => {
  const now = vi.spyOn(Date, 'now').mockReturnValue(10_000);
  try {
    expect(toWallDeadline(100, 500, 200)).toBe(10_400);
    expect(toWallDeadline(100, 50, 200)).toBe(10_000);
  } finally {
    now.mockRestore();
  }
});

function diskStore(
  directory: string,
  hooks: {
    beforeCommit?: (
      next: Parameters<WorkflowStore['commit']>[2]
    ) => Promise<void>;
  } = {}
): WorkflowStore {
  const file = join(directory, 'checkpoint.json');
  function load(): Awaited<ReturnType<WorkflowStore['load']>> {
    try {
      return JSON.parse(readFileSync(file, 'utf8'));
    } catch (error) {
      if (
        error &&
        typeof error === 'object' &&
        'code' in error &&
        error.code === 'ENOENT'
      )
        return undefined;
      throw error;
    }
  }
  return {
    load: async () => load(),
    async commit(_id, expected, next) {
      await hooks.beforeCommit?.(next);
      if (load()?.checkpoint.nextTransitionIndex !== expected) {
        throw new Error('Checkpoint revision changed.');
      }
      writeFileSync(file + '.tmp', JSON.stringify(next));
      renameSync(file + '.tmp', file);
    }
  };
}

const run = (jobId: string, rpc: 'Start' | 'Get', requestId = 'request-1') =>
  Effect.flatMap(ClusterWorkflow.client, (client) =>
    rpc === 'Start' ? client(jobId).Start({ requestId }) : client(jobId).Get()
  );

const testRunnerLayer = (
  options?: Parameters<typeof ShardingConfig.layer>[0]
) =>
  Sharding.layer.pipe(
    Layer.provideMerge(Runners.layerNoop),
    Layer.provideMerge(MessageStorage.layerMemory),
    Layer.provide([RunnerStorage.layerMemory, RunnerHealth.layerNoop]),
    Layer.provide(ShardingConfig.layer(options))
  );

const memoryStore = (): WorkflowStore => {
  const records = new Map<string, Awaited<ReturnType<WorkflowStore['load']>>>();
  return {
    load: async (entityId) => records.get(entityId),
    async commit(entityId, expected, next) {
      if (records.get(entityId)?.checkpoint.nextTransitionIndex !== expected) {
        throw new Error('Checkpoint revision changed.');
      }
      records.set(entityId, next);
    }
  };
};

it('commits the working checkpoint before starting the Effect', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'xstate-cluster-'));
  const commitEntered = Deferred.makeUnsafe<void>();
  const releaseCommit = Deferred.makeUnsafe<void>();
  let workStarted = false;
  const inspectionTypes: string[] = [];
  const runner = ManagedRuntime.make(
    workflowLayer({
      store: diskStore(directory, {
        beforeCommit: async () => {
          Deferred.doneUnsafe(commitEntered, Effect.void);
          await Effect.runPromise(Deferred.await(releaseCommit));
        }
      }),
      work: () =>
        Effect.sync(() => {
          workStarted = true;
          return 'receipt';
        }),
      inspect: (event) => inspectionTypes.push(event.type)
    }).pipe(Layer.provideMerge(TestRunner.layer))
  );
  try {
    const start = runner.runPromise(run('job-gated', 'Start'));
    await Effect.runPromise(Deferred.await(commitEntered));
    expect(workStarted).toBe(false);
    Deferred.doneUnsafe(releaseCommit, Effect.void);
    expect((await start).state).toBe('working');
    await vi.waitFor(() => expect(workStarted).toBe(true));
    expect(inspectionTypes).toContain('@xstate.actor');
  } finally {
    await runner.dispose();
    rmSync(directory, { recursive: true, force: true });
  }
});

it('reloads the authoritative checkpoint after a transient commit failure', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'xstate-cluster-'));
  const base = diskStore(directory);
  let commits = 0;
  let attempts = 0;
  const store: WorkflowStore = {
    load: base.load,
    async commit(entityId, expected, next) {
      commits++;
      if (commits === 2) throw new Error('Temporary database outage.');
      await base.commit(entityId, expected, next);
    }
  };
  const runner = ManagedRuntime.make(
    workflowLayer({
      store,
      work: () =>
        Effect.sync(() => {
          attempts++;
          return 'receipt';
        })
    }).pipe(Layer.provideMerge(TestRunner.layer))
  );
  try {
    expect((await runner.runPromise(run('job-recovery', 'Start'))).state).toBe(
      'working'
    );
    await vi.waitFor(async () => {
      expect((await runner.runPromise(run('job-recovery', 'Get'))).state).toBe(
        'waiting'
      );
    });
    expect(attempts).toBe(2);
    expect(commits).toBe(3);
  } finally {
    await runner.dispose();
    rmSync(directory, { recursive: true, force: true });
  }
});

it('releases runner capacity after a workflow reaches a terminal state', async () => {
  const simulated = new SimulatedClock();
  const runner = ManagedRuntime.make(
    workflowLayer({
      store: memoryStore(),
      maxIdleTime: Duration.millis(1),
      clock: {
        now: () => simulated.now(),
        schedule(delay, fire) {
          const timer = simulated.setTimeout(fire, delay);
          return () => simulated.clearTimeout(timer);
        }
      },
      work: () => Effect.succeed('receipt')
    }).pipe(
      Layer.provideMerge(
        testRunnerLayer({
          maxResidentEntities: 1,
          entityMessagePollInterval: Duration.millis(10)
        })
      )
    )
  );
  try {
    await runner.runPromise(run('job-capacity-1', 'Start'));
    await vi.waitFor(async () => {
      expect(
        (await runner.runPromise(run('job-capacity-1', 'Get'))).state
      ).toBe('waiting');
    });
    simulated.increment(1000);
    await vi.waitFor(async () => {
      expect(
        (await runner.runPromise(run('job-capacity-1', 'Get'))).state
      ).toBe('completed');
    });

    await new Promise((resolve) => setTimeout(resolve, 5250));
    expect(
      (await runner.runPromise(run('job-capacity-2', 'Start'))).state
    ).toBe('working');
  } finally {
    await runner.dispose();
  }
}, 10_000);

it('resumes the work, deduplicates Start, and restores the deadline in a new Cluster runner', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'xstate-cluster-'));
  const simulated = new SimulatedClock();
  const clock = {
    now: () => simulated.now(),
    schedule(delay: number, fire: () => void) {
      const timer = simulated.setTimeout(fire, delay);
      return () => simulated.clearTimeout(timer);
    }
  };
  const firstStarted = Deferred.makeUnsafe<void>();
  const firstStopped = Deferred.makeUnsafe<void>();
  const retryStarted = Deferred.makeUnsafe<void>();
  const finish = Deferred.makeUnsafe<void>();
  const attempts: string[] = [];
  const openRunner = () =>
    ManagedRuntime.make(
      workflowLayer({
        store: diskStore(directory),
        clock,
        work: (jobId) =>
          Effect.gen(function* () {
            const record = yield* Effect.promise(() =>
              diskStore(directory).load(jobId)
            );
            expect(record?.requestId).toBe('request-1');
            attempts.push(jobId);
            if (attempts.length === 1) {
              yield* Deferred.succeed(firstStarted, undefined);
              return yield* Effect.never.pipe(
                Effect.onInterrupt(() =>
                  Deferred.succeed(firstStopped, undefined)
                )
              );
            }
            yield* Deferred.succeed(retryStarted, undefined);
            yield* Deferred.await(finish);
            return 'receipt';
          })
      }).pipe(Layer.provideMerge(TestRunner.layer))
    );

  const jobId = 'job-10';
  const request = { requestId: 'request-1' };
  const awaitSignal = (signal: Deferred.Deferred<void>) =>
    Effect.runPromise(Deferred.await(signal).pipe(Effect.timeout('3 seconds')));
  const start = run(jobId, 'Start', request.requestId);
  const get = run(jobId, 'Get');
  const first = openRunner();
  try {
    const started = await first.runPromise(start);
    expect(started.state).toBe('working');
    await awaitSignal(firstStarted);
    await first.dispose();
    await awaitSignal(firstStopped);

    const second = openRunner();
    try {
      expect(await second.runPromise(get)).toEqual(started);
      await awaitSignal(retryStarted);
      expect(await second.runPromise(start)).toEqual(started);
      const differentRequest = Effect.flatMap(
        ClusterWorkflow.client,
        (client) => client(jobId).Start({ requestId: 'request-2' })
      );
      await expect(second.runPromise(differentRequest)).rejects.toThrow(
        'This workflow already has a start request.'
      );
      expect(await second.runPromise(get)).toEqual(started);
      expect(attempts).toEqual([jobId, jobId]);

      await Effect.runPromise(Deferred.succeed(finish, undefined));
      await vi.waitFor(async () => {
        expect(await second.runPromise(get)).toEqual({
          state: 'waiting',
          revision: started.revision + 1,
          result: 'receipt'
        });
      });
      simulated.increment(400);
    } finally {
      await second.dispose();
    }

    simulated.increment(300);
    const third = openRunner();
    try {
      expect((await third.runPromise(get)).state).toBe('waiting');
      expect((await third.runPromise(start)).revision).toBe(
        started.revision + 1
      );
      simulated.increment(299);
      expect((await third.runPromise(get)).state).toBe('waiting');
      simulated.increment(1);
      await vi.waitFor(async () => {
        expect(await third.runPromise(get)).toEqual({
          state: 'completed',
          revision: started.revision + 2,
          result: 'receipt'
        });
      });
      expect(attempts).toEqual([jobId, jobId]);
    } finally {
      await third.dispose();
    }
  } finally {
    await first.dispose();
    rmSync(directory, { recursive: true, force: true });
  }
});
