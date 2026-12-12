import isDevelopment from '#is-development';
import type { InternalActorOptions } from './createActor.ts';
import { xstateError } from './xstateError.ts';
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
  parseGeneratedActorId,
  type ActorSystemRuntime,
  type DeadLetterDetail,
  type EventRejectionReason
} from './system.ts';
import type {
  ActorTermination,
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
import { fail, isFn, isObj, isStr, noop } from './utils.ts';

type EffectRuntime = Partial<ActorSystemRuntime>;
type ChildUpdate =
  | [1, AnyActor, string, Record<string, number> | undefined]
  | [0, AnyActor];

const warnedEffectResults = new WeakSet<object>();
const childUpdates = new WeakMap<object, ChildUpdate>();
const enqueueClosers = new WeakMap<object, () => void>();
const emptyActor = () => ({}) as any;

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

export function mergeContextPatch(
  context: MachineContext,
  patch: MachineContext
): MachineContext {
  return { ...context, ...patch };
}

/** @internal Max-merges generated-id counter records, copy-on-write. */
export function mergeActorIdCounters(
  current: Record<string, number> | undefined,
  update: Record<string, number>
): Record<string, number> {
  const merged = { ...current };
  for (const key of Object.keys(update)) {
    merged[key] = Math.max(merged[key] ?? 0, update[key]);
  }
  return merged;
}

/** Mutates `snapshot.children`, so the caller must own that object. */
function applyChildUpdate(
  snapshot: AnyMachineSnapshot,
  update: ChildUpdate,
  actorScope: AnyActorScope
): AnyMachineSnapshot {
  if (update[0]) {
    const [, actor, id, counters] = update;
    // defineProperty keeps ids like `__proto__` as own data properties.
    Object.defineProperty(snapshot.children, id, {
      value: actor,
      writable: true,
      enumerable: true,
      configurable: true
    });
    return {
      ...snapshot,
      ...(counters && {
        _nextActorIds: mergeActorIdCounters(snapshot._nextActorIds, counters)
      })
    };
  }
  const actor = update[1];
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
  return snapshot;
}

type SpawnAllocation = [
  actors: AnyActor[],
  counters: Map<string, number>,
  claimed: Map<string, AnyActor | undefined>,
  stopped: Set<AnyActor>,
  contextActors: AnyActor[]
];

const spawnAllocations = new WeakMap<object, SpawnAllocation>();

const createSpawnAllocation = (): SpawnAllocation => [
  [],
  new Map(),
  new Map(),
  new Set(),
  []
];

function getAllocation(
  actorScope: AnyActorScope,
  localAllocation?: SpawnAllocation
): SpawnAllocation {
  return (
    spawnAllocations.get(actorScope) ??
    localAllocation ??
    createSpawnAllocation()
  );
}

/** @internal Creates a child and commits its allocation only on success. */
export function createChildActorRef(
  actorScope: AnyActorScope,
  logic: AnyActorLogic,
  options: InternalActorOptions<AnyActorLogic>,
  localAllocation?: SpawnAllocation
): AnyActor {
  const allocation = spawnAllocations.get(actorScope) ?? localAllocation;
  try {
    const actor = actorScope.system.createActorRef(logic, options);
    allocation?.[0].push(actor);
    if (options.id !== undefined) {
      allocation?.[2].set(options.id, actor);
    }
    return actor;
  } catch (error) {
    if (
      allocation &&
      options.id !== undefined &&
      allocation[2].get(options.id) === undefined
    ) {
      allocation[2].delete(options.id);
    }
    throw error;
  }
}

/** @internal Tracks context actors separately so initialization can recover using them. */
export function trackContextSpawn(
  actorScope: AnyActorScope,
  actor: AnyActor
): void {
  spawnAllocations.get(actorScope)?.[4].push(actor);
}

/** @internal Discards allocations from an aborted transition. */
export function discardSpawnedActors(
  actorScope: AnyActorScope,
  includeContext = false
): void {
  const allocation = spawnAllocations.get(actorScope);
  if (!allocation) {
    return;
  }
  const actors = allocation[0].splice(0);
  if (includeContext) {
    actors.push(...allocation[4].splice(0));
  }
  for (const actor of actors) {
    actorScope.system.discardActorRef(actor);
    recordStoppedChild(actorScope, actor);
  }
}

/** @internal Releases tracking refs after successful macrostep calculation. */
export function completeSpawnAllocation(actorScope: AnyActorScope): void {
  const allocation = spawnAllocations.get(actorScope);
  if (allocation) {
    allocation[0].length = 0;
    allocation[2].clear();
    allocation[3].clear();
    allocation[4].length = 0;
  }
}

/** @internal */
export function beginSpawnAllocation(actorScope: AnyActorScope): void {
  spawnAllocations.set(actorScope, createSpawnAllocation());
}

function getWorkingSnapshotOf(actorScope: AnyActorScope):
  | {
      _nextActorIds?: Record<string, number>;
      children?: Record<string, AnyActor | undefined>;
    }
  | undefined {
  return (actorScope.self as any)._snapshot;
}

function assertUnreservedPrefix(prefix: string): void {
  if (
    isDevelopment &&
    (prefix.startsWith('xstate.') || prefix.startsWith('@xstate.'))
  ) {
    fail(
      `Child actor ids with the "xstate." or "@xstate." prefix are reserved for internal actors; rename the "${prefix}" source or logic id.`
    );
  }
}

function nextChildIndex(
  actorScope: AnyActorScope,
  allocation: SpawnAllocation,
  prefix: string
): number {
  return Math.max(
    allocation[1].get(prefix) ?? 0,
    getWorkingSnapshotOf(actorScope)?._nextActorIds?.[prefix] ?? 0
  );
}

function nextFreeChildIndex(
  actorScope: AnyActorScope,
  allocation: SpawnAllocation,
  prefix: string
): number {
  let next = nextChildIndex(actorScope, allocation, prefix);
  const children = getWorkingSnapshotOf(actorScope)?.children;
  while (
    allocation[2].has(`${prefix}:${next}`) ||
    children?.[`${prefix}:${next}`]
  ) {
    next++;
  }
  return next;
}

/** @internal */
export function allocateChildId(
  actorScope: AnyActorScope,
  src: string | AnyActorLogic,
  localAllocation?: SpawnAllocation
): { id: string; counters: Record<string, number> } {
  if (isDevelopment && !spawnAllocations.get(actorScope)) {
    console.warn(
      'A child id was generated outside a spawn-allocation transaction; ids may repeat across enqueue objects. Transition entry points must call beginSpawnAllocation().'
    );
  }
  const allocation = getAllocation(actorScope, localAllocation);
  const prefix = getActorIdPrefix(src);
  assertUnreservedPrefix(prefix);
  const next = nextFreeChildIndex(actorScope, allocation, prefix);
  const id = `${prefix}:${next}`;
  allocation[1].set(prefix, next + 1);
  allocation[2].set(id, undefined);
  return { id, counters: { [prefix]: next + 1 } };
}

/** @internal */
export function assertChildIdFree(
  actorScope: AnyActorScope,
  id: string,
  localAllocation?: SpawnAllocation
): void {
  const allocation = getAllocation(actorScope, localAllocation);
  const existing = getWorkingSnapshotOf(actorScope)?.children?.[id];
  if (
    allocation[2].has(id) ||
    (existing !== undefined &&
      !allocation[3].has(existing) &&
      existing.getSnapshot().status === 'active')
  ) {
    fail(
      isDevelopment
        ? `Cannot spawn child actor with id '${id}': the id is already in use by another child of '${actorScope.self.id}'. Stop the existing child before reusing its id.`
        : xstateError(67, id, actorScope.self.id)
    );
  }
  allocation[2].set(id, undefined);
}

function recordStoppedChild(
  actorScope: AnyActorScope,
  actor: AnyActor,
  localAllocation?: SpawnAllocation
): void {
  const allocation = spawnAllocations.get(actorScope) ?? localAllocation;
  if (allocation) {
    allocation[3].add(actor);
    if (allocation[2].get(actor.id) === actor) {
      allocation[2].delete(actor.id);
    }
  }
}

/** @internal */
export function reserveChildId(
  actorScope: AnyActorScope,
  id: string,
  localAllocation?: SpawnAllocation
): Record<string, number> | undefined {
  const generated = parseGeneratedActorId(id);
  if (!generated) {
    return undefined;
  }
  assertUnreservedPrefix(generated.prefix);
  const allocation = getAllocation(actorScope, localAllocation);
  const next = Math.max(
    nextChildIndex(actorScope, allocation, generated.prefix),
    generated.index + 1
  );
  allocation[1].set(generated.prefix, next);
  return { [generated.prefix]: next };
}

/** @internal */
export function takeSpawnAllocationCounters(
  actorScope: AnyActorScope
): Record<string, number> | undefined {
  const counters = spawnAllocations.get(actorScope)?.[1];
  return counters?.size ? Object.fromEntries(counters) : undefined;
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
  const localAllocation =
    spawnAllocations.get(actorScope) ?? createSpawnAllocation();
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
        actions.push(
          makeBuiltIn('@xstate.cancel', actorScope.self, key, [actorScope, key])
        );
      }
    },
    emit: (emittedEvent) => {
      if (!checkClosed()) {
        actions.push(createEmitEffect(actorScope, emittedEvent));
      }
    },
    log: (...args) => {
      if (!checkClosed()) {
        actions.push({
          kind: 'action',
          type: actorScope.logger.name || '(anonymous)',
          action: actorScope.logger,
          exec: execCustomEffect,
          params: { action: actorScope.logger, args },
          args
        });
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
      if (!createActors) {
        onRefProducingCall?.();
        const prefix = getActorIdPrefix(src ?? logic);
        const id =
          options?.id ??
          `${prefix}:${nextFreeChildIndex(actorScope, getAllocation(actorScope, localAllocation), prefix)}`;
        return createInertActorRef({
          id,
          address: detachedScopes.has(actorScope)
            ? undefined
            : `${actorScope.self.address}/${encodeAddressSegment(id)}`,
          src
        });
      }
      let id = options?.id;
      let counters: Record<string, number> | undefined;
      if (id === undefined) {
        ({ id, counters } = allocateChildId(
          actorScope,
          src ?? logic,
          localAllocation
        ));
      } else {
        assertChildIdFree(actorScope, id, localAllocation);
        counters = reserveChildId(actorScope, id, localAllocation);
      }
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
      childUpdates.set(effect, [1, actor, id, counters]);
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
        childUpdates.set(effect, [0, actorInstance]);
        actions.push(effect);
        recordStoppedChild(actorScope, actorInstance, localAllocation);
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
    actions.push({
      kind: 'action',
      type: action.name || '(anonymous)',
      action,
      exec: execCustomEffect,
      params: { action, args },
      args
    });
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
  effects: ReadonlyArray<ExecutableEffect>
): StartExecutableEffect[] {
  const attached: StartExecutableEffect[] = [];
  const children: StartExecutableEffect[] = [];
  for (const effect of effects) {
    if (isBuiltInExecutableEffect(effect) && effect.type === XSTATE_SPAWN) {
      const start = createStartEffect(effect.actor);
      (effect.logic === listenerLogic || effect.logic === subscriptionLogic
        ? attached
        : children
      ).push(start);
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
  _event: AnyEventObject,
  actorScope: AnyActorScope,
  actions: AnyAction[]
): [AnyMachineSnapshot, ExecutableEffect[]] {
  let snap = currentSnapshot;
  const effects: ExecutableEffect[] = [];
  // copy `children` once so each spawn/stop doesn't copy it again (quadratic)
  let ownsChildren = false;

  for (const raw of actions) {
    let effect: any = raw;
    if (isFn(raw)) {
      if ('resolve' in raw) continue;
      effect = {
        kind: 'action',
        type: raw.name || '(anonymous)',
        action: raw,
        exec: execCustomEffect,
        params: undefined,
        args: []
      };
    } else if (isObj(raw) && !('kind' in raw)) {
      if (isFn((raw as any).action)) {
        const rec = raw as any;
        effect = {
          kind: 'action',
          type: rec.action.name || '(anonymous)',
          action: rec.action,
          exec: execCustomEffect,
          params: { action: rec.action, args: rec.args },
          args: rec.args
        };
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

    const childUpdate = childUpdates.get(raw as object);
    if (childUpdate) {
      if (!ownsChildren) {
        snap = { ...snap, children: { ...snap.children } };
        ownsChildren = true;
      }
      snap = applyChildUpdate(snap, childUpdate, actorScope);
    }

    snap = updateLogicalTimers(snap, effect, actorScope);
    effects.push(effect);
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
