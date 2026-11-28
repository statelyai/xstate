import { Deferred, Duration, Effect, Queue, Schema, Semaphore } from 'effect';
import { ClusterSchema, Entity, Sharding } from 'effect/cluster';
import { Rpc } from 'effect/rpc';
import {
  createAsyncLogic,
  setup,
  types,
  type AnyEventObject,
  type TimerKey
} from 'xstate';
import { createDurable, type DurableCheckpoint } from 'xstate/durable';
const workflowView = Schema.Struct({
  state: Schema.String,
  revision: Schema.Int,
  result: Schema.NullOr(Schema.String)
});
export const ClusterWorkflow = Entity.make('XStateExampleWorkflow', [
  // Persisted envelopes may replay old replies. Call Get for current state.
  Rpc.make('Start', {
    payload: { requestId: Schema.NonEmptyString },
    success: workflowView,
    error: Schema.String
  }).annotate(ClusterSchema.Persisted, true),
  Rpc.make('Run', {
    payload: { requestId: Schema.NonEmptyString },
    primaryKey: ({ requestId }) => requestId,
    success: workflowView,
    error: Schema.String
  })
    .annotate(ClusterSchema.Persisted, true)
    .annotate(ClusterSchema.Uninterruptible, 'client')
    .annotate(ClusterSchema.InterruptOnTermination, true),
  Rpc.make('Get', { success: workflowView, error: Schema.String })
]);
interface StoredWorkflow {
  machineId: string;
  machineVersion: string | undefined;
  requestId: string;
  checkpoint: DurableCheckpoint;
}
export interface WorkflowStore {
  load(entityId: string): Promise<StoredWorkflow | undefined>;
  commit(
    entityId: string,
    expectedRevision: number | undefined,
    next: StoredWorkflow
  ): Promise<void>;
}
const MAX_TIMEOUT_MS = 2_147_483_647;
const wallClock = {
  now: Date.now,
  schedule(delay: number, fire: () => void) {
    const deadline = Date.now() + Math.max(0, delay);
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const scheduleNext = () => {
      if (cancelled) return;
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        fire();
        return;
      }
      timer = setTimeout(scheduleNext, Math.min(remaining, MAX_TIMEOUT_MS));
    };
    scheduleNext();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }
};
const timerId = (timer: TimerKey) =>
  'id' in timer
    ? `id:${timer.id}`
    : 'seq' in timer
      ? `seq:${timer.seq}`
      : `event:${JSON.stringify(timer.event)}`;
class IncompatibleCheckpointError extends Error {}
export function workflowLayer<R>(options: {
  store: WorkflowStore;
  work: (jobId: string) => Effect.Effect<string, unknown, R>;
  clock?: typeof wallClock;
  inspect?: NonNullable<Parameters<typeof createDurable>[2]>['inspect'];
  maxIdleTime?: Duration.Input;
  completionDelay?: number;
}) {
  const {
    store,
    work,
    clock = wallClock,
    completionDelay = 1000,
    maxIdleTime = Duration.minutes(1)
  } = options;
  return ClusterWorkflow.toLayer(
    Effect.gen(function* () {
      const inspector =
        !options.inspect && process.env.INSPECT === '1'
          ? (yield* Effect.promise(
              () => import('@statelyai/sdk')
            )).createInspector()
          : undefined;
      const inspect = options.inspect ?? inspector?.inspect;
      const { entityId } = yield* Entity.CurrentAddress;
      const context = yield* Effect.context<
        R | Entity.CurrentAddress | Sharding.Sharding
      >();
      const runPromise = Effect.runPromiseWith(context);
      const worker = new AbortController();
      const mailbox = yield* Queue.unbounded<AnyEventObject>();
      const initialized = yield* Deferred.make<void>();
      const finished = yield* Deferred.make<typeof workflowView.Type>();
      const permit = yield* Semaphore.make(1);
      const timers = new Map<string, () => void>();
      const deferredStarts: Array<(committed: boolean) => void> = [];
      let keepAlive = false;
      let fault: unknown;
      yield* Effect.addFinalizer(() =>
        Effect.promise(async () => {
          worker.abort();
          inspector?.destroy();
          timers.forEach((cancel) => cancel());
          for (const start of deferredStarts.splice(0)) start(false);
        })
      );
      const setKeepAlive = async (enabled: boolean) => {
        if (keepAlive === enabled) return;
        await runPromise(Entity.keepAlive(enabled));
        keepAlive = enabled;
      };
      const task = createAsyncLogic({
        run: ({ signal }) =>
          runPromise(work(entityId), {
            signal: AbortSignal.any([signal, worker.signal])
          })
      });
      const machine = setup({
        actors: { task },
        schemas: { events: { START: types<void>() } }
      }).createMachine({
        id: 'cluster-workflow',
        version: '1',
        context: { result: null as string | null },
        initial: 'idle',
        states: {
          idle: { on: { START: { target: 'working' } } },
          working: {
            invoke: {
              src: 'task',
              onDone: ({ event }) => ({
                target: 'waiting',
                context: { result: event.output }
              }),
              onError: { target: 'failed' }
            }
          },
          waiting: { after: { [completionDelay]: { target: 'completed' } } },
          completed: { type: 'final' },
          failed: { type: 'final' }
        }
      });
      const enqueue = (event: AnyEventObject) =>
        void (!worker.signal.aborted && Queue.offerUnsafe(mailbox, event));
      const durable = createDurable(
        machine,
        {
          now: () => clock.now(),
          executeAction: () => {
            throw new Error(
              'Custom actions are not supported in this example.'
            );
          },
          waitForEvent: () =>
            runPromise(Queue.take(mailbox), { signal: worker.signal }),
          enqueueRootEvent: (_source, event) => enqueue(event),
          runLogic: (_actor, exec) => {
            const promise = new Promise<unknown>((resolve, reject) => {
              deferredStarts.push((committed) => {
                if (committed && !worker.signal.aborted) {
                  Promise.resolve().then(exec).then(resolve, reject);
                } else reject(new Error('Invocation stopped before commit.'));
              });
            });
            return promise;
          },
          scheduleTimer: (source, timer, delay) => {
            if (source.address !== durable.rootAddress) {
              throw new Error(
                'Only root timers are supported in this example.'
              );
            }
            const key = timerId(timer);
            timers.get(key)?.();
            timers.set(
              key,
              clock.schedule(delay, () => {
                timers.delete(key);
                enqueue({ type: 'xstate.timer', ...timer });
              })
            );
          },
          cancelTimer: (_source, timer) => {
            const key = timerId(timer);
            timers.get(key)?.();
            timers.delete(key);
          }
        },
        { captureRootEvents: false, inspect }
      );
      type Step = ReturnType<typeof durable.initialTransition>;
      let snapshot: Step[0] | undefined;
      let stored: StoredWorkflow | undefined;
      async function apply([next, effects]: Step, requestId?: string) {
        let committed = false;
        try {
          await durable.executeEffects(effects);
          if (worker.signal.aborted) throw new Error('The worker stopped.');
          if (requestId !== undefined) {
            const record = {
              machineId: durable.machineId,
              machineVersion: durable.machineVersion,
              requestId,
              checkpoint: durable.checkpoint(next)
            };
            await store.commit(
              entityId,
              stored?.checkpoint.nextTransitionIndex,
              record
            );
            stored = record;
          }
          snapshot = next;
          await setKeepAlive(next.status === 'active' && stored !== undefined);
          committed = true;
          if (next.status !== 'active') {
            Deferred.doneUnsafe(finished, Effect.succeed(view(next)));
          }
        } finally {
          for (const start of deferredStarts.splice(0)) start(committed);
        }
        return next;
      }
      async function ready() {
        if (snapshot) return snapshot;
        stored = await store.load(entityId);
        if (
          stored &&
          (stored.machineId !== durable.machineId ||
            stored.machineVersion !== durable.machineVersion)
        ) {
          throw new IncompatibleCheckpointError(
            'The checkpoint belongs to a different machine version.'
          );
        }
        const state = await apply(
          stored
            ? durable.restore(stored.checkpoint)
            : durable.initialTransition()
        );
        Deferred.doneUnsafe(initialized, Effect.void);
        return state;
      }
      const operation = <A>(task: () => Promise<A>) =>
        permit.withPermit(
          Effect.uninterruptible(
            Effect.suspend(() => {
              if (fault !== undefined) return Effect.die(fault);
              return Effect.tryPromise({
                try: task,
                catch: (error) => error
              }).pipe(
                Effect.catch((error) => {
                  if (error instanceof IncompatibleCheckpointError) {
                    return Effect.fail(error.message);
                  }
                  fault = error;
                  Deferred.doneUnsafe(finished, Effect.die(error));
                  return Effect.promise(() => setKeepAlive(false)).pipe(
                    Effect.andThen(Effect.die(error))
                  );
                })
              );
            })
          )
        );
      const view = (state: Step[0]) => ({
        state: String(state.value),
        revision: durable.nextTransitionIndex,
        result: state.context.result
      });
      void (async () => {
        await runPromise(Deferred.await(initialized));
        while (!worker.signal.aborted) {
          const event = await durable.waitForEvent();
          await runPromise(
            operation(async () => {
              if (snapshot?.status === 'active' && stored) {
                await apply(
                  durable.transition(snapshot, event),
                  stored.requestId
                );
              }
            })
          );
        }
      })().catch(() => {});
      const start = (requestId: string) =>
        operation(async () => {
          const current = await ready();
          if (stored) {
            return stored.requestId === requestId ? view(current) : undefined;
          }
          return view(
            await apply(
              durable.transition(current, { type: 'START' }),
              requestId
            )
          );
        }).pipe(
          Effect.flatMap((result) =>
            result
              ? Effect.succeed(result)
              : Effect.fail('This workflow already has a start request.')
          )
        );
      return ClusterWorkflow.of({
        Get: () => operation(async () => view(await ready())),
        Start: ({ payload }) => start(payload.requestId),
        // Cluster keeps this message pending until the terminal
        // checkpoint commits. A new owner receives it after failover.
        Run: ({ payload }) =>
          start(payload.requestId).pipe(
            Effect.andThen(Deferred.await(finished)),
            Rpc.fork
          )
      });
    }),
    { maxIdleTime }
  );
}
