import isDevelopment from '#is-development';
import { protectSelectionRelay } from './transitionSelection.ts';
import type { InspectionEvent } from './inspection.ts';
import type { StandardSchemaV1 } from './schema.types.ts';
import type { InternalActorOptions } from './createActor.ts';
import {
  AnyEventObject,
  ActorTermination,
  ActorSystemInfo,
  AnyActor,
  Observer,
  EventObject,
  Subscription,
  AnyActorLogic,
  LogicalTimer,
  TimerKey
} from './types.ts';
import type { HomomorphicOmit } from './typeUtils.ts';
import { XSTATE_TIMER } from './constants.ts';
import {
  getBuiltInTimerIdentity,
  getScheduledTimerKey,
  matchesScheduledTimerKey,
  matchesTimerOccurrence
} from './timerKey.ts';
import { addSub, isFn, isStr, noop, toObserver } from './utils.ts';
import { reportUnhandledError } from './reportUnhandledError.ts';
import { attachAmbientInspector } from './inspectionAmbient.ts';
import {
  visibleRegistryActor,
  registryActors,
  assertRegistryKeyAvailable,
  markSystemSnapshotDirty,
  isStoppedRegistryActor
} from './snapshotActorRef.ts';
import {
  createMissingAddressError,
  isSerializedActorRef,
  resolveSerializedActorRef,
  getAddressId
} from './remoteActorRef.ts';
import {
  rejectUndeliverableEvent,
  deliverEvent,
  stopActor as stopActorLocally,
  terminateActor as terminateActorLocally,
  runStep
} from './runtimeHelpers.ts';

interface ScheduledTimer {
  key: TimerKey;
  scheduledAt: number;
  dueAt: number;
  delay: number;
  source: AnyActor;
}

export interface Clock {
  /** Returns the clock's current time in milliseconds. */
  now?(): number;
  setTimeout(fn: (...args: any[]) => void, timeout: number): any;
  clearTimeout(id: any): void;
}

interface Scheduler {
  schedule(source: AnyActor, key: TimerKey, delay: number): void;
  cancel(source: AnyActor, key: TimerKey): void;
  cancelAll(actor: AnyActor): void;
}

let executionIdPrefix: string | undefined;
let nextExecutionId = 0;

function createExecutionIdPrefix(): string {
  const c = globalThis.crypto;
  if (c?.getRandomValues) {
    try {
      return Array.from(c.getRandomValues(new Uint32Array(4)), (v) =>
        v.toString(36).padStart(7, '0')
      ).join('');
    } catch {
      // Fall through to randomUUID.
    }
  }
  if (c?.randomUUID) {
    try {
      return c.randomUUID().replaceAll('-', '');
    } catch {
      // Fall back below.
    }
  }
  return `xstate-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

function createExecutionId(): string {
  executionIdPrefix ??= createExecutionIdPrefix();
  return `${executionIdPrefix}:${(nextExecutionId++).toString(36)}`;
}

/**
 * The identity a durable execution pins on every system its transitions
 * create. Shared across all transitions (and replays) of one execution, so
 * session ids become a deterministic function of actor-creation order:
 * `<executionId>:0`, `<executionId>:1`, … A replayed execution re-creates
 * the same session ids, so journaled completion events (which carry the
 * producing incarnation's `sessionId`) still match the children the replay
 * re-creates.
 */
export interface ExecutionIdentity {
  executionId: string;
  nextSessionId: number;
}

let ambientExecutionIdentity: ExecutionIdentity | undefined;

/** @internal Runs `fn` with systems it creates pinned to `identity`. */
export function withExecutionIdentity<T>(
  identity: ExecutionIdentity | undefined,
  fn: () => T
): T {
  if (!identity) {
    return fn();
  }
  const previous = ambientExecutionIdentity;
  ambientExecutionIdentity = identity;
  try {
    return fn();
  } finally {
    ambientExecutionIdentity = previous;
  }
}

/** @internal */
export { withSystemInspector } from './inspectionAmbient.ts';

/**
 * Derives the deterministic id prefix for a generated actor id from its actor
 * source: the registered source key when the source is a string, the logic's
 * own `id` otherwise, with `x` as the last-resort prefix.
 *
 * @internal
 */
export function getActorIdPrefix(
  src: string | AnyActorLogic | undefined
): string {
  if (isStr(src)) {
    return src;
  }
  const logicId = (src as { id?: unknown } | undefined)?.id;
  return isStr(logicId) && logicId.length ? logicId : 'x';
}

/**
 * Encodes one actor id as an address segment. `/` separates segments, so it
 * is percent-encoded, and the escape character `%` is escaped first so the
 * encoding stays injective: the ids 'a/b' and 'a%2Fb' must not produce the
 * same address.
 *
 * @internal
 */
export function encodeAddressSegment(id: string): string {
  return id.includes('/') || id.includes('%')
    ? id.replaceAll('%', '%25').replaceAll('/', '%2F')
    : id;
}

/**
 * Parses a generated-shaped actor id (`prefix:<n>`). This single definition is
 * the determinism contract for id reservation: live allocation, replay, and
 * restore must all agree on what counts as generated-shaped. Deliberately
 * broader than ids a generated allocation could produce — over-reserving
 * skips numbers, which is harmless, while under-reserving could collide.
 *
 * @internal
 */
export function parseGeneratedActorId(
  id: string
): { prefix: string; index: number } | undefined {
  const separator = id.lastIndexOf(':');
  if (separator <= 0 || separator === id.length - 1) {
    return undefined;
  }
  const index = Number(id.slice(separator + 1));
  return Number.isSafeInteger(index) && index >= 0
    ? { prefix: id.slice(0, separator), index }
    : undefined;
}

/**
 * The id (and address root segment) of the first parentless actor of a logic:
 * the logic's own name, or `x:0` for anonymous logic.
 *
 * @internal
 */
export function getRootActorId(
  src: string | AnyActorLogic | undefined
): string {
  const prefix = getActorIdPrefix(src);
  return prefix === 'x' ? 'x:0' : prefix;
}

export function resolveActorId(
  system: AnyActorSystem,
  requestedId: string | undefined,
  options?: {
    parent?: AnyActor;
    src?: string | AnyActorLogic;
  }
): string {
  const parent = options?.parent;
  const keyFor = (prefix: string) =>
    `${parent ? parent.address : ''}|${prefix}`;
  const bump = (key: string, next: number) => {
    const counters = system._snapshot._nextActorIds;
    if ((counters[key] ?? 0) < next) {
      system._snapshot._nextActorIds = { ...counters, [key]: next };
      markSystemSnapshotDirty(system);
    }
  };
  if (requestedId !== undefined) {
    const generated = parseGeneratedActorId(requestedId);
    if (generated) {
      bump(keyFor(generated.prefix), generated.index + 1);
    } else if (!parent) {
      bump(keyFor(requestedId), 1);
    }
    return requestedId;
  }
  const prefix = getActorIdPrefix(options?.src);
  const key = keyFor(prefix);
  const counter = system._snapshot._nextActorIds[key] ?? 0;
  bump(key, counter + 1);
  return !parent && prefix !== 'x' && counter === 0
    ? prefix
    : `${prefix}:${counter}`;
}

/** @internal */
export function bookSessionId(system: AnyActorSystem): string {
  return `${system._identity.executionId}:${system._identity.nextSessionId++}`;
}

/**
 * Runtime operations used to execute effects.
 *
 * XState calculates pure transitions; a runtime executes their effects. The
 * built-in local runtime is one implementation at the same level as any
 * other: install a different one via `system.runtime` (for durable hosts,
 * through `createDurable`'s adapter runtime operations).
 */
/**
 * Why an event was not delivered: `'invalidEvent'` (payload failed its
 * declared schema), `'internalEvent'` (an internal event type sent from
 * outside its owning actor), `'stopped'` (the target actor already stopped)
 * or `'missingTarget'` (`enq.sendTo` received an undefined ref, an unknown
 * child id, or the `parent` of a root actor). Hosts may report additional
 * reasons.
 *
 * @public
 */
export type EventRejectionReason =
  | 'invalidEvent'
  | 'internalEvent'
  | 'stopped'
  | 'missingTarget'
  | (string & {});

/**
 * Extra detail attached to a dead letter.
 *
 * @public
 */
export interface DeadLetterDetail {
  /** Standard Schema issues for `invalidEvent` rejections. */
  issues?: readonly StandardSchemaV1.Issue[];
  /** The underlying error describing the rejection. */
  error?: Error;
  /**
   * The unresolved target id for `missingTarget` rejections (the child id
   * passed to `enq.sendTo`), when one was given.
   */
  targetId?: string | undefined;
}

/**
 * Describes an event that was rejected at the delivery boundary instead of
 * being delivered to its target actor (a dead letter).
 *
 * @public
 */
export interface EventRejection extends DeadLetterDetail {
  /** The event that was rejected. */
  event: AnyEventObject;
  /** The actor the event was addressed to. */
  targetRef: AnyActor | undefined;
  /** The `id` of the target actor. */
  targetId: string | undefined;
  /** The actor that sent the event, or `undefined` for an external send. */
  sourceRef: AnyActor | undefined;
  /** Whether the event came from outside the system or from another actor. */
  eventOrigin: 'external' | 'actor';
  reason: EventRejectionReason;
}

/** @public */
export interface ActorEmission {
  actorRef: AnyActor;
  event: AnyEventObject;
}

/** @experimental */
export interface ActorSystemRuntime {
  /** Publishes a newly created actor to the runtime. */
  spawnActor(
    source: AnyActor | undefined,
    actor: AnyActor
  ): void | PromiseLike<void>;
  /** Starts an actor. */
  startActor(actor: AnyActor): void | PromiseLike<void>;
  /** Stops an actor without producing a completion result. */
  stopActor(actor: AnyActor): void | PromiseLike<void>;
  /** Completes or errors an actor and publishes its terminal result. */
  terminateActor(
    actor: AnyActor,
    termination: ActorTermination
  ): void | PromiseLike<void>;
  /** Delivers an event between actors. */
  sendEvent(
    source: AnyActor | undefined,
    target: AnyActor,
    event: AnyEventObject
  ): void | PromiseLike<void>;
  /** Delivers an emitted event, after system emission observers have run. */
  emitEvent(source: AnyActor, event: EventObject): void | PromiseLike<void>;
  /**
   * Schedules a logical timer. `source.address` and `timer` identify it; when
   * it fires, deliver `{ type: 'xstate.timer', ...timer }` to `source`. Preserve
   * `occurrence` in that input, but exclude it from cancellation lookup keys.
   */
  scheduleTimer(
    source: AnyActor,
    timer: TimerKey,
    delay: number
  ): void | PromiseLike<void>;
  /** Cancels one logical timer. */
  cancelTimer(source: AnyActor, timer: TimerKey): void | PromiseLike<void>;
  /**
   * Runs an async actor's entire body as one durable unit. The actor is the
   * natural journal entry: its identity — `address`, string `src` key and
   * serializable `input` — crosses any boundary, so a host can wrap `exec`
   * in its own step primitive, or ignore `exec` entirely and re-run the
   * registered logic on a remote executor from `(src, input)` alone. The
   * default runs the body in this process, unjournaled.
   *
   * Like `runStep`, this is an orchestration frame: it may span external
   * events and must never be serialized behind other runtime operations.
   */
  runLogic(
    actor: AnyActor,
    exec: () => PromiseLike<unknown>
  ): PromiseLike<unknown>;
  /**
   * Runs one keyed step of an async actor (`enq.step`). The default journals
   * the result in the actor's own snapshot; a durable host implements this
   * to journal steps in its own journal instead — memoized results replay
   * without re-running `exec`.
   *
   * Unlike other runtime operations, a step is an orchestration frame that
   * may itself await runtime operations, so implementations must not
   * serialize it behind them.
   */
  runStep(
    actor: AnyActor,
    key: string,
    exec: () => unknown | PromiseLike<unknown>
  ): unknown | PromiseLike<unknown>;
  /**
   * Reports an undeliverable event. Delivery stays at-most-once — this is
   * observability, not retry. The system always calls its
   * `onRejectedEvent` listeners first; the default then logs in development.
   * `detail` carries validation issues and the underlying error for events
   * rejected at the delivery boundary.
   */
  deadLetter(
    source: AnyActor | undefined,
    target: AnyActor | undefined,
    event: AnyEventObject,
    reason: EventRejectionReason,
    detail?: DeadLetterDetail
  ): void | PromiseLike<void>;
  /** Cancels all logical timers owned by an actor. */
  cancelAllTimers(source: AnyActor): void | PromiseLike<void>;
}

/** @internal Every operation of `ActorSystemRuntime`, for runtime wrappers. */
export const RUNTIME_OPERATIONS = [
  'spawnActor',
  'startActor',
  'stopActor',
  'terminateActor',
  'emitEvent',
  'scheduleTimer',
  'cancelTimer',
  'cancelAllTimers',
  'deadLetter'
  // `runLogic`, `runStep` and `sendEvent` are deliberately absent: durable
  // executions wire them separately, since logic bodies and steps await
  // other runtime operations and root-addressed sends are captured per
  // batch.
] as const satisfies readonly (keyof ActorSystemRuntime)[];

type ScheduledTimerId = string & { __scheduledTimerId: never };

const emptyScheduledTimers = Object.freeze(
  {}
) as ActorSystem<any>['_snapshot']['_scheduledTimers'];

function createScheduledTimerId(
  actor: AnyActor,
  key: TimerKey
): ScheduledTimerId {
  return getScheduledTimerKey(actor, key) as ScheduledTimerId;
}

function findLogicalTimer(
  source: AnyActor,
  key: TimerKey
): LogicalTimer | undefined {
  return (
    source.getSnapshot()?.timers as readonly LogicalTimer[] | undefined
  )?.find((timer) => matchesTimerOccurrence(timer, key));
}

/** @public */
export interface ActorSystem<
  T extends ActorSystemInfo
> extends ActorSystemRuntime {
  /** @internal Allocates an actor reference during snapshot calculation. */
  createActorRef(
    logic: AnyActorLogic,
    options: InternalActorOptions<AnyActorLogic>
  ): AnyActor;
  /** @internal Completes an invoke reference reserved before parent entry. */
  initializeActorRef(actor: AnyActor, input: unknown): void;
  /** @internal Discards an allocation whose creation effects will not run. */
  discardActorRef(actor: AnyActor): void;
  /** @internal Stages registry updates while calculating a candidate snapshot. */
  _withRegistryTransaction?<T>(calculate: () => T): T;
  /** @internal Exposes the committed registry to assertions and observers. */
  _withCommittedRegistry?<T>(read: () => T): T;
  /** @internal */
  children: Map<string, AnyActor>;
  /** @internal Avoids materializing the registered-actor map. */
  _getRootActor?: () => AnyActor | undefined;
  /** @internal Avoids materializing the registered-actor map. */
  _peekChildren?: () => Map<string, AnyActor> | undefined;
  /** @internal */
  reverseKeyedActors: WeakMap<AnyActor, keyof T['actors']>;
  /** @internal */
  keyedActors: Map<keyof T['actors'], AnyActor | undefined>;
  /** @internal */
  _peekKeyedActors?: () =>
    | Map<keyof T['actors'], AnyActor | undefined>
    | undefined;
  /**
   * @internal Returns the live actor at a logical address, if any. Resolves
   * serialized actor refs used as send targets.
   */
  _getByAddress?: (address: string) => AnyActor | undefined;
  /** @internal */
  _register: (sessionId: string, actor: AnyActor) => string;
  /** @internal */
  _unregister: (actor: AnyActor) => void;
  /** @internal */
  _set: <K extends keyof T['actors']>(key: K, actor: AnyActor) => void;
  get: <K extends keyof T['actors']>(key: K) => T['actors'][K] | undefined;
  getAll: () => Partial<T['actors']>;

  inspect: (
    observer:
      | Observer<InspectionEvent>
      | ((inspectionEvent: InspectionEvent) => void)
  ) => Subscription;
  /**
   * Subscribes to events the system could not deliver (dead letters): sends
   * to a stopped actor, events rejected at the delivery boundary
   * and internal events sent from outside their owner. Listeners run in
   * registration order; a listener that throws does not prevent the others.
   * The `onRejectedEvent` option on `createActor` registers a listener the
   * same way.
   *
   * @public
   */
  onRejectedEvent: (
    listener: (rejection: EventRejection) => void
  ) => Subscription;
  /**
   * Observes emitted events from every actor in this system, before runtime
   * delivery. Listeners run in registration order; errors do not prevent
   * other listeners or delivery. Unsubscribe to stop observing.
   *
   * @public
   */
  onEmitted: (listener: (emission: ActorEmission) => void) => Subscription;
  /** @internal */
  _notifyEmitted: (actorRef: AnyActor, event: AnyEventObject) => void;
  /** @internal Avoids collecting inspection-only transition metadata. */
  _hasInspectionObservers?: () => boolean;
  /** @internal */
  _sendInspectionEvent: (
    event: HomomorphicOmit<InspectionEvent, 'rootId'>
  ) => void;
  /** @internal */
  _relay: (
    source: AnyActor | undefined,
    target: AnyActor,
    event: AnyEventObject
  ) => void | PromiseLike<void>;
  scheduler: Scheduler;
  getSnapshot: () => {
    _scheduledTimers: Record<string, ScheduledTimer>;
  };
  /**
   * Runtime identity shared by every snapshot view of this actor system.
   *
   * @internal
   */
  _identity: {
    executionId: string;
    nextSessionId: number;
  };
  /** @internal */
  _snapshot: {
    _scheduledTimers: Record<ScheduledTimerId, ScheduledTimer>;
    /** Deterministic generated-id counters keyed by `${parentAddress}|${srcPrefix}`. */
    _nextActorIds: Record<string, number>;
  };
  /** @internal */
  _snapshotVersion: number;
  start: () => void;
  _clock: Clock;
  _logger: (...args: any[]) => void;
  /**
   * The runtime executing this system's effects. When unset, the built-in
   * local in-memory runtime runs them; `createActor(machine).start()` is just
   * that built-in runtime. A host runtime installed here applies to every
   * actor in the system — snapshot-scoped views and children created later
   * included — and may implement any subset of operations, with the rest
   * keeping the built-in behavior.
   *
   * An operation that returns a promise owns its own failure handling: the
   * paths that hand work to a runtime do not await it. `createDurable`
   * tracks its adapter's operations and fails `executeEffects` when one
   * rejects.
   *
   * Durable hosts should provide this through `createDurable`'s
   * adapter runtime operations rather than assigning it directly.
   */
  runtime?: Partial<ActorSystemRuntime>;
}

/** @public */
export type AnyActorSystem = ActorSystem<any>;

// These optional lazy fields intentionally have no emitted initializers.
// oxlint-disable-next-line typescript/no-unsafe-declaration-merging
interface RuntimeSystem<T extends ActorSystemInfo> extends ActorSystemRuntime {
  runtime?: Partial<ActorSystemRuntime>;
  _children?: Map<string, AnyActor>;
  _keyedActors?: Map<keyof T['actors'], AnyActor | undefined>;
  _reverseKeyedActors?: WeakMap<AnyActor, keyof T['actors']>;
  _inspectionObservers?: Set<Observer<InspectionEvent>>;
  _timerMap?: { [id: ScheduledTimerId]: number };
  _timerEvents?: {
    [id: ScheduledTimerId]: {
      event: EventObject;
      sessionId: string | undefined;
    };
  };
  _rejectionListeners?: Set<(rejection: EventRejection) => void>;
  _emissionListeners?: Set<(emission: ActorEmission) => void>;
}

function clockNow(sys: any): number {
  return sys._clock.now?.() ?? Date.now();
}

function recordSent(
  sys: any,
  source: AnyActor | undefined,
  target: AnyActor,
  event: AnyEventObject,
  delay?: number,
  id?: string
): void {
  if (
    !sys._inspectionObservers?.size ||
    !source ||
    !(source as any)._inTransition
  ) {
    return;
  }
  ((source as any)._collectedSent ??= []).push({
    targetRef: target,
    targetId: target.id,
    event,
    delay,
    id
  });
}

function recordTimerSend(
  sys: any,
  source: AnyActor,
  key: TimerKey,
  delay: number,
  timer = findLogicalTimer(source, key)
): void {
  if (timer) {
    recordSent(
      sys,
      source,
      timer.target === 'self' ? source : timer.target,
      timer.event,
      delay,
      timer.id
    );
  }
}

function notifySet<T>(
  set: Set<(arg: T) => void> | undefined,
  payload: T
): void {
  if (!set?.size) {
    return;
  }
  for (const fn of [...set]) {
    try {
      fn(payload);
    } catch (err) {
      reportUnhandledError(err);
    }
  }
}

type RegistryUpdate<TKey> =
  | { type: 'set'; key: TKey; actor: AnyActor; replaces?: AnyActor }
  | { type: 'unregister'; key: TKey | undefined; actor: AnyActor };

interface RuntimeSystemOptions<T extends ActorSystemInfo> {
  clock: Clock;
  logger: (...args: any[]) => void;
  createActorRef: ActorSystem<T>['createActorRef'];
  initializeActorRef: ActorSystem<T>['initializeActorRef'];
  discardActorRef: ActorSystem<T>['discardActorRef'];
}

class RuntimeSystem<T extends ActorSystemInfo> implements ActorSystem<T> {
  public _identity = ambientExecutionIdentity ?? {
    executionId: createExecutionId(),
    nextSessionId: 0
  };
  public _snapshot: ActorSystem<T>['_snapshot'];
  public _snapshotVersion = 0;
  public scheduler: Scheduler = this;
  public _clock: Clock;
  public _logger: (...args: any[]) => void;
  public createActorRef: ActorSystem<T>['createActorRef'];
  public initializeActorRef: ActorSystem<T>['initializeActorRef'];
  public discardActorRef: ActorSystem<T>['discardActorRef'];

  private registryUpdates?: RegistryUpdate<keyof T['actors']>[];
  private registryAllocations?: AnyActor[];

  public _withRegistryTransaction<TResult>(calculate: () => TResult): TResult {
    const parentUpdates = this.registryUpdates;
    const parentAllocations = this.registryAllocations;
    const updates = (this.registryUpdates ??= []);
    const allocations = (this.registryAllocations ??= []);
    const savepoint = updates.length;
    const allocationSavepoint = allocations.length;
    const version = this._snapshotVersion;
    try {
      const result = calculate();
      if (!parentUpdates) {
        if (updates.length && version !== this._snapshotVersion) {
          this.projectRegistry(updates, true);
        }
        this.registryUpdates = undefined;
        for (const update of updates) {
          if (update.type === 'set') {
            this._set(update.key, update.actor, update.replaces);
          } else {
            this._unregister(update.actor);
          }
        }
      }
      return result;
    } catch (error) {
      updates.length = savepoint;
      for (const actor of allocations.splice(allocationSavepoint)) {
        this.discardActorRef(actor);
      }
      throw error;
    } finally {
      this.registryUpdates = parentUpdates;
      this.registryAllocations = parentAllocations;
    }
  }

  public _withCommittedRegistry<TResult>(read: () => TResult): TResult {
    const updates = this.registryUpdates;
    if (!updates) {
      return read();
    }
    const allocations = this.registryAllocations;
    this.registryUpdates = undefined;
    this.registryAllocations = undefined;
    try {
      return read();
    } finally {
      this.registryUpdates = updates;
      this.registryAllocations = allocations;
    }
  }

  public get children(): Map<string, AnyActor> {
    const children = (this._children ??= new Map());
    if (this._getRootActor()) {
      children.set(this._rootActor.sessionId, this._rootActor);
    }
    return children;
  }

  public set children(children: Map<string, AnyActor>) {
    this._children = children;
  }

  public _getRootActor(): AnyActor | undefined {
    return this._rootActor._isRunning() ? this._rootActor : undefined;
  }

  public _peekChildren(): Map<string, AnyActor> | undefined {
    let candidate: Map<string, AnyActor> | undefined;
    for (const update of this.registryUpdates ?? []) {
      if (
        update.type === 'unregister' &&
        update.actor.sessionId !== undefined &&
        this._children?.has(update.actor.sessionId)
      ) {
        (candidate ??= new Map(this._children)).delete(update.actor.sessionId);
      }
    }
    return candidate ?? this._children;
  }

  public get keyedActors(): Map<keyof T['actors'], AnyActor | undefined> {
    return (this._keyedActors ??= new Map());
  }

  public set keyedActors(actors: Map<keyof T['actors'], AnyActor | undefined>) {
    this._keyedActors = actors;
  }

  public get reverseKeyedActors(): WeakMap<AnyActor, keyof T['actors']> {
    return (this._reverseKeyedActors ??= new WeakMap());
  }

  public set reverseKeyedActors(actors: WeakMap<AnyActor, keyof T['actors']>) {
    this._reverseKeyedActors = actors;
  }

  /** @internal Avoids materializing the receptionist for empty systems. */
  public _peekKeyedActors():
    | Map<keyof T['actors'], AnyActor | undefined>
    | undefined {
    const updates = this.registryUpdates;
    if (!updates?.length) {
      return this._keyedActors;
    }
    return this.projectRegistry(updates);
  }

  private projectRegistry(
    updates: RegistryUpdate<keyof T['actors']>[],
    checkConflicts = false
  ) {
    const actors = new Map(this._keyedActors);
    for (const update of updates) {
      if (update.type === 'set') {
        const existing = actors.get(update.key);
        if (checkConflicts && existing !== update.replaces) {
          assertRegistryKeyAvailable(update.key, existing, update.actor);
        }
        actors.set(update.key, update.actor);
      } else if (
        update.key !== undefined &&
        actors.get(update.key) === update.actor
      ) {
        actors.delete(update.key);
      }
    }
    return actors;
  }

  constructor(
    private _rootActor: AnyActor,
    options: RuntimeSystemOptions<T>
  ) {
    this._clock = options.clock;
    this._logger = options.logger;
    this.createActorRef = (logic, actorOptions) => {
      const actor = options.createActorRef(logic, actorOptions);
      if (actor.system === this) {
        this.registryAllocations?.push(actor);
      }
      return actor;
    };
    this.initializeActorRef = options.initializeActorRef;
    this.discardActorRef = options.discardActorRef;
    attachAmbientInspector(this);
    this._snapshot = {
      _scheduledTimers: emptyScheduledTimers,
      // System-level counters are process-local backstops; per-actor
      // counters persist on each machine snapshot, and restored explicit ids
      // reserve their numbering here via `resolveActorId`.
      _nextActorIds: {}
    };
  }

  public schedule(source: AnyActor, key: TimerKey, delay: number): void {
    const scheduledTimerId = createScheduledTimerId(source, key);
    if (this._timerMap?.[scheduledTimerId] !== undefined) {
      this.cancelScheduledTimer(scheduledTimerId);
    }
    const logicalTimer = findLogicalTimer(source, key);
    recordTimerSend(this, source, key, delay, logicalTimer);

    const scheduledAt = clockNow(this);
    if (this._snapshot._scheduledTimers === emptyScheduledTimers) {
      this._snapshot._scheduledTimers = {};
    }
    this._snapshot._scheduledTimers[scheduledTimerId] = {
      source,
      delay,
      key,
      scheduledAt,
      dueAt: scheduledAt + delay
    };
    if ('event' in key) {
      (this._timerEvents ??= {})[scheduledTimerId] = {
        event: logicalTimer?.event ?? key.event,
        sessionId: source.sessionId
      };
    }
    markSystemSnapshotDirty(this);

    (this._timerMap ??= {})[scheduledTimerId] = this._clock.setTimeout(() => {
      if (this._timerMap) {
        delete this._timerMap[scheduledTimerId];
      }
      if (this._timerEvents) {
        delete this._timerEvents[scheduledTimerId];
      }
      delete this._snapshot._scheduledTimers[scheduledTimerId];
      markSystemSnapshotDirty(this);
      this._deliver(source, source, { type: XSTATE_TIMER, ...key });
    }, delay);
  }

  private cancelScheduledTimer(scheduledTimerId: ScheduledTimerId): void {
    const timeout = this._timerMap?.[scheduledTimerId];
    if (this._timerMap) {
      delete this._timerMap[scheduledTimerId];
    }
    if (this._timerEvents) {
      delete this._timerEvents[scheduledTimerId];
    }
    if (this._snapshot._scheduledTimers !== emptyScheduledTimers) {
      delete this._snapshot._scheduledTimers[scheduledTimerId];
    }
    markSystemSnapshotDirty(this);
    if (timeout !== undefined) {
      this._clock.clearTimeout(timeout);
    }
  }

  public cancel(source: AnyActor, key: TimerKey): void {
    if ('event' in key) {
      const identity = getBuiltInTimerIdentity(key.event);
      // A complete built-in identity addresses one slot. Check the original
      // event as well, since an invocation session may have changed.
      if (
        identity &&
        Object.keys(identity).every((field) => Object.hasOwn(key.event, field))
      ) {
        const id = createScheduledTimerId(source, key);
        const timer = this._timerEvents?.[id];
        if (timer && matchesScheduledTimerKey({ event: timer.event }, key)) {
          this.cancelScheduledTimer(id);
        }
        return;
      }
      for (const id in this._timerEvents) {
        const timerId = id as ScheduledTimerId;
        const timer = this._timerEvents[timerId];
        if (
          timer.sessionId === source.sessionId &&
          matchesScheduledTimerKey({ event: timer.event }, key)
        ) {
          this.cancelScheduledTimer(timerId);
        }
      }
      return;
    }
    this.cancelScheduledTimer(createScheduledTimerId(source, key));
  }

  public cancelAll(actor: AnyActor): void {
    for (const id in this._snapshot._scheduledTimers) {
      const t = this._snapshot._scheduledTimers[id as ScheduledTimerId];
      if (t.source === actor) {
        this.cancelScheduledTimer(id as ScheduledTimerId);
      }
    }
  }

  public _register(sessionId: string, actor: AnyActor): string {
    if (actor === this._rootActor) {
      this._children?.set(sessionId, actor);
    } else {
      (this._children ??= new Map()).set(sessionId, actor);
    }
    markSystemSnapshotDirty(this);
    return sessionId;
  }

  /** @internal Reply addresses registered by `actor.ask(...)`. */
  public _askReceivers?: Map<string, AnyActor>;
  /** @internal */
  public _nextAskId?: number;

  public _getByAddress(address: string): AnyActor | undefined {
    const root = this._getRootActor();
    if (root?.address === address) {
      return root;
    }
    for (const actor of this._peekChildren()?.values() ?? []) {
      if (actor.address === address && actor._isRunning()) {
        return actor;
      }
    }
    // Reply addresses registered by `actor.ask(...)`.
    return this._askReceivers?.get(address);
  }

  public _unregister(actor: AnyActor): void {
    if (this.registryUpdates) {
      const previousUpdate = this.registryUpdates.findLast(
        (update) => update.actor === actor
      );
      let key = this._reverseKeyedActors?.get(actor);
      if (previousUpdate) {
        key = previousUpdate.type === 'set' ? previousUpdate.key : undefined;
      }
      this.registryUpdates.push({
        type: 'unregister',
        key:
          key !== undefined && this.getRegistryActor(key) === actor
            ? key
            : undefined,
        actor
      });
      return;
    }
    const removed =
      actor.sessionId !== undefined &&
      (this._children?.delete(actor.sessionId) ?? false);
    let changed =
      removed ||
      (actor === this._rootActor && this._getRootActor() !== undefined);
    const registryKey = this._reverseKeyedActors?.get(actor);
    if (registryKey !== undefined) {
      if (this._keyedActors?.get(registryKey) === actor) {
        this._keyedActors.delete(registryKey);
        changed = true;
      }
      this._reverseKeyedActors?.delete(actor);
    }
    if (changed) {
      markSystemSnapshotDirty(this);
    }
  }

  private getRegistryActor(key: keyof T['actors']): AnyActor | undefined {
    const update = this.registryUpdates?.findLast(
      (candidate) => candidate.key === key
    );
    if (!update) {
      return this._keyedActors?.get(key);
    }
    return update.type === 'set' ? update.actor : undefined;
  }

  public get<K extends keyof T['actors']>(
    registryKey: K
  ): T['actors'][K] | undefined {
    return visibleRegistryActor(this, this.getRegistryActor(registryKey)) as
      | T['actors'][K]
      | undefined;
  }

  public getAll(): Partial<T['actors']> {
    return registryActors(this, this._peekKeyedActors() ?? []) as Partial<
      T['actors']
    >;
  }

  public _set<K extends keyof T['actors']>(
    registryKey: K,
    actor: AnyActor,
    replaces?: AnyActor
  ): void {
    const existing = this.getRegistryActor(registryKey);
    if (
      existing &&
      existing !== replaces &&
      !isStoppedRegistryActor(this, existing)
    ) {
      assertRegistryKeyAvailable(registryKey, existing, actor);
    }

    if (this.registryUpdates) {
      if (existing !== actor) {
        this.registryUpdates.push({
          type: 'set',
          key: registryKey,
          actor,
          replaces: existing
        });
      }
      return;
    }

    // Replacing a key does not stop or unregister the original live actor.
    if (
      existing &&
      existing !== actor &&
      this._reverseKeyedActors?.get(existing) === registryKey
    ) {
      this._reverseKeyedActors.delete(existing);
    }
    (this._keyedActors ??= new Map()).set(registryKey, actor);
    (this._reverseKeyedActors ??= new WeakMap()).set(actor, registryKey);
    if (existing !== actor) {
      markSystemSnapshotDirty(this);
    }
  }

  public inspect(
    observerOrFn:
      | Observer<InspectionEvent>
      | ((inspectionEvent: InspectionEvent) => void)
  ): Subscription {
    return addSub(
      (this._inspectionObservers ??= new Set()),
      toObserver(observerOrFn)
    );
  }

  public onRejectedEvent(
    listener: (rejection: EventRejection) => void
  ): Subscription {
    return addSub((this._rejectionListeners ??= new Set()), (r) => listener(r));
  }

  public onEmitted(listener: (emission: ActorEmission) => void): Subscription {
    return addSub((this._emissionListeners ??= new Set()), (e) => listener(e));
  }

  public _notifyEmitted(actorRef: AnyActor, event: AnyEventObject): void {
    notifySet(this._emissionListeners, { actorRef, event });
  }

  public _hasInspectionObservers(): boolean {
    return !!this._inspectionObservers?.size;
  }

  public _sendInspectionEvent(
    event: HomomorphicOmit<InspectionEvent, 'rootId'>
  ): void {
    if (!this._inspectionObservers?.size) {
      return;
    }
    const resolved: InspectionEvent = {
      ...event,
      rootId: this._rootActor.sessionId!
    };
    this._withCommittedRegistry(() => {
      this._inspectionObservers?.forEach((observer) => {
        try {
          observer.next?.(resolved);
        } catch (err) {
          reportUnhandledError(err);
        }
      });
    });
  }

  private _deliver(
    source: AnyActor | undefined,
    target: AnyActor,
    event: AnyEventObject
  ): void {
    deliverEvent(source, target, event);
  }

  public sendEvent(
    source: AnyActor | undefined,
    target: AnyActor,
    event: AnyEventObject
  ): void | PromiseLike<void> {
    if (isSerializedActorRef(target)) {
      const live = resolveSerializedActorRef(this, target);
      if (live) {
        target = live;
      } else if (
        this._getByAddress(target['@actor']) ||
        !this.runtime?.sendEvent
      ) {
        return this.deadLetter(source, undefined, event, 'missingTarget', {
          targetId: getAddressId(target['@actor']),
          error: createMissingAddressError(target)
        });
      }
    }
    if (rejectUndeliverableEvent(source, target, event)) {
      return;
    }
    recordSent(this, source, target, event);
    const runtime = this.runtime;
    const send = runtime?.sendEvent;
    if (send) {
      return send.call(runtime, source, target, event);
    }
    if (
      source &&
      target === source._parent &&
      isFn((source as any)._deferDelivery)
    ) {
      (source as any)._deferDelivery(() =>
        this._deliver(source, target, event)
      );
      return;
    }
    this._deliver(source, target, event);
  }

  public deadLetter(
    source: AnyActor | undefined,
    target: AnyActor | undefined,
    event: AnyEventObject,
    reason: EventRejectionReason,
    detail?: DeadLetterDetail
  ): void | PromiseLike<void> {
    if (this._rejectionListeners?.size) {
      notifySet(this._rejectionListeners, {
        event,
        targetRef: target,
        targetId: target?.id ?? detail?.targetId,
        sourceRef: source,
        eventOrigin: source ? 'actor' : 'external',
        reason,
        issues: detail?.issues,
        error: detail?.error
      });
    }
    const runtime = this.runtime;
    const deadLetter = runtime?.deadLetter;
    if (deadLetter) {
      return deadLetter.call(runtime, source, target, event, reason, detail);
    }
    if (isDevelopment) {
      console.warn(
        target
          ? `Event "${event.type}" to actor "${target.id}" was not delivered (${reason}).`
          : `Actor "${source?.id}" sent event "${event.type}" to missing target ${
              detail?.targetId !== undefined
                ? `"${detail.targetId}"`
                : 'undefined'
            }; the event was not delivered (${reason}).`
      );
    }
  }

  public scheduleTimer(
    source: AnyActor,
    key: TimerKey,
    delay: number
  ): void | PromiseLike<void> {
    const runtime = this.runtime;
    const schedule = runtime?.scheduleTimer;
    if (schedule) {
      recordTimerSend(this, source, key, delay);
      return schedule.call(runtime, source, key, delay);
    }
    this.schedule(source, key, delay);
  }

  public _relay(
    source: AnyActor | undefined,
    target: AnyActor,
    event: AnyEventObject
  ): void | PromiseLike<void> {
    if (protectSelectionRelay(target)) {
      return;
    }
    return this.sendEvent(source, target, event);
  }

  public getSnapshot(): {
    _scheduledTimers: Record<string, ScheduledTimer>;
  } {
    return {
      _scheduledTimers: { ...this._snapshot._scheduledTimers }
    };
  }

  public start(): void {
    const timers = this._snapshot._scheduledTimers;
    if (timers === emptyScheduledTimers) {
      return;
    }
    this._snapshot._scheduledTimers = {};
    for (const { source, dueAt, key } of Object.values(timers)) {
      this.scheduleTimer(source, key, Math.max(0, dueAt - clockNow(this)));
    }
  }
}

for (const [op, fallback] of [
  ['spawnActor', noop],
  ['startActor', (a: any) => void a.start()],
  ['stopActor', stopActorLocally],
  ['terminateActor', terminateActorLocally],
  ['emitEvent', (s: any, e: any) => s._emit(e)],
  ['runStep', (a: any, k: any, exec: any) => runStep(a, k, exec)],
  ['runLogic', (_: any, exec: any) => exec()],
  [
    'cancelTimer',
    function (this: any, s: any, k: any) {
      this.cancel(s, k);
    }
  ],
  [
    'cancelAllTimers',
    function (this: any, s: any) {
      this.cancelAll(s);
    }
  ]
] as const) {
  (RuntimeSystem.prototype as any)[op] = function (...args: any[]) {
    const runtime = this.runtime;
    const fn = runtime?.[op];
    return fn ? fn.apply(runtime, args) : (fallback as any).apply(this, args);
  };
}

/** @internal */
export function createRuntimeSystem<T extends ActorSystemInfo>(
  rootActor: AnyActor,
  options: RuntimeSystemOptions<T>
): ActorSystem<T> {
  return new RuntimeSystem(rootActor, options);
}
