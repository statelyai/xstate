import {
  assertMachineInvariants,
  ContractViolationError
} from './contracts.ts';
import { selectNonConflictingTransitions } from './stateUtils.ts';
import {
  isRejection,
  type TransitionCheck,
  type TransitionRejection
} from './rejections.ts';
import isDevelopment from '#is-development';
import { xstateError } from './xstateError.ts';
import { createActor } from './createActor.ts';
import { createErrorPlatformEvent, createInitEvent } from './eventUtils.ts';
import { STATE_DELIMITER, XSTATE_TIMER } from './constants.ts';

import { createSpawner } from './spawn.ts';
import {
  attachSnapshotActorRef,
  createInertActorScope,
  isInertActorScope,
  setInertActorScopeSnapshot
} from './inertActorScope.ts';
import { withActorSelf } from './actorScope.ts';
import {
  createMachineSnapshot,
  cloneMachineSnapshot,
  freezeContext,
  getPersistedSnapshot,
  MachineSnapshot
} from './State.ts';
import { setSnapshotActorRef } from './snapshotActorRef.ts';
import { StateNode } from './StateNode.ts';
import {
  formatRouteTransitions,
  getAllStateNodes,
  getStateNodes,
  getTransitionResult,
  hasEffect,
  initialMicrostep,
  isInFinalState,
  isStateId,
  macrostep,
  resolveStateValue,
  selectEventTransitions,
  type TransitionSelectionResults
} from './stateUtils.ts';
import {
  beginSpawnAllocation,
  createDeadLetterEffect,
  createSpawnEffect,
  createStartEffect,
  detachedScopes,
  resolveActionsWithContext,
  mergeActorIdCounters,
  takeSpawnAllocationCounters
} from './transitionActions.ts';
import { AnyActorSystem, type DeadLetterDetail } from './system.ts';
import type {
  ActorLogic,
  ActorLogicTransitionResult,
  ActorScope,
  AnyActor,
  AnyActorLogic,
  AnyActorRef,
  AnyActorScope,
  AnyEventObject,
  AnyStateMachine,
  AnyMachineSnapshot,
  AnyTransitionDefinition,
  EventDescriptor,
  EmittedFrom,
  EventObject,
  EventFromLogic,
  ExecutableEffect,
  ExecutableEffectFrom,
  HistoryValue,
  InputFrom,
  MachineContext,
  MetaObject,
  OutputFrom,
  SnapshotFrom,
  StateValue,
  StateSchema,
  SnapshotStatus,
  AnyStateNode
} from './types.ts';
import type { Equals, IsAny } from './typeUtils.ts';
import {
  AnyMachineSchemas,
  DelaySourceMap,
  GuardSourceMap,
  Sources,
  Next_MachineConfig,
  MachineOptions
} from './types.v6.ts';
import {
  describeMachine,
  assertUnreservedSourceName,
  fail,
  isFn,
  isStr,
  matchesEventDescriptor,
  noop,
  toStatePath
} from './utils.ts';
import { assertValid } from './validation.ts';
import type { ActorLogicValidator } from './validation.types.ts';

const STATE_IDENTIFIER = '#';
const BOUND_METHODS =
  'transition initialTransition getInitialSnapshot getPersistedSnapshot start'.split(
    ' '
  );
const SOURCE_KEYS = 'actions guards actors delays'.split(' ') as [
  'actions',
  'guards',
  'actors',
  'delays'
];

let emptyCanActorScope: AnyActorScope | undefined;

function getEmptyCanActorScope(): AnyActorScope {
  if (!emptyCanActorScope) {
    const snap = { status: 'active', output: undefined, error: undefined };
    const actor = createActor({
      transition: (s: any) => [s, []],
      initialTransition: () => [snap, []],
      getInitialSnapshot: () => snap,
      getPersistedSnapshot: (s: any) => s
    } as any) as AnyActor;
    emptyCanActorScope = {
      self: actor,
      logger: noop,
      id: '',
      sessionId: '',
      defer: noop,
      system: actor.system,
      stopChild: noop,
      emit: noop,
      actionExecutor: noop
    };
    detachedScopes.add(emptyCanActorScope);
  }
  return emptyCanActorScope;
}

const defaultContext = (machine: AnyStateMachine) =>
  !isFn(machine.config.context) && machine.config.context
    ? machine.config.context
    : {};

const isPlainAtomic = (node: AnyStateNode | undefined): node is AnyStateNode =>
  !!node &&
  node.type === 'atomic' &&
  !node.invoke.length &&
  !node.always?.length &&
  !node.after?.length;

function finalizeMachineResult<T extends AnyMachineSnapshot>(
  machine: AnyStateMachine,
  snapshot: T,
  effects: ExecutableEffect[],
  scope: AnyActorScope,
  usesInert: boolean,
  prevSnapshot?: AnyMachineSnapshot,
  skipInitializingActor = false
): [T, ExecutableEffect[]] {
  if (usesInert) {
    setInertActorScopeSnapshot(scope, snapshot, false);
  }
  const returned = (
    usesInert
      ? snapshot === prevSnapshot
        ? snapshot
        : attachSnapshotActorRef(scope, snapshot)
      : isInertActorScope(scope) ||
          (skipInitializingActor &&
            (scope.self as any)._actorScope === scope &&
            (scope.self as any)._snapshot === undefined)
        ? snapshot
        : (setSnapshotActorRef(snapshot, scope.self, scope.system), snapshot)
  ) as T;
  if (
    machine.validator &&
    (!skipInitializingActor || snapshot.status !== 'error')
  ) {
    assertValid(machine.validator, {
      kind: 'result',
      logic: machine,
      snapshot: returned,
      effects
    });
  }
  return [returned, effects];
}

export type CompatibleProvidedActorSource<
  TExpected extends AnyActorLogic,
  TActual extends AnyActorLogic
> =
  IsAny<TActual> extends true
    ? TActual
    : [OutputFrom<TActual>] extends [OutputFrom<TExpected>]
      ? [Omit<SnapshotFrom<TActual>, 'input'>] extends [
          Omit<SnapshotFrom<TExpected>, 'input'>
        ]
        ? [InputFrom<TExpected>] extends [InputFrom<TActual>]
          ? [EventFromLogic<TExpected>] extends [EventFromLogic<TActual>]
            ? [EmittedFrom<TActual>] extends [EmittedFrom<TExpected>]
              ? TActual
              : never
            : never
          : never
        : never
      : never;

type ProvidedActors<
  TExpectedActorMap extends Sources['actors'],
  TProvidedActorMap extends Partial<
    Record<keyof TExpectedActorMap & string, AnyActorLogic>
  >
> = {
  [K in keyof TProvidedActorMap]: K extends keyof TExpectedActorMap
    ? TProvidedActorMap[K] extends AnyActorLogic
      ? CompatibleProvidedActorSource<
          TExpectedActorMap[K],
          TProvidedActorMap[K]
        >
      : never
    : never;
};

// A required override replaces its source; an optional override may leave
// the original source in place. Keep both types in that case.
type ProvidedSourceMap<TDeclared, TProvided> = {
  [K in keyof TDeclared]: K extends keyof TProvided
    ? {} extends Pick<TProvided, K>
      ? TDeclared[K] | Exclude<TProvided[K], undefined>
      : Exclude<TProvided[K], undefined>
    : TDeclared[K];
};

// The action as the machine declared it. A provided action keeps its own type,
// so integrations can infer from what it returns, and records the declared one,
// so that the next `provide(...)` is checked against the same contract.
type DeclaredAction<T> = T extends {
  readonly '~declaredAction'?: infer TDeclared;
}
  ? unknown extends TDeclared
    ? T
    : Exclude<TDeclared, undefined>
  : T;

type ProvidedActionSourceMap<TDeclared, TProvided> = {
  [K in keyof TDeclared]: K extends keyof TProvided
    ? ({} extends Pick<TProvided, K>
        ? TDeclared[K] | Exclude<TProvided[K], undefined>
        : Exclude<TProvided[K], undefined>) & {
        readonly '~declaredAction'?: DeclaredAction<TDeclared[K]>;
      }
    : TDeclared[K];
};

// Positional arguments must match the declared action. An action declared to
// return nothing (or a result that admits `void`, as an action only declared
// in `schemas.actions` does) is an effect: the implementation may return
// integration-specific values, such as an Effect. Any other declared result,
// such as a context patch, can be returned from a transition, which applies
// it, so the implementation must return a compatible one.
export type ProvidedActionContracts<T> = {
  [K in keyof T]: DeclaredAction<T[K]> extends (
    ...args: infer TArgs
  ) => infer TResult
    ? (...args: TArgs) => ProvidedActionResult<TResult>
    : never;
};

// `Extract` keeps the result within `Sources['actions']`, which declared
// actions already satisfy.
type ProvidedActionResult<TResult> = void extends TResult
  ? void
  : Extract<TResult, ReturnType<Sources['actions'][string]>>;

export { InvalidSnapshotError } from './persistedSnapshotValidation.ts';

/**
 * The development message for an id that matches no state. When a prefix of
 * the id is a state id and the rest resolves beneath it as a relative path,
 * suggests the target's own id.
 */
function describeUnknownStateId(
  idMap: Map<string, AnyStateNode>,
  id: string
): string {
  const message = `No state has id "${id}".`;
  const segments = toStatePath(id);
  for (let i = segments.length - 1; i > 0; i--) {
    let node: AnyStateNode | undefined = idMap.get(
      segments.slice(0, i).join(STATE_DELIMITER)
    );
    for (let j = i; node && j < segments.length; j++) {
      node = node.states?.[segments[j]];
    }
    if (node) {
      return node.config.id
        ? `${message} Use "#${node.id}".`
        : `${message} Use "#${node.id}", or give that state an id.`;
    }
  }
  return message;
}

/** @public */
export class StateMachine<
  TContext extends MachineContext,
  TEvent extends EventObject,
  TChildren extends Record<string, AnyActorRef | undefined>,
  TStateValue extends StateValue,
  TTag extends string,
  TInput,
  TOutput,
  TEmitted extends EventObject,
  TMeta extends MetaObject,
  TConfig extends StateSchema,
  TActionMap extends Sources['actions'],
  TActorMap extends Sources['actors'],
  TGuardMap extends Sources['guards'],
  TDelayMap extends Sources['delays'],
  TInternalEvent extends EventObject = never,
  TTransitionMeta extends MetaObject = TMeta
> implements ActorLogic<
  MachineSnapshot<
    TContext,
    TEvent,
    TChildren,
    TStateValue,
    TTag,
    TOutput,
    TMeta,
    TConfig
  >,
  TEvent,
  TInput,
  AnyActorSystem,
  TEmitted
> {
  /**
   * Type-only marker for the actor's internal event protocol. `actor.send` and
   * `actor.trigger` read it to drop internal events from the public protocol,
   * so it must survive `stripInternal` into the published declarations. Not
   * `declare` (the build's babel pipeline rejects declare class fields); the
   * one `undefined` property this emits per machine instance is inert.
   */
  readonly _internalEventType!: TInternalEvent;
  /** Type-only marker for transition metadata. Never assigned at runtime. */
  readonly _transitionMetaType!: TTransitionMeta;
  /**
   * Type-only marker for the declared input type. `getInitialSnapshot` takes
   * input optionally, so inferring input from it always adds `undefined`;
   * `InputFrom` reads this carrier instead. Method-shaped so it stays
   * bivariant like `getInitialSnapshot`. Never assigned at runtime.
   */
  readonly _inputType!: { carry(input: TInput): void }['carry'];

  /**
   * Type-level carriers for the machine's source maps and state schema. Type
   * helpers in integration packages read these to walk a machine's declared
   * actions, actors and invoked sources. They are never assigned at runtime.
   */
  readonly _actionMap!: TActionMap;
  readonly _actorMap!: TActorMap;
  readonly _stateSchema!: TConfig;

  /** The machine's own version. */
  public version: TConfig extends { version: infer TVersion extends string }
    ? TVersion
    : undefined;

  public schemas:
    | (TConfig extends { schemas: infer TSchemas extends AnyMachineSchemas }
        ? TSchemas
        : AnyMachineSchemas)
    | undefined;

  public sources: Sources;

  /** Runtime options for machine execution. */
  public options: MachineOptions;

  /** @internal */
  public idMap: Map<string, AnyStateNode> = new Map();

  public root: StateNode<TContext, TEvent, TMeta, TTransitionMeta>;

  /**
   * Returns the machine itself, never a Proxy wrapped around it (a function
   * member is not wrapped by reactive proxies, so it still closes over the raw
   * instance). Persistence resolves state nodes through it, matching the
   * bound `transition` / `getInitialSnapshot`.
   *
   * @internal
   */
  public readonly _raw: () => this = () => this;

  /**
   * The machine's `id`, or the empty string when the config declares none.
   * The root state node has this id; a machine without one has no `#id` root.
   */
  public id: TConfig extends { id: infer TId extends string } ? TId : '';

  public states: StateNode<TContext, TEvent, TMeta, TTransitionMeta>['states'];
  public events: Array<EventDescriptor<TEvent>>;
  public internalEventDescriptors: ReadonlyArray<string>;
  /** @internal Skips eventless-selection scans for machines without `always`. */
  public _hasEventlessTransitions: boolean;

  /**
   * Adapter hooks for actor-local transition evaluation state. Used by
   * `@xstate/scxml`; not part of the stable API.
   *
   * @experimental
   */
  public _microstepHooks?: AnyStateMachine['_microstepHooks'];

  constructor(
    /** The raw config used to create the machine. */
    public config: Next_MachineConfig<
      any,
      any,
      any,
      any,
      any,
      any,
      any,
      any,
      any,
      any,
      any,
      any,
      any // TEmitted
    > & {
      schemas?: AnyMachineSchemas;
    },
    sources?: Sources,
    public validator?: ActorLogicValidator
  ) {
    if (config.version !== undefined && !config.id) {
      // Persisted snapshots record `{ id, version }`; a version needs an id.
      throw new Error(
        isDevelopment
          ? `Machine with version '${config.version}' must declare an id.`
          : xstateError(18, config.version)
      );
    }
    this.id = (config.id ?? '') as typeof this.id;
    this.sources = {
      actors: config.actors ?? {},
      actions: config.actions ?? {},
      delays: (config.delays ?? {}) as Sources['delays'],
      guards: config.guards ?? {},
      ...sources
    };
    if (isDevelopment) {
      for (const kind of SOURCE_KEYS) {
        for (const key of Object.keys(this.sources[kind])) {
          assertUnreservedSourceName(kind, key);
        }
      }
    }
    this.version = this.config.version as typeof this.version;
    this.schemas = this.config.schemas as typeof this.schemas;
    this.internalEventDescriptors = Object.keys(
      this.schemas?.internalEvents ?? {}
    );
    this.options = { ...this.config.options };

    for (const m of BOUND_METHODS) {
      (this as any)[m] = (this as any)[m].bind(this);
    }

    this.root = new StateNode<TContext, TEvent, TMeta, TTransitionMeta>(
      config as any,
      { _key: this.id, _machine: this as any }
    );

    this.root._initialize();
    formatRouteTransitions(this.root);
    this.root._refreshEventMetadata();
    this._hasEventlessTransitions = [...this.idMap.values()].some(
      (n) => !!n.always?.length
    );

    this.states = this.root.states;
    this.events = this.root.events;
  }

  /**
   * Clones this state machine with the provided sources.
   *
   * @param sources Options (`actions`, `guards`, `actors`, `delays`) to
   *   recursively merge with the existing options.
   * @returns A new `StateMachine` instance with the provided sources.
   */
  public provide<
    const TProvidedActorMap extends Partial<
      Record<keyof TActorMap & string, AnyActorLogic>
    > = {},
    const TProvidedActionMap extends Partial<
      ProvidedActionContracts<TActionMap>
    > = {}
  >(sources: {
    actions?: TProvidedActionMap &
      Partial<ProvidedActionContracts<TActionMap>> &
      Record<Exclude<keyof TProvidedActionMap, keyof TActionMap>, never>;
    actors?: TProvidedActorMap & ProvidedActors<TActorMap, TProvidedActorMap>;
    // Mapped over the known names (not an index signature) so unknown source
    // names are still rejected, while entries keep typed args/return values.
    guards?: Partial<TGuardMap> & {
      [K in keyof TGuardMap]?: GuardSourceMap<TContext, TEvent>[string];
    };
    // Delays are widened to `number | fn` per entry (not Partial<TDelayMap>)
    // so a fixed delay can be swapped for a computed one and vice versa.
    delays?: {
      [K in keyof TDelayMap]?: DelaySourceMap<TContext, TEvent>[string];
    };
  }): StateMachine<
    TContext,
    TEvent,
    TChildren,
    TStateValue,
    TTag,
    TInput,
    TOutput,
    TEmitted,
    TMeta,
    TConfig,
    ProvidedActionSourceMap<TActionMap, TProvidedActionMap>,
    ProvidedSourceMap<TActorMap, TProvidedActorMap>,
    TGuardMap,
    TDelayMap,
    TInternalEvent,
    TTransitionMeta
  > {
    const merged = {} as Sources;
    for (const k of SOURCE_KEYS) {
      merged[k] = { ...this.sources[k], ...sources[k] } as any;
    }
    const provided = new StateMachine(
      this.config,
      merged,
      this.validator
    ) as unknown as StateMachine<
      TContext,
      TEvent,
      TChildren,
      TStateValue,
      TTag,
      TInput,
      TOutput,
      TEmitted,
      TMeta,
      TConfig,
      ProvidedActionSourceMap<TActionMap, TProvidedActionMap>,
      ProvidedSourceMap<TActorMap, TProvidedActorMap>,
      TGuardMap,
      TDelayMap,
      TInternalEvent,
      TTransitionMeta
    >;
    // Providing sources does not change the serializable definition.
    provided._json = this._json;
    provided.internalEventDescriptors = this.internalEventDescriptors;
    provided._microstepHooks = this._microstepHooks;
    return provided;
  }

  public resolveState(
    config: {
      value: StateValue;
      context?: TContext;
      historyValue?: HistoryValue;
      status?: SnapshotStatus;
      output?: TOutput;
      error?: unknown;
    } & ([TContext] extends [never]
      ? {}
      : Equals<TContext, MachineContext> extends false
        ? { context: unknown }
        : {})
  ): MachineSnapshot<
    TContext,
    TEvent,
    TChildren,
    TStateValue,
    TTag,
    TOutput,
    TMeta,
    TConfig
  > {
    const resolvedStateValue = resolveStateValue(this.root, config.value);
    const nodeSet = getAllStateNodes(
      getStateNodes(this.root, resolvedStateValue)
    );
    const nodes = [...nodeSet];

    return createMachineSnapshot(
      {
        _nodes: nodes,
        value: resolvedStateValue,
        context: config.context || ({} as TContext),
        children: {},
        status: isInFinalState(nodeSet, this.root)
          ? 'done'
          : config.status || 'active',
        output: config.output,
        error: config.error,
        historyValue: config.historyValue
      },
      this
    ) as MachineSnapshot<
      TContext,
      TEvent,
      TChildren,
      TStateValue,
      TTag,
      TOutput,
      TMeta,
      TConfig
    >;
  }

  /**
   * Determines the next snapshot given the current `snapshot` and received
   * `event`. Calculates a full macrostep from all microsteps.
   *
   * @param snapshot The current snapshot
   * @param event The received event
   */
  public transition(
    snapshot: MachineSnapshot<
      TContext,
      TEvent,
      TChildren,
      TStateValue,
      TTag,
      TOutput,
      TMeta,
      TConfig
    >,
    event: TEvent,
    actorScope?: ActorScope<typeof snapshot, TEvent, AnyActorSystem, TEmitted>
  ): ActorLogicTransitionResult<
    MachineSnapshot<
      TContext,
      TEvent,
      TChildren,
      TStateValue,
      TTag,
      TOutput,
      TMeta,
      TConfig
    >,
    ExecutableEffectFrom<this>
  > {
    const usesInertScope = !actorScope;
    const resolvedActorScope = (actorScope ??
      createInertActorScope(
        this,
        snapshot as SnapshotFrom<this>
      )) as NonNullable<typeof actorScope>;
    if (usesInertScope) {
      setInertActorScopeSnapshot(resolvedActorScope, snapshot, false);
    }
    if (this.validator) {
      const sourceRef = actorScope && (actorScope.self as any)._lastSourceRef;
      const eventOrigin = sourceRef ? 'actor' : 'external';
      const error = this.validator.check({
        kind: 'event',
        logic: this,
        event,
        eventOrigin
      });
      if (error) {
        // Boundary fault: an invalid event arriving from outside the machine
        // is rejected (never delivered), not routed to the error channel. The
        // snapshot is returned unchanged; the rejection is represented as an
        // effect so hosts and the actor runtime can report it.
        return [
          snapshot,
          [
            createDeadLetterEffect(
              resolvedActorScope,
              sourceRef,
              event,
              'invalidEvent',
              {
                issues: (error as { issues?: DeadLetterDetail['issues'] })
                  .issues,
                error
              }
            ) as ExecutableEffectFrom<this>
          ]
        ];
      }
    }
    beginSpawnAllocation(resolvedActorScope);
    const fastSnapshot = this._transitionFast(
      snapshot,
      event,
      resolvedActorScope
    );
    if (fastSnapshot) {
      assertMachineInvariants(fastSnapshot, resolvedActorScope, event);
      return finalizeMachineResult(
        this,
        fastSnapshot,
        [],
        resolvedActorScope,
        usesInertScope,
        snapshot
      ) as any;
    }

    const { snapshot: nextSnapshot, microsteps } = macrostep(
      snapshot,
      event,
      resolvedActorScope,
      []
    );
    return finalizeMachineResult(
      this,
      nextSnapshot,
      microsteps.flatMap(([, actions]) => actions),
      resolvedActorScope,
      usesInertScope,
      snapshot
    ) as any;
  }

  private _transitionFast(
    snapshot: MachineSnapshot<
      TContext,
      TEvent,
      TChildren,
      TStateValue,
      TTag,
      TOutput,
      TMeta,
      TConfig
    >,
    event: TEvent,
    actorScope: ActorScope<typeof snapshot, TEvent, AnyActorSystem, TEmitted>
  ):
    | MachineSnapshot<
        TContext,
        TEvent,
        TChildren,
        TStateValue,
        TTag,
        TOutput,
        TMeta,
        TConfig
      >
    | undefined {
    if (
      snapshot.status !== 'active' ||
      !isStr(snapshot.value) ||
      this.root.always?.length
    ) {
      return;
    }
    const sourceNode = this.root.states[snapshot.value];
    const transitions =
      isPlainAtomic(sourceNode) && !sourceNode.exit
        ? sourceNode.transitions.get(event.type)
        : undefined;
    const selected = transitions?.length === 1 ? transitions[0] : undefined;
    if (
      !selected ||
      selected.guard ||
      selected.matches ||
      selected._eventMatcher ||
      selected.actions ||
      selected.to ||
      selected.reenter ||
      selected.input ||
      isFn(selected.context) ||
      (selected.target && selected.target.length !== 1)
    ) {
      return;
    }
    const targetNode = selected.target?.[0] ?? sourceNode;
    const stateChanged = targetNode !== sourceNode;
    if (
      targetNode.parent !== this.root ||
      (stateChanged
        ? !isPlainAtomic(targetNode) || targetNode.entry
        : targetNode.type !== 'atomic')
    ) {
      return;
    }
    if (
      !isInertActorScope(actorScope) &&
      (actorScope.system._hasInspectionObservers?.() ?? true)
    ) {
      ((actorScope.self as any)._collectedMicrosteps ??= []).push(selected);
    }
    const rootInput = snapshot._stateInputs[this.root.id];
    return cloneMachineSnapshot(snapshot, {
      ...(selected.context !== undefined && {
        context: { ...snapshot.context, ...selected.context }
      }),
      ...(stateChanged && {
        _nodes: [this.root, targetNode],
        _stateInputs: rootInput ? { [this.root.id]: rootInput } : {}
      })
    });
  }

  /**
   * Determines the next state given the current `state` and `event`. Calculates
   * a microstep.
   *
   * @param state The current state
   * @param event The received event
   */
  public microstep(
    snapshot: MachineSnapshot<
      TContext,
      TEvent,
      TChildren,
      TStateValue,
      TTag,
      TOutput,
      TMeta,
      TConfig
    >,
    event: TEvent,
    actorScope: AnyActorScope
  ): Array<
    MachineSnapshot<
      TContext,
      TEvent,
      TChildren,
      TStateValue,
      TTag,
      TOutput,
      TMeta,
      TConfig
    >
  > {
    return macrostep(snapshot, event, actorScope, []).microsteps.map(
      ([s]) => s
    ) as any;
  }

  public getTransitionData(
    snapshot: MachineSnapshot<
      TContext,
      TEvent,
      TChildren,
      TStateValue,
      TTag,
      TOutput,
      TMeta,
      TConfig
    >,
    event: TEvent,
    actorScope: AnyActorScope,
    selectionResults: TransitionSelectionResults = new Map(),
    includeRejections = false
  ): Array<AnyTransitionDefinition> {
    this._microstepHooks?.begin(actorScope.self);
    const transitions = selectEventTransitions(
      this.root,
      snapshot,
      event,
      actorScope,
      selectionResults
    );
    return includeRejections
      ? transitions
      : transitions.filter(
          (t) => !isRejection(selectionResults.get(t)?.result)
        );
  }

  public isInternalEventType(eventType: string): boolean {
    return (
      eventType === XSTATE_TIMER ||
      this.internalEventDescriptors.some((d) =>
        matchesEventDescriptor(eventType, d)
      )
    );
  }

  /**
   * Determines whether sending the `event` to the given snapshot would select a
   * non-forbidden transition. Backs `snapshot.can(...)`; lives here so that
   * non-machine bundles don't pay for the transition-resolution machinery.
   *
   * @internal
   */
  public _canTransition(snapshot: AnyMachineSnapshot, event: TEvent): boolean {
    const { status } = this._checkTransition(snapshot, event);
    return status === 'accepted' || status === 'partial';
  }

  /** @internal */
  public _checkTransition(
    snapshot: AnyMachineSnapshot,
    event: TEvent
  ): TransitionCheck<EventObject> {
    if (snapshot.status !== 'active') return { status: 'unhandled' };
    const scope = getEmptyCanActorScope();
    const selections: TransitionSelectionResults = new Map();
    const transitions = selectNonConflictingTransitions(
      this.getTransitionData(snapshot as any, event, scope, selections, true),
      snapshot,
      event,
      scope,
      selections
    );
    const rejections: TransitionRejection<EventObject>[] = [];
    let accepted = false;
    for (const transition of transitions) {
      const selection = selections.get(transition);
      if (isRejection(selection?.result)) {
        rejections.push({
          source: transition.source.id,
          reasons: selection.result.reject
        });
        continue;
      }
      if (
        transition.target !== undefined ||
        (selection?.reusable && selection.enabled)
      ) {
        accepted = true;
        continue;
      }
      const result = getTransitionResult(transition, snapshot, event, scope, {
        resolveActions: false,
        selectionResult: selection
      });
      if (
        result.targets?.length ||
        result.context ||
        (!selection?.reusable &&
          hasEffect(transition, snapshot.context, event, snapshot, scope))
      )
        accepted = true;
    }
    const [first, ...rest] = rejections;
    if (first)
      return {
        status: accepted ? 'partial' : 'rejected',
        rejections: [first, ...rest]
      };
    return { status: accepted ? 'accepted' : 'unhandled' };
  }

  /**
   * Returns the error event that the actor should transition with to recover
   * from an execution error, if any active state node declares `onError`.
   *
   * @internal
   */
  public getExecutionErrorEvent(
    snapshot: MachineSnapshot<
      TContext,
      TEvent,
      TChildren,
      TStateValue,
      TTag,
      TOutput,
      TMeta,
      TConfig
    >,
    error: unknown
  ): TEvent | undefined {
    if (
      error instanceof ContractViolationError ||
      (snapshot as any)?.status !== 'active' ||
      !snapshot.nodes?.some((stateNode) => stateNode.config.onError)
    ) {
      return undefined;
    }
    return createErrorPlatformEvent('execution', error) as unknown as TEvent;
  }

  /**
   * The initial state _before_ evaluating any microsteps. This "pre-initial"
   * state is provided to initial actions executed in the initial state.
   *
   * @internal
   */
  _getPreInitialState(
    actorScope: AnyActorScope,
    initEvent: any
  ): MachineSnapshot<
    TContext,
    TEvent,
    TChildren,
    TStateValue,
    TTag,
    TOutput,
    TMeta,
    TConfig
  > {
    const preInitial = createMachineSnapshot(
      {
        context: defaultContext(this) as TContext,
        _nodes: [this.root],
        children: {},
        status: 'active'
      },
      this
    );

    if (isFn(this.config.context)) {
      const children = {};
      const spawn = createSpawner(actorScope, this.sources.actors, children);
      const resolvedContext = this.config.context(
        withActorSelf(
          { spawn, input: initEvent.input, actors: this.sources.actors },
          actorScope
        )
      );
      const [nextState] = resolveActionsWithContext(
        preInitial,
        initEvent,
        actorScope,
        []
      ) as any;
      if (resolvedContext) {
        nextState.context = resolvedContext;
        if (isDevelopment) {
          freezeContext(resolvedContext);
        }
      }
      if (Object.keys(children).length) {
        nextState.children = { ...nextState.children, ...children };
        const counters = takeSpawnAllocationCounters(actorScope);
        if (counters) {
          nextState._nextActorIds = mergeActorIdCounters(
            nextState._nextActorIds,
            counters
          );
        }
      }
      return nextState as SnapshotFrom<this>;
    }

    return preInitial as SnapshotFrom<this>;
  }

  /**
   * Returns the initial `State` instance, with reference to `self` as an
   * `ActorRef`.
   */
  public getInitialSnapshot(
    actorScope?: ActorScope<
      MachineSnapshot<
        TContext,
        TEvent,
        TChildren,
        TStateValue,
        TTag,
        TOutput,
        TMeta,
        TConfig
      >,
      TEvent,
      AnyActorSystem,
      TEmitted
    >,
    input?: TInput
  ): MachineSnapshot<
    TContext,
    TEvent,
    TChildren,
    TStateValue,
    TTag,
    TOutput,
    TMeta,
    TConfig
  > {
    return this.initialTransition(input, actorScope)[0];
  }

  public initialTransition(
    input: TInput | undefined,
    actorScope?: ActorScope<
      MachineSnapshot<
        TContext,
        TEvent,
        TChildren,
        TStateValue,
        TTag,
        TOutput,
        TMeta,
        TConfig
      >,
      TEvent,
      AnyActorSystem,
      TEmitted
    >
  ): ActorLogicTransitionResult<
    MachineSnapshot<
      TContext,
      TEvent,
      TChildren,
      TStateValue,
      TTag,
      TOutput,
      TMeta,
      TConfig
    >,
    ExecutableEffectFrom<this>
  > {
    if (this.validator) {
      assertValid(this.validator, {
        kind: 'input',
        logic: this,
        input
      });
    }
    const usesInertScope = !actorScope;
    const resolvedActorScope = (actorScope ??
      createInertActorScope(this)) as NonNullable<typeof actorScope>;
    beginSpawnAllocation(resolvedActorScope);
    const initEvent = createInitEvent(input) as unknown as TEvent; // TODO: fix;
    const internalQueue: AnyEventObject[] = [];
    const finalizeInitial = (
      macroState: AnyMachineSnapshot,
      microsteps: ReadonlyArray<
        readonly [unknown, ReadonlyArray<ExecutableEffect>, ...unknown[]]
      >
    ) =>
      finalizeMachineResult(
        this,
        macroState,
        microsteps.flatMap(([, actions]) => actions),
        resolvedActorScope,
        usesInertScope,
        undefined,
        true
      ) as ActorLogicTransitionResult<
        SnapshotFrom<this>,
        ExecutableEffectFrom<this>
      >;

    let preInitialState: AnyMachineSnapshot;
    try {
      preInitialState = this._getPreInitialState(resolvedActorScope, initEvent);
    } catch (error) {
      return finalizeInitial(
        createMachineSnapshot(
          {
            context: defaultContext(this) as TContext,
            _nodes: [this.root],
            children: {},
            status: 'error',
            error
          },
          this
        ),
        []
      );
    }
    const contextSpawnEffects = Object.values(preInitialState.children)
      .filter(Boolean)
      .map((actor) => createSpawnEffect(actor as AnyActor));

    try {
      const [nextState, initialActions] = initialMicrostep(
        this.root,
        preInitialState,
        resolvedActorScope,
        initEvent,
        internalQueue
      );
      const { snapshot: macroState, microsteps } = macrostep(
        nextState,
        initEvent as AnyEventObject,
        resolvedActorScope,
        internalQueue,
        [[nextState, [...contextSpawnEffects, ...initialActions]]]
      );
      return finalizeInitial(macroState, microsteps);
    } catch (err) {
      if (err instanceof ContractViolationError || !this.root.config.onError) {
        throw err;
      }
      const { snapshot: errSnap, microsteps } = macrostep(
        preInitialState,
        createErrorPlatformEvent('execution', err),
        resolvedActorScope,
        [],
        [[preInitialState, contextSpawnEffects]]
      );
      return finalizeInitial(errSnap, microsteps);
    }
  }

  public start(
    snapshot?: MachineSnapshot<
      TContext,
      TEvent,
      TChildren,
      TStateValue,
      TTag,
      TOutput,
      TMeta,
      TConfig
    >,
    actorScope?: ActorScope<
      MachineSnapshot<
        TContext,
        TEvent,
        TChildren,
        TStateValue,
        TTag,
        TOutput,
        TMeta,
        TConfig
      >,
      TEvent,
      AnyActorSystem,
      TEmitted
    >
  ): void {
    // Start rehydrated children that were active when persisted. Freshly
    // invoked/spawned children are NOT started here — they start via deferred
    // `@xstate.start` actions so sync start errors route to `onError`.
    if (!snapshot?.children) {
      return;
    }
    const children = snapshot.children as unknown as Record<string, AnyActor>;
    for (const childId in children) {
      if (!Object.hasOwn(children, childId)) {
        continue;
      }
      const child = children[childId];
      if (
        (child as any)._rehydrated &&
        (child as any).getSnapshot?.().status === 'active'
      ) {
        if (actorScope) {
          actorScope.actionExecutor(createStartEffect(child));
        } else {
          void child.system.startActor(child);
        }
      }
    }
  }

  public getStateNodeById(
    stateId: string
  ): StateNode<TContext, TEvent, TMeta, TTransitionMeta> {
    // `#id` is an exact id lookup: the text after `#` is never split into a
    // path. It names a state's explicit `id` or its implicit id.
    const hasPrefix = isStateId(stateId);
    const id = hasPrefix ? stateId.slice(STATE_IDENTIFIER.length) : stateId;

    if (id === '' && hasPrefix) {
      fail(
        !isDevelopment
          ? xstateError(19, this.id)
          : this.id
            ? `State id '#' is empty. Target the root of ${describeMachine(this.id)} with '#${this.id}'.`
            : "State id '#' is empty: the root of a machine without an `id` cannot be referenced by id. Give the machine an `id` to reference its root as '#<id>'."
      );
    }
    const stateNode = this.idMap.get(id);
    if (stateNode) {
      return stateNode as StateNode<TContext, TEvent, TMeta, TTransitionMeta>;
    }
    fail(
      isDevelopment
        ? describeUnknownStateId(this.idMap, id)
        : xstateError(20, id)
    );
  }

  public getPersistedSnapshot(
    snapshot: MachineSnapshot<
      TContext,
      TEvent,
      TChildren,
      TStateValue,
      TTag,
      TOutput,
      TMeta,
      TConfig
    >,
    options?: unknown
  ) {
    return getPersistedSnapshot(snapshot, options);
  }

  /**
   * The original JSON definition this machine was created from (set by
   * `machineFromJSON`), if any. Used by `machineToJSON` for lossless
   * round-trips.
   *
   * @internal
   */
  public _json?: Record<string, unknown>;
}
