import isDevelopment from '#is-development';
import type { Microstep } from './stateUtils.ts';
import {
  createChildActorRef,
  getAllocation,
  claimChildId,
  nextFreeChildIndex,
  recordStoppedChild,
  mergeActorIdCounters
} from './spawn.ts';
import { xstateError } from './xstateError.ts';
import { diagnoseRemovedSystemId } from './devDiagnostics.ts';
import { publishEmittedEvent } from './runtimeHelpers.ts';
import { assertSendToEvent } from './actions.ts';
import { resolveReply } from './ask.ts';
import { resolveRegisteredActorSource } from './actorSource.ts';
import { askerLogic } from './actors/asker.ts';
import { listenerLogic } from './actors/listener.ts';
import { subscriptionLogic } from './actors/subscription.ts';
import { XSTATE_SPAWN, XSTATE_START, XSTATE_TERMINATE } from './constants.ts';
import {
  getBuiltInTimerIdentity,
  getTimerKey,
  matchesTimerKey,
  readTimerKey
} from './timerKey.ts';
import { createInertActorRef } from './remoteActorRef.ts';
import {
  encodeAddressSegment,
  getActorIdPrefix,
  type ActorSystemRuntime,
  type DeadLetterDetail,
  type EventRejectionReason
} from './system.ts';
import type {
  ActorTermination,
  ActorTimeoutEvent,
  AnyAction,
  AnyActor,
  AnyActorLogic,
  AnyActorScope,
  AnyEventObject,
  AnyMachineSnapshot,
  CustomExecutableEffect,
  EmitExecutableEffect,
  EnqueueObject,
  EventObject,
  ExecutableEffect,
  MachineContext,
  LogicalTimer,
  RaiseExecutableEffect,
  DeadLetterExecutableEffect,
  SendToExecutableEffect,
  Snapshot,
  SpecialExecutableEffect,
  SpawnExecutableEffect,
  StartExecutableEffect,
  TerminateExecutableEffect,
  TimerKey
} from './types.ts';
import { defineOwnProperty, fail, isFn, isObj, isStr, noop } from './utils.ts';

type EffectRuntime = Partial<ActorSystemRuntime>;
type ChildUpdate =
  | { actor: AnyActor; id: string; counters?: Record<string, number> }
  | { actor: AnyActor };

const warnedEffectResults = new WeakSet<object>();
const childUpdates = new WeakMap<object, ChildUpdate>();
const enqueueClosers = new WeakMap<object, () => void>();
const emptyActor = () => ({}) as any;

function enqueuedAction(
  action: (...args: any[]) => any,
  args?: any[]
): CustomExecutableEffect {
  return {
    kind: 'action',
    type: action.name || '(anonymous)',
    action,
    exec: execCustomEffect,
    params: args ? { action, args } : undefined,
    args: args ?? []
  };
}

function execCustomEffect(
  this: CustomExecutableEffect
): void | PromiseLike<void> | undefined {
  const result = this.action?.(...this.args);
  if (
    isDevelopment &&
    this.action &&
    isObj(result) &&
    !warnedEffectResults.has(this.action)
  ) {
    const proto = Object.getPrototypeOf(result);
    if (proto === Object.prototype || proto === null) {
      const keys = ['context', 'children'].filter((k) => k in result);
      if (keys.length) {
        warnedEffectResults.add(this.action);
        console.warn(
          `Action "${this.type || '(anonymous)'}" returned { ${keys.join(', ')} }, which is ignored: functions passed to enq(...) run as effects after the transition. Return the patch from the transition, entry or exit function instead; a named action can be called there directly and its result returned.`
        );
      }
    }
  }
  return result;
}

function execEmitEffect(
  this: EmitExecutableEffect,
  runtime: EffectRuntime = this.source.system
): void | PromiseLike<void> {
  return publishEmittedEvent(this.source, this.event, runtime);
}

function execDeadLetter(
  this: any,
  runtime?: EffectRuntime
): void | PromiseLike<void> {
  runtime ??= (this.target ?? this.source).system;
  return runtime!.deadLetter!(
    this.source,
    this.target,
    this.event,
    this.reason,
    this.detail
  );
}

function execTerminate(
  this: any,
  runtime?: EffectRuntime
): void | PromiseLike<void> {
  runtime ??= this.actor.system;
  return runtime!.terminateActor!(
    this.actor,
    this.status === 'done'
      ? { status: 'done', output: this.output, error: undefined }
      : { status: 'error', output: undefined, error: this.error }
  );
}

function execBuiltIn(
  this: any,
  runtime?: EffectRuntime
): void | PromiseLike<void> {
  runtime ??= (this.source ?? this.actor ?? this.target).system;
  switch (this.type) {
    case '@xstate.spawn':
      return runtime!.spawnActor!(this.source, this.actor);
    case '@xstate.start':
      return this.actor._processingStatus === 2
        ? undefined
        : runtime!.startActor!(this.actor);
    case '@xstate.stop':
      return runtime!.stopActor!(this.actor);
    case '@xstate.raise':
      return runtime!.scheduleTimer!(
        this.source,
        { ...getTimerKey(this), occurrence: this.occurrence },
        this.delay ?? 0
      );
    case '@xstate.sendTo':
      assertSendToEvent(this.event);
      return this.delay !== undefined
        ? runtime!.scheduleTimer!(
            this.source,
            { ...getTimerKey(this), occurrence: this.occurrence },
            this.delay
          )
        : runtime!.sendEvent!(this.source, this.target, this.event);
    case '@xstate.cancel':
      return runtime!.cancelTimer!(this.source, readTimerKey(this)!);
  }
}

function makeEffect(
  type: string,
  source: AnyActor | undefined,
  exec: any,
  fields: Record<string, any>,
  args: any[] = []
): any {
  return {
    kind: 'builtin',
    type,
    exec,
    source,
    params: undefined,
    args,
    ...fields
  };
}

function makeBuiltIn(
  type: string,
  source: AnyActor | undefined,
  fields: Record<string, any>,
  args: any[] = []
): any {
  return makeEffect(type, source, execBuiltIn, fields, args);
}

/** @internal Creates an emitted-event effect. */
export function createEmitEffect(
  actorScope: AnyActorScope,
  event: EventObject
): EmitExecutableEffect {
  return {
    kind: 'emit',
    exec: execEmitEffect,
    type: event.type,
    source: actorScope.self,
    event,
    params: undefined,
    args: []
  };
}

/** @internal Creates a dead-letter effect for a boundary-rejected event. */
export function createDeadLetterEffect(
  actorScope: AnyActorScope,
  source: AnyActor | undefined,
  event: AnyEventObject,
  reason: EventRejectionReason,
  detail?: DeadLetterDetail
): DeadLetterExecutableEffect {
  return makeEffect('@xstate.deadLetter', source, execDeadLetter, {
    target: actorScope.self,
    event,
    reason,
    detail
  });
}

function createMissingTargetEffect(
  actorScope: AnyActorScope,
  event: AnyEventObject,
  targetId: string | undefined
): DeadLetterExecutableEffect {
  return makeEffect('@xstate.deadLetter', actorScope.self, execDeadLetter, {
    target: undefined,
    event,
    reason: 'missingTarget',
    detail: {
      targetId,
      error: new Error(
        !isDevelopment
          ? xstateError(65, targetId)
          : targetId !== undefined
            ? `Unable to send event to unknown child '${targetId}'`
            : 'Unable to send event to an undefined actor'
      )
    }
  });
}

/** @internal Creates a directly executable user effect. */
export function createCustomEffect(
  type: string,
  action: (runtime?: EffectRuntime) => void | PromiseLike<void> | undefined,
  params?: unknown
): CustomExecutableEffect {
  return {
    kind: 'action',
    exec: action,
    type,
    action: action as () => void | PromiseLike<void>,
    params,
    args: []
  };
}

function updateLogicalTimers(
  snapshot: AnyMachineSnapshot,
  effect: ExecutableEffect,
  actorScope: AnyActorScope
): AnyMachineSnapshot {
  if (!isBuiltInExecutableEffect(effect)) {
    return snapshot;
  }

  if (effect.type === '@xstate.cancel') {
    const key = readTimerKey(effect)!;
    if (!snapshot.timers?.some((t) => matchesTimerKey(t, key))) {
      return snapshot;
    }
    return {
      ...snapshot,
      timers: snapshot.timers.filter((t) => !matchesTimerKey(t, key))
    };
  }

  if (
    (effect.type !== '@xstate.raise' && effect.type !== '@xstate.sendTo') ||
    effect.delay === undefined
  ) {
    return snapshot;
  }

  let nextTimerId = snapshot._nextTimerId ?? 0;
  if (effect.id === undefined && !getBuiltInTimerIdentity(effect.event)) {
    effect.seq = nextTimerId++;
    const args = effect.args as unknown[];
    args[args.length - 1] = {
      ...(args[args.length - 1] as object),
      seq: effect.seq
    };
  }
  const occurrence = snapshot._nextTimerOccurrence ?? 0;
  effect.occurrence = occurrence;
  const timer: LogicalTimer = {
    occurrence,
    ...(effect.id !== undefined && { id: effect.id }),
    ...(effect.seq !== undefined && { seq: effect.seq }),
    delay: effect.delay,
    type: effect.type,
    event: effect.event,
    target:
      effect.type === '@xstate.raise' || effect.target === actorScope.self
        ? 'self'
        : effect.target
  };
  const key = getTimerKey(timer);
  const timers = snapshot.timers ?? [];
  const index = timers.findIndex((pending) => matchesTimerKey(pending, key));

  return {
    ...snapshot,
    timers:
      index === -1
        ? [...timers, timer]
        : timers.map((pending, i) => (i === index ? timer : pending)),
    _nextTimerId: nextTimerId,
    _nextTimerOccurrence: occurrence + 1
  };
}

function createCancelEffect(actorScope: AnyActorScope, key: TimerKey) {
  return makeBuiltIn('@xstate.cancel', actorScope.self, key, [actorScope, key]);
}

export function getInvokeTimeout(
  timer: Pick<LogicalTimer, 'type' | 'id' | 'seq' | 'event'>
): ActorTimeoutEvent | undefined {
  return timer.type === '@xstate.raise' &&
    timer.id === undefined &&
    timer.seq === undefined &&
    timer.event.type === 'xstate.timeout.actor'
    ? (timer.event as ActorTimeoutEvent)
    : undefined;
}

export function getTimeoutChild(
  children: AnyMachineSnapshot['children'],
  actorId: string
): AnyActor | undefined {
  return Object.hasOwn(children, actorId) ? children[actorId] : undefined;
}

export function retireInvokeTimeouts(
  previous: AnyMachineSnapshot,
  snapshot: AnyMachineSnapshot,
  actorScope: AnyActorScope,
  effects: ExecutableEffect[]
): AnyMachineSnapshot {
  for (const timer of snapshot.timers) {
    const timeout = getInvokeTimeout(timer);
    if (!timeout) continue;
    const { actorId, sessionId } = timeout;
    const child = getTimeoutChild(previous.children, actorId);
    if (
      !child ||
      child === getTimeoutChild(snapshot.children, actorId) ||
      child.sessionId !== sessionId
    )
      continue;
    const key = getTimerKey(timer);
    const cancel = createCancelEffect(actorScope, key);
    snapshot = updateLogicalTimers(snapshot, cancel, actorScope);
    effects.push(cancel);
  }
  return snapshot;
}

export function mergeContextPatch(
  context: MachineContext,
  patch: MachineContext
): MachineContext {
  return { ...context, ...patch };
}

/** The caller owns both the snapshot and its children. */
function applyChildUpdate(
  snapshot: AnyMachineSnapshot,
  update: ChildUpdate,
  actorScope: AnyActorScope
): void {
  const { actor } = update;
  if ('id' in update) {
    const { id, counters } = update;
    defineOwnProperty(snapshot.children, id, actor);
    if (counters) {
      snapshot._nextActorIds = mergeActorIdCounters(
        snapshot._nextActorIds,
        counters
      );
    }
    return;
  }
  const children = snapshot.children;
  let owned = actor._parent === actorScope.self;
  for (const key of Object.keys(children)) {
    if (children[key] === actor) {
      owned = true;
      delete children[key];
    }
  }
  if (!owned) {
    fail(
      isDevelopment
        ? `Cannot stop child actor ${actor.id} of ${actorScope.self.id} because it is not a child`
        : xstateError(47, actor.id, actorScope.self.id)
    );
  }
  actorScope.system._unregister(actor);
}

/** @internal */
export const detachedScopes = new WeakSet<AnyActorScope>();

export function assertRaiseEvent(event: unknown): void {
  if (isStr(event)) {
    fail(
      isDevelopment
        ? `Only event objects may be used with raise; use raise({ type: "${event}" }) instead`
        : xstateError(68, event)
    );
  }
}

export function createTransitionEnqueue(
  actorScope: AnyActorScope,
  actions: any[],
  internalEvents: EventObject[],
  {
    registeredActors,
    actorSubscriptions = false,
    createActors = true,
    onRefProducingCall
  }: {
    registeredActors?: Record<string, AnyActorLogic>;
    actorSubscriptions?: boolean;
    createActors?: boolean;
    onRefProducingCall?: () => void;
  } = {}
) {
  let localAllocation: ReturnType<typeof getAllocation> | undefined;
  let closed = false;
  const checkClosed = () => (closed ? (lateEnqueueCall(), true) : false);

  const spawnAttached = (logic: AnyActorLogic, input: any) => {
    if (checkClosed()) return undefined as unknown as AnyActor;
    if (!createActors) {
      onRefProducingCall?.();
      return { id: undefined } as unknown as AnyActor;
    }
    const child = createChildActorRef(actorScope, logic, {
      input,
      parent: actorScope.self
    });
    actions.push(createSpawnEffect(child));
    return child;
  };

  const props: Partial<EnqueueObject<any, any>> = {
    cancel: (id: string | TimerKey) => {
      if (!checkClosed()) {
        const key = isStr(id) ? { id } : id;
        actions.push(createCancelEffect(actorScope, key));
      }
    },
    emit: (emittedEvent) => {
      if (!checkClosed()) {
        actions.push(createEmitEffect(actorScope, emittedEvent));
      }
    },
    log: (...args) => {
      if (!checkClosed()) {
        actions.push(enqueuedAction(actorScope.logger, args));
      }
    },
    raise: (raisedEvent, options) => {
      if (checkClosed()) return;
      assertRaiseEvent(raisedEvent);
      if (options?.delay !== undefined) {
        actions.push(
          makeBuiltIn(
            '@xstate.raise',
            actorScope.self,
            { event: raisedEvent, id: options.id, delay: options.delay },
            [actorScope, raisedEvent, options]
          )
        );
      } else {
        internalEvents.push(raisedEvent);
      }
    },
    spawn: (source: string | AnyActorLogic, options?: any) => {
      if (checkClosed()) return undefined as unknown as AnyActor;
      diagnoseRemovedSystemId(options);
      const src = isStr(source)
        ? source
        : registeredActors &&
          resolveRegisteredActorSource(registeredActors, source);
      const logic = isStr(source)
        ? (registeredActors?.[source] ??
          fail(
            isDevelopment
              ? `Actor source '${source}' is not provided`
              : xstateError(66, source)
          ))
        : source;
      localAllocation ??= getAllocation(actorScope);
      if (!createActors) {
        onRefProducingCall?.();
        const prefix = getActorIdPrefix(src ?? logic);
        const id =
          options?.id ??
          `${prefix}:${nextFreeChildIndex(actorScope, localAllocation, prefix)}`;
        return createInertActorRef({
          id,
          address: detachedScopes.has(actorScope)
            ? undefined
            : `${actorScope.self.address}/${encodeAddressSegment(id)}`,
          src
        });
      }
      const { id, counters } = claimChildId(
        actorScope,
        src ?? logic,
        options?.id,
        localAllocation
      );
      const actor = createChildActorRef(
        actorScope,
        logic,
        {
          ...options,
          ...(src !== undefined && { src }),
          id,
          parent: actorScope.self
        },
        localAllocation
      );
      const effect = createSpawnEffect(actor);
      childUpdates.set(effect, { actor, id, counters });
      actions.push(effect);
      return actor;
    },
    reply: (token, value) => {
      const resolved = resolveReply(token, value);
      if (resolved && !checkClosed()) {
        const { target, event } = resolved;
        actions.push(
          makeBuiltIn(
            '@xstate.sendTo',
            actorScope.self,
            { target, event, id: undefined, delay: undefined },
            [actorScope, target, event, undefined]
          )
        );
      }
    },
    sendTo: (actor, event, options) => {
      if (!checkClosed()) {
        actions.push(
          makeBuiltIn(
            '@xstate.sendTo',
            actorScope.self,
            {
              target: actor,
              event,
              id: options?.id,
              delay: options?.delay
            },
            [actorScope, actor, event, options]
          )
        );
      }
    },
    stop: (actor) => {
      if (!checkClosed() && actor) {
        const actorInstance = actor as AnyActor;
        const effect = makeBuiltIn(
          '@xstate.stop',
          actorScope.self,
          { actor: actorInstance, id: actorInstance.id },
          [actorScope, actorInstance]
        );
        childUpdates.set(effect, { actor: actorInstance });
        actions.push(effect);
        if (createActors) {
          localAllocation ??= getAllocation(actorScope);
          recordStoppedChild(actorScope, actorInstance, localAllocation);
        }
      }
    }
  };

  if (actorSubscriptions) {
    props.ask = (actor: any, event: any, options: any) =>
      spawnAttached(askerLogic, { actor, event, ...options });
    props.listen = (actor: any, eventType: string, mapper: any) =>
      spawnAttached(listenerLogic, { actor, eventType, mapper });
    props.subscribeTo = (actor: any, mappers: any) =>
      spawnAttached(subscriptionLogic, {
        actor,
        mappers: isFn(mappers) ? { snapshot: mappers } : mappers
      });
  }

  const enqueue = createEnqueueObject(props, (action, ...args) => {
    if (checkClosed()) return;
    if (!isFn(action)) {
      if (isDevelopment && createActors) {
        const rawAction: unknown = action;
        const received = isStr(rawAction)
          ? `the string "${rawAction}"`
          : isObj(rawAction)
            ? 'an object'
            : String(action);
        console.warn(
          `enq(...) received ${received} instead of a function, so nothing was enqueued. A named action is undefined when it has no implementation: implement it in setup({ actions }) or the machine config, or pass it to machine.provide({ actions }).`
        );
      }
      return;
    }
    actions.push(enqueuedAction(action, args));
  });
  enqueueClosers.set(enqueue, () => {
    closed = true;
  });
  return enqueue;
}

/** @internal */
export function closeTransitionEnqueue(enqueue: object): void {
  enqueueClosers.get(enqueue)?.();
}

/** @internal Handles an `enq.*` call made after its function returned. */
export function lateEnqueueCall(): any {
  if (isDevelopment) {
    fail('enq.* called after the transition function returned');
  }
}

/** @internal Creates an actor-start effect, including for restored children. */
export function createStartEffect(actor: AnyActor): StartExecutableEffect {
  return makeBuiltIn(XSTATE_START, actor._parent, { actor, id: actor.id }, [
    actor
  ]);
}

/** @internal Recreates a pending logical timer without re-entering its state. */
export function createTimerEffect(
  actorScope: AnyActorScope,
  timer: LogicalTimer,
  delay: number
): RaiseExecutableEffect | SendToExecutableEffect {
  const source = actorScope.self;
  const options = { id: timer.id, seq: timer.seq, delay };
  const isRaise = timer.type === '@xstate.raise';
  const target = timer.target === 'self' ? source : timer.target;
  return makeBuiltIn(
    timer.type,
    source,
    {
      ...(!isRaise && { target }),
      event: timer.event,
      id: timer.id,
      occurrence: timer.occurrence,
      ...(timer.seq !== undefined && { seq: timer.seq }),
      delay
    },
    isRaise
      ? [actorScope, timer.event, options]
      : [actorScope, target, timer.event, options]
  );
}

export function createSpawnEffect(actor: AnyActor): SpawnExecutableEffect {
  return makeBuiltIn(
    XSTATE_SPAWN,
    actor._parent,
    {
      actor,
      id: actor.id,
      logic: (actor as any).logic,
      src: actor.src,
      input: (actor as any).options?.input
    },
    [actor]
  );
}

/** @internal Creates an immediate actor-to-actor delivery effect. */
export function createSendToEffect(
  actorScope: AnyActorScope,
  target: AnyActor,
  event: EventObject
): SendToExecutableEffect {
  return makeBuiltIn(
    '@xstate.sendTo',
    actorScope.self,
    { target, event, id: undefined, delay: undefined },
    [actorScope, target, event, {}]
  );
}

/** @internal Creates the terminal lifecycle effect for an actor. */
export function createTerminationEffect(
  actorScope: AnyActorScope,
  snapshot: Snapshot<unknown>
): TerminateExecutableEffect {
  if (snapshot.status !== 'done' && snapshot.status !== 'error') {
    fail(
      isDevelopment
        ? 'Cannot terminate an active or stopped actor'
        : xstateError(69, actorScope.self.id, snapshot.status)
    );
  }
  const termination: ActorTermination =
    snapshot.status === 'done'
      ? { status: 'done', output: snapshot.output, error: undefined }
      : { status: 'error', output: undefined, error: snapshot.error };
  return makeEffect(
    XSTATE_TERMINATE,
    actorScope.self,
    execTerminate,
    { actor: actorScope.self, id: actorScope.self.id, ...termination },
    [actorScope.self, termination]
  );
}

/** @internal */
export function finalizeTransitionResult<
  TSnapshot extends Snapshot<unknown>,
  TEffect
>(
  actorScope: AnyActorScope,
  previousSnapshot: TSnapshot | undefined,
  [nextSnapshot, effects]: [TSnapshot, TEffect[]]
): [TSnapshot, Array<TEffect | TerminateExecutableEffect>] {
  const isTerm = (s?: Snapshot<unknown>) =>
    s?.status === 'done' || s?.status === 'error';
  return isTerm(nextSnapshot) &&
    !isTerm(previousSnapshot) &&
    !effects.some((e) => isObj(e) && e.type === XSTATE_TERMINATE)
    ? [
        nextSnapshot,
        [...effects, createTerminationEffect(actorScope, nextSnapshot)]
      ]
    : [nextSnapshot, effects];
}

export function deriveDeferredStarts(
  microsteps: readonly Microstep[]
): StartExecutableEffect[] {
  const attached: StartExecutableEffect[] = [];
  const children: StartExecutableEffect[] = [];
  for (const [, effects] of microsteps) {
    for (const effect of effects) {
      if (isBuiltInExecutableEffect(effect) && effect.type === XSTATE_SPAWN) {
        const start = createStartEffect(effect.actor);
        (effect.logic === listenerLogic || effect.logic === subscriptionLogic
          ? attached
          : children
        ).push(start);
      }
    }
  }
  return [...attached, ...children];
}

/** @public */
export function isBuiltInExecutableEffect(
  action: ExecutableEffect
): action is SpecialExecutableEffect {
  return action.kind === 'builtin';
}

/** @public */
export async function executeEffects(
  effects: readonly ExecutableEffect[],
  runtime?: Partial<ActorSystemRuntime>
): Promise<void> {
  for (const effect of effects) {
    await effect.exec(runtime);
  }
}

export function resolveActionsWithContext(
  currentSnapshot: AnyMachineSnapshot,
  actorScope: AnyActorScope,
  actions: AnyAction[],
  emptySlotsAfterShutdown?: AnyMachineSnapshot['children']
): [AnyMachineSnapshot, ExecutableEffect[]] {
  let snap = currentSnapshot;
  const effects: ExecutableEffect[] = [];
  // copy `children` once so each spawn/stop doesn't copy it again (quadratic)
  let ownsChildren = false;

  for (const raw of actions) {
    let effect: any = raw;
    if (isFn(raw)) {
      if ('resolve' in raw) continue;
      effect = enqueuedAction(raw);
    } else if (isObj(raw) && !('kind' in raw)) {
      if (isFn((raw as any).action)) {
        effect = enqueuedAction(raw.action, raw.args);
      } else {
        effect = createEmitEffect(actorScope, raw as EventObject);
      }
    }

    if (effect.kind === 'emit') {
      const { type, ...params } = effect.event as any;
      effect.type = type;
      effect.params = params;
    }

    if (effect.kind === 'builtin') {
      if (effect.type === '@xstate.cancel') {
        const key = effect.args[1];
        if (key) {
          delete effect.id;
          delete effect.seq;
          delete effect.event;
          Object.assign(effect, readTimerKey(key));
        }
      } else if (
        effect.type === '@xstate.raise' ||
        effect.type === '@xstate.sendTo'
      ) {
        const opts = effect.args[effect.args.length - 1];
        if (opts) {
          effect.id = opts.id;
          effect.delay = opts.delay;
        }
      }
    }

    if (
      effect.kind === 'builtin' &&
      effect.type === '@xstate.sendTo' &&
      (effect.target === undefined || isStr(effect.target))
    ) {
      const childId: string | undefined = effect.target;
      const target =
        childId !== undefined && Object.hasOwn(snap.children, childId)
          ? snap.children[childId]
          : undefined;
      if (!target) {
        effects.push(
          createMissingTargetEffect(actorScope, effect.event, childId)
        );
        continue;
      }
      effect = {
        ...effect,
        target,
        args: [effect.args[0], target, ...effect.args.slice(2)]
      };
    }

    if (ownsChildren && effect.kind === 'builtin') {
      const timeout = getInvokeTimeout(effect);
      if (
        timeout &&
        getTimeoutChild(snap.children, timeout.actorId) !==
          getTimeoutChild(currentSnapshot.children, timeout.actorId)
      )
        continue;
    }

    const childUpdate = childUpdates.get(raw as object);
    if (childUpdate) {
      if (!ownsChildren) {
        snap = {
          ...snap,
          children: emptySlotsAfterShutdown ?? { ...snap.children }
        };
        ownsChildren = true;
      }
      if (emptySlotsAfterShutdown) {
        // cleanupResources stops every child from this snapshot. Scanning
        // the remaining keys for each ref would make shutdown quadratic.
        actorScope.system._unregister(childUpdate.actor);
      } else {
        applyChildUpdate(snap, childUpdate, actorScope);
      }
    }

    if (effect.kind === 'builtin' && effect.type === '@xstate.cancel') {
      const key = readTimerKey(effect);
      if (key && 'event' in key) {
        const timers = snap.timers ?? [];
        const matched: LogicalTimer[] = [];
        const remaining: LogicalTimer[] = [];
        for (const timer of timers) {
          (matchesTimerKey(timer, key) ? matched : remaining).push(timer);
        }
        if (matched.length > 0) {
          snap = { ...snap, timers: remaining };
          for (let i = 0; i < matched.length; i++) {
            const resolved = getTimerKey(matched[i]);
            if (i === 0) {
              delete effect.id;
              delete effect.seq;
              delete effect.event;
              Object.assign(effect, resolved);
              effect.args = [effect.args[0], resolved];
              effects.push(effect);
            } else {
              effects.push(
                makeBuiltIn('@xstate.cancel', effect.source, resolved, [
                  effect.args[0],
                  resolved
                ])
              );
            }
          }
          continue;
        }
        const builtIn = getBuiltInTimerIdentity(key.event);
        if (builtIn) {
          const builtInKey: TimerKey = { event: builtIn };
          if (
            timers.some((t) => {
              if (t.id !== undefined || t.seq !== undefined) {
                return false;
              }
              const pendingIdentity = getBuiltInTimerIdentity(t.event);
              return (
                pendingIdentity !== undefined &&
                matchesTimerKey({ event: pendingIdentity }, builtInKey)
              );
            })
          ) {
            continue;
          }
          if (
            Object.keys(key.event).length === Object.keys(builtIn).length &&
            Object.keys(builtIn).every((field) =>
              Object.hasOwn(key.event, field)
            )
          ) {
            const canonical = { event: builtIn };
            effect.event = builtIn;
            effect.args = [effect.args[0], canonical];
          }
        }
        effects.push(effect);
        continue;
      }
    }

    snap = updateLogicalTimers(snap, effect, actorScope);
    effects.push(effect);
  }

  if (ownsChildren) {
    snap = retireInvokeTimeouts(currentSnapshot, snap, actorScope, effects);
  }
  return [snap, effects];
}

export function createEnqueueObject(
  props: Partial<EnqueueObject<any, any>>,
  action: <T extends (...args: any[]) => any>(
    fn: T,
    ...args: Parameters<T>
  ) => void
): EnqueueObject<any, any> {
  const enqueueFn = (
    fn: (...args: any[]) => any,
    ...args: Parameters<typeof fn>
  ) => action(fn, ...args);
  return Object.assign(enqueueFn, {
    cancel: noop,
    emit: noop,
    log: noop,
    raise: noop,
    spawn: emptyActor,
    sendTo: noop,
    reply: noop,
    ask: emptyActor,
    stop: noop,
    listen: emptyActor,
    subscribeTo: emptyActor,
    ...props
  }) as any;
}
