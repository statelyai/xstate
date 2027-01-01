import { upgradeLegacySystemSnapshot } from './legacySnapshot.ts';
import { createMachineSnapshot, isMachineSnapshot } from './State.ts';
import { createDoneActorEvent, createErrorActorEvent } from './eventUtils.ts';
import { encodeAddressSegment, getActorIdPrefix } from './system.ts';
import { finalizeTransitionResult } from './transitionActions.ts';
import { parseDelayToMilliseconds } from './delay.ts';
import { TimeoutError } from './actors/promise.ts';
import { systemLogicMetadata } from './systemLogicMetadata.ts';
import { listenerLogic } from './actors/listener.ts';
import { subscriptionLogic } from './actors/subscription.ts';
import { XSTATE_ATTACHED_FORWARD } from './actors/attached.ts';
import { matchesEventDescriptor } from './utils.ts';
import { IndexedHeap } from './IndexedHeap.ts';
import {
  XSTATE_REJECTION,
  XSTATE_STOP,
  XSTATE_STOP_EFFECT
} from './constants.ts';
import { isSerializedActorRef } from './remoteActorRef.ts';
import {
  getTimerKey,
  matchesScheduledTimerKey,
  readTimerKey,
  serializeTimerKey
} from './timerKey.ts';
import type {
  AnyActor,
  AnyActorLogic,
  AnyActorScope,
  AnyEventObject,
  ExecutableEffect,
  InputFrom,
  TimerKey,
  LogicalTimer
} from './types.ts';

/** Immutable definitions for a pure actor system. @experimental */
export interface SystemLogic<TLogic extends AnyActorLogic = AnyActorLogic> {
  readonly root: TLogic;
  /** Additional definitions used by dynamically spawned actors. */
  readonly actors?: Readonly<Record<string, AnyActorLogic>>;
  /** Stable names for callable external effects; implementations are never run here. */
  readonly effects?: Readonly<Record<string, (...args: any[]) => unknown>>;
  /** Pure, named event/snapshot mappers used by listen and subscribeTo. */
  readonly mappers?: Readonly<
    Record<string, (...args: any[]) => AnyEventObject>
  >;
}

/** An actor identity, without a live actor or runtime. @experimental */
export interface SystemActorReference {
  readonly '@actor': string;
  readonly incarnation: string;
}

/** Actor state and topology in a system snapshot. @experimental */
export interface SystemActorState {
  readonly id: string;
  readonly address: string;
  readonly incarnation: string;
  readonly src: string;
  readonly logicVersion?: string;
  readonly parent?: SystemActorReference;
  readonly registryKey?: string;
  readonly syncSnapshot?: boolean;
  /** Set when the parent's invoke `onRejection` observes this actor. */
  readonly relayRejections?: true;
  /** Set when the parent's invoke `onEmit` observes this actor. */
  readonly relayEmissions?: {
    /** The state that invoked this actor. */
    readonly stateId: string;
    readonly types: readonly string[];
  };
  readonly started: boolean;
  readonly input: unknown;
  readonly snapshot: Readonly<Record<string, any>>;
}

/** An accepted message waiting for a completed actor macrostep. @experimental */
export interface SystemMessage {
  readonly source?: SystemActorReference;
  readonly target: SystemActorReference;
  readonly event: AnyEventObject;
  readonly sequence: number;
  /** Set only by the system scheduler, never by an ordinary send. */
  readonly timerOccurrence?: number;
}

/** Absolute deadlines in the system's virtual time domain. @experimental */
export interface SystemTimer {
  readonly source: SystemActorReference;
  readonly occurrence: number;
  readonly scheduledAt: number;
  readonly dueAt: number;
  readonly sequence: number;
  /**
   * Delivered to `source` when the timer fires. For a logical timer of the
   * source's snapshot this is the firing input `{ type: 'xstate.timer',
   * ...key }` (see `TimerKey`).
   */
  readonly event: AnyEventObject;
}

/** External work as data. Interpret it outside the pure reducer. @experimental */
export interface SystemExternalEffect {
  readonly id: string;
  readonly source: SystemActorReference;
  readonly type: string;
  readonly kind: 'builtin' | 'emit' | 'action';
  readonly params?: unknown;
  readonly args?: readonly unknown[];
  readonly event?: AnyEventObject;
  readonly reason?: string;
}

/** Acknowledges external work, optionally delivering its result to its owner. @experimental */
export interface SystemEffectResult {
  type: 'xstate.system.effect.result';
  effectId: string;
  event?: AnyEventObject;
}

/** Complete immutable system state; no running actors are retained. @experimental */
export interface SystemSnapshot {
  readonly executionId: string;
  readonly root: string;
  readonly now: number;
  readonly actors: Readonly<Record<string, SystemActorState>>;
  readonly registry: Readonly<Record<string, SystemActorReference>>;
  readonly messages: readonly SystemMessage[];
  /** Pending timers in scheduling order. */
  readonly timers: readonly SystemTimer[];
  readonly externalEffects: Readonly<Record<string, SystemExternalEffect>>;
  readonly counters: Readonly<{
    actor: number;
    timer: number;
    sequence: number;
    effect: number;
  }>;
}

/** Options for initializing an immutable system snapshot. @experimental */
export interface InitialSystemTransitionOptions<
  TLogic extends AnyActorLogic = AnyActorLogic
> {
  input?: InputFrom<TLogic>;
  id?: string;
  registryKey?: string;
  /** Namespace external effect IDs when several executions share one host. */
  executionId?: string;
  time?: number;
  /** Bound immediate message chains. Exhaustion throws; the input is unchanged. */
  maxSteps?: number;
}

type MutableSystemSnapshot = {
  -readonly [K in keyof SystemSnapshot]: K extends 'actors'
    ? Record<string, SystemActorState>
    : K extends 'registry'
      ? Record<string, SystemActorReference>
      : K extends 'messages'
        ? SystemMessage[]
        : K extends 'timers'
          ? Record<string, SystemTimer>
          : K extends 'externalEffects'
            ? Record<string, SystemExternalEffect>
            : K extends 'counters'
              ? { -readonly [P in keyof SystemSnapshot['counters']]: number }
              : SystemSnapshot[K];
};

// Private identity of a pending system timer: its source incarnation and its
// logical timer key (or, for a directly delivered event, the event type).
function systemTimerKey(
  source: SystemActorReference,
  event: AnyEventObject
): string {
  const key = event.type === 'xstate.timer' ? readTimerKey(event) : undefined;
  return JSON.stringify([
    source['@actor'],
    source.incarnation,
    key ? serializeTimerKey(key) : event.type
  ]);
}

function matchesSystemLogicalTimer(
  timer: LogicalTimer,
  key: TimerKey
): boolean {
  return (
    matchesScheduledTimerKey(getTimerKey(timer), key, timer.event) &&
    (key.occurrence === undefined || timer.occurrence === key.occurrence)
  );
}

function isLogicalTimerPending(
  snapshot: Readonly<Record<string, any>>,
  key: TimerKey
): boolean {
  return ((snapshot.timers ?? []) as readonly LogicalTimer[]).some((timer) =>
    matchesSystemLogicalTimer(timer, key)
  );
}

function sameActor(
  candidate: SystemActorReference | undefined,
  ref: SystemActorReference
): boolean {
  return (
    candidate?.['@actor'] === ref['@actor'] &&
    candidate.incarnation === ref.incarnation
  );
}

function isReference(value: any): value is SystemActorReference {
  return (
    !!value &&
    typeof value['@actor'] === 'string' &&
    typeof value.incarnation === 'string'
  );
}

function isHandle(value: any): value is AnyActor {
  return (
    !!value &&
    typeof value.address === 'string' &&
    typeof value.getSnapshot === 'function'
  );
}

const systemActorHandle = Symbol('xstate.systemActorHandle');
const systemLogger = () => {};

/** Converts runtime-shaped, reduction-local capabilities to snapshot data. */
function encode(
  value: any,
  seen = new Set<object>(),
  mappers?: ReadonlyMap<(...args: any[]) => unknown, string>
): any {
  if (typeof value === 'function' && mappers?.has(value))
    return { '@systemMapper': mappers.get(value) };
  if (isHandle(value)) {
    if (!(value as any)[systemActorHandle])
      throw new Error(
        'Live actors cannot be stored in a pure system snapshot.'
      );
    return { '@actor': value.address, incarnation: value.sessionId };
  }
  if (!value || typeof value !== 'object') {
    if (
      typeof value === 'function' ||
      typeof value === 'symbol' ||
      typeof value === 'bigint' ||
      (typeof value === 'number' && !Number.isFinite(value))
    )
      throw new Error(
        'System snapshots require data, not executable capabilities.'
      );
    return value;
  }
  if (seen.has(value))
    throw new Error('System snapshots cannot contain cyclic data.');
  seen.add(value);
  let result: any;
  if (
    value.machine &&
    typeof value.machine.transition === 'function' &&
    typeof value.id === 'string' &&
    Array.isArray(value.path)
  ) {
    result = { '@stateNode': value.id };
  } else if (value instanceof Error) {
    result = { '@error': value.name, message: value.message };
  } else if (Array.isArray(value)) {
    result = value.map((item) => encode(item, seen, mappers));
  } else {
    if (
      Object.getPrototypeOf(value) !== Object.prototype &&
      Object.getPrototypeOf(value) !== null
    ) {
      throw new Error('System snapshot values must be plain data.');
    }
    result = Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        encode(item, seen, mappers)
      ])
    );
  }
  seen.delete(value);
  return result;
}

function snapshotData(
  snapshot: any,
  mappers?: ReadonlyMap<(...args: any[]) => unknown, string>
): Record<string, any> {
  if (!isMachineSnapshot(snapshot)) return encode(snapshot, new Set(), mappers);
  const {
    machine,
    nodes,
    tags,
    matches,
    can,
    check,
    hasTag,
    getMeta,
    getInputs,
    toJSON,
    // Stores such as Convex reject `_`-prefixed field names.
    _stateInputs: stateInputs,
    _parallelRegionOutputs: parallelRegionOutputs,
    _nextTimerId: nextTimerId,
    _nextTimerOccurrence: nextTimerOccurrence,
    _nextActorIds: nextActorIds,
    ...data
  } = snapshot;
  return encode(
    {
      ...data,
      stateInputs,
      ...(parallelRegionOutputs && { parallelRegionOutputs }),
      nextTimerId,
      ...(nextTimerOccurrence > 0 && { nextTimerOccurrence }),
      nextActorIds,
      nodeIds: nodes.map((node: any) => node.id)
    },
    new Set(),
    mappers
  );
}

function definitions(systemLogic: SystemLogic): Map<string, AnyActorLogic> {
  const result = new Map<string, AnyActorLogic>();
  const visited = new Set<AnyActorLogic>();
  function add(key: string, logic: AnyActorLogic) {
    result.set(key, logic);
    if (visited.has(logic)) return;
    visited.add(logic);
    const machine = logic as any;
    for (const [name, child] of Object.entries(machine.sources?.actors ?? {})) {
      add(
        `${key}/actors/${encodeAddressSegment(name)}`,
        child as AnyActorLogic
      );
    }
    function visit(node: any) {
      for (const invoke of node.invoke ?? []) {
        if (typeof invoke.logic === 'object')
          add(
            `${key}/invoke/${encodeAddressSegment(node.id)}/${encodeAddressSegment(invoke.id)}`,
            invoke.logic
          );
      }
      for (const child of Object.values(node.states ?? {})) visit(child);
    }
    if (machine.root) visit(machine.root);
  }
  add('root', systemLogic.root);
  for (const [key, logic] of Object.entries(systemLogic.actors ?? {}))
    add(`actors/${encodeAddressSegment(key)}`, logic);
  add('@xstate.listener', listenerLogic);
  add('@xstate.subscription', subscriptionLogic);
  return result;
}

class SystemReduction {
  readonly snapshot: MutableSystemSnapshot;
  readonly effects: SystemExternalEffect[] = [];
  private readonly logic: Map<string, AnyActorLogic>;
  private readonly handles = new Map<string, AnyActor>();
  private readonly snapshots = new Map<string, any>();
  private readonly initialEffects = new Map<string, ExecutableEffect[]>();
  private readonly stopping = new Set<string>();
  private committedRegistry?: MutableSystemSnapshot['registry'];
  private readingCommittedRegistry = false;
  private readonly deadlines = new IndexedHeap<SystemTimer>(
    (a, b) =>
      a.dueAt < b.dueAt || (a.dueAt === b.dueAt && a.sequence < b.sequence)
  );
  private readonly effectNames = new Map<(...args: any[]) => unknown, string>([
    [systemLogger, '@xstate.log']
  ]);
  private readonly mapperNames: Map<(...args: any[]) => unknown, string>;
  private readonly mappers: NonNullable<SystemLogic['mappers']>;
  private remaining: number;

  constructor(logic: SystemLogic, snapshot: SystemSnapshot, maxSteps = 10_000) {
    if (!Number.isSafeInteger(maxSteps) || maxSteps < 1)
      throw new Error('maxSteps must be a positive integer.');
    // TODO(v7): remove with legacySnapshot.ts.
    snapshot = upgradeLegacySystemSnapshot(snapshot);
    this.logic = definitions(logic);
    this.mappers = logic.mappers ?? {};
    this.mapperNames = new Map(
      Object.entries(this.mappers).map(([key, mapper]) => [mapper, key])
    );
    for (const [key, implementation] of Object.entries(logic.effects ?? {}))
      this.effectNames.set(implementation, key);
    for (const [key, definition] of this.logic) {
      for (const [name, implementation] of Object.entries(
        ((definition as any).sources?.actions ?? {}) as Record<
          string,
          (...args: any[]) => unknown
        >
      )) {
        if (
          typeof implementation === 'function' &&
          !this.effectNames.has(implementation)
        )
          this.effectNames.set(
            implementation,
            `${key}/actions/${encodeAddressSegment(name)}`
          );
      }
    }
    this.snapshot = {
      ...snapshot,
      actors: Object.assign(Object.create(null), snapshot.actors),
      registry: Object.assign(Object.create(null), snapshot.registry),
      messages: [...snapshot.messages],
      timers: Object.fromEntries(
        snapshot.timers.map((timer) => [
          systemTimerKey(timer.source, timer.event),
          timer
        ])
      ),
      externalEffects: { ...snapshot.externalEffects },
      counters: { ...snapshot.counters }
    };
    this.remaining = maxSteps;
    for (const timer of snapshot.timers) this.deadlines.push(timer);
  }

  private step() {
    if (--this.remaining < 0)
      throw new Error(
        'System transition exceeded maxSteps; the input snapshot is unchanged.'
      );
  }

  private reference(actor: AnyActor): SystemActorReference {
    return { '@actor': actor.address, incarnation: actor.sessionId as string };
  }

  private current(ref: SystemActorReference): SystemActorState | undefined {
    const actor = this.snapshot.actors[ref['@actor']];
    return actor?.incarnation === ref.incarnation ? actor : undefined;
  }

  private decode(value: any, machine?: any): any {
    if (isReference(value)) return this.handle(value);
    if (!value || typeof value !== 'object') return value;
    if (typeof value['@systemMapper'] === 'string') {
      const mapper =
        Object.hasOwn(this.mappers, value['@systemMapper']) &&
        this.mappers[value['@systemMapper']];
      if (!mapper)
        throw new Error(`Missing pure mapper '${value['@systemMapper']}'.`);
      return mapper;
    }
    if (typeof value['@stateNode'] === 'string')
      return machine.getStateNodeById(value['@stateNode']);
    if (typeof value['@error'] === 'string') {
      const error = new Error(value.message);
      error.name = value['@error'];
      if (error.name === 'TimeoutError')
        Object.setPrototypeOf(error, TimeoutError.prototype);
      return error;
    }
    if (Array.isArray(value))
      return value.map((item) => this.decode(item, machine));
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        this.decode(item, machine)
      ])
    );
  }

  private encode(value: any) {
    return encode(value, new Set(), this.mapperNames);
  }

  private attachedKind(actor: SystemActorState) {
    return (this.logic.get(actor.src) as any)?.[systemLogicMetadata]?.kind;
  }

  private forwardAttachment(
    ref: SystemActorReference,
    event: AnyEventObject,
    immediate = false
  ) {
    if (!immediate) {
      this.enqueue(ref, ref, { type: XSTATE_ATTACHED_FORWARD, event });
      return;
    }
    this.process({
      source: ref,
      target: ref,
      event: this.encode({ type: XSTATE_ATTACHED_FORWARD, event }),
      sequence: this.snapshot.counters.sequence++
    });
  }

  private relayAttachments(
    source: SystemActorReference,
    emitted?: AnyEventObject,
    immediate = false
  ) {
    for (const actor of Object.values(this.snapshot.actors)) {
      const kind = this.attachedKind(actor);
      if (
        !actor.started ||
        actor.snapshot.status !== 'active' ||
        (kind !== '@xstate.listener' && kind !== '@xstate.subscription')
      )
        continue;
      const target = (actor.input as any).actor as SystemActorReference;
      if (
        !sameActor(target, source) ||
        !actor.parent ||
        this.current(actor.parent)?.snapshot.status !== 'active'
      )
        continue;
      const input = this.decode(actor.input);
      let event: AnyEventObject | undefined;
      if (kind === '@xstate.listener') {
        if (
          emitted &&
          (emitted.type === XSTATE_REJECTION
            ? input.eventType === XSTATE_REJECTION
            : matchesEventDescriptor(emitted.type, input.eventType))
        )
          event = input.mapper(this.decode(this.encode(emitted)));
      } else if (!emitted) {
        const snapshot = this.hydrate(source);
        const mapper =
          input.mappers[
            snapshot.status === 'active'
              ? 'snapshot'
              : snapshot.status === 'done'
                ? 'done'
                : snapshot.status === 'error'
                  ? 'error'
                  : ''
          ];
        if (mapper)
          event = mapper(
            snapshot.status === 'done'
              ? snapshot.output
              : snapshot.status === 'error'
                ? snapshot.error
                : snapshot
          );
      }
      if (event)
        this.forwardAttachment(
          { '@actor': actor.address, incarnation: actor.incarnation },
          event,
          immediate
        );
    }
  }

  private stopAttachments(parent: SystemActorReference) {
    for (const actor of Object.values(this.snapshot.actors)) {
      const kind = this.attachedKind(actor);
      if (
        (kind === '@xstate.listener' || kind === '@xstate.subscription') &&
        sameActor(actor.parent, parent)
      )
        this.stop({ '@actor': actor.address, incarnation: actor.incarnation });
    }
  }

  private hydrate(ref: SystemActorReference): any {
    const key = JSON.stringify(ref);
    if (this.snapshots.has(key)) return this.snapshots.get(key);
    const actor = this.current(ref);
    if (!actor)
      return { status: 'stopped', output: undefined, error: undefined };
    const logic = this.logic.get(actor.src)! as any;
    if (!logic || logic.version !== actor.logicVersion)
      throw new Error(
        `Actor definition/version mismatch for '${actor.address}'.`
      );
    const data = this.decode(actor.snapshot, logic);
    const snapshot =
      typeof logic.getStateNodeById === 'function' && data.nodeIds
        ? createMachineSnapshot(
            {
              ...data,
              _stateInputs: data.stateInputs,
              _parallelRegionOutputs: data.parallelRegionOutputs,
              _nextTimerId: data.nextTimerId,
              _nextTimerOccurrence: (data.timers ?? []).reduce(
                (next: number, timer: LogicalTimer) =>
                  Math.max(next, (timer.occurrence ?? -1) + 1),
                data.nextTimerOccurrence ?? 0
              ),
              _nextActorIds: data.nextActorIds,
              _nodes: data.nodeIds.map((id: string) =>
                logic.getStateNodeById(id)
              )
            },
            logic
          )
        : data;
    this.snapshots.set(key, snapshot);
    return snapshot;
  }

  private handle(ref: SystemActorReference): AnyActor {
    const key = JSON.stringify(ref);
    const existing = this.handles.get(key);
    if (existing) return existing;
    const actor = this.current(ref);
    const getState = () => this.current(ref) ?? actor;
    const getLogic = () => this.logic.get(getState()?.src ?? '')!;
    const getParent = () => {
      const parent = getState()?.parent;
      return parent && this.handle(parent);
    };
    const getSnapshot = () => this.hydrate(ref);
    const unsupported = () => {
      throw new Error(
        'Use enqueue operations and systemTransition; live actor capabilities are unavailable in a pure snapshot.'
      );
    };
    const handle = {
      [systemActorHandle]: true,
      id: actor?.id ?? ref['@actor'].split('/').at(-1),
      address: ref['@actor'],
      sessionId: ref.incarnation,
      get options() {
        return { _inert: true, input: getState()?.input };
      },
      get logic() {
        return getLogic();
      },
      get src() {
        return getState()?.src;
      },
      get registryKey() {
        return getState()?.registryKey;
      },
      get _parent() {
        return getParent();
      },
      get _snapshot() {
        return getSnapshot();
      },
      getSnapshot,
      send: unsupported,
      start: unsupported,
      stop: unsupported,
      subscribe: unsupported,
      on: unsupported,
      system: undefined as any
    } as unknown as AnyActor;
    this.handles.set(key, handle);
    handle.system = this.system();
    return handle;
  }

  private withRegistrySnapshot<T>(calculate: () => T): T {
    if (this.committedRegistry) {
      return calculate();
    }
    this.committedRegistry = this.snapshot.registry;
    try {
      return calculate();
    } finally {
      this.committedRegistry = undefined;
    }
  }

  private registryForWrite() {
    if (this.snapshot.registry === this.committedRegistry) {
      this.snapshot.registry = Object.assign(
        Object.create(null),
        this.snapshot.registry
      );
    }
    return this.snapshot.registry;
  }

  private removeRegistryEntries(ref: SystemActorReference) {
    for (const [key, registered] of Object.entries(this.snapshot.registry)) {
      if (sameActor(registered, ref)) delete this.registryForWrite()[key];
    }
  }

  private system(): any {
    const registryForRead = () =>
      this.readingCommittedRegistry
        ? (this.committedRegistry ?? this.snapshot.registry)
        : this.snapshot.registry;
    return {
      createActorRef: (logic: AnyActorLogic, options: any) =>
        this.allocate(logic, options),
      initializeActorRef: (actor: AnyActor, input: unknown) =>
        this.initializeActorRef(this.reference(actor), input),
      discardActorRef: (actor: AnyActor) =>
        this.discardActorRef(this.reference(actor)),
      _unregister: (actor: AnyActor) => {
        const ref = this.reference(actor);
        this.stopping.add(JSON.stringify(ref));
        this.removeRegistryEntries(ref);
      },
      _getByAddress: (address: string) => {
        const actor = this.snapshot.actors[address];
        return actor?.snapshot.status === 'active'
          ? this.handle({ '@actor': address, incarnation: actor.incarnation })
          : undefined;
      },
      _withCommittedRegistry: (read: () => unknown) => {
        const previous = this.readingCommittedRegistry;
        this.readingCommittedRegistry = true;
        try {
          return read();
        } finally {
          this.readingCommittedRegistry = previous;
        }
      },
      get: (key: string) => {
        const ref = registryForRead()[key];
        return ref && this.handle(ref);
      },
      getAll: () =>
        Object.fromEntries(
          Object.entries(registryForRead()).map(([key, ref]) => [
            key,
            this.handle(ref)
          ])
        ),
      _hasInspectionObservers: () => false,
      _sendInspectionEvent: () => {},
      _clock: {
        now: () => this.snapshot.now,
        setTimeout: () => {
          throw new Error('Timers must be declared as logical effects.');
        },
        clearTimeout: () => {
          throw new Error('Timers must be canceled as logical effects.');
        }
      }
    };
  }

  private scope(
    ref: SystemActorReference,
    source?: SystemActorReference
  ): AnyActorScope {
    const self = this.handle(ref) as any;
    self._lastSourceRef = source && this.handle(source);
    return {
      self,
      system: self.system,
      id: self.id,
      sessionId: self.sessionId,
      logger: systemLogger,
      defer: () => {},
      emit: () => {
        throw new Error('Emit events through enqueue operations.');
      },
      actionExecutor: () => {
        throw new Error('Execute external effects outside system transitions.');
      },
      stopChild: () => {
        throw new Error('Stop children through enqueue operations.');
      }
    } as AnyActorScope;
  }

  allocate(logic: AnyActorLogic, options: any = {}): AnyActor {
    this.step();
    const definition = [...this.logic].find(([, value]) => value === logic);
    if (!definition)
      throw new Error(
        'Register dynamically spawned logic in systemLogic.actors.'
      );
    const parent = options.parent && this.reference(options.parent);
    const id =
      options.id ??
      `${getActorIdPrefix(options.src ?? logic)}:${this.snapshot.counters.actor}`;
    const address = `${parent ? parent['@actor'] + '/' : ''}${encodeAddressSegment(id)}`;
    const occupied = this.snapshot.actors[address];
    if (occupied?.snapshot.status === 'active') {
      const previous = { '@actor': address, incarnation: occupied.incarnation };
      if (!this.stopping.has(JSON.stringify(previous)))
        throw new Error(`Actor address '${address}' is already occupied.`);
      this.stop(previous);
    }
    const incarnation = String(this.snapshot.counters.actor++);
    const ref = { '@actor': address, incarnation };
    const state: SystemActorState = {
      id,
      address,
      incarnation,
      src: definition[0],
      ...((logic as any).version !== undefined && {
        logicVersion: (logic as any).version
      }),
      parent,
      registryKey: options.registryKey,
      syncSnapshot: options.syncSnapshot,
      ...(options._relayRejections && parent && { relayRejections: true }),
      ...(options._relayEmissions &&
        parent && { relayEmissions: options._relayEmissions }),
      started: false,
      input: this.encode(options.input),
      snapshot: { status: 'active', output: undefined, error: undefined }
    };
    if (options.registryKey && this.snapshot.registry[options.registryKey]) {
      throw new Error(
        `Registry key '${options.registryKey}' is already occupied.`
      );
    }
    this.snapshot.actors[address] = state;
    if (options.registryKey) {
      this.registryForWrite()[options.registryKey] = ref;
    }
    try {
      if (!options._deferInitialization) {
        this.initializeActorRef(ref, options.input);
      }
      return this.handle(ref);
    } catch (error) {
      this.discardActorRef(ref);
      throw error;
    }
  }

  private initializeActorRef(ref: SystemActorReference, input: unknown) {
    const state = { ...this.current(ref)!, input: this.encode(input) };
    this.snapshot.actors[ref['@actor']] = state;
    const logic = this.logic.get(state.src)!;
    const scope = this.scope(ref);
    const result = logic.initialTransition(this.decode(state.input), scope);
    const [snapshot, effects] = finalizeTransitionResult(
      scope,
      undefined,
      result
    );
    this.store(ref, snapshot);
    this.initialEffects.set(JSON.stringify(ref), effects);
  }

  private discardActorRef(ref: SystemActorReference) {
    const actor = this.current(ref);
    if (!actor || actor.started) return;
    for (const child of Object.values(this.snapshot.actors)) {
      if (sameActor(child.parent, ref)) {
        this.discardActorRef({
          '@actor': child.address,
          incarnation: child.incarnation
        });
      }
    }
    this.removeRegistryEntries(ref);
    const key = JSON.stringify(ref);
    delete this.snapshot.actors[ref['@actor']];
    this.snapshots.delete(key);
    this.initialEffects.delete(key);
    this.handles.delete(key);
    this.stopping.delete(key);
  }

  private store(ref: SystemActorReference, snapshot: any) {
    const actor = this.current(ref);
    if (!actor) return;
    this.snapshots.set(JSON.stringify(ref), snapshot);
    this.snapshot.actors[ref['@actor']] = {
      ...actor,
      snapshot: snapshotData(snapshot, this.mapperNames)
    };
  }

  private external(ref: SystemActorReference, effect: ExecutableEffect) {
    const value = effect as any;
    // Enqueue callback markers have already run as part of pure calculation.
    if (value.kind === 'action' && value.action === undefined) return;
    const type =
      value.kind === 'action' &&
      value.type !== '@xstate.effect' &&
      value.type !== '@xstate.cleanup'
        ? this.effectNames.get(value.action)
        : value.type;
    if (type === undefined)
      throw new Error(
        'Register callable external actions in systemLogic.effects or the machine action sources.'
      );
    const id = `${this.snapshot.executionId}:${this.snapshot.counters.effect++}`;
    const params =
      typeof value.params?.action === 'function'
        ? Object.fromEntries(
            Object.entries(value.params).filter(
              ([key]) => key !== 'action' && key !== 'args'
            )
          )
        : value.params;
    const result: SystemExternalEffect = {
      id,
      source: ref,
      type,
      kind:
        value.kind === 'emit'
          ? 'emit'
          : value.type === '@xstate.deadLetter'
            ? 'builtin'
            : 'action',
      ...(params !== undefined && { params: this.encode(params) }),
      args: this.encode(value.args ?? []),
      ...(value.event && { event: this.encode(value.event) }),
      ...(value.reason && { reason: value.reason })
    };
    this.effects.push(result);
    this.snapshot.externalEffects[id] = result;
    if (value.kind !== 'emit') return;
    this.relayAttachments(ref, value.event);
    const actor = this.current(ref);
    if (
      !actor?.parent ||
      this.current(actor.parent)?.snapshot.status !== 'active'
    ) {
      return;
    }
    const child = { actorId: actor.id, sessionId: actor.incarnation };
    if (value.event.type === XSTATE_REJECTION) {
      if (actor.relayRejections) {
        this.enqueue(ref, actor.parent, {
          type: 'xstate.rejection.actor',
          ...child,
          event: value.event.event,
          rejections: value.event.rejections
        });
      }
    } else if (actor.relayEmissions?.types.includes(value.event.type)) {
      this.enqueue(ref, actor.parent, {
        type: 'xstate.emit.actor',
        ...child,
        stateId: actor.relayEmissions.stateId,
        emitted: value.event
      });
    }
  }

  private enqueue(
    source: SystemActorReference | undefined,
    target: SystemActorReference,
    event: AnyEventObject,
    timerOccurrence?: number
  ) {
    this.snapshot.messages.push({
      source,
      target,
      event: this.encode(event),
      sequence: this.snapshot.counters.sequence++,
      ...(timerOccurrence !== undefined && { timerOccurrence })
    });
  }

  private cancel(
    ref: SystemActorReference,
    key?: TimerKey,
    previousTimers?: readonly LogicalTimer[]
  ) {
    if (key) {
      if ('event' in key) {
        const actorTimers = this.current(ref)?.snapshot.timers;
        const findLogicalEvent = (
          timers: unknown,
          scheduledWithOccurrence: TimerKey
        ): AnyEventObject | undefined =>
          Array.isArray(timers)
            ? (timers as readonly LogicalTimer[]).find((t) =>
                matchesSystemLogicalTimer(t, scheduledWithOccurrence)
              )?.event
            : undefined;
        for (const [timerKey, timer] of Object.entries(this.snapshot.timers)) {
          if (
            !sameActor(timer.source, ref) ||
            timer.event.type !== 'xstate.timer'
          ) {
            continue;
          }
          const scheduled = readTimerKey(timer.event);
          if (!scheduled) {
            continue;
          }
          const scheduledWithOccurrence =
            typeof timer.event.occurrence === 'number'
              ? { ...scheduled, occurrence: timer.event.occurrence }
              : scheduled;
          const logicalEvent =
            findLogicalEvent(previousTimers, scheduledWithOccurrence) ??
            findLogicalEvent(actorTimers, scheduledWithOccurrence);
          if (matchesScheduledTimerKey(scheduled, key, logicalEvent)) {
            delete this.snapshot.timers[timerKey];
          }
        }
        return;
      }
      delete this.snapshot.timers[
        systemTimerKey(ref, { type: 'xstate.timer', ...key })
      ];
      return;
    }
    for (const [timerKey, timer] of Object.entries(this.snapshot.timers)) {
      if (sameActor(timer.source, ref)) delete this.snapshot.timers[timerKey];
    }
  }

  private effectsFor(
    ref: SystemActorReference,
    effects: ExecutableEffect[],
    previousTimers?: readonly LogicalTimer[]
  ) {
    for (const effect of effects) {
      const value = effect as any;
      if (value.kind !== 'builtin') {
        this.external(ref, effect);
        continue;
      }
      switch (value.type) {
        case '@xstate.spawn':
          break; // Allocation already updated the snapshot.
        case '@xstate.start':
          this.start(this.reference(value.actor));
          break;
        case XSTATE_STOP_EFFECT:
          this.stop(this.reference(value.actor));
          break;
        case '@xstate.cancel':
          this.cancel(ref, readTimerKey(value)!, previousTimers);
          break;
        case '@xstate.raise':
        case '@xstate.sendTo': {
          if (value.delay !== undefined) {
            if (!Number.isFinite(value.delay) || value.delay < 0)
              throw new Error(
                'System timer delays must be finite and nonnegative.'
              );
            const key: TimerKey = {
              ...getTimerKey(value),
              occurrence: value.occurrence
            };
            const actor = this.current(ref);
            if (!actor || !isLogicalTimerPending(actor.snapshot, key)) break;
            this.schedule(ref, value.delay, {
              type: 'xstate.timer',
              ...key
            });
          } else if (isSerializedActorRef(value.target)) {
            // A ref that went through JSON targets the current incarnation
            // at its address; without one the event is a dead letter.
            const target = this.snapshot.actors[value.target['@actor']];
            if (
              target?.snapshot.status === 'active' &&
              (value.target.incarnation === undefined ||
                value.target.incarnation === target.incarnation)
            )
              this.enqueue(
                ref,
                { '@actor': target.address, incarnation: target.incarnation },
                value.event
              );
            else
              this.external(ref, {
                kind: 'builtin',
                type: '@xstate.deadLetter',
                event: value.event,
                reason: 'missingTarget',
                args: []
              } as unknown as ExecutableEffect);
          } else if (value.target)
            this.enqueue(ref, this.reference(value.target), value.event);
          break;
        }
        case '@xstate.terminate':
          this.terminate(ref);
          break;
        default:
          this.external(ref, effect);
      }
    }
  }

  private schedule(
    ref: SystemActorReference,
    delay: number,
    event: AnyEventObject
  ) {
    const dueAt = this.snapshot.now + delay;
    if (!Number.isFinite(delay) || delay < 0 || !Number.isFinite(dueAt))
      throw new Error(
        'System timer deadlines must be finite and delays nonnegative.'
      );
    const timer: SystemTimer = {
      source: ref,
      occurrence: this.snapshot.counters.timer++,
      scheduledAt: this.snapshot.now,
      dueAt,
      sequence: this.snapshot.counters.sequence++,
      event: this.encode(event)
    };
    // Rescheduling a pending timer replaces it.
    const key = systemTimerKey(ref, event);
    delete this.snapshot.timers[key];
    this.snapshot.timers[key] = timer;
    this.deadlines.push(timer);
  }

  private start(ref: SystemActorReference) {
    const actor = this.current(ref);
    if (!actor || actor.started || actor.snapshot.status === 'stopped') return;
    this.snapshot.actors[ref['@actor']] = { ...actor, started: true };
    this.effectsFor(
      ref,
      this.initialEffects.get(JSON.stringify(ref)) ?? [],
      Array.isArray(actor.snapshot.timers)
        ? (actor.snapshot.timers as readonly LogicalTimer[])
        : undefined
    );
    this.initialEffects.delete(JSON.stringify(ref));
    if (this.attachedKind(actor) === '@xstate.subscription') {
      const input = this.decode(actor.input);
      const target = this.reference(input.actor);
      const observed = this.current(target);
      // Live subscriptions immediately report already-published errors;
      // active/done snapshots are observed when their actor publishes them.
      if (
        observed?.started &&
        observed.snapshot.status === 'error' &&
        input.mappers.error &&
        actor.parent
      ) {
        this.forwardAttachment(
          ref,
          input.mappers.error(this.hydrate(target).error)
        );
      }
    }
    if (this.current(ref)?.snapshot.status === 'active')
      this.relayAttachments(ref);
    const metadata = (this.logic.get(actor.src) as any)[systemLogicMetadata];
    if (
      metadata?.timeout !== undefined &&
      this.current(ref)?.snapshot.status === 'active'
    ) {
      const delay = parseDelayToMilliseconds(metadata.timeout);
      if (delay === undefined)
        throw new Error('Unable to resolve async actor timeout.');
      this.schedule(ref, delay, {
        type: 'xstate.async.reject',
        data: new TimeoutError(metadata.timeout)
      });
    }
  }

  private stop(ref: SystemActorReference) {
    const actor = this.current(ref);
    if (!actor || actor.snapshot.status !== 'active') return;
    this.process({
      source: ref,
      target: ref,
      event: { type: XSTATE_STOP },
      sequence: this.snapshot.counters.sequence++
    });
    this.cancel(ref);
    this.handle(ref).system._unregister(this.handle(ref));
    this.snapshot.messages = this.snapshot.messages.filter(
      (message) => !sameActor(message.target, ref)
    );
    this.cancelExternal(ref);
    this.stopAttachments(ref);
  }

  private cancelExternal(ref: SystemActorReference) {
    for (const [id, effect] of Object.entries(this.snapshot.externalEffects)) {
      if (
        effect.kind !== 'action' ||
        effect.type === '@xstate.cancelEffect' ||
        effect.type === '@xstate.cleanup' ||
        !sameActor(effect.source, ref)
      )
        continue;
      delete this.snapshot.externalEffects[id];
      const cancellation: SystemExternalEffect = {
        id: `${this.snapshot.executionId}:${this.snapshot.counters.effect++}`,
        source: ref,
        kind: 'action',
        type: '@xstate.cancelEffect',
        params: { effectId: id }
      };
      this.effects.push(cancellation);
      this.snapshot.externalEffects[cancellation.id] = cancellation;
    }
  }

  private terminate(ref: SystemActorReference) {
    const actor = this.current(ref);
    if (!actor) return;
    // Publish terminal observations before cleanup and the native parent event.
    this.relayAttachments(ref, undefined, true);
    this.cancel(ref);
    this.cancelExternal(ref);
    this.stopAttachments(ref);
    if (actor.parent) {
      const event =
        actor.snapshot.status === 'done'
          ? createDoneActorEvent(
              actor.id,
              this.decode(actor.snapshot.output),
              actor.incarnation
            )
          : createErrorActorEvent(
              actor.id,
              this.decode(actor.snapshot.error),
              actor.incarnation
            );
      this.enqueue(ref, actor.parent, event);
    }
  }

  private process(message: SystemMessage) {
    this.step();
    const actor = this.current(message.target);
    if (!actor || actor.snapshot.status !== 'active') return;
    if (
      message.event.type === 'xstate.timer' &&
      message.timerOccurrence === undefined
    ) {
      throw new Error(
        'Only the system scheduler may deliver a timer occurrence.'
      );
    }
    const logic = this.logic.get(actor.src);
    if (!logic) throw new Error(`Missing actor definition '${actor.src}'.`);
    if (
      (logic as any).isInternalEventType?.(message.event.type) &&
      (!message.source ||
        message.source['@actor'] !== actor.address ||
        message.source.incarnation !== actor.incarnation)
    ) {
      throw new Error(
        `Internal event '${message.event.type}' cannot be injected into a pure system.`
      );
    }
    if (
      !message.source &&
      /^(xstate\.after(?:\.|$)|xstate\.timeout(?:\.|$))/.test(
        message.event.type
      )
    )
      throw new Error(
        'Select a pending timer instead of injecting its internal event.'
      );
    const scope = this.scope(message.target, message.source);
    const previous = this.hydrate(message.target);
    const [snapshot, effects] = finalizeTransitionResult(
      scope,
      previous,
      this.withRegistrySnapshot(() =>
        logic.transition(previous, this.decode(message.event), scope)
      )
    );
    this.store(message.target, snapshot);
    this.effectsFor(
      message.target,
      effects,
      Array.isArray(previous?.timers)
        ? (previous.timers as readonly LogicalTimer[])
        : undefined
    );
    if (snapshot.status === 'active') this.relayAttachments(message.target);
    if (actor.syncSnapshot && actor.parent && snapshot.status === 'active') {
      this.enqueue(message.target, actor.parent, {
        type: 'xstate.snapshot.actor',
        actorId: actor.id,
        sessionId: actor.incarnation,
        snapshot: snapshotData(snapshot, this.mapperNames)
      });
    }
  }

  result(): SystemSnapshot {
    return {
      ...this.snapshot,
      timers: Object.values(this.snapshot.timers)
    };
  }

  settle() {
    while (this.snapshot.messages.length) {
      const message = this.snapshot.messages.shift()!;
      this.process(message);
    }
  }

  advance(time: number) {
    if (!Number.isFinite(time) || time < this.snapshot.now)
      throw new Error('System time must be finite and cannot move backwards.');
    this.settle();
    while (true) {
      const timer = this.deadlines.peek();
      if (!timer) break;
      const timerKey = systemTimerKey(timer.source, timer.event);
      if (this.snapshot.timers[timerKey] !== timer) {
        this.deadlines.pop();
        continue;
      }
      if (timer.dueAt > time) break;
      this.step();
      this.deadlines.pop();
      delete this.snapshot.timers[timerKey];
      this.snapshot.now = Math.max(this.snapshot.now, timer.dueAt);
      const actor = this.current(timer.source);
      const baseKey =
        timer.event.type === 'xstate.timer'
          ? readTimerKey(timer.event)
          : undefined;
      const key =
        baseKey && typeof timer.event.occurrence === 'number'
          ? { ...baseKey, occurrence: timer.event.occurrence }
          : baseKey;
      if (
        !actor ||
        actor.snapshot.status !== 'active' ||
        (key && !isLogicalTimerPending(actor.snapshot, key))
      )
        continue;
      this.enqueue(timer.source, timer.source, timer.event, timer.occurrence);
      this.settle();
    }
    this.snapshot.now = time;
  }

  send(path: string, event: AnyEventObject) {
    if (event.type !== 'xstate.timer') this.advance(this.snapshot.now);
    const actor = this.snapshot.actors[path];
    if (!actor) throw new Error(`Unknown actor address '${path}'.`);
    const ref = { '@actor': path, incarnation: actor.incarnation };
    if (event.type === 'xstate.timer') {
      const timer = Object.values(this.snapshot.timers).find(
        (pending) =>
          sameActor(pending.source, ref) &&
          pending.occurrence === event.occurrence
      );
      if (!timer) throw new Error('Select a current timer occurrence.');
      this.advance(timer.dueAt);
      return;
    }
    if (event.type === 'xstate.system.effect.result') {
      const effect = this.snapshot.externalEffects[event.effectId];
      if (
        !effect ||
        effect.source['@actor'] !== path ||
        (event.event &&
          (effect.source.incarnation !== actor.incarnation ||
            actor.snapshot.status !== 'active' ||
            effect.type === '@xstate.cancelEffect' ||
            effect.type === '@xstate.cleanup'))
      )
        throw new Error(
          'External effect result does not match its owner or is stale.'
        );
      delete this.snapshot.externalEffects[event.effectId];
      if (event.event) {
        this.enqueue(ref, ref, event.event);
        this.settle();
      }
      return;
    }
    if (event.type === XSTATE_STOP) {
      this.stop(ref);
      this.settle();
      return;
    }
    if (
      event.type.startsWith('xstate.async.') ||
      event.type.startsWith('xstate.logic.effect.')
    )
      throw new Error(
        'Deliver external work results with xstate.system.effect.result.'
      );
    this.enqueue(undefined, ref, event);
    this.settle();
  }

  initialize(input: unknown, id: string, registryKey?: string) {
    const root = this.withRegistrySnapshot(() =>
      this.allocate(this.logic.get('root')!, { id, input, registryKey })
    );
    this.snapshot.root = root.address;
    this.start(this.reference(root));
    this.settle();
  }
}

/** Initialize all actors and return external work without executing it. @experimental */
export function initialSystemTransition<TLogic extends AnyActorLogic>(
  systemLogic: SystemLogic<TLogic>,
  options: InitialSystemTransitionOptions<TLogic> = {}
): [SystemSnapshot, SystemExternalEffect[]] {
  const now = options.time ?? 0;
  if (!Number.isFinite(now) || now < 0)
    throw new Error('Initial system time must be finite and nonnegative.');
  const reduction = new SystemReduction(
    systemLogic,
    {
      root: '',
      executionId: options.executionId ?? 'system',
      now,
      actors: {},
      registry: {},
      messages: [],
      timers: [],
      externalEffects: {},
      counters: { actor: 0, timer: 0, sequence: 0, effect: 0 }
    },
    options.maxSteps
  );
  reduction.initialize(
    options.input,
    options.id ?? (systemLogic.root as any).id ?? 'root',
    options.registryKey
  );
  return [reduction.result(), reduction.effects];
}

/** Complete actor macrosteps and immediate communication in an immutable snapshot. @experimental */
export function systemTransition(
  systemLogic: SystemLogic,
  snapshot: SystemSnapshot,
  actorPath: string,
  event: AnyEventObject
): [SystemSnapshot, SystemExternalEffect[]] {
  const reduction = new SystemReduction(systemLogic, snapshot);
  reduction.send(actorPath, event);
  return [reduction.result(), reduction.effects];
}

/** Process every due timer chronologically across the entire system snapshot. @experimental */
export function advanceSystemTime(
  systemLogic: SystemLogic,
  snapshot: SystemSnapshot,
  options: { time: number; maxSteps?: number }
): [SystemSnapshot, SystemExternalEffect[]] {
  const reduction = new SystemReduction(
    systemLogic,
    snapshot,
    options.maxSteps
  );
  reduction.advance(options.time);
  return [reduction.result(), reduction.effects];
}
