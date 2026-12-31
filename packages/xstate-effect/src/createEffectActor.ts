import * as Clock from 'effect/Clock';
import * as Context from 'effect/Context';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Fiber from 'effect/Fiber';
import * as Queue from 'effect/Queue';
import * as Scope from 'effect/Scope';
import {
  deliverEvent,
  isMachineSnapshot,
  stopActor,
  terminateActor,
  type AnyActor,
  type AnyActorLogic,
  type AnyEventObject,
  type EventFromLogic,
  type InputFrom,
  type RestorablePersistedSnapshotFor,
  type RequiredActorOptionsKeys,
  type Snapshot,
  type SnapshotFrom,
  type TimerKey
} from 'xstate';
import { createDurable, type DurableEffect } from 'xstate/durable';
import { EffectActor, safeCall, type MailboxItem } from './effectActor.ts';
import {
  bindEffectHost,
  closeEffectHost,
  createEffectHost,
  withEffectHost,
  type EffectHost
} from './internal.ts';
import type { RequirementsFrom } from './types.ts';
import { ActorScope } from './actorScope.ts';
import { EventRejectedError } from './errors.ts';

const XSTATE_TIMER = 'xstate.timer';
const XSTATE_INIT = 'xstate.init';
const EVENT_LOOP_SLICE_MS = 10;
const MAX_STEPS_PER_SLICE = 500;

/**
 * Options for {@link createEffectActor}.
 *
 * @experimental
 */
export type EffectActorOptions<TLogic extends AnyActorLogic> = {
  readonly input?: InputFrom<TLogic>;
  /**
   * A snapshot from `actor.getPersistedSnapshot()`. The actor resumes in that
   * state without re-running entry actions, and pending timers keep their
   * original deadlines, as with `restoreActor(logic, snapshot)` from
   * `xstate/persist`.
   * State-machine children resume their persisted state and completed
   * children stay done. Effect tasks and streams that were running, at the
   * root or as children, start again from the beginning. A restored actor
   * does not need `input`.
   */
  readonly snapshot?: Snapshot<unknown> &
    Partial<RestorablePersistedSnapshotFor<TLogic>>;
} & ([RequiredActorOptionsKeys<TLogic>] extends [never]
  ? {}
  :
      | { [K in RequiredActorOptionsKeys<TLogic>]: unknown }
      | {
          snapshot: Snapshot<unknown> &
            Partial<RestorablePersistedSnapshotFor<TLogic>>;
        });

export type EffectActorOptionsArgs<TLogic extends AnyActorLogic> = [
  RequiredActorOptionsKeys<TLogic>
] extends [never]
  ? [options?: EffectActorOptions<TLogic>]
  : [options: EffectActorOptions<TLogic>];

/**
 * Creates and starts an actor as an Effect interpreter over pure transitions.
 *
 * Each step is `transition(snapshot, event)`, a pure function that returns
 * the next snapshot and the actions to run. An Effect fiber owns the loop:
 * the mailbox is a `Queue`, timers are `Effect.sleep` fibers on the Effect
 * `Clock`, and declared Effect actions run as forked Effects in the actor's
 * `Scope` with the services captured here. Child actors are started as live
 * XState actors whose Effects run in the same host.
 *
 * The actor is a scoped resource: it stops, and every Effect it hosts is
 * interrupted, when the enclosing `Scope` closes. The returned Effect never
 * fails; the actor's own outcome is its snapshot status, read with `join`.
 *
 * @experimental
 */
export function createEffectActor<TLogic extends AnyActorLogic>(
  logic: TLogic,
  ...[options]: EffectActorOptionsArgs<TLogic>
): Effect.Effect<
  EffectActor<TLogic>,
  never,
  RequirementsFrom<TLogic> | Scope.Scope
> {
  return Effect.acquireRelease(
    Effect.gen(function* () {
      const parentScope = yield* Effect.scope;
      const actorScope = yield* Scope.fork(parentScope);
      const baseContext = yield* Effect.context<never>();
      const context = Context.add(
        Context.add(baseContext, Scope.Scope, actorScope),
        ActorScope,
        actorScope
      );
      const host = createEffectHost(context, actorScope);
      const runFork = Effect.runForkWith(context);
      const runPromise = Effect.runPromiseWith(context);

      const mailbox =
        yield* Queue.unbounded<
          MailboxItem<EventFromLogic<TLogic>, SnapshotFrom<TLogic>>
        >();
      let delivered:
        | MailboxItem<EventFromLogic<TLogic>, SnapshotFrom<TLogic>>
        | undefined;
      const getDelivered = () => delivered;
      const timers = new Map<
        string,
        {
          sessionId: string | undefined;
          key: TimerKey;
          event?: AnyEventObject;
          fiber: Fiber.Fiber<void>;
        }
      >();
      // Local actors whose stop or termination has not reached the
      // adapter yet. A parent can drop a child from its snapshot while that
      // stop waits in the durable operation queue.
      const localActors = new Set<AnyActor>();
      // `root` and `actor` are declared after the adapter below; its
      // callbacks only run once they are initialized.
      let stopped = false;
      const isRoot = (candidate: AnyActor) =>
        candidate.address === durable.rootAddress;

      const offer = (
        item: MailboxItem<EventFromLogic<TLogic>, SnapshotFrom<TLogic>>
      ) => {
        if (!stopped) {
          Queue.offerUnsafe(mailbox, item);
        }
      };
      const normalizeEventTimerIdentity = (event: AnyEventObject) => {
        const { stateId, delay, actorId } = event as {
          stateId?: unknown;
          delay?: unknown;
          actorId?: unknown;
        };
        switch (event.type) {
          case 'xstate.after':
            return { type: event.type, delay, stateId };
          case 'xstate.timeout.state':
            return { type: event.type, stateId };
          case 'xstate.timeout.actor':
            return { type: event.type, actorId };
          default:
            return event;
        }
      };
      const timerKey = (source: AnyActor, timer: TimerKey) => {
        const key =
          'id' in timer
            ? { id: timer.id }
            : 'seq' in timer
              ? { seq: timer.seq }
              : { event: normalizeEventTimerIdentity(timer.event) };
        return `${source.sessionId}:${JSON.stringify(key)}`;
      };
      const isPlainObject = (value: object): boolean => {
        const proto = Object.getPrototypeOf(value);
        return proto === Object.prototype || proto === null;
      };
      const areTimerValuesEqual = (
        a: unknown,
        b: unknown,
        seen?: WeakMap<object, WeakSet<object>>
      ): boolean => {
        if (a === b) {
          return true;
        }
        if (typeof a === 'number' && typeof b === 'number') {
          return Number.isNaN(a) && Number.isNaN(b);
        }
        if (
          typeof a !== 'object' ||
          a === null ||
          typeof b !== 'object' ||
          b === null
        ) {
          return false;
        }
        if (Object.getPrototypeOf(a) !== Object.getPrototypeOf(b)) {
          return false;
        }
        if (a instanceof Date) {
          return (
            b instanceof Date &&
            (a.getTime() === b.getTime() ||
              (Number.isNaN(a.getTime()) && Number.isNaN(b.getTime())))
          );
        }
        if (a instanceof RegExp) {
          return (
            b instanceof RegExp && a.source === b.source && a.flags === b.flags
          );
        }
        if (Array.isArray(a)) {
          if (!Array.isArray(b) || a.length !== b.length) {
            return false;
          }
          const pairs = seen ?? new WeakMap<object, WeakSet<object>>();
          let paired = pairs.get(a);
          if (paired?.has(b)) {
            return true;
          }
          if (!paired) {
            paired = new WeakSet();
            pairs.set(a, paired);
          }
          paired.add(b);
          for (let i = 0; i < a.length; i++) {
            if (i in a !== i in b || !areTimerValuesEqual(a[i], b[i], pairs)) {
              return false;
            }
          }
          return true;
        }
        if (!isPlainObject(a) || !isPlainObject(b)) {
          return false;
        }
        const keysA = Object.keys(a);
        const keysB = Object.keys(b);
        if (keysA.length !== keysB.length) {
          return false;
        }
        const pairs = seen ?? new WeakMap<object, WeakSet<object>>();
        let paired = pairs.get(a);
        if (paired?.has(b)) {
          return true;
        }
        if (!paired) {
          paired = new WeakSet();
          pairs.set(a, paired);
        }
        paired.add(b);
        const objA = a as Record<string, unknown>;
        const objB = b as Record<string, unknown>;
        for (const key of keysA) {
          if (
            !Object.hasOwn(objB, key) ||
            !areTimerValuesEqual(objA[key], objB[key], pairs)
          ) {
            return false;
          }
        }
        return true;
      };
      const matchesEffectEventPattern = (
        scheduledEvent: AnyEventObject,
        patternEvent: AnyEventObject
      ) => {
        const scheduledRecord = scheduledEvent as Record<string, unknown>;
        const patternRecord = patternEvent as Record<string, unknown>;
        for (const field of Object.keys(patternRecord)) {
          if (
            !areTimerValuesEqual(scheduledRecord[field], patternRecord[field])
          ) {
            return false;
          }
        }
        return true;
      };
      const matchesEffectTimerKey = (
        scheduled: TimerKey,
        pattern: TimerKey,
        originalEvent?: AnyEventObject
      ) => {
        if ('id' in pattern) {
          return 'id' in scheduled && scheduled.id === pattern.id;
        }
        if ('seq' in pattern) {
          return 'seq' in scheduled && scheduled.seq === pattern.seq;
        }
        if (!('event' in scheduled)) {
          return false;
        }
        return matchesEffectEventPattern(
          originalEvent ?? scheduled.event,
          pattern.event
        );
      };
      const findLogicalTimerEvent = (
        source: AnyActor,
        timer: TimerKey
      ): AnyEventObject | undefined => {
        if (!('event' in timer)) {
          return undefined;
        }
        const pendingTimers = (
          source.getSnapshot() as
            | {
                timers?: readonly {
                  id?: string;
                  seq?: number;
                  occurrence?: number;
                  event: AnyEventObject;
                }[];
              }
            | undefined
        )?.timers;
        const matched = Array.isArray(pendingTimers)
          ? pendingTimers.find(
              (pending) =>
                pending.id === undefined &&
                pending.seq === undefined &&
                (timer.occurrence === undefined ||
                  pending.occurrence === timer.occurrence) &&
                matchesEffectEventPattern(pending.event, timer.event)
            )
          : undefined;
        return matched?.event ?? timer.event;
      };

      const clock = Context.get(context, Clock.Clock);
      const durable = createDurable(
        logic,
        {
          // Timer deadlines are measured on the same clock the timers sleep
          // on, so a restored timer resumes with its remaining delay.
          now: () => clock.currentTimeMillisUnsafe(),
          executeAction: (action, _metadata, runtime) => {
            // Fire-and-forget: the action starts now and the loop continues.
            // A rejection reaches the machine as an execution error.
            try {
              const result = withEffectHost(host, () => action.exec(runtime));
              if (
                result &&
                typeof (result as PromiseLike<unknown>).then === 'function'
              ) {
                void Promise.resolve(result).catch((error: unknown) => {
                  offer({ kind: 'actionFailure', error });
                });
              }
            } catch (error) {
              offer({ kind: 'actionFailure', error });
            }
          },
          spawnActor: (_source, child) => {
            // Every actor of this execution hosts its Effects here.
            bindEffectHost(child, host);
            localActors.add(child);
          },
          startActor: (child) => {
            // Restored actors start without going through spawnActor.
            localActors.add(child);
            child.start();
          },
          stopActor: (child) => {
            localActors.delete(child);
            if (!isRoot(child)) {
              stopActor(child);
            }
          },
          terminateActor: (child, termination) => {
            localActors.delete(child);
            if (!isRoot(child)) {
              terminateActor(child, termination);
            }
          },
          sendEvent: (source, target, event) => {
            if (isRoot(target)) {
              offer({ kind: 'event', event: event as EventFromLogic<TLogic> });
              return;
            }
            deliverEvent(source, target, event);
          },
          emitEvent: (source, event) => {
            if (isRoot(source)) {
              actor._emit(event as never);
              return;
            }
            (source as AnyActor & { _emit(value: unknown): void })._emit(event);
          },
          scheduleTimer: (source, timer, delay) => {
            const key = timerKey(source, timer);
            const existing = timers.get(key);
            if (existing) {
              timers.delete(key);
              existing.fiber.interruptUnsafe();
            }
            const logicalEvent = findLogicalTimerEvent(source, timer);
            const slot: { fiber?: Fiber.Fiber<void>; finished: boolean } = {
              finished: false
            };
            const fiber = Fiber.runIn(
              runFork(
                Effect.andThen(
                  Effect.sleep(Duration.millis(delay)),
                  Effect.sync(() => {
                    slot.finished = true;
                    if (slot.fiber && timers.get(key)?.fiber === slot.fiber) {
                      timers.delete(key);
                    }
                    const timerEvent: AnyEventObject = {
                      type: XSTATE_TIMER,
                      ...timer
                    };
                    if (isRoot(source)) {
                      offer({
                        kind: 'event',
                        event: timerEvent as EventFromLogic<TLogic>
                      });
                    } else {
                      deliverEvent(source, source, timerEvent);
                    }
                  })
                )
              ),
              actorScope
            );
            slot.fiber = fiber;
            if (!slot.finished) {
              timers.set(key, {
                sessionId: source.sessionId,
                key: timer,
                event: logicalEvent,
                fiber
              });
            }
          },
          cancelTimer: (source, timer) => {
            if ('event' in timer) {
              for (const [key, entry] of timers) {
                if (
                  entry.sessionId === source.sessionId &&
                  matchesEffectTimerKey(entry.key, timer, entry.event)
                ) {
                  entry.fiber.interruptUnsafe();
                  timers.delete(key);
                }
              }
              return;
            }
            const key = timerKey(source, timer);
            timers.get(key)?.fiber.interruptUnsafe();
            timers.delete(key);
          },
          cancelAllTimers: (source) => {
            for (const [key, entry] of timers) {
              if (entry.sessionId === source.sessionId) {
                entry.fiber.interruptUnsafe();
                timers.delete(key);
              }
            }
          },
          waitForEvent: () =>
            runPromise(Queue.take(mailbox)).then((item) => {
              delivered = item;
              return item.kind === 'event'
                ? item.event
                : ({
                    type: 'xstate.effect.actionFailure'
                  } as EventFromLogic<TLogic>);
            })
        },
        {
          // A live actor needs one FIFO for child events, sends and timers.
          captureRootEvents: false
        }
      );

      const errorSnapshot = (
        snapshot: SnapshotFrom<TLogic>,
        error: unknown
      ): SnapshotFrom<TLogic> =>
        ({
          ...(snapshot as Snapshot<unknown>),
          status: 'error',
          error
        }) as SnapshotFrom<TLogic>;

      // Stops the whole local child tree directly. Descendants stop their own
      // children through the durable operation queue, which a pending
      // operation can hold.
      const stopChildren = (snapshot: Snapshot<unknown>) => {
        const children = (
          snapshot as { children?: Record<string, AnyActor | undefined> }
        ).children;
        for (const child of Object.values(children ?? {})) {
          if (child && !isRoot(child)) {
            const childSnapshot = child.getSnapshot();
            stopActor(child);
            stopChildren(childSnapshot);
          }
        }
      };
      const stopLocalActors = (snapshot: Snapshot<unknown>) => {
        stopChildren(snapshot);
        for (const local of localActors) {
          if (!isRoot(local)) {
            stopActor(local);
          }
        }
        localActors.clear();
      };

      const stop = () => {
        if (stopped) {
          return;
        }
        stopped = true;
        for (const entry of timers.values()) {
          entry.fiber.interruptUnsafe();
        }
        timers.clear();
        const current = actor.getSnapshot();
        if (current) {
          stopLocalActors(current);
        }
        runFork(Queue.shutdown(mailbox));
        if (!actor._isSettled) {
          const current = actor.getSnapshot() as Snapshot<unknown>;
          actor._settle(
            (current.status === 'active'
              ? { ...current, status: 'stopped' }
              : current) as SnapshotFrom<TLogic>
          );
        }
        closeEffectHost(host);
      };

      // The first transition (or the restore) runs here so the handle is
      // ready when this Effect succeeds, and the initial actions start before
      // any send. Restoring runs no entry actions; its effects resume
      // machine children, restart running Effect children and re-arm pending
      // timers.
      let [snapshot, effects] = options?.snapshot
        ? durable.restore(options.snapshot)
        : durable.initialTransition(options?.input as never);
      const initial: Snapshot<unknown> = snapshot;
      if (
        options?.snapshot &&
        !isMachineSnapshot(initial) &&
        initial.status === 'active'
      ) {
        // A restored machine resumes through the effects above. Other logic
        // (an Effect task or stream at the root) reattaches its active work by
        // replaying its init event, as its restored `start` does under
        // `createActor`.
        const [started, startEffects] = durable.transition(snapshot, {
          type: XSTATE_INIT,
          input: 'input' in initial ? initial.input : undefined
        } as EventFromLogic<TLogic>);
        snapshot = started;
        effects = [...effects, ...startEffects];
      }
      const root = durable.getActorRef(snapshot)!;
      // Restored children are created by the snapshot, not spawned through
      // the adapter; they find this host through their parent chain.
      bindEffectHost(root, host);
      const actor = new EffectActor(
        logic,
        root!,
        snapshot,
        mailbox,
        stop,
        (observer) =>
          durable.inspect((event) => {
            // Snapshot steps recreate the root ref without creating a new actor.
            if (
              event.type !== '@xstate.actor' ||
              (event.actorRef as AnyActor).address !== durable.rootAddress
            ) {
              safeCall(observer, event);
            }
          })
      );
      bindEffectHost(actor, host);

      const executeEffects = (
        batch: DurableEffect<any>[]
      ): Effect.Effect<void> =>
        Effect.promise(() =>
          durable.executeEffects(batch).then(
            () => undefined,
            (error: unknown) => {
              offer({ kind: 'actionFailure', error });
            }
          )
        );

      const loop = Effect.gen(function* () {
        yield* actor._runStep({
          kind: 'start',
          snapshot,
          effects: executeEffects(effects)
        });
        let sliceStartedAt: number | undefined;
        let stepsSinceYield = 0;
        while (
          (snapshot as Snapshot<unknown>).status === 'active' &&
          !stopped
        ) {
          if (Queue.sizeUnsafe(mailbox) === 0) {
            sliceStartedAt = undefined;
            stepsSinceYield = 0;
          }
          delivered = undefined;
          const received = yield* Effect.promise(() =>
            durable.waitForEvent().catch(() => undefined)
          );
          if (received === undefined || stopped) break;
          sliceStartedAt ??= performance.now();
          const item: MailboxItem<
            EventFromLogic<TLogic>,
            SnapshotFrom<TLogic>
          > = getDelivered() ?? { kind: 'event', event: received };
          const receipt = item.kind === 'event' ? item.receipt : undefined;
          let event: EventFromLogic<TLogic>;
          if (item.kind === 'actionFailure') {
            const errorEvent = (
              logic as {
                getExecutionErrorEvent?: (
                  snapshot: SnapshotFrom<TLogic>,
                  error: unknown
                ) => EventFromLogic<TLogic> | undefined;
              }
            ).getExecutionErrorEvent?.(snapshot, item.error);
            if (!errorEvent) {
              snapshot = errorSnapshot(snapshot, item.error);
              yield* actor._runStep({
                kind: 'transition',
                snapshot,
                effects: Effect.void
              });
              break;
            }
            event = errorEvent;
          } else {
            event = item.event;
          }
          try {
            [snapshot, effects] = durable.transition(snapshot, event);
          } catch (error) {
            snapshot = errorSnapshot(snapshot, error);
            yield* actor._runStep({
              kind: 'transition',
              snapshot,
              effects: Effect.void,
              receipt
            });
            break;
          }
          const rejectedReason =
            effects.length === 1 &&
            effects[0].effect.type === '@xstate.deadLetter' &&
            'reason' in effects[0].effect &&
            effects[0].effect.reason === 'invalidEvent'
              ? effects[0].effect.reason
              : undefined;
          yield* actor._runStep({
            kind: 'transition',
            snapshot,
            effects: executeEffects(effects),
            receipt,
            rejection:
              rejectedReason !== undefined
                ? new EventRejectedError({
                    actorId: actor.id,
                    event,
                    reason: rejectedReason
                  })
                : undefined
          });
          stepsSinceYield++;
          // Some hosts only advance their monotonic clock after I/O.
          if (
            !stopped &&
            (snapshot as Snapshot<unknown>).status === 'active' &&
            (stepsSinceYield >= MAX_STEPS_PER_SLICE ||
              performance.now() - sliceStartedAt >= EVENT_LOOP_SLICE_MS)
          ) {
            yield* Effect.yieldNow;
            sliceStartedAt = undefined;
            stepsSinceYield = 0;
          }
        }
        if (!stopped) {
          if ((snapshot as Snapshot<unknown>).status !== 'active') {
            stopLocalActors(snapshot);
            closeEffectHost(host);
          }
        }
      });

      yield* Effect.forkIn(loop, actorScope);
      return { actor, host, stopNow: stop };
    }),
    ({
      host,
      stopNow
    }: {
      actor: EffectActor<TLogic>;
      host: EffectHost;
      stopNow: () => void;
    }) =>
      Effect.gen(function* () {
        stopNow();
        if (host.closing) {
          yield* Fiber.join(host.closing);
        } else {
          yield* Scope.close(host.scope, Exit.void);
        }
      })
  ).pipe(Effect.map(({ actor }) => actor)) as unknown as Effect.Effect<
    EffectActor<TLogic>,
    never,
    RequirementsFrom<TLogic> | Scope.Scope
  >;
}
