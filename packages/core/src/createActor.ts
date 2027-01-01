import { ContractViolationError } from './contracts.ts';
import isDevelopment from '#is-development';
import { xstateError } from './xstateError.ts';
import { diagnoseActorOptions } from './devDiagnostics.ts';
import {
  publishEmittedEvent,
  relayChildLifecycleEvent
} from './runtimeHelpers.ts';
import type { ActionRecord, SentRecord } from './inspection.ts';
import type { RejectionFromLogic, TransitionRejection } from './rejections.ts';
import { Mailbox } from './Mailbox.ts';
import {
  ask,
  askErrorObserver,
  notifyAskMacrostep,
  notifyAskUnstartedStop,
  type AskableEventFromLogic,
  type AskOptions,
  type ReplyFromLogic
} from './ask.ts';
import { isMachineSnapshot } from './State.ts';
import {
  XSTATE_REJECTION,
  XSTATE_SPAWN,
  XSTATE_START,
  XSTATE_STOP,
  XSTATE_STOP_EFFECT,
  XSTATE_TIMER
} from './constants.ts';
import {
  createDoneActorEvent,
  createErrorActorEvent,
  createInitEvent
} from './eventUtils.ts';
import { stopActor as stopActorLocally } from './runtimeHelpers.ts';
import { reportUnhandledError } from './reportUnhandledError.ts';
import { symbolObservable } from './symbolObservable.ts';
import {
  encodeAddressSegment,
  AnyActorSystem,
  bookSessionId,
  Clock,
  createRuntimeSystem,
  resolveActorId
} from './system.ts';

// those are needed to make JSDoc `@link` work properly
// oxlint-disable no-unused-vars
import type {
  createObservableLogic,
  createEventObservableLogic
} from './actors/observable.ts';
import type { createCallbackLogic } from './actors/callback.ts';
import type { createStepLogic } from './actors/logic.ts';
import type { createAsyncLogic } from './actors/promise.ts';
import type { createMachine } from './createMachine.ts';
// oxlint-enable no-unused-vars

let executingCustomAction: boolean = false;

import type {
  ActorTermination,
  ActorScope,
  ActorTrigger,
  AnyActor,
  AnyActorRef,
  AnyActorLogic,
  EmittedFrom,
  EventFromLogic,
  RejectionEmittedEvent,
  SendableEventFromLogic,
  InputFrom,
  OutputFrom,
  PersistedSnapshotOf,
  Snapshot,
  SnapshotFrom,
  AnyTransitionDefinition,
  ExecutableEffect,
  Readable,
  ActorLogicTransitionResult,
  LogicalTimer,
  SerializedActorRef
} from './types.ts';
import { getTimerKey } from './timerKey.ts';
import {
  ActorOptions,
  ActorInstance,
  ActorRef,
  EventObject,
  InteropSubscribable,
  Observer,
  Subscription
} from './types.ts';
import {
  addSub,
  fail,
  isFn,
  isPromise,
  isStr,
  noop,
  toObserver
} from './utils.ts';
import { assertValid } from './validation.ts';
import { protectSelectionRelay } from './transitionSelection.ts';
import {
  systemLogicMetadata,
  type SimulationLogicMetadata
} from './systemLogicMetadata.ts';
import {
  finalizeTransitionResult,
  isBuiltInExecutableEffect
} from './transitionActions.ts';
import {
  refreshSnapshotActorRefRoot,
  setSnapshotActorRef
} from './snapshotActorRef.ts';

interface ActorMailboxEvent<TEvent> {
  event: TEvent;
  sourceRef: AnyActor | undefined;
  simulatedCompletion?: SimulatedCompletion;
}

type SimulatedCompletion = { output: unknown; failure?: { error: unknown } };

type KnownSimulatedChildren<TChildren> = {
  [K in keyof TChildren as K extends string
    ? string extends K
      ? never
      : K
    : never]-?: {
    id: K;
    output: OutputFrom<NonNullable<TChildren[K]>>;
  };
};

type SimulatedChildResult<TLogic extends AnyActorLogic> =
  SnapshotFrom<TLogic> extends {
    children: infer TChildren extends Record<string, AnyActorRef | undefined>;
  }
    ? [keyof KnownSimulatedChildren<TChildren>] extends [never]
      ? { id: string; output: unknown }
      : KnownSimulatedChildren<TChildren>[keyof KnownSimulatedChildren<TChildren>]
    : never;

/** The lifecycle controls enabled by `createActor(logic, { simulate: true })`. @public */
export interface ActorSimulation<TLogic extends AnyActorLogic> {
  /** Completes a running invoked child with the supplied output. */
  childDone(result: SimulatedChildResult<TLogic>): void;
}

const emptyInspectionRecords = Object.freeze([]) as unknown as never[];

const reservedMachineEventTypes = new Set(
  'xstate.done.actor xstate.error.actor xstate.error.execution xstate.snapshot.actor xstate.rejection.actor xstate.done.state xstate.after xstate.timeout.state xstate.timeout.actor'.split(
    ' '
  )
);
reservedMachineEventTypes.add(XSTATE_TIMER);

// those values are currently used by @xstate/react directly so it's important to keep the assigned values in sync
export enum ProcessingStatus {
  NotStarted = 0,
  Running = 1,
  Stopped = 2
}

const maxNativeTimeout = 2_147_483_647;
const longTimers = new WeakMap<object, ReturnType<typeof setTimeout>>();
const observedErrorActors = new WeakSet<object>();

function createLongTimeout(callback: () => void, delay: number) {
  const handle = {};
  const deadline = performance.now() + delay;
  const tick = () => {
    const remaining = deadline - performance.now();
    if (remaining <= 0) {
      callback();
    } else {
      longTimers.set(
        handle,
        setTimeout(tick, Math.min(maxNativeTimeout, Math.ceil(remaining)))
      );
    }
  };
  longTimers.set(handle, setTimeout(tick, maxNativeTimeout));
  return handle;
}

/** @internal */
export const defaultClock: Clock = {
  setTimeout(callback, delay) {
    return Number.isFinite(delay) && delay > maxNativeTimeout
      ? createLongTimeout(callback, delay)
      : setTimeout(callback, delay);
  },
  clearTimeout(timer: any) {
    const active = timer && typeof timer === 'object' && longTimers.get(timer);
    clearTimeout(active || timer);
  }
};

const defaultOptions = Object.freeze({
  clock: defaultClock,
  logger: console.log.bind(console)
});

function safeCall<T>(fn: ((arg: T) => void) | undefined, arg?: T) {
  try {
    fn?.(arg as T);
  } catch (err) {
    reportUnhandledError(err);
  }
}

function memoProp<T>(target: object, key: string, value: T): T {
  Object.defineProperty(target, key, { value });
  return value;
}

function clearCollected(a: any): void {
  a._collectedMicrosteps =
    a._collectedActions =
    a._collectedSent =
    a._collectedRejections =
      undefined;
}

function hasInspector(a: any): boolean {
  return a.system._hasInspectionObservers?.() ?? true;
}

function executeAction(a: any, action: ExecutableEffect): void {
  const exec = () => {
    if (hasInspector(a)) {
      (a._collectedActions ??= []).push({
        type: action.type,
        params: action.params
      });
    }
    const save = executingCustomAction;
    try {
      executingCustomAction = true;
      const result = action.exec();
      if (isPromise(result)) {
        void Promise.resolve(result).catch((err) => {
          if (a._processingStatus !== ProcessingStatus.Stopped) {
            recoverOrError(a, err);
          }
        });
      }
    } catch (error) {
      // The committed snapshot no longer owns the removed child. Finish a
      // failed runtime stop locally before recovery can start its replacement.
      if (
        isBuiltInExecutableEffect(action) &&
        action.type === XSTATE_STOP_EFFECT &&
        action.actor._parent === a &&
        action.actor._processingStatus !== ProcessingStatus.Stopped &&
        a.system.runtime?.stopActor
      ) {
        safeCall(stopActorLocally, action.actor);
      }
      throw error;
    } finally {
      executingCustomAction = save;
    }
  };
  if (
    a._processingStatus === ProcessingStatus.Running &&
    !a._forceDeferredActions
  ) {
    exec();
  } else {
    (a._deferred ??= []).push(exec);
  }
}

function runEffects(
  a: any,
  effects: readonly ExecutableEffect[],
  onInterrupted?: (remaining: readonly ExecutableEffect[]) => void
): void {
  for (let i = 0; i < effects.length; i++) {
    try {
      executeAction(a, effects[i]);
    } catch (error) {
      onInterrupted?.(effects.slice(i + 1));
      throw error;
    }
  }
}

function stopProcedure(a: any): void {
  if (a._processingStatus !== ProcessingStatus.Running) {
    return;
  }
  a.system.cancelAllTimers(a);
  a.mailbox?.clear();
  a.mailbox = undefined;
  a._mailboxStarted = false;
  a._processingStatus = ProcessingStatus.Stopped;
  a.system._unregister(a);
}

function finishStop(a: any): void {
  stopProcedure(a);
  for (const observer of a.observers ?? emptyInspectionRecords) {
    safeCall(observer.complete);
  }
  a.observers?.clear();
  a.eventListeners?.clear();
}

function failActor(a: any, err: unknown, ...extraSnapshots: any[]): void {
  a._setSnapshot({ ...a._snapshot, status: 'error', error: err });
  errorActor(a, err, extraSnapshots);
}

function commitTransition(
  a: any,
  snapshot: any,
  effects: readonly any[],
  event: EventObject,
  onInterrupted?: (remaining: readonly ExecutableEffect[]) => void
): void {
  a._setSnapshot(snapshot);
  runEffects(a, effects, onInterrupted);
  updateActor(a, snapshot, event);
}

function tryRecover(
  a: any,
  err: unknown,
  snapshot = a._snapshot,
  interruptedEffects: readonly ExecutableEffect[] = []
): boolean | ContractViolationError {
  const errorEvent = a.logic.getExecutionErrorEvent?.(snapshot, err);
  if (!errorEvent) {
    return false;
  }
  const prevInTransition = a._inTransition;
  a._inTransition = true;
  try {
    const [nextSnapshot, effects] = finalizeTransitionResult(
      a,
      snapshot,
      calculateWithRegistry(a, () =>
        a.logic.transition(snapshot, errorEvent, a)
      )
    );
    const rejection = takeRejection(a, effects);
    // The failed effect left a committed snapshot but unfinished child lifecycles.
    // Stop removed children first. Start retained children after recovery effects.
    const lifecycle = isMachineSnapshot(nextSnapshot)
      ? interruptedEffects.filter(
          (effect) =>
            isBuiltInExecutableEffect(effect) &&
            (effect.type === XSTATE_STOP_EFFECT ||
              ((effect.type === XSTATE_SPAWN || effect.type === XSTATE_START) &&
                nextSnapshot.children[effect.actor.id] === effect.actor))
        )
      : [];
    commitTransition(
      a,
      nextSnapshot,
      lifecycle.length
        ? [
            ...lifecycle.filter((effect) => effect.type === XSTATE_STOP_EFFECT),
            ...effects,
            ...lifecycle.filter((effect) => effect.type !== XSTATE_STOP_EFFECT)
          ]
        : effects,
      errorEvent
    );
    reportRejections(a, rejection);
    return true;
  } catch (error) {
    return error instanceof ContractViolationError ? error : false;
  } finally {
    a._inTransition = prevInTransition;
  }
}

function recoverOrError(
  a: any,
  err: unknown,
  snapshot = a._snapshot,
  previousSnapshot?: any,
  interruptedEffects?: readonly ExecutableEffect[]
): boolean {
  const recovery = tryRecover(a, err, snapshot, interruptedEffects);
  if (recovery === true) {
    return true;
  }
  failActor(a, recovery || err, snapshot, previousSnapshot);
  return false;
}

/**
 * Reads the built-in `xstate.rejection` emitted effect of a transition, and
 * records its groups for the `@xstate.transition` inspection event.
 */
function takeRejection(
  a: any,
  effects: readonly unknown[]
): RejectionEmittedEvent | undefined {
  const effect = (effects as readonly ExecutableEffect[]).find(
    (fx) => fx.kind === 'emit' && fx.type === XSTATE_REJECTION
  ) as { event: RejectionEmittedEvent } | undefined;
  a._collectedRejections = effect?.event.rejections;
  if (!effect) return;
  // Capture before emitted-event listeners run during commit.
  const { event, rejections } = effect.event;
  return { type: XSTATE_REJECTION, event, rejections };
}

function reportRejections(
  a: any,
  rejection: RejectionEmittedEvent | undefined
): void {
  if (!rejection?.rejections?.length) return;
  const { event, rejections } = rejection;
  if (a.options.onRejection) {
    safeCall(() => a.options.onRejection(event, rejections, a._snapshot));
  }
  if (a.options._relayRejections && a._parent) {
    safeCall(() => {
      relayChildLifecycleEvent(a, a._parent, {
        type: 'xstate.rejection.actor',
        actorId: a.id,
        sessionId: a.sessionId,
        event,
        rejections
      });
    });
  }
}

function updateActor(a: any, snapshot: any, event: EventObject): void {
  a._setSnapshot(snapshot);
  const deferred = a._deferred;
  for (let i = 0; i < (deferred?.length ?? 0); i++) {
    try {
      deferred[i]();
    } catch (err) {
      deferred.length = 0;
      if (recoverOrError(a, err, snapshot)) {
        return;
      }
      break;
    }
  }
  if (deferred) {
    deferred.length = 0;
  }
  if (a._snapshot.status === 'active') {
    a._next(snapshot);
  }
  a._inspectTransition(a._snapshot, event);
}

function flushInitialEffects(a: any): boolean {
  if (!a._initialEffects?.length) {
    return true;
  }
  a._forceDeferredActions = true;
  try {
    runEffects(a, a._initialEffects);
    a._initialEffects = undefined;
    return true;
  } catch (err) {
    a._initialEffects = undefined;
    if (a._deferred) {
      a._deferred.length = 0;
    }
    recoverOrError(a, err);
    return a._snapshot.status === 'active';
  } finally {
    a._forceDeferredActions = false;
  }
}

// Track only local lifecycle events, without exposing metadata to the parent.
const delegatedErrors = new WeakMap<object, () => void>();

function errorActor(
  a: any,
  err: unknown,
  extraSnapshots?: readonly any[]
): void {
  stopProcedure(a);
  const children = new Set<AnyActor>();
  for (const snap of [a._snapshot, ...(extraSnapshots ?? [])]) {
    if (snap?.children) {
      for (const child of Object.values<any>(snap.children)) {
        if (child?._parent === a && isFn(child.getSnapshot)) {
          children.add(child);
        }
      }
    }
  }
  for (const child of a.system._peekChildren?.()?.values() ?? []) {
    if (child._parent === a) {
      children.add(child);
    }
  }
  for (const child of children) {
    try {
      if (child.getSnapshot().status === 'active') {
        const result = a.system.stopActor(child);
        if (result) {
          void Promise.resolve(result).catch(reportUnhandledError);
        }
      }
    } catch (error) {
      reportUnhandledError(error);
    }
  }
  const parent = a._parent;
  const canDelegate =
    parent &&
    parent._processingStatus !== ProcessingStatus.Stopped &&
    (parent._snapshot == null || parent._snapshot.status === 'active');
  let hasActiveObserver = false;
  const currentChild = parent?._snapshot?.children?.[a.id];
  // An ordinary unobserved invocation delegates to its owner. A passive
  // callback can stop the parent, and a replacement can reject stale events.
  let reportError =
    !canDelegate ||
    !!a.observers?.size ||
    (!!parent?._snapshot?.machine &&
      currentChild != null &&
      currentChild.sessionId !== a.sessionId);
  if (a.observers?.size) {
    for (const observer of a.observers) {
      const errorListener = observer.error;
      if (!observer.passive) {
        if (!hasActiveObserver) reportError = false;
        hasActiveObserver = true;
        reportError ||= !errorListener;
      }
      safeCall(errorListener, err);
    }
    a.observers.clear();
  }
  let fallback: ReturnType<typeof setTimeout> | undefined;
  const actor = a.ref;
  function scheduleReport() {
    if (!observedErrorActors.has(actor)) {
      fallback = setTimeout(() => {
        if (!observedErrorActors.has(actor)) reportUnhandledError(err);
      });
    }
  }
  a.eventListeners?.clear();
  if (a._parent) {
    const failure = createErrorActorEvent(a.id, err, a.sessionId);
    const delegated = canDelegate && !hasActiveObserver && reportError;
    if (delegated) {
      delegatedErrors.set(failure, () => {
        clearTimeout(fallback);
        a._markErrorObserved();
      });
    }
    let delivery: void | PromiseLike<void>;
    try {
      delivery = relayChildLifecycleEvent(a, a._parent, failure);
    } catch (cause) {
      if (reportError && !Object.is(cause, err)) scheduleReport();
      throw cause;
    }
    if (delegated && delivery) {
      // A runtime may deliver the failure after the current turn.
      void Promise.resolve(delivery).then(scheduleReport, (cause) => {
        if (!Object.is(cause, err)) reportUnhandledError(cause);
        scheduleReport();
      });
      return;
    }
  }
  if (reportError) scheduleReport();
}

function prepareSimulatedCompletion(
  a: any,
  stopEvent: any,
  output: unknown
): ActorLogicTransitionResult<any> {
  const [stopped, cleanup] = a.logic.transition(a._snapshot, stopEvent, a);
  if (stopped.status === 'done' || stopped.status === 'error') {
    return [stopped, cleanup];
  }
  const completionEvent = (a.logic as SimulationLogicMetadata)[
    systemLogicMetadata
  ]?.simulationCompletionEvent?.(output);
  if (completionEvent) {
    a._lastSourceRef = a;
    try {
      const [completed, effects] = a.logic.transition(
        a._snapshot,
        completionEvent,
        a
      );
      if (completed.status !== 'done') {
        fail(
          isDevelopment
            ? `Simulated completion did not finish child actor "${a.id}".`
            : xstateError(79, a.id)
        );
      }
      return [completed, [...cleanup, ...effects]];
    } finally {
      a._lastSourceRef = undefined;
    }
  }
  const completed = {
    ...stopped,
    status: 'done' as const,
    output,
    error: undefined
  };
  if (a.logic.validator) {
    assertValid(a.logic.validator, {
      kind: 'result',
      logic: a.logic,
      snapshot: completed,
      effects: cleanup
    });
  }
  return [completed, cleanup];
}

function simulateChildDone(a: any, id: string, output: unknown): void {
  if (protectSelectionRelay(a)) {
    return;
  }
  const snap: unknown = a.getSnapshot();
  const child =
    isMachineSnapshot(snap) &&
    snap.nodes.some((n) => n.invoke.some((inv) => inv.id === id))
      ? snap.children[id]
      : undefined;
  if (
    !a._isRunning() ||
    !(child instanceof Actor) ||
    child._parent !== a ||
    (child as any)._invoked !== true ||
    !child._isRunning() ||
    child.getSnapshot().status !== 'active'
  ) {
    fail(
      isDevelopment
        ? `Actor "${a.id}" has no active invoked child with id "${id}".`
        : xstateError(77, id, a.id)
    );
  }
  if (!(child as any)._mailboxStarted || child._inTransition) {
    fail(
      isDevelopment
        ? `Cannot simulate completion while child actor "${id}" is processing an event.`
        : xstateError(78, id)
    );
  }
  const completion: SimulatedCompletion = { output };
  enqueueMailbox(child, {
    event: { type: XSTATE_STOP },
    sourceRef: undefined,
    simulatedCompletion: completion
  });
  if (completion.failure) {
    throw completion.failure.error;
  }
}

function enqueueMailbox(a: any, item: ActorMailboxEvent<any>): void {
  let mailbox = a.mailbox;
  if (!mailbox) {
    mailbox = a.mailbox = new Mailbox((ev: ActorMailboxEvent<any>) => {
      const prevIn = a._inTransition;
      const prevBox = a._processingMailbox;
      a._processingMailbox = a.mailbox;
      a._inTransition = true;
      try {
        processEvent(a, ev);
        notifyAskMacrostep(a.system, ev.event);
      } finally {
        a._inTransition = prevIn;
        a._processingMailbox = prevBox;
      }
    });
    if (a._mailboxStarted) {
      mailbox.start();
    }
  }
  mailbox.enqueue(item);
}

function processEvent(a: any, item: ActorMailboxEvent<any>): void {
  const { event, sourceRef, simulatedCompletion } = item;
  a._lastSourceRef = sourceRef;
  const prev = a._snapshot;
  let snap = prev;
  let computed = false;
  let interruptedEffects: readonly ExecutableEffect[] | undefined;
  let rejection: RejectionEmittedEvent | undefined;
  try {
    const res = finalizeTransitionResult(
      a,
      prev,
      calculateWithRegistry(a, () =>
        simulatedCompletion
          ? prepareSimulatedCompletion(a, event, simulatedCompletion.output)
          : a.logic.transition(prev, event, a)
      )
    );
    computed = true;
    if (!res) {
      return;
    }
    const [next, effects] = res;
    if (
      next === prev &&
      !effects.length &&
      'machine' in prev &&
      event.type !== XSTATE_STOP &&
      (!sourceRef || !reservedMachineEventTypes.has(event.type))
    ) {
      if (a.options.onUnhandledEvent) {
        safeCall(() => a.options.onUnhandledEvent?.(event, a._snapshot));
      } else if (isDevelopment) {
        const to =
          event.type === 'xstate.route'
            ? ` to ${JSON.stringify(event.to)}`
            : '';
        const warned = (a._warnedUnhandledTypes ??= new Set());
        if (!warned.has(event.type + to)) {
          warned.add(event.type + to);
          console.warn(
            `Actor ${a.id} received event "${event.type}"${to} in state ${JSON.stringify(
              a._snapshot.value
            )} with no matching transition`
          );
        }
      }
    }
    snap = next;
    rejection = takeRejection(a, effects);
    commitTransition(a, snap, effects, event, (remaining) => {
      interruptedEffects = remaining;
    });
    if (
      event.type === 'xstate.error.actor' &&
      (a._snapshot.status !== 'error' ||
        Object.is(a._snapshot.error, event.error)) &&
      (effects.some(
        (effect) =>
          !effect ||
          typeof effect !== 'object' ||
          !('kind' in effect) ||
          effect.kind !== 'builtin' ||
          !('type' in effect) ||
          effect.type !== '@xstate.deadLetter'
      ) ||
        ('machine' in prev
          ? next !== prev
          : // Ignored events can return fresh but equal snapshots.
            Object.keys({ ...prev, ...next }).some(
              (key) => !Object.is(next[key], prev[key])
            )))
    ) {
      delegatedErrors.get(event)?.();
      delegatedErrors.delete(event);
    }
    reportRejections(a, rejection);
  } catch (err) {
    // The parent now owns the same error. Keep the fallback for a different failure.
    if (event.type === 'xstate.error.actor' && Object.is(err, event.error)) {
      delegatedErrors.get(event)?.();
      delegatedErrors.delete(event);
    }
    if (!computed) {
      clearCollected(a);
      if (simulatedCompletion) {
        simulatedCompletion.failure = { error: err };
        return;
      }
    } else {
      // The recovery transition records its own rejections.
      a._collectedRejections = undefined;
    }
    if (
      !recoverOrError(
        a,
        err,
        computed ? snap : undefined,
        computed ? prev : undefined,
        interruptedEffects
      )
    ) {
      // Recovery failed: the original event's inspection keeps its reasons.
      a._collectedRejections = rejection?.rejections;
      a._inspectTransition(a._snapshot, event);
    } else if (rejection) {
      reportRejections(a, rejection);
    }
    return;
  }
  if (event.type === XSTATE_STOP && !simulatedCompletion) {
    finishStop(a);
  }
}

function startActorImpl(a: any): any {
  if (a._processingStatus === ProcessingStatus.Running) {
    return a;
  }
  if (a._processingStatus === ProcessingStatus.Stopped) {
    const s = a._snapshot.status;
    if (s === 'done' || s === 'error') {
      return a;
    }
    fail(
      isDevelopment
        ? `Actor ${a.id} was stopped and cannot be restarted. Create a new actor with createActor().`
        : xstateError(48, a.id)
    );
  }
  if (a._syncSnapshot) {
    a.subscribe({
      next: (snapshot: Snapshot<unknown>) => {
        if (snapshot.status === 'active') {
          relayChildLifecycleEvent(a, a._parent!, {
            type: 'xstate.snapshot.actor',
            actorId: a.id,
            sessionId: a.sessionId,
            snapshot
          });
        }
      },
      error: noop
    });
  }
  const status = a._snapshot.status;
  if (status !== 'error') {
    a.system._register(a.sessionId, a);
    if (a.registryKey) {
      a.system._set(a.registryKey, a);
    }
  }
  a._processingStatus = ProcessingStatus.Running;
  a._lastSourceRef = a._parent;

  if (status === 'error') {
    errorActor(a, a._snapshot.error);
    return a;
  }
  if (status === 'stopped' || (status === 'done' && a._restored)) {
    if (status === 'done') {
      a._next(a._snapshot);
    }
    finishStop(a);
    return a;
  }
  if (status === 'done') {
    if (flushInitialEffects(a)) {
      updateActor(a, a._snapshot, createInitEvent(a.options.input));
    }
    return a;
  }
  if (!a._parent) {
    a.system.start();
  }
  if (!flushInitialEffects(a)) {
    return a;
  }
  if (a.logic.start) {
    try {
      a.logic.start(a._snapshot, a, { restored: a._restored });
    } catch (err) {
      failActor(a, err);
      return a;
    }
  }
  if (
    !a._restored &&
    !a._deferred?.length &&
    !a.observers?.size &&
    !hasInspector(a)
  ) {
    if (!refreshSnapshotActorRefRoot(a._snapshot, a, a.system)) {
      a._setSnapshot(a._snapshot);
    }
    clearCollected(a);
  } else {
    updateActor(a, a._snapshot, createInitEvent(a.options.input));
  }
  if (a._restored) {
    const timers: readonly LogicalTimer[] = a._snapshot.timers ?? [];
    const wall = !a.system._clock.now;
    const now = Date.now();
    // Overdue wall-clock timers share a zero delay. Sort only those slots
    // so future and restarted timers keep their snapshot order.
    const deadline = (t: LogicalTimer) => (t.scheduledAt ?? Infinity) + t.delay;
    const overdue =
      wall && timers.length > 1
        ? timers
            .filter((t) => deadline(t) <= now)
            .sort((x, y) => deadline(x) - deadline(y))
        : undefined;
    let index = 0;
    for (const timer of timers) {
      const t = overdue && deadline(timer) <= now ? overdue[index++] : timer;
      a.system.scheduleTimer(
        a,
        { ...getTimerKey(t), occurrence: t.occurrence },
        wall && t.scheduledAt !== undefined
          ? Math.min(t.delay, Math.max(0, t.scheduledAt + t.delay - now))
          : t.delay
      );
    }
    a._restored = false;
  }
  a._mailboxStarted = true;
  a.mailbox?.start();
  return a;
}

function calculateWithRegistry<TResult>(
  actor: Pick<Actor<AnyActorLogic>, 'logic' | 'system'>,
  calculate: () => TResult
): TResult {
  const { logic, system } = actor;
  return 'root' in logic &&
    'schemas' in logic &&
    system._withRegistryTransaction
    ? system._withRegistryTransaction(calculate)
    : calculate();
}

function initActor(a: any, options?: ActorOptions<any>): void {
  const opts = (
    options ? { ...defaultOptions, ...options } : defaultOptions
  ) as InternalActorOptions<any> & typeof defaultOptions;
  const { clock, logger, parent, syncSnapshot, id, registryKey, inspect } =
    opts;

  a.system = parent
    ? parent.system
    : (opts._systemRef?.current ??
      createRuntimeSystem(a, {
        clock,
        logger,
        createActorRef,
        initializeActorRef,
        discardActorRef
      }));

  if (!parent && opts._systemRef && !opts._systemRef.current) {
    opts._systemRef.current = a.system;
    opts._systemRef.initialize?.();
  }
  if (inspect && !parent) {
    a.system.inspect(toObserver(inspect));
  }
  if (opts.onRejectedEvent && !parent) {
    a.system.onRejectedEvent(opts.onRejectedEvent);
  }

  a.sessionId = opts._sessionId ?? bookSessionId(a.system);
  a.id = resolveActorId(a.system, id, { parent, src: opts.src ?? a.logic });
  a.logger = options?.logger ?? a.system._logger;
  a.clock = options?.clock ?? a.system._clock;
  a._parent = parent;
  a._syncSnapshot = syncSnapshot;
  a.options = opts;
  a.src = opts.src ?? a.logic;
  if (opts.simulate === true) {
    a.simulate = {
      childDone: ({ id: childId, output }: { id: string; output: unknown }) =>
        simulateChildDone(a, childId, output)
    };
  }
  a.ref = a;
  a._actorScope = a;

  a.registryKey = registryKey;
  if (opts._deferInitialization) {
    if (registryKey) {
      a.system._set(registryKey, a);
    }
  } else {
    a._initialize(undefined, true);
  }
}

function initializeActorImpl(a: any, input: unknown, register: boolean): void {
  if (input !== a.options.input) {
    a.options = { ...a.options, input };
  }
  const restore = a.options._restore;
  a._restored = restore !== undefined;
  let registering = false;
  try {
    const result = calculateWithRegistry(a, () => {
      if (register && a.registryKey) {
        registering = true;
        a.system._set(a.registryKey, a);
        registering = false;
      }
      if (restore) {
        return [
          restore.restore(a),
          []
        ] satisfies ActorLogicTransitionResult<any>;
      }
      if (a.options._inert) {
        return;
      }
      a._inTransition = true;
      try {
        return finalizeTransitionResult(
          a,
          undefined,
          a.logic.initialTransition(a.options.input, a)
        );
      } finally {
        a._inTransition = false;
      }
    });
    if (result) {
      const [snapshot, effects] = result;
      a._setSnapshot(snapshot);
      a._initialEffects = effects.length ? effects : undefined;
    }
  } catch (err) {
    if (registering) {
      throw err;
    }
    a._setSnapshot(
      restore?.error?.(err) ?? {
        status: 'error',
        output: undefined,
        error: err
      }
    );
    if (a._deferred) {
      a._deferred.length = 0;
    }
  }
  if (a.registryKey && a._snapshot.status !== 'active') {
    a.system._unregister(a);
  }
  if (hasInspector(a)) {
    a.system._sendInspectionEvent({
      type: '@xstate.actor',
      actorRef: a,
      parentRef: a._parent,
      id: a.id,
      src: a.src,
      snapshot: a._snapshot
    });
  }
}

/**
 * Options core passes when it creates actors: the public {@link ActorOptions}
 * plus the parent of a child actor. Not exported from the package entry.
 */
export interface InternalActorOptions<
  TLogic extends AnyActorLogic
> extends ActorOptions<TLogic> {
  parent?: AnyActor;
  /** Reserve an invoke reference before its parent entry computes input. */
  _deferInitialization?: boolean;
  /** Relay this child's rejections to its parent's invoke `onRejection`. */
  _relayRejections?: boolean;
}

function createActorRef(
  logic: AnyActorLogic,
  options: InternalActorOptions<AnyActorLogic>
): AnyActor {
  return new Actor(logic, options);
}

function initializeActorRef(actor: AnyActor, input: unknown): void {
  (actor as Actor<AnyActorLogic>)._initialize(input);
}

function discardActorRef(actor: AnyActor): void {
  if (actor instanceof Actor) {
    actor._discard();
  } else {
    actor.system._unregister(actor);
  }
}

/**
 * An Actor is a running process that can receive events, send events and change
 * its behavior based on the events it receives, which can cause effects outside
 * of the actor. When you run a state machine, it becomes an actor.
 *
 * An `Actor` is the concrete runtime instance with lifecycle methods and
 * system-owned internals. It also satisfies the narrower `ActorRef` contract,
 * so consumer APIs should accept `ActorRef` when they only need to send events
 * or read snapshots.
 *
 * @public
 */
export class Actor<TLogic extends AnyActorLogic> implements ActorInstance<
  SnapshotFrom<TLogic>,
  EventFromLogic<TLogic>,
  EmittedFrom<TLogic>,
  SendableEventFromLogic<TLogic>
> {
  /** The current internal state of the actor. */
  private _snapshot!: SnapshotFrom<TLogic>;
  /**
   * The clock that is responsible for setting and clearing timeouts, such as
   * delayed events and transitions.
   */
  public clock!: Clock;
  public options!: Readonly<ActorOptions<TLogic>>;

  /** The unique identifier for this actor relative to its parent. */
  public id!: string;

  private mailbox?: Mailbox<ActorMailboxEvent<EventFromLogic<TLogic>>>;
  private _processingMailbox?: Mailbox<
    ActorMailboxEvent<EventFromLogic<TLogic>>
  >;
  private _mailboxStarted = false;

  private observers?: Set<Observer<SnapshotFrom<TLogic>>>;
  /** @internal Marks this actor's error as observed without mutating `this`. */
  public _markErrorObserved(): void {
    observedErrorActors.add(this.ref);
  }
  private eventListeners:
    | Map<string, Set<(emittedEvent: EmittedFrom<TLogic>) => void>>
    | undefined;
  private logger!: (...args: any[]) => void;

  /** @internal */
  public _processingStatus: ProcessingStatus = ProcessingStatus.NotStarted;
  private _forceDeferredActions = false;

  // Actor Ref
  public _parent?: AnyActor;
  /** @internal */
  public _syncSnapshot?: boolean;
  public ref!: ActorRef<
    SnapshotFrom<TLogic>,
    EventFromLogic<TLogic>,
    EmittedFrom<TLogic>,
    SendableEventFromLogic<TLogic>
  >;
  // TODO: add typings for system
  private _actorScope!: ActorScope<
    SnapshotFrom<TLogic>,
    EventFromLogic<TLogic>,
    AnyActorSystem,
    EmittedFrom<TLogic>,
    SendableEventFromLogic<TLogic>
  >;

  /** @internal */
  public _lastSourceRef?: AnyActor;
  /** @internal */
  public _collectedMicrosteps: AnyTransitionDefinition[] | undefined;
  /** @internal Actions executed during the in-flight transition. */
  public _collectedActions: ActionRecord[] | undefined;
  /** @internal Events relayed to other actors during the in-flight transition. */
  public _collectedSent: SentRecord[] | undefined;
  /** @internal Transition rejections of the in-flight event. */
  public _collectedRejections: TransitionRejection<EventObject>[] | undefined;
  /** @internal The delayed event whose rejections were collected, if any. */
  /**
   * @internal Whether a transition is in flight: while the actor starts,
   * processes an event, or recovers from an execution error. Sends are recorded
   * for `sent[]` only then.
   */
  public _inTransition = false;
  private _initialEffects: ExecutableEffect[] | undefined;
  public registryKey: string | undefined;

  /** The globally unique process ID for this invocation. */
  public sessionId!: string;

  private _address?: string;
  /**
   * The deterministic logical address of this actor within its system: the
   * `/`-joined path of actor ids from the root. Stable across persistence and
   * restore, unlike `sessionId`, which identifies one incarnation.
   *
   * `/` separates segments, so an id containing one (a state name with a
   * slash reaches its invoked child's id) is percent-encoded to keep the
   * path unambiguous.
   */
  public get address(): string {
    // `id` and `_parent` never change after construction, so the whole chain
    // memoizes to O(1) amortized.
    return (this._address ??= this._parent
      ? `${this._parent.address}/${encodeAddressSegment(this.id)}`
      : encodeAddressSegment(this.id));
  }

  /** The system to which this actor belongs. */
  public system!: AnyActorSystem;

  /** Lifecycle controls available when the actor was created with `simulate: true`. */
  public readonly simulate?: ActorSimulation<TLogic>;

  private _trigger?: ActorTrigger<SendableEventFromLogic<TLogic>>;

  public get trigger(): ActorTrigger<SendableEventFromLogic<TLogic>> {
    return (this._trigger ??= new Proxy({} as Actor<TLogic>['trigger'], {
      get: (_, eventType: string) => {
        return (payload?: Record<PropertyKey, unknown>) => {
          this.send({
            ...payload,
            type: eventType
          } as SendableEventFromLogic<TLogic>);
        };
      }
    }) as ActorTrigger<SendableEventFromLogic<TLogic>>);
  }

  private _boundSend?: ActorRef<
    SnapshotFrom<TLogic>,
    EventFromLogic<TLogic>,
    EmittedFrom<TLogic>,
    SendableEventFromLogic<TLogic>
  >['send'];

  public get send(): ActorRef<
    SnapshotFrom<TLogic>,
    EventFromLogic<TLogic>,
    EmittedFrom<TLogic>,
    SendableEventFromLogic<TLogic>
  >['send'] {
    return (this._boundSend ??= this._sendPublic.bind(this));
  }

  public src!: string | AnyActorLogic;

  /**
   * Creates a new actor instance for the given logic with the provided options,
   * if any.
   *
   * @param logic The logic to create an actor from
   * @param options Actor options
   */
  constructor(
    public logic: TLogic,
    options?: ActorOptions<TLogic>
  ) {
    initActor(this, options);
  }

  /** @internal Initializes a reserved invoke reference after parent entry. */
  public _initialize(
    input: InputFrom<TLogic> | undefined = this.options.input,
    register = false
  ) {
    initializeActorImpl(this, input, register);
  }

  private _deferred: Array<() => void> | undefined;
  private _restored = false;

  /** @internal */
  public _getLogger(): ActorScope<
    SnapshotFrom<TLogic>,
    EventFromLogic<TLogic>
  >['logger'] {
    return this.logger;
  }

  private get self(): Actor<TLogic> {
    return this;
  }

  private get defer(): (fn: () => void) => void {
    return memoProp(this, 'defer', (fn: () => void) => this._defer(fn));
  }

  private get stopChild(): (child: AnyActor) => void {
    return memoProp(this, 'stopChild', (child: AnyActor) =>
      this._stopChild(child)
    );
  }

  private get emit(): (event: EmittedFrom<TLogic>) => void | PromiseLike<void> {
    return memoProp(this, 'emit', (event: EmittedFrom<TLogic>) =>
      publishEmittedEvent(this, event, this.system)
    );
  }

  private get actionExecutor(): (action: ExecutableEffect) => void {
    return memoProp(this, 'actionExecutor', (action: ExecutableEffect) =>
      executeAction(this, action)
    );
  }

  /** @internal */
  public _isRunning(): boolean {
    return this._processingStatus === ProcessingStatus.Running;
  }

  /** @internal */
  public _defer(fn: () => void): void {
    (this._deferred ??= []).push(fn);
  }

  /** @internal */
  public _stopChild(child: AnyActor): void {
    if (child._parent !== this) {
      fail(
        isDevelopment
          ? `Cannot stop child actor ${child.id} of ${this.id} because it is not a child`
          : xstateError(47, child.id, this.id)
      );
    }
    (child as Actor<AnyActorLogic>)._stop();
  }

  /** @internal */
  public _executeAction(action: ExecutableEffect): void {
    executeAction(this, action);
  }

  private _setSnapshot(snapshot: SnapshotFrom<TLogic>): void {
    const previousSnapshot = this._snapshot;
    this._snapshot = snapshot;
    setSnapshotActorRef(snapshot, this, this.system, previousSnapshot);
  }

  private _next(snapshot: SnapshotFrom<TLogic>) {
    for (const observer of this.observers ?? emptyInspectionRecords) {
      safeCall(observer.next, snapshot);
    }
  }

  /** @internal */
  public _inspectTransition(
    snapshot: SnapshotFrom<TLogic>,
    event: EventObject
  ): void {
    if (hasInspector(this)) {
      this.system._sendInspectionEvent({
        type: '@xstate.transition',
        actorRef: this,
        event,
        sourceRef: this._lastSourceRef,
        targetRef: this,
        snapshot,
        microsteps: this._collectedMicrosteps ?? emptyInspectionRecords,
        actions: this._collectedActions ?? emptyInspectionRecords,
        sent: this._collectedSent ?? emptyInspectionRecords,
        rejections: this._collectedRejections ?? emptyInspectionRecords,
        eventType: event.type
      });
    }
    clearCollected(this);
  }

  public subscribe(observer: Observer<SnapshotFrom<TLogic>>): Subscription;
  public subscribe(
    nextListener?: (snapshot: SnapshotFrom<TLogic>) => void,
    errorListener?: (error: any) => void,
    completeListener?: () => void
  ): Subscription;
  public subscribe(
    nextListenerOrObserver?:
      | ((snapshot: SnapshotFrom<TLogic>) => void)
      | Observer<SnapshotFrom<TLogic>>,
    errorListener?: (error: any) => void,
    completeListener?: () => void
  ): Subscription {
    if (
      nextListenerOrObserver === askErrorObserver &&
      (this._snapshot as Snapshot<unknown>)?.status === 'error'
    ) {
      this._markErrorObserved();
      return { unsubscribe: noop };
    }
    const observer = toObserver(
      nextListenerOrObserver,
      errorListener,
      completeListener
    );
    if (this._processingStatus !== ProcessingStatus.Stopped) {
      return addSub((this.observers ??= new Set()), observer);
    }
    // A stopped actor notified its observers when it stopped; a late
    // observer is told the same.
    this._notifyStopped(observer);
    return { unsubscribe: noop };
  }

  /**
   * Tells an observer that this actor is stopped: the stored error for an
   * error snapshot, `complete` otherwise.
   */
  private _notifyStopped(observer: Observer<any>): void {
    const snap = this._snapshot as Snapshot<unknown>;
    if (snap.status !== 'error') {
      safeCall(observer.complete);
    } else if (observer.error) {
      if (!observer.passive) {
        this._markErrorObserved();
      }
      safeCall(observer.error, snap.error);
    }
  }

  /**
   * Listen to the built-in `xstate.rejection` event, emitted when this actor
   * refuses an event with `reject(...)`.
   */
  public on(
    type: 'xstate.rejection',
    handler: (
      emitted: RejectionEmittedEvent<
        RejectionFromLogic<TLogic>,
        EventFromLogic<TLogic>
      >
    ) => void
  ): Subscription;
  public on<TType extends EmittedFrom<TLogic>['type'] | '*'>(
    type: TType,
    handler: (
      emitted: EmittedFrom<TLogic> &
        (TType extends '*' ? unknown : { type: TType })
    ) => void
  ): Subscription;
  public on(type: string, handler: (emitted: any) => void): Subscription {
    const map = (this.eventListeners ??= new Map());
    let listeners = map.get(type);
    if (!listeners) {
      map.set(type, (listeners = new Set()));
    }
    return addSub(listeners, handler as any);
  }

  /**
   * Sends a request event and resolves with the actor's reply. The event's
   * type must have an entry in the machine's `schemas.replies`; the actor
   * receives it with a `replyTo` token and answers with
   * `enq.reply(event.replyTo, value)`, now or from a later transition.
   *
   * Rejects with `EventRejectedError` (before sending) when the actor would
   * not accept the event, `ActorStoppedError` when the actor stops, finishes
   * or fails before replying, `AskTimeoutError` after `timeout` milliseconds,
   * or the signal's reason when `signal` aborts. Domain failures are reply
   * values: declare them in the reply schema.
   */
  public ask<
    TEvent extends AskableEventFromLogic<TLogic, EventFromLogic<TLogic>>
  >(
    event: TEvent,
    options?: AskOptions
  ): Promise<ReplyFromLogic<TLogic, TEvent['type']>> {
    return ask(this as AnyActor, event, options) as Promise<any>;
  }

  public select<TSelected>(
    selector: (snapshot: SnapshotFrom<TLogic>) => TSelected,
    equalityFn: (a: TSelected, b: TSelected) => boolean = Object.is
  ): Readable<TSelected> {
    const get = () => selector(this.getSnapshot());
    return {
      subscribe: (
        observerOrFn:
          | Observer<TSelected>
          | ((value: TSelected) => void)
          | undefined,
        errorListener?: (error: any) => void,
        completeListener?: () => void
      ) => {
        const observer = toObserver(
          observerOrFn,
          errorListener,
          completeListener
        );
        let selected = get();
        return this.subscribe({
          next: (snapshot) => {
            const next = selector(snapshot);
            if (!equalityFn(selected, next)) {
              selected = next;
              observer.next?.(next);
            }
          },
          error: observer.error,
          complete: observer.complete
        });
      },
      get
    };
  }

  /** Starts the Actor from the initial state */
  public start(): this {
    const inTransition = this._inTransition;
    this._inTransition = true;
    try {
      return startActorImpl(this);
    } finally {
      this._inTransition = inTransition;
    }
  }

  /** @internal */
  public _emit(event: EmittedFrom<TLogic>): void {
    const map = this.eventListeners;
    if (!map) {
      return;
    }
    // Wildcard listeners only see the actor's own emitted events; the built-in
    // `xstate.rejection` event must be listened to by name.
    const wildcard = event.type === XSTATE_REJECTION ? undefined : map.get('*');
    for (const listeners of [map.get(event.type), wildcard]) {
      if (listeners) {
        for (const handler of listeners) {
          safeCall(handler, event);
        }
      }
    }
  }

  /** @internal */
  public _terminate(termination: ActorTermination): void {
    if (termination.status === 'done') {
      this._next(this._snapshot);
      finishStop(this);
      if (this._parent) {
        relayChildLifecycleEvent(
          this,
          this._parent,
          createDoneActorEvent(this.id, termination.output, this.sessionId)
        );
      }
    } else if (termination.status === 'error') {
      errorActor(this, termination.error);
    }
  }

  /** @internal Discards a newly allocated actor without running its effects. */
  public _discard(): void {
    if (this._processingStatus !== ProcessingStatus.NotStarted) {
      return;
    }
    this._stop();
  }

  /** @internal */
  public _stop(): this {
    if (this._processingStatus !== ProcessingStatus.Stopped) {
      this.mailbox?.clear();
      const unstarted = this._processingStatus === ProcessingStatus.NotStarted;
      if (unstarted) {
        this._processingStatus = ProcessingStatus.Stopped;
        notifyAskUnstartedStop(this);
        for (const observer of this.observers ?? emptyInspectionRecords) {
          this._notifyStopped(observer);
        }
        this.observers?.clear();
      } else {
        this._send({ type: XSTATE_STOP } as EventFromLogic<TLogic>);
      }
      this.system._unregister(this);
      if (unstarted) {
        for (const child of Object.values<any>(
          (this._snapshot as any)?.children ?? {}
        )) {
          if (child?._parent === this) {
            this.system.discardActorRef(child);
          }
        }
        for (const effect of this._initialEffects ?? []) {
          if (
            isBuiltInExecutableEffect(effect) &&
            effect.type === XSTATE_SPAWN &&
            effect.actor._parent === this
          ) {
            this.system.discardActorRef(effect.actor);
          }
        }
        this._initialEffects = this._deferred = undefined;
      }
    }
    return this;
  }

  /** Stops the Actor and unsubscribe all listeners. */
  public stop(): this {
    if (this._parent) {
      fail(
        isDevelopment
          ? 'A non-root actor cannot be stopped directly.'
          : xstateError(49, this.id)
      );
    }
    return this._stop();
  }

  /** @internal */
  public _deferDelivery(fn: () => void): void {
    const mailbox = this._processingMailbox ?? this.mailbox;
    if (mailbox) {
      mailbox.defer(fn);
    } else {
      fn();
    }
  }

  /** @internal */
  public _send(event: EventFromLogic<TLogic>, sourceRef?: AnyActor) {
    if (this._processingStatus === ProcessingStatus.Stopped) {
      this.system.deadLetter(sourceRef, this as AnyActor, event, 'stopped');
      return;
    }
    enqueueMailbox(this, { event, sourceRef });
  }

  private _sendPublic(event: SendableEventFromLogic<TLogic>) {
    if (isDevelopment && isStr(event)) {
      fail(
        `Only event objects may be sent to actors; use .send({ type: "${event}" }) instead`
      );
    }
    this.system._relay(undefined, this, event);
  }

  public toJSON(): SerializedActorRef {
    return { '@actor': this.address };
  }

  public getPersistedSnapshot(options?: {
    embedChildren?: boolean;
  }): PersistedSnapshotOf<TLogic>;
  public getPersistedSnapshot(options?: unknown): PersistedSnapshotOf<TLogic> {
    return this.logic.getPersistedSnapshot(
      this._snapshot,
      options
    ) as PersistedSnapshotOf<TLogic>;
  }

  public [symbolObservable](): InteropSubscribable<SnapshotFrom<TLogic>> {
    return this;
  }

  public getSnapshot(): SnapshotFrom<TLogic> {
    if (isDevelopment && !this._snapshot) {
      fail(`Snapshot can't be read while the actor initializes itself`);
    }
    return this._snapshot;
  }
}

/**
 * `'input'` when creating an actor from `TLogic` requires input (its input type
 * does not accept `undefined`), otherwise `never`.
 *
 * @public
 */
export type RequiredActorOptionsKeys<TLogic extends AnyActorLogic> =
  undefined extends InputFrom<TLogic> ? never : 'input';

/**
 * The options `createActor` (and framework hooks) require for `TLogic`:
 * `{ input }` when the logic requires input, otherwise nothing.
 *
 * @public
 */
export type RequiredActorOptionsFor<TLogic extends AnyActorLogic> = [
  RequiredActorOptionsKeys<TLogic>
] extends [never]
  ? {}
  : { [K in RequiredActorOptionsKeys<TLogic>]: InputFrom<TLogic> };

/** Options accepted by {@link createActor}. */
type CreateActorOptionsArgs<TLogic extends AnyActorLogic> = [
  RequiredActorOptionsKeys<TLogic>
] extends [never]
  ? [options?: ActorOptions<TLogic>]
  : [options: ActorOptions<TLogic> & RequiredActorOptionsFor<TLogic>];

/**
 * Creates a new actor instance for the given actor logic with the provided
 * options, if any.
 *
 * @remarks
 * When you create an actor from actor logic via `createActor(logic)`, you
 * implicitly create an actor system where the created actor is the root actor.
 * Any actors spawned from this root actor and its descendants are part of that
 * actor system.
 * @example
 *
 * ```ts
 * import { createActor } from 'xstate';
 * import { someActorLogic } from './someActorLogic.ts';
 *
 * // Creating the actor, which implicitly creates an actor system with itself as the root actor
 * const actor = createActor(someActorLogic);
 *
 * actor.subscribe((snapshot) => {
 *   console.log(snapshot);
 * });
 *
 * // Actors must be started by calling `actor.start()`, which will also start the actor system.
 * actor.start();
 *
 * // Actors can receive events
 * actor.send({ type: 'someEvent' });
 *
 * // You can stop root actors by calling `actor.stop()`, which will also stop the actor system and all actors in that system.
 * actor.stop();
 * ```
 *
 * @param logic - The actor logic to create an actor from. For a state machine
 *   actor logic creator, see {@link createMachine}. Other actor logic creators
 *   include {@link createCallbackLogic}, {@link createEventObservableLogic},
 *   {@link createObservableLogic}, {@link createStepLogic}, and
 *   {@link createAsyncLogic}.
 * @param options - Actor options
 * @public
 */
export function createActor<TLogic extends AnyActorLogic>(
  logic: TLogic,
  options: ActorOptions<TLogic> &
    RequiredActorOptionsFor<TLogic> & { simulate: true }
): Actor<TLogic> & { readonly simulate: ActorSimulation<TLogic> };
export function createActor<TLogic extends AnyActorLogic>(
  logic: TLogic,
  ...options: CreateActorOptionsArgs<TLogic>
): Actor<TLogic>;
export function createActor<TLogic extends AnyActorLogic>(
  logic: TLogic,
  ...[options]: CreateActorOptionsArgs<TLogic>
): Actor<TLogic> {
  diagnoseActorOptions(options);
  return new Actor(logic, options);
}
