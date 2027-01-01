import type { TransitionCheck, RejectionsFromConfig } from './rejections.ts';
import { getTimerStart } from './timerClock.ts';
import { getScheduledTimerKey, getTimerKey } from './timerKey.ts';
import isDevelopment from '#is-development';
import { systemLogicMetadata } from './systemLogicMetadata.ts';
import { xstateError } from './xstateError.ts';
import {
  getStateValue,
  isStateId,
  isStaleInvokeTimeout
} from './stateUtils.ts';
import type {
  AnyMachineSnapshot,
  AnyStateMachine,
  AnyActor,
  EventObject,
  HistoryValue,
  MachineContext,
  StateConfig,
  StateValue,
  StateValueMap,
  AnyActorRef,
  Snapshot,
  MetaObject,
  StateSchema,
  StateId,
  StateIdInputs,
  StateContextFromStateValue,
  StateIdReference,
  SnapshotStatus,
  PersistedHistoryValue,
  AnyStateNode,
  LogicalTimer,
  SerializedActorRef
} from './types.ts';
import {
  defineOwnProperty,
  describeMachine,
  fail,
  isActorRefLike,
  isObj,
  isStr,
  matchesState
} from './utils.ts';
import {
  collectPendingSpawnedActors,
  copySnapshotActorRef,
  getPendingInitialActors,
  getSnapshotActorRef,
  setSnapshotActorRef
} from './snapshotActorRef.ts';
import { isRemoteActorRef, isSerializedActorRef } from './remoteActorRef.ts';
import { findNonJsonPath } from './persistedSnapshotFormat.ts';

const emptySnapshotRecord = Object.freeze({});
const emptyTimers: readonly LogicalTimer[] = Object.freeze([]);

function compactTimers(
  timers: readonly LogicalTimer[] | undefined
): readonly LogicalTimer[] {
  return timers?.length ? timers : emptyTimers;
}

/**
 * Deep-freezes the plain objects and arrays in machine context so accidental
 * in-place mutation throws instead of silently corrupting state. Actor refs,
 * class instances, Map/Set, Date, etc. are left untouched. Callers guard with
 * `isDevelopment` so production builds pay nothing.
 *
 * @internal
 */
const deepFrozenContext = new WeakSet<object>();

export function freezeContext(value: any, visiting = new Set<object>()): void {
  if (
    !value ||
    typeof value !== 'object' ||
    deepFrozenContext.has(value) ||
    visiting.has(value)
  ) {
    return;
  }
  if (!Array.isArray(value)) {
    const proto = Object.getPrototypeOf(value);
    if (
      (proto !== Object.prototype && proto !== null) ||
      isActorRefLike(value)
    ) {
      return;
    }
  }
  visiting.add(value);
  try {
    Object.freeze(value);
  } catch {
    // Some proxies (e.g. framework reactive state) refuse to be frozen.
    return;
  }
  // Descend even if the object was already frozen elsewhere: its children
  // may still be mutable.
  for (const key of Object.keys(value)) {
    freezeContext(value[key], visiting);
  }
  deepFrozenContext.add(value);
}

function compactSnapshotRecord<T extends object>(value: T | undefined): T {
  if (value === emptySnapshotRecord) {
    return value;
  }
  return value && Object.keys(value).length
    ? value
    : (emptySnapshotRecord as T);
}

/** @public */
export function isMachineSnapshot(value: unknown): value is AnyMachineSnapshot {
  return isObj(value) && 'machine' in value && 'value' in value;
}

type Values<T> = T[keyof T];

type MatchingObjectStateValue<
  TStateValue extends Record<string, unknown>,
  TTestStateValue extends Record<string, unknown>
> =
  false extends Values<{
    [K in keyof TTestStateValue]: K extends keyof TStateValue
      ? NonNullable<TStateValue[K]> extends StateValue
        ? NonNullable<TTestStateValue[K]> extends StateValue
          ? [
              MatchingStateValue<
                NonNullable<TStateValue[K]>,
                NonNullable<TTestStateValue[K]>
              >
            ] extends [never]
            ? false
            : true
          : false
        : false
      : false;
  }>
    ? never
    : {
        [K in keyof TStateValue]: K extends keyof TTestStateValue
          ? MatchingStateValue<
              NonNullable<TStateValue[K]>,
              NonNullable<TTestStateValue[K]>
            >
          : TStateValue[K];
      };

type MatchingStateValue<
  TStateValue extends StateValue,
  TTestStateValue extends StateValue
> = StateValue extends TTestStateValue
  ? TStateValue
  : string extends TTestStateValue
    ? TStateValue
    : TStateValue extends unknown
      ? TTestStateValue extends string
        ? TStateValue extends string
          ? TTestStateValue extends TStateValue
            ? TTestStateValue
            : Extract<TStateValue, TTestStateValue>
          : TStateValue extends Record<string, unknown>
            ? TStateValue & Record<TTestStateValue, StateValue | undefined>
            : never
        : TTestStateValue extends Record<string, unknown>
          ? TStateValue extends Record<string, unknown>
            ? MatchingObjectStateValue<TStateValue, TTestStateValue>
            : never
          : never
      : never;

type StateValuePath<TStateValue extends StateValue> =
  TStateValue extends StateValueMap
    ? {
        [K in keyof TStateValue & string]:
          | K
          | (NonNullable<TStateValue[K]> extends infer TChild extends StateValue
              ? `${K}.${StateValuePath<TChild>}`
              : never);
      }[keyof TStateValue & string]
    : TStateValue;

/**
 * The values that `snapshot.matches(...)` accepts for a state value: a state
 * key, a dot-delimited path to a descendant state, or a partial state value.
 * Non-literal state values accept any value.
 */
export type ToTestStateValue<TStateValue extends StateValue> =
  StateValue extends TStateValue
    ? StateValue
    : TStateValue extends string
      ? TStateValue
      : TStateValue extends StateValueMap
        ? string extends keyof TStateValue
          ? StateValue
          :
              | StateValuePath<TStateValue>
              | {
                  [K in keyof TStateValue]?: NonNullable<
                    TStateValue[K]
                  > extends infer TChild extends StateValue
                    ? ToTestStateValue<TChild>
                    : never;
                }
        : never;

/**
 * `true` if `TTestStateValue` can match `TStateValue`, checked per position:
 * each literal key names a state at its level and each literal child matches
 * that state. A non-literal value (`string`, or a map with `string` keys)
 * passes at its own position only, so `{ checkout: string }` is accepted and
 * `{ nope: 'payment', checkout: string }` is not.
 */
type IsTestStateValueValid<
  TStateValue extends StateValue,
  TTestStateValue
> = StateValue extends TStateValue
  ? true
  : string extends TTestStateValue
    ? true
    : TTestStateValue extends string
      ? [TTestStateValue] extends [StateValuePath<TStateValue>]
        ? true
        : false
      : TTestStateValue extends StateValueMap
        ? string extends keyof TTestStateValue
          ? true
          : true extends (
                TStateValue extends StateValueMap
                  ? IsTestStateValueMapValid<TStateValue, TTestStateValue>
                  : never
              )
            ? true
            : false
        : false;

type IsTestStateValueMapValid<
  TStateValueMap extends StateValueMap,
  TTestStateValue extends StateValueMap
> = [Exclude<keyof TTestStateValue, keyof TStateValueMap>] extends [never]
  ? false extends {
      [K in keyof TTestStateValue]-?: IsTestStateValueValid<
        NonNullable<TStateValueMap[K & keyof TStateValueMap]>,
        NonNullable<TTestStateValue[K]>
      >;
    }[keyof TTestStateValue]
    ? false
    : true
  : false;

/**
 * `unknown` if `matches(...)` accepts `TTestStateValue` for `TStateValue`,
 * otherwise `never`. Literal values must name states; a non-literal value
 * (such as a `string` leaf) is accepted at its own position.
 */
export type TestStateValueCheck<
  TStateValue extends StateValue,
  TTestStateValue extends StateValue
> = [TTestStateValue] extends [ToTestStateValue<TStateValue>]
  ? unknown
  : false extends IsTestStateValueValid<TStateValue, TTestStateValue>
    ? never
    : unknown;

/**
 * The `#id` references a snapshot (or union of snapshots) accepts, read from
 * its `getMeta()` keys so the overload does not depend on the state schema.
 */
type SnapshotStateIdReference<TSnapshot> = TSnapshot extends {
  getMeta: () => Record<infer TStateId, any>;
}
  ? string extends TStateId
    ? `#${string}`
    : `#${Exclude<TStateId, ''> & string}`
  : `#${string}`;

interface MachineSnapshotBase<
  TContext extends MachineContext,
  TEvent extends EventObject,
  TChildren extends Record<string, AnyActorRef | undefined>,
  TStateValue extends StateValue,
  TTag extends string,
  _TOutput,
  TMeta extends MetaObject,
  TStateSchema extends StateSchema = StateSchema
> {
  /** The state machine that produced this state snapshot. */
  machine: AnyStateMachine;
  /** The tags of the active state nodes that represent the current state value. */
  tags: Set<string>;
  /**
   * The current state value.
   *
   * This represents the active state nodes in the state machine.
   *
   * - For atomic state nodes, it is a string.
   * - For compound parent state nodes, it is an object where:
   *
   *   - The key is the parent state node's key
   *   - The value is the current state value of the active child state node(s)
   *
   * @example
   *
   * ```ts
   * // single-level state node
   * snapshot.value; // => 'yellow'
   *
   * // nested state nodes
   * snapshot.value; // => { red: 'wait' }
   * ```
   */
  value: TStateValue;
  /** The current status of this snapshot. */
  status: SnapshotStatus;
  error: unknown;
  context: TContext;

  historyValue: Readonly<HistoryValue>;
  /** The enabled state nodes representative of the state value. */
  nodes: Array<AnyStateNode>;
  /** An object mapping actor names to spawned/invoked actors. */
  children: TChildren;
  /** Pending logical timers owned by this machine snapshot. */
  timers: readonly LogicalTimer[];
  /** @internal */
  _stateInputs: Record<string, Record<string, unknown>>;
  /** @internal */
  _parallelRegionOutputs?: StateConfig<
    TContext,
    TEvent
  >['_parallelRegionOutputs'];
  /** @internal */
  _nextTimerId: number;
  /** @internal Next scheduling occurrence, independent of anonymous timer keys. */
  _nextTimerOccurrence: number;
  /** @internal */
  _nextActorIds?: Record<string, number>;
  /**
   * Whether the current state value is a subset of the given partial state
   * value, or, for a `'#id'` reference, whether the state node with that `id`
   * is active.
   *
   * @param partialStateValue
   */
  matches<const TTestStateId extends StateIdReference<TStateSchema>>(
    stateId: TTestStateId
  ): boolean;
  matches<
    const TTestStateValue extends Extract<ToTestStateValue<TStateValue>, string>
  >(
    partialStateValue: TTestStateValue,
    ...args: string extends TTestStateValue ? [never] : []
  ): this is MachineSnapshot<
    StateContextFromStateValue<TStateSchema, TContext, TTestStateValue>,
    TEvent,
    TChildren,
    MatchingStateValue<TStateValue, TTestStateValue>,
    TTag,
    _TOutput,
    TMeta,
    TStateSchema
  >;
  matches<
    const TTestStateValue extends Extract<
      ToTestStateValue<TStateValue>,
      StateValueMap
    >
  >(
    partialStateValue: TTestStateValue,
    ...args: string extends keyof TTestStateValue ? [never] : []
  ): this is MachineSnapshot<
    StateContextFromStateValue<TStateSchema, TContext, TTestStateValue>,
    TEvent,
    TChildren,
    MatchingStateValue<TStateValue, TTestStateValue>,
    TTag,
    _TOutput,
    TMeta,
    TStateSchema
  >;
  // Unions of snapshots (whose overloads above differ)
  matches<TSnapshot extends { value: StateValue }>(
    this: TSnapshot,
    stateId: NoInfer<SnapshotStateIdReference<TSnapshot>>
  ): boolean;
  // Non-literal values, and unions of snapshots
  matches<
    TSnapshot extends { value: StateValue },
    const TTestStateValue extends StateValue
  >(
    this: TSnapshot,
    partialStateValue: TTestStateValue &
      NoInfer<TestStateValueCheck<TSnapshot['value'], TTestStateValue>>
  ): boolean;

  /**
   * Whether the current state nodes has a state node with the specified `tag`.
   *
   * @param tag
   */
  hasTag: (tag: TTag) => boolean;

  /**
   * Determines whether sending the `event` will cause a non-forbidden
   * transition to be selected, even if the transitions have no actions nor
   * change the state value.
   *
   * Returns false for terminal snapshots. Throws if transition evaluation
   * throws; this dry run does not run onError recovery.
   *
   * @param event The event to test
   * @returns Whether the event will cause a transition
   */
  can: (event: TEvent) => boolean;

  /** Checks event acceptance without executing effects. */
  check: (event: TEvent) => TransitionCheck<RejectionsFromConfig<TStateSchema>>;

  getMeta: () => Record<
    StateId<TStateSchema> & string,
    TMeta | undefined // States might not have meta defined
  >;

  /**
   * Returns the inputs for the current active state nodes, keyed by state node
   * id.
   */
  getInputs: () => StateIdInputs<TStateSchema>;

  toJSON: () => unknown;
}

interface ActiveMachineSnapshot<
  TContext extends MachineContext,
  TEvent extends EventObject,
  TChildren extends Record<string, AnyActorRef | undefined>,
  TStateValue extends StateValue,
  TTag extends string,
  TOutput,
  TMeta extends MetaObject,
  TStateSchema extends StateSchema
> extends MachineSnapshotBase<
  TContext,
  TEvent,
  TChildren,
  TStateValue,
  TTag,
  TOutput,
  TMeta,
  TStateSchema
> {
  status: 'active';
  output: undefined;
  error: undefined;
}

interface DoneMachineSnapshot<
  TContext extends MachineContext,
  TEvent extends EventObject,
  TChildren extends Record<string, AnyActorRef | undefined>,
  TStateValue extends StateValue,
  TTag extends string,
  TOutput,
  TMeta extends MetaObject,
  TStateSchema extends StateSchema
> extends MachineSnapshotBase<
  TContext,
  TEvent,
  TChildren,
  TStateValue,
  TTag,
  TOutput,
  TMeta,
  TStateSchema
> {
  status: 'done';
  output: TOutput;
  error: undefined;
}

interface ErrorMachineSnapshot<
  TContext extends MachineContext,
  TEvent extends EventObject,
  TChildren extends Record<string, AnyActorRef | undefined>,
  TStateValue extends StateValue,
  TTag extends string,
  TOutput,
  TMeta extends MetaObject,
  TStateSchema extends StateSchema
> extends MachineSnapshotBase<
  TContext,
  TEvent,
  TChildren,
  TStateValue,
  TTag,
  TOutput,
  TMeta,
  TStateSchema
> {
  status: 'error';
  output: undefined;
  error: unknown;
}

interface StoppedMachineSnapshot<
  TContext extends MachineContext,
  TEvent extends EventObject,
  TChildren extends Record<string, AnyActorRef | undefined>,
  TStateValue extends StateValue,
  TTag extends string,
  TOutput,
  TMeta extends MetaObject,
  TStateSchema extends StateSchema
> extends MachineSnapshotBase<
  TContext,
  TEvent,
  TChildren,
  TStateValue,
  TTag,
  TOutput,
  TMeta,
  TStateSchema
> {
  status: 'stopped';
  output: undefined;
  error: undefined;
}

/** @public */
export type MachineSnapshot<
  TContext extends MachineContext,
  TEvent extends EventObject,
  TChildren extends Record<string, AnyActorRef | undefined>,
  TStateValue extends StateValue,
  TTag extends string,
  TOutput,
  TMeta extends MetaObject,
  TStateSchema extends StateSchema
> =
  | ActiveMachineSnapshot<
      TContext,
      TEvent,
      TChildren,
      TStateValue,
      TTag,
      TOutput,
      TMeta,
      TStateSchema
    >
  | DoneMachineSnapshot<
      TContext,
      TEvent,
      TChildren,
      TStateValue,
      TTag,
      TOutput,
      TMeta,
      TStateSchema
    >
  | ErrorMachineSnapshot<
      TContext,
      TEvent,
      TChildren,
      TStateValue,
      TTag,
      TOutput,
      TMeta,
      TStateSchema
    >
  | StoppedMachineSnapshot<
      TContext,
      TEvent,
      TChildren,
      TStateValue,
      TTag,
      TOutput,
      TMeta,
      TStateSchema
    >;

function stripSnapshot(snapshot: AnyMachineSnapshot) {
  const {
    nodes,
    _stateInputs,
    _parallelRegionOutputs,
    _nextTimerId,
    _nextTimerOccurrence,
    _nextActorIds,
    tags,
    machine,
    getMeta,
    getInputs,
    toJSON,
    can,
    check,
    hasTag,
    matches,
    ...jsonValues
  } = snapshot;
  return jsonValues;
}

function serializeHistoryValue(
  historyValue: Readonly<HistoryValue>
): PersistedHistoryValue {
  const serialized: PersistedHistoryValue = {};
  for (const key in historyValue) {
    const value = historyValue[key];
    if (Array.isArray(value)) {
      serialized[key] = value.map((item) => ({ id: item.id }));
    }
  }
  return serialized;
}

const snapshotMethods = {
  matches(this: AnyMachineSnapshot, testValue: StateValue) {
    return isStr(testValue) && isStateId(testValue)
      ? this.nodes.includes(this.machine.getStateNodeById(testValue))
      : matchesState(testValue, this.value);
  },
  hasTag(this: AnyMachineSnapshot, tag: string) {
    return this.tags.has(tag);
  },
  can(this: AnyMachineSnapshot, event: EventObject) {
    if (isDevelopment && !this.machine) {
      console.warn(
        `state.can(...) used outside of a machine-created State object; this will always return false.`
      );
    }
    return this.machine?._canTransition(this, event) ?? false;
  },
  check(this: AnyMachineSnapshot, event: EventObject) {
    return (
      this.machine?._checkTransition(this, event) ?? { status: 'unhandled' }
    );
  },
  toJSON(this: AnyMachineSnapshot) {
    return {
      ...stripSnapshot(this),
      historyValue: serializeHistoryValue(this.historyValue),
      tags: [...this.tags]
    };
  },
  getMeta(this: AnyMachineSnapshot) {
    const meta: Record<string, any> = {};
    for (const node of this.nodes) {
      if (node.meta !== undefined) {
        meta[node.id] = node.meta;
      }
    }
    return meta;
  },
  getInputs<TStateSchema extends StateSchema>(
    this: AnyMachineSnapshot & { _stateInputs: StateIdInputs<TStateSchema> }
  ): StateIdInputs<TStateSchema> {
    return this._stateInputs;
  }
};

function collectTags(stateNodes: Array<AnyStateNode>): Set<string> {
  const tags = new Set<string>();
  for (const stateNode of stateNodes) {
    for (const tag of stateNode.tags) {
      tags.add(tag);
    }
  }
  return tags;
}

export function createMachineSnapshot<
  TContext extends MachineContext,
  TEvent extends EventObject,
  TChildren extends Record<string, AnyActorRef | undefined>,
  TStateValue extends StateValue,
  TTag extends string,
  TMeta extends MetaObject,
  TStateSchema extends StateSchema
>(
  config: StateConfig<TContext, TEvent>,
  machine: AnyStateMachine,
  actorRef?: AnyActor,
  cachedTags?: Set<string>
): MachineSnapshot<
  TContext,
  TEvent,
  TChildren,
  TStateValue,
  TTag,
  undefined,
  TMeta,
  TStateSchema
> {
  const timers = actorRef
    ? config.timers?.filter(
        (timer) => !isStaleInvokeTimeout(timer, config.children, config._nodes)
      )
    : config.timers;
  const snapshot = {
    status: config.status as never,
    output: config.output,
    error: config.error,
    machine,
    context: config.context,
    nodes: config._nodes,
    value: (config.value ??
      getStateValue(machine.root, config._nodes)) as never,
    tags: cachedTags ?? collectTags(config._nodes),
    children: compactSnapshotRecord(config.children) as TChildren,
    timers: compactTimers(timers),
    historyValue: compactSnapshotRecord(config.historyValue),
    _stateInputs: compactSnapshotRecord(config._stateInputs),
    ...(config._parallelRegionOutputs && {
      _parallelRegionOutputs: config._parallelRegionOutputs
    }),
    _nextTimerId: config._nextTimerId ?? 0,
    _nextTimerOccurrence: config._nextTimerOccurrence ?? 0,
    _nextActorIds: config._nextActorIds,
    matches: snapshotMethods.matches as never,
    hasTag: snapshotMethods.hasTag,
    can: snapshotMethods.can,
    check: snapshotMethods.check as never,
    getMeta: snapshotMethods.getMeta,
    getInputs: snapshotMethods.getInputs,
    toJSON: snapshotMethods.toJSON
  };
  if (isDevelopment) {
    freezeContext(snapshot.context);
  }
  if (actorRef) {
    setSnapshotActorRef(snapshot, actorRef);
  }
  return snapshot;
}

export function cloneMachineSnapshot<TState extends AnyMachineSnapshot>(
  snapshot: TState,
  config: Partial<StateConfig<any, any>> = {}
): TState {
  const sameNodes = !config._nodes || config._nodes === snapshot.nodes;
  const clonedSnapshot = createMachineSnapshot(
    {
      ...snapshot,
      ...config,
      _nodes: config._nodes ?? snapshot.nodes,
      value: sameNodes ? snapshot.value : undefined
    } as any,
    snapshot.machine,
    undefined,
    sameNodes ? snapshot.tags : undefined
  ) as unknown as TState;
  copySnapshotActorRef(snapshot, clonedSnapshot);
  return clonedSnapshot;
}

export function getPersistedSnapshot<
  TContext extends MachineContext,
  TEvent extends EventObject,
  TChildren extends Record<string, AnyActorRef | undefined>,
  TStateValue extends StateValue,
  TTag extends string,
  TOutput,
  TMeta extends MetaObject
>(
  snapshot: MachineSnapshot<
    TContext,
    TEvent,
    TChildren,
    TStateValue,
    TTag,
    TOutput,
    TMeta,
    any // state schema
  >,
  options?: unknown
): Snapshot<unknown> {
  const {
    nodes,
    _stateInputs,
    _parallelRegionOutputs,
    _nextTimerId,
    _nextTimerOccurrence,
    _nextActorIds,
    machine,
    children,
    timers,
    context
  } = snapshot;
  const jsonValues = stripSnapshot(snapshot);

  if (isDevelopment) {
    warnOnNonJsonPayload(
      {
        context,
        output: jsonValues.output,
        error: jsonValues.error,
        stateInputs: _stateInputs,
        parallelRegionOutputs: _parallelRegionOutputs
      },
      machine.id
    );
  }

  const childrenJson: Record<string, unknown> = {};
  const timersJson: unknown[] = [];
  const snapshotActor = getSnapshotActorRef(snapshot)?.actor;
  const persistInvocation =
    snapshotActor && 'simulate' in snapshotActor && !!snapshotActor.simulate;
  const embedChildren =
    (options as { embedChildren?: boolean } | undefined)?.embedChildren !==
    false;

  // ProcessingStatus.Stopped === 2 (avoid circular import from createActor.ts).
  if (
    snapshot.status === 'active' &&
    (snapshotActor as any)?._processingStatus !== 2
  ) {
    const ownedHelpers = getAttachedHelpersForOwner(snapshotActor);
    const pendingInitialActors =
      getPendingInitialActors(snapshot) ??
      ((snapshotActor as any)?._initialEffects
        ? collectPendingSpawnedActors((snapshotActor as any)._initialEffects)
        : undefined);
    if (ownedHelpers || pendingInitialActors) {
      const ownerSessionId = snapshotActor?.sessionId;
      const checkAttachedHelper = (child: any) => {
        const sameOwner = ownerSessionId
          ? child?._parent?.sessionId === ownerSessionId
          : child?._parent === snapshotActor;
        if (!sameOwner || child._snapshot?.status !== 'active') {
          return;
        }
        const api = getAttachedHelperApi(child);
        if (api) {
          const guidance =
            api === 'enq.listen()'
              ? 'Stop it with enq.stop(ref) before persisting, or use pure system transitions with systemLogic.mappers.'
              : api === 'enq.ask()'
                ? 'Stop it with enq.stop(ref) before persisting, wait for it to settle, or use invoke with onDone/onError/onSnapshot.'
                : 'Stop it with enq.stop(ref) before persisting, use invoke with onDone/onError/onSnapshot, or use pure system transitions with systemLogic.mappers.';
          fail(
            isDevelopment
              ? `Cannot persist an actor with an active ${api} helper because its mapper functions cannot be serialized. ${guidance}`
              : xstateError(84, api)
          );
        }
      };
      if (ownedHelpers) {
        for (const child of ownedHelpers) {
          checkAttachedHelper(child);
        }
      }
      if (pendingInitialActors) {
        for (const child of pendingInitialActors) {
          checkAttachedHelper(child);
        }
      }
    }
  }

  for (const id in children) {
    const child = children[id] as any;
    const sourceKey = isStr(child.src) ? child.src : undefined;
    const invoked =
      sourceKey === undefined &&
      child._invoked === true &&
      nodes.some((node) => node.invoke.some((def) => def.id === id));
    if (
      sourceKey === undefined &&
      !invoked &&
      (!isObj(options) || !('__unsafeAllowInlineActors' in options))
    ) {
      fail(
        isDevelopment
          ? "An inline child actor cannot be persisted. Register the actor logic in createMachine({ actors: { child: childLogic } }) and spawn it with spawn(actors.child) or enq.spawn('child')."
          : xstateError(41, id)
      );
    }
    const embed = embedChildren && !isRemoteActorRef(child);
    if (!embed && sourceKey === undefined) {
      fail(
        isDevelopment
          ? `Unable to persist child '${id}' by address: it requires a registered source key.`
          : xstateError(42, id)
      );
    }
    // defineProperty keeps ids like `__proto__` as own data properties.
    defineOwnProperty(childrenJson, id, {
      address: child.address,
      ...(embed
        ? { snapshot: child.getPersistedSnapshot(options) }
        : {
            remote: true,
            incarnation: isRemoteActorRef(child) ? child.sessionId : undefined
          }),
      ...(invoked ? {} : { src: child.src }),
      ...((persistInvocation || child.options?._relayEmissions) &&
      embed &&
      !invoked &&
      child._invoked === true
        ? { invoked: true }
        : {}),
      registryKey: child.registryKey,
      syncSnapshot: child._syncSnapshot,
      ...(child.options?._relayRejections === true
        ? { relayRejections: true }
        : {}),
      ...(embed && child.options?._relayEmissions
        ? { relayEmissions: child.options._relayEmissions.stateId }
        : {})
    });
  }

  const scheduledTimers =
    !timers.length || snapshotActor?.system?._clock?.now
      ? undefined
      : snapshotActor?.system?._snapshot?._scheduledTimers;
  for (const timer of timers) {
    if (isStaleInvokeTimeout(timer, children)) continue;
    let event = timer.event;
    if (event.type === 'xstate.timeout.actor') {
      event = { ...event };
      delete (event as EventObject & { sessionId?: string }).sessionId;
    }
    const target: string | { type: 'parent' } | SerializedActorRef =
      timer.target === 'self'
        ? 'self'
        : isSerializedActorRef(timer.target)
          ? { ...timer.target }
          : (Object.keys(children).find((k) => children[k] === timer.target) ??
            (timer.target === snapshotActor?._parent
              ? { type: 'parent' }
              : fail(
                  isDevelopment
                    ? `Unable to persist timer ${timer.id !== undefined ? `'${timer.id}'` : `for event '${timer.event.type}'`}: target actor '${timer.target.id}' is no longer addressable from this snapshot.`
                    : xstateError(43, timer.target.id)
                )));
    const scheduled =
      scheduledTimers?.[
        getScheduledTimerKey(snapshotActor!, getTimerKey(timer))
      ];
    const scheduledAt = scheduled
      ? scheduled.dueAt - timer.delay
      : getTimerStart(timer);
    timersJson.push({
      ...(timer.occurrence !== undefined && { occurrence: timer.occurrence }),
      ...(timer.id !== undefined && { id: timer.id }),
      ...(timer.seq !== undefined && { seq: timer.seq }),
      delay: timer.delay,
      type: timer.type,
      event,
      target,
      ...(scheduledAt !== undefined && { scheduledAt })
    });
  }

  return {
    ...jsonValues,
    context: persistContext(
      context,
      () => snapshotActor?.id ?? machine.id
    ) as any,
    children: childrenJson,
    timers: timersJson,
    historyValue: serializeHistoryValue(jsonValues.historyValue),
    ...(_stateInputs && Object.keys(_stateInputs).length
      ? { stateInputs: _stateInputs }
      : {}),
    ...(_parallelRegionOutputs && {
      parallelRegionOutputs: persistContext(
        _parallelRegionOutputs,
        () => snapshotActor?.id ?? machine.id,
        'parallelRegionOutputs'
      )
    }),
    nextTimerId: _nextTimerId,
    ...(_nextTimerOccurrence > 0
      ? { nextTimerOccurrence: _nextTimerOccurrence }
      : {}),
    ...(_nextActorIds && Object.keys(_nextActorIds).length
      ? { nextActorIds: _nextActorIds }
      : {}),
    ...(machine.version !== undefined
      ? { machine: { id: machine.id, version: machine.version } }
      : {})
  } as any;
}

interface AttachedHelpersCache {
  version: number;
  byOwner: Map<string | object, any[]>;
}

const emptyHelperIndex = /* #__PURE__ */ new Map<string | object, any[]>();
const attachedHelpersBySystem = /* #__PURE__ */ new WeakMap<
  object,
  AttachedHelpersCache
>();

function getAttachedHelpersForOwner(snapshotActor: any): any[] | undefined {
  const system = snapshotActor?.system;
  if (!system) return undefined;
  const version = system._snapshotVersion;
  let entry =
    typeof version === 'number'
      ? attachedHelpersBySystem.get(system)
      : undefined;
  if (!entry || entry.version !== version) {
    const children = system._peekChildren?.();
    if (!children?.size) {
      if (typeof version === 'number') {
        attachedHelpersBySystem.set(system, {
          version,
          byOwner: emptyHelperIndex
        });
      }
      return undefined;
    }
    const byOwner = new Map<string | object, any[]>();
    for (const child of children.values()) {
      const helper = child as any;
      if (!getAttachedHelperApi(helper)) continue;
      const ownerKey: string | object | undefined =
        helper._parent?.sessionId ?? helper._parent;
      if (!ownerKey) continue;
      let list = byOwner.get(ownerKey);
      if (!list) {
        list = [];
        byOwner.set(ownerKey, list);
      }
      list.push(helper);
    }
    entry = { version, byOwner };
    if (typeof version === 'number') {
      attachedHelpersBySystem.set(system, entry);
    }
  }
  if (!entry.byOwner.size) return undefined;
  const ownerKey: string | object | undefined =
    snapshotActor.sessionId ?? snapshotActor;
  return ownerKey ? entry.byOwner.get(ownerKey) : undefined;
}

function getAttachedHelperApi(helper: any): string | undefined {
  const kind = helper?.logic?.[systemLogicMetadata]?.kind;
  return kind === '@xstate.listener'
    ? 'enq.listen()'
    : kind === '@xstate.subscription'
      ? 'enq.subscribeTo()'
      : kind === '@xstate.asker'
        ? 'enq.ask()'
        : undefined;
}

function warnOnNonJsonPayload(
  persisted: Record<string, unknown>,
  machineId: string
) {
  for (const key of [
    'context',
    'output',
    'error',
    'stateInputs',
    'parallelRegionOutputs'
  ]) {
    const found = findNonJsonPath(persisted[key], key);
    if (found) {
      console.warn(
        `Persisted snapshot of ${describeMachine(machineId)} contains a non-JSON value (${found.kind}) at '${found.path}'. Persisted snapshots must be JSON-serializable; this value will be lost or throw in JSON.stringify.`
      );
      return;
    }
  }
}

function persistContext(
  contextPart: Record<string, unknown>,
  getActorId: () => string,
  path = 'context',
  ancestors?: object[]
) {
  let copy: typeof contextPart | undefined;
  const clone = () =>
    (copy ??= Array.isArray(contextPart)
      ? (contextPart.slice() as typeof contextPart)
      : { ...contextPart });
  for (const key in contextPart) {
    const value = contextPart[key];
    if (isObj(value)) {
      if (isActorRefLike(value)) {
        clone()[key] = { '@actor': (value as any as AnyActor).address };
      } else {
        const valuePath = Array.isArray(contextPart)
          ? `${path}[${key}]`
          : `${path}.${key}`;
        if (value === contextPart || ancestors?.includes(value)) {
          fail(
            isDevelopment
              ? `Cannot persist actor "${getActorId()}": circular reference at ${valuePath}`
              : xstateError(44, getActorId(), valuePath)
          );
        }
        (ancestors ??= []).push(contextPart);
        const result = persistContext(
          value as typeof contextPart,
          getActorId,
          valuePath,
          ancestors
        );
        ancestors.pop();
        if (result !== value) {
          clone()[key] = result;
        }
      }
    }
  }
  return copy ?? contextPart;
}
