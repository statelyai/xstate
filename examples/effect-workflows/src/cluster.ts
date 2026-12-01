import { Deferred, Duration, Effect, identity, Queue, Semaphore } from 'effect';
import { Entity, MessageStorage, Sharding } from 'effect/cluster';
import { Rpc } from 'effect/rpc';
import type { AnyEventObject } from 'xstate';
import { createDurable } from 'xstate/durable';
import { createWorkflowMachine } from './cluster-machine.ts';
import {
  ClusterWorkflow,
  TimerWake,
  changeTimerRpc,
  saveWakeEffect,
  workflowView
} from './cluster-schema.ts';
import {
  createWorkflowView,
  migrateCheckpoint,
  toWallDeadline,
  wallClock,
  type StoredWorkflow,
  type WorkflowCheckpoint,
  type WorkflowLayerOptions,
  WorkflowRequestError
} from './cluster-persistence.ts';

export { ClusterWorkflow } from './cluster-schema.ts';
export type { WorkflowStore } from './cluster-persistence.ts';
export function workflowLayer<R>({
  store,
  work,
  clock = wallClock,
  inspect,
  maxIdleTime = Duration.minutes(1),
  completionDelay = 1000,
  durableTimerThreshold = 60_000
}: WorkflowLayerOptions<R>) {
  const handlers = Effect.gen(function* () {
    const inspector =
      !inspect && process.env.INSPECT === '1'
        ? (yield* Effect.promise(
            () => import('@statelyai/sdk')
          )).createInspector()
        : undefined;
    const address = yield* Entity.CurrentAddress;
    const { entityId } = address;
    const storage = yield* MessageStorage.MessageStorage;
    const sharding = yield* Sharding.Sharding;
    const saveWake = (wake: TimerWake) =>
      saveWakeEffect(wake, address, storage, sharding);
    const runPromise = Effect.runPromiseWith(
      yield* Effect.context<R | Entity.CurrentAddress | Sharding.Sharding>()
    );
    const worker = new AbortController();
    const mailbox = yield* Queue.unbounded<AnyEventObject>();
    const finished = yield* Deferred.make<typeof workflowView.Type>();
    const permit = yield* Semaphore.make(1);
    let parkTimer = false;
    let cancelTimer: (() => void) | undefined;
    const deferredStarts: Array<(committed: boolean) => void> = [];
    let keepAlive = false;
    let fault: unknown;
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        worker.abort();
        inspector?.destroy();
        cancelTimer?.();
        for (const start of deferredStarts.splice(0)) start(false);
      })
    );
    const setKeepAlive = async (enabled: boolean) => {
      if (keepAlive === enabled) return;
      await runPromise(Entity.keepAlive(enabled));
      keepAlive = enabled;
    };
    const machine = createWorkflowMachine(
      (signal) =>
        runPromise(work(entityId), {
          signal: AbortSignal.any([signal, worker.signal])
        }),
      completionDelay
    );
    const enqueue = (event: AnyEventObject) =>
      void (!worker.signal.aborted && Queue.offerUnsafe(mailbox, event));
    const durable = createDurable(
      machine,
      {
        now: () => clock.now(),
        executeAction: () => {
          throw new Error('Custom actions are not supported in this example.');
        },
        waitForEvent: () =>
          runPromise(Queue.take(mailbox), { signal: worker.signal }),
        enqueueRootEvent: (_source, event) => enqueue(event),
        runLogic: (_actor, exec) =>
          new Promise((resolve, reject) => {
            deferredStarts.push((committed) => {
              if (committed && !worker.signal.aborted) {
                Promise.resolve().then(exec).then(resolve, reject);
              } else reject(new Error('Invocation stopped before commit.'));
            });
          }),
        scheduleTimer: (source, timer, delay) => {
          if (source.address !== durable.rootAddress)
            throw new Error('Only root timers are supported.');

          cancelTimer?.();
          cancelTimer = parkTimer
            ? undefined
            : clock.schedule(delay, () => {
                enqueue({ type: 'xstate.timer', ...timer });
              });
        },
        cancelTimer: () => cancelTimer?.()
      },
      { captureRootEvents: false, inspect: inspect ?? inspector?.inspect }
    );
    const { machineId, machineVersion } = durable;
    type Step = ReturnType<typeof durable.initialTransition>;
    let snapshot: Step[0] | undefined;
    let stored: StoredWorkflow | undefined;
    async function apply([next, effects]: Step, requestId?: string) {
      let committed = false;
      try {
        const timer = next.timers?.[0];
        parkTimer =
          timer !== undefined &&
          (requestId === undefined
            ? stored?.wake !== undefined
            : store.commitWithWake !== undefined &&
              timer.delay > durableTimerThreshold);
        await durable.executeEffects(effects);
        if (worker.signal.aborted) throw new Error('The worker stopped.');
        if (requestId !== undefined) {
          const checkpoint: WorkflowCheckpoint = durable.checkpoint(next);
          const pending = checkpoint.snapshot.timers?.[0];
          const revision = stored?.checkpoint.nextTransitionIndex;
          const record: StoredWorkflow = {
            machineId,
            machineVersion,
            requestId,
            checkpoint
          };
          if (parkTimer && store.commitWithWake) {
            if (
              pending?.occurrence === undefined ||
              pending.scheduledAt === undefined
            ) {
              throw new Error(
                'A durable timer must have an occurrence and a start time.'
              );
            }
            const wake = new TimerWake({
              occurrence: pending.occurrence,
              dueAt: toWallDeadline(
                pending.scheduledAt,
                pending.delay,
                clock.now()
              )
            });
            record.wake = wake;
            await store.commitWithWake(
              entityId,
              revision,
              record,
              saveWake(wake)
            );
          } else {
            await store.commit(entityId, revision, record);
          }
          stored = record;
        }
        snapshot = next;
        await setKeepAlive(
          next.status === 'active' && stored !== undefined && !parkTimer
        );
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
        (stored.machineId !== machineId ||
          stored.machineVersion !== machineVersion)
      ) {
        throw new WorkflowRequestError(
          'The checkpoint belongs to a different machine version.'
        );
      }
      const step = stored
        ? durable.restore(
            migrateCheckpoint(stored.checkpoint, machine.states.waiting.id)
          )
        : durable.initialTransition();
      const state = await apply(step);
      void consumeEvents().catch(() => {});
      return state;
    }
    const operation = <A>(task: () => Promise<A>) =>
      Effect.gen(function* () {
        if (fault !== undefined) return yield* Effect.die(fault);
        return yield* Effect.tryPromise({ try: task, catch: identity }).pipe(
          Effect.catch((error) => {
            if (error instanceof WorkflowRequestError)
              return Effect.fail(error.message);
            fault = error;
            Deferred.doneUnsafe(finished, Effect.die(error));
            return Effect.andThen(
              Effect.promise(() => setKeepAlive(false)),
              Effect.die(error)
            );
          })
        );
      }).pipe(Effect.uninterruptible, permit.withPermit);
    const view = (state: Step[0]) =>
      createWorkflowView(state, durable.nextTransitionIndex);
    async function consumeEvents() {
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
    }
    const start = (requestId: string) =>
      operation(async () => {
        const current = await ready();
        if (stored && stored.requestId !== requestId) {
          throw new WorkflowRequestError(
            'This workflow already has a start request.'
          );
        }
        if (stored) return view(current);
        const step = durable.transition(current, { type: 'START' });
        return view(await apply(step, requestId));
      });
    return ClusterWorkflow.of({
      Get: () => operation(async () => view(await ready())),
      Start: ({ payload }) => start(payload.requestId),
      ChangeTimer: ({ payload }) =>
        operation(async () => {
          const current = await ready();
          if (!stored || current.value !== 'waiting') {
            throw new WorkflowRequestError(
              'The workflow has no pending timer.'
            );
          }
          const event = {
            type: payload.action === 'cancel' ? 'CANCEL' : 'REPLACE'
          } as const;
          return view(
            await apply(durable.transition(current, event), stored.requestId)
          );
        }),
      Wake: ({ payload }) =>
        operation(async () => {
          const current = await ready();
          const timer = stored?.checkpoint.snapshot.timers?.[0];
          if (
            !stored ||
            !timer ||
            stored.wake?.occurrence !== payload.occurrence ||
            stored.wake.dueAt !== payload.dueAt
          ) {
            return false;
          }
          await apply(
            durable.transition(current, {
              type: 'xstate.timer',
              occurrence: payload.occurrence,
              event: timer.event
            }),
            stored.requestId
          );
          return true;
        }),
      // A pending Run is delivered to the next owner after failover.
      Run: ({ payload }) =>
        start(payload.requestId).pipe(
          Effect.andThen(Deferred.await(finished)),
          Rpc.fork
        )
    });
  });
  return ClusterWorkflow.toLayer(handlers, { maxIdleTime });
}
