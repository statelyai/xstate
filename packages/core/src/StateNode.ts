import isDevelopment from '#is-development';
import { diagnoseRemovedSystemId } from './devDiagnostics.ts';
import { xstateError } from './xstateError.ts';
import { NULL_EVENT, STATE_DELIMITER } from './constants.ts';
import type { SetupStateSchemas } from './schema.types.ts';
import { memo } from './memo.ts';
import {
  evaluateCandidate,
  formatTransition,
  formatRouteTransitions,
  getCandidates,
  getDelayedTransitions,
  matchesActorSession,
  type TransitionSelectionResults
} from './stateUtils.ts';
import type {
  DelayedTransitionDefinition,
  EventObject,
  TimerKey,
  InitialTransitionDefinition,
  MachineContext,
  Mapper,
  TransitionDefinition,
  TransitionDefinitionMap,
  AnyStateMachine,
  AnyStateNodeConfig,
  EventDescriptor,
  AnyActorScope,
  AnyStateNode,
  AnyEventObject,
  AnyAction,
  AnyTransitionConfig,
  AnyTransitionDefinition,
  AnyMachineSnapshot,
  AnyInvokeDefinition,
  InvokeDefinition,
  MetaObject
} from './types.ts';
import type { NonReducibleUnknown } from './typeUtils.ts';
import {
  createInvokeId,
  fail,
  hasUnescapedDot,
  isFn,
  isObj,
  isStr,
  mapValues,
  toArray,
  toTransitionConfigArray
} from './utils.ts';

const EMPTY_OBJECT = {};
const CHOICE_CONFIG_KEYS =
  'invoke after on entry exit always states initial onDone timeout onTimeout history target output'.split(
    ' '
  );

const FORK_JOIN_CONFIG_KEYS =
  'invoke after on entry exit always states initial onDone onError timeout onTimeout history output choice route tags'.split(
    ' '
  );

interface StateNodeOptions<
  TStateMeta extends MetaObject,
  TTransitionMeta extends MetaObject
> {
  _key: string;
  _parent?: StateNode<any, any, TStateMeta, TTransitionMeta>;
  _machine: AnyStateMachine;
}

/** @public */
export class StateNode<
  TContext extends MachineContext = MachineContext,
  TEvent extends EventObject = EventObject,
  TStateMeta extends MetaObject = any,
  TTransitionMeta extends MetaObject = TStateMeta
> {
  /**
   * The relative key of the state node, which represents its location in the
   * overall state value.
   */
  public key: string;
  /** The unique ID of the state node. */
  public id: string;
  /**
   * The type of this state node:
   *
   * - `'atomic'` - no child state nodes
   * - `'compound'` - nested child state nodes (XOR)
   * - `'parallel'` - orthogonal nested child state nodes (AND)
   * - `'history'` - history state node
   * - `'choice'` - pure routing decision state node
   * - `'fork'` - pass-through state that enters several parallel regions
   * - `'join'` - pass-through state that waits for several parallel regions
   * - `'final'` - final state node
   */
  public type:
    | 'atomic'
    | 'compound'
    | 'parallel'
    | 'final'
    | 'history'
    | 'choice'
    | 'fork'
    | 'join';
  /** The string path from the root machine node to this node. */
  public path: string[];
  /** The child state nodes. */
  public states: Record<
    string,
    StateNode<TContext, TEvent, TStateMeta, TTransitionMeta>
  >;
  /**
   * The type of history on this state node. Can be:
   *
   * - `'shallow'` - recalls only top-level historical state value
   * - `'deep'` - recalls historical state value at all levels
   */
  public history: false | 'shallow' | 'deep';
  /** The action(s) to be executed upon entering the state node. */
  public entry: AnyAction | undefined;
  /** The action(s) to be executed upon exiting the state node. */
  public exit: AnyAction | undefined;
  /** The parent state node. */
  public parent?: StateNode<TContext, TEvent, TStateMeta, TTransitionMeta>;
  /** The root machine node. */
  public machine: AnyStateMachine;
  /**
   * The meta data associated with this state node, which will be returned in
   * State instances.
   */
  public meta?: TStateMeta;
  /**
   * The output data sent with the `xstate.done.state` event if this is a final
   * state node.
   */
  public output?:
    | Mapper<MachineContext, EventObject, unknown, EventObject>
    | NonReducibleUnknown;

  /**
   * The order this state node appears. Corresponds to the implicit document
   * order.
   */
  public order: number = -1;

  /**
   * The `order` of the last state node in this node's subtree. Because `order`
   * is assigned depth-first, the descendants of a node are exactly the nodes
   * with an `order` in `(order, _lastOrder]`.
   *
   * @internal
   */
  public _lastOrder: number = -1;

  public description?: string;

  public schemas: SetupStateSchemas | undefined;

  public tags: string[] = [];
  public transitions!: Map<
    string,
    TransitionDefinition<any, any, TTransitionMeta>[]
  >;
  public always?: Array<TransitionDefinition<any, any, TTransitionMeta>>;
  public invoke: Array<
    InvokeDefinition<any, any, any, TTransitionMeta, any, any, any, any>
  >;
  public on!: TransitionDefinitionMap<any, any, TTransitionMeta>;
  public after!: Array<DelayedTransitionDefinition<any, any, TTransitionMeta>>;
  public events!: Array<EventDescriptor<any>>;
  public ownEvents!: Array<EventDescriptor<any>>;
  /**
   * On a join: the waiting state of each participating region.
   *
   * @internal
   */
  public _joinRegions?: Map<AnyStateNode, AnyStateNode>;
  /**
   * On a waiting state: the join that its region waits at.
   *
   * @internal
   */
  public _waitingFor?: AnyStateNode;
  private _candidateCache?: Map<string, AnyTransitionDefinition[]>;

  constructor(
    /** The raw config used to create the machine. */
    public config: AnyStateNodeConfig,
    options: StateNodeOptions<TStateMeta, TTransitionMeta>
  ) {
    this.parent = options._parent;
    this.key = options._key;
    this.machine = options._machine;
    if (this.parent && hasUnescapedDot(this.key)) {
      fail(
        isDevelopment
          ? `State key "${this.key}" contains ".". Nest the states or escape it as "${this.key.replaceAll(/(?<!\\)\./g, '\\\\.')}".`
          : xstateError(57, this.key)
      );
    }
    this.path = this.parent ? this.parent.path.concat(this.key) : [];
    const firstStateKey = this.config.states
      ? Object.keys(this.config.states)[0]
      : undefined;
    // The implicit id is the path from the root, prefixed by the machine id
    // when it has one: `shop.checkout`, or `checkout` without a machine id.
    this.id =
      this.config.id ||
      (this.machine.id ? [this.machine.id, ...this.path] : this.path).join(
        STATE_DELIMITER
      );
    this.type =
      this.config.type ||
      (firstStateKey !== undefined
        ? 'compound'
        : this.config.history
          ? 'history'
          : 'atomic');
    this.description = this.config.description;
    this.schemas = this.config.schemas;

    validateStateNodeConfig(this);
    if (isDevelopment) {
      warnOnFinalStateBehavior(this);
    }

    const existing = this.machine.idMap.get(this.id);
    // Valid keys escape their dots, so two implicit ids cannot coincide; an
    // explicit id that equals another id would make `#id` ambiguous.
    if (existing) {
      fail(
        isDevelopment
          ? `Duplicate state id '${this.id}': the states at '${existing.path.join(STATE_DELIMITER)}' and '${this.path.join(STATE_DELIMITER)}' both have it. State ids must be unique; rename the explicit \`id\`.`
          : xstateError(58, this.id)
      );
    }
    this.order = this.machine.idMap.size;
    this.machine.idMap.set(this.id, this);

    this.states = (
      this.config.states
        ? mapValues(
            this.config.states,
            (stateConfig: AnyStateNodeConfig, key) =>
              new StateNode<any, any, TStateMeta, TTransitionMeta>(
                stateConfig,
                { _parent: this, _key: key, _machine: this.machine }
              )
          )
        : EMPTY_OBJECT
    ) as typeof this.states;
    this._lastOrder = this.machine.idMap.size - 1;

    if (this.type === 'compound' && !this.config.initial) {
      fail(
        isDevelopment
          ? `No initial state specified for compound state node "#${this.id}". Try adding { initial: "${firstStateKey}" } to the state config.`
          : xstateError(59, this.id)
      );
    }

    // History config
    this.history =
      this.config.history === true ? 'shallow' : this.config.history || false;

    this.entry = this.config.entry as AnyAction | undefined;
    this.exit = this.config.exit as AnyAction | undefined;

    this.meta = this.config.meta;
    this.output =
      this.type === 'final' || !this.parent ? this.config.output : undefined;
    this.tags = toArray(config.tags).slice();
    this.invoke = toArray(this.config.invoke).map((invokeConfig, i) => {
      diagnoseRemovedSystemId(invokeConfig);
      const { src, registryKey } = invokeConfig;
      const invokeId = createInvokeId(this.id, i);
      const resolvedId = invokeConfig.id ?? invokeId;

      return {
        ...invokeConfig,
        // Registered (string) sources persist by key; inline logic has no
        // source key and restores through this invoke definition's id.
        src: typeof src === 'string' ? src : undefined,
        logic: src,
        id: resolvedId,
        registryKey
      } as AnyInvokeDefinition;
    }) as typeof this.invoke;
  }

  /** @internal */
  public _initialize() {
    this.after = getDelayedTransitions(this) as any;
    this.transitions = formatTransitions(this) as typeof this.transitions;
    if (this.type === 'choice') {
      this.always = formatChoiceTransitions(this) as typeof this.always;
    } else if (this.type === 'fork') {
      this.always = [
        formatTransition(this, NULL_EVENT, {
          target: this.config.target,
          description: this.config.description
        } as AnyTransitionConfig)
      ] as typeof this.always;
    } else if (this.type !== 'final' && this.config.always) {
      this.always = mapTransitionConfigs(
        this,
        'always',
        this.config.always,
        (transition) => formatTransition(this, NULL_EVENT, transition)
      ) as typeof this.always;
    }

    for (const key of Object.keys(this.states)) {
      this.states[key]._initialize();
    }

    if (!this.parent) formatRouteTransitions(this);
    this._refreshEventMetadata();
  }

  /** @internal */
  public _refreshEventMetadata() {
    const on = {} as TransitionDefinitionMap<any, any, TTransitionMeta>;
    const ownEvents: EventDescriptor<any>[] = [];
    for (const [descriptor, transitions] of this.transitions) {
      (on as any)[descriptor] = transitions.slice();
      if (
        transitions.some(
          (transition) =>
            transition.target || transition.reenter || transition.to
        )
      ) {
        ownEvents.push(descriptor);
      }
    }
    this.on = on;
    this.ownEvents = ownEvents;

    const events = new Set<EventDescriptor<any>>(ownEvents);
    for (const state of Object.values(this.states)) {
      for (const event of state.events) {
        events.add(event);
      }
    }
    this.events = Array.from(events);
  }

  public get initial(): InitialTransitionDefinition<TTransitionMeta> {
    return memo(this, 'initial', () =>
      formatInitialTransition(this, this.config.initial)
    ) as InitialTransitionDefinition<TTransitionMeta>;
  }

  /** @internal */
  public next(
    snapshot: AnyMachineSnapshot,
    event: AnyEventObject,
    actorScope: AnyActorScope,
    selectionResults?: TransitionSelectionResults
  ): Array<AnyTransitionDefinition> | undefined {
    // Final states are inert: as in SCXML, they take no transitions.
    if (this.type === 'final') {
      return undefined;
    }
    let candidates = this._candidateCache?.get(event.type);
    if (!candidates) {
      candidates = getCandidates(this, event);
      (this._candidateCache ??= new Map()).set(event.type, candidates);
    }

    for (const candidate of candidates) {
      const guardPassed = evaluateCandidate(
        candidate,
        event,
        snapshot,
        this,
        actorScope,
        selectionResults
      );

      if (guardPassed) {
        return [candidate];
      }
    }

    return undefined;
  }
}

function validateStateNodeConfig(stateNode: AnyStateNode) {
  const config = stateNode.config as any;

  if (stateNode.type === 'history') {
    const targets = toArray(config.target);
    if (!targets.length || !targets.every((t) => isStr(t) && t.trim())) {
      fail(
        isDevelopment
          ? `History state "${stateNode.id}" must declare a non-empty \`target\`.`
          : xstateError(60, stateNode.id)
      );
    }
  }

  if (stateNode.type === 'fork' || stateNode.type === 'join') {
    validateForkOrJoinConfig(stateNode);
    return;
  }

  if (stateNode.type !== 'choice') {
    if (isDevelopment && config.choice !== undefined) {
      fail(
        `State "${stateNode.id}" has \`choice\`, but \`choice\` can only be used with \`type: 'choice'\`.`
      );
    }
    return;
  }

  if (!isFn(config.choice)) {
    fail(
      isDevelopment
        ? `Choice state "${stateNode.id}" must declare a \`choice\` function.`
        : xstateError(61, stateNode.id)
    );
  }

  if (isDevelopment) {
    for (const key of CHOICE_CONFIG_KEYS) {
      if (config[key] !== undefined) {
        fail(`Choice state "${stateNode.id}" cannot declare \`${key}\`.`);
      }
    }
  }
}

function validateForkOrJoinConfig(stateNode: AnyStateNode) {
  const config = stateNode.config as any;
  const isFork = stateNode.type === 'fork';
  if (!stateNode.parent) {
    fail(
      isDevelopment
        ? `A machine cannot have \`type: '${stateNode.type}'\`.`
        : xstateError(81, stateNode.id)
    );
  }
  if (isFork && stateNode.parent.type === 'parallel') {
    fail(
      isDevelopment
        ? `Fork "${stateNode.id}" cannot be a region of a parallel state. Declare it beside the parallel state it enters.`
        : xstateError(81, stateNode.id)
    );
  }
  const valid = isFork
    ? Array.isArray(config.target) &&
      config.target.length > 1 &&
      config.target.every((t: unknown) => isStr(t) && t.trim())
    : isStr(config.target) && config.target.trim();
  if (!valid) {
    fail(
      isDevelopment
        ? isFork
          ? `Fork "${stateNode.id}" must declare a \`target\` array with at least two targets, one for each parallel region it enters.`
          : `Join "${stateNode.id}" must declare one \`target\` string. To enter several regions, target a fork.`
        : xstateError(81, stateNode.id)
    );
  }
  if (isDevelopment) {
    for (const key of FORK_JOIN_CONFIG_KEYS) {
      if (config[key] !== undefined) {
        fail(
          `${isFork ? 'Fork' : 'Join'} "${stateNode.id}" cannot declare \`${key}\`.`
        );
      }
    }
  }
}

const FINAL_STATE_IGNORED_KEYS = ['invoke', 'on', 'after', 'always'] as const;

function warnOnFinalStateBehavior(stateNode: AnyStateNode): void {
  if (stateNode.type !== 'final') {
    return;
  }
  const config = stateNode.config as Record<string, unknown>;
  const declared = FINAL_STATE_IGNORED_KEYS.filter(
    (key) => config[key] !== undefined
  );
  if (declared.length) {
    console.warn(
      `State "${stateNode.id}" is final and declares ${declared
        .map((key) => `"${key}"`)
        .join(', ')}; final states cannot run actors or take transitions.`
    );
  }
}

function formatChoiceTransitions(
  stateNode: AnyStateNode
): AnyTransitionDefinition[] {
  const choice = (stateNode.config as any).choice;
  return [
    formatTransition(stateNode, NULL_EVENT, {
      to: (args: any) => {
        const result = choice(args);
        if (!result || result.target === undefined) {
          fail(
            isDevelopment
              ? `Choice state "${stateNode.id}" must resolve to a target.`
              : xstateError(62, stateNode.id)
          );
        }
        if (isDevelopment) {
          for (const key of ['actions', 'to'] as const) {
            if (result[key] !== undefined) {
              fail(
                `Choice state "${stateNode.id}" cannot declare \`${key}\` on a choice.`
              );
            }
          }
        }
        return result;
      }
    } as AnyTransitionConfig)
  ];
}

function mapTransitionConfigs<T>(
  stateNode: AnyStateNode,
  name: string,
  transitionsConfig: unknown,
  mapper: (transition: AnyTransitionConfig) => T
): T[] {
  return toTransitionConfigArray(
    transitionsConfig as any,
    name,
    stateNode.id
  ).map(mapper);
}

function formatTransitions<
  TContext extends MachineContext,
  TEvent extends EventObject
>(
  stateNode: AnyStateNode
): Map<string, TransitionDefinition<TContext, TEvent>[]> {
  const transitions = new Map<
    string,
    TransitionDefinition<TContext, AnyEventObject>[]
  >();
  const addTransitions = (
    descriptor: string,
    additions: AnyTransitionDefinition[]
  ) => {
    const existing = transitions.get(descriptor);
    if (existing) {
      existing.push(...additions);
    } else {
      transitions.set(descriptor, additions);
    }
  };
  if (stateNode.config.on) {
    for (const descriptor of Object.keys(stateNode.config.on)) {
      if (descriptor === NULL_EVENT) {
        fail(
          isDevelopment
            ? 'Null events ("") cannot be specified as a transition key. Use `always: { ... }` instead.'
            : xstateError(63, stateNode.id)
        );
      }
      transitions.set(
        descriptor,
        mapTransitionConfigs(
          stateNode,
          descriptor,
          stateNode.config.on[descriptor],
          (t) => formatTransition(stateNode, descriptor, t)
        )
      );
    }
  }
  if (stateNode.config.onDone) {
    addTransitions(
      'xstate.done.state',
      mapTransitionConfigs(stateNode, 'onDone', stateNode.config.onDone, (t) =>
        formatTransition(stateNode, 'xstate.done.state', {
          ...t,
          matches: { ...t.matches, stateId: stateNode.id }
        })
      )
    );
  }
  if (stateNode.config.onError) {
    transitions.set(
      'xstate.error.*',
      mapTransitionConfigs(
        stateNode,
        'onError',
        stateNode.config.onError,
        (t) => formatTransition(stateNode, 'xstate.error.*', t)
      )
    );
  }
  const cancelTimeoutTransition = (
    descriptor: string,
    timeoutKey: TimerKey,
    actorId: string
  ): AnyTransitionDefinition =>
    formatTransition(stateNode, descriptor, {
      matches: { actorId },
      _eventMatcher: (event: EventObject, snapshot: AnyMachineSnapshot) =>
        matchesActorSession(event, snapshot, actorId),
      to: (_args: any, enq: any) => {
        enq.cancel(timeoutKey);
        return {};
      }
    } as AnyTransitionConfig);

  const wrapInvokeCompletion = (
    descriptor: string,
    transitionConfig: AnyTransitionConfig,
    timeoutKey: TimerKey
  ): AnyTransitionDefinition => {
    const { target, to, reenter, ...rest } = transitionConfig;
    return formatTransition(stateNode, descriptor, {
      ...rest,
      _wrappedTarget: target,
      reenter,
      to: (args: any, enq: any) => {
        if (to) {
          let didEnqueue = false;
          const proxy = new Proxy(enq, {
            apply(t, thisArg, argArray) {
              didEnqueue = true;
              return Reflect.apply(t, thisArg, argArray);
            },
            get(t, prop, receiver) {
              const value = Reflect.get(t, prop, receiver);
              return isFn(value)
                ? (...argArray: any[]) => {
                    didEnqueue = true;
                    return value.apply(t, argArray);
                  }
                : value;
            }
          });
          const result = to(args, proxy);
          if (result !== undefined || didEnqueue) {
            enq.cancel(timeoutKey);
          }
          return result;
        }
        enq.cancel(timeoutKey);
        return { target, reenter };
      }
    } as AnyTransitionConfig);
  };

  for (const invokeDef of stateNode.invoke) {
    const actorId = invokeDef.id;
    const matchActor = (event: EventObject, snapshot: AnyMachineSnapshot) =>
      matchesActorSession(event, snapshot, actorId);
    const timeoutKey: TimerKey | undefined =
      invokeDef.timeout !== undefined
        ? { event: { type: 'xstate.timeout.actor', actorId } as EventObject }
        : undefined;
    const addInvoke = (
      configKey: 'onDone' | 'onError' | 'onSnapshot' | 'onRejection',
      descriptor: string,
      cancelTimeout: boolean
    ) => {
      const cfg = invokeDef[configKey];
      if (!cfg) {
        if (cancelTimeout && configKey === 'onDone' && timeoutKey) {
          addTransitions(descriptor, [
            cancelTimeoutTransition(descriptor, timeoutKey, actorId)
          ]);
        }
        return;
      }
      const list = mapTransitionConfigs(
        stateNode,
        `invoke.${configKey}`,
        cfg,
        (raw) => {
          const t = {
            ...raw,
            matches: { ...raw.matches, actorId },
            _eventMatcher: matchActor
          };
          return cancelTimeout && timeoutKey
            ? wrapInvokeCompletion(descriptor, t, timeoutKey)
            : formatTransition(stateNode, descriptor, t);
        }
      );
      if (cancelTimeout && configKey === 'onDone' && timeoutKey) {
        list.push(cancelTimeoutTransition(descriptor, timeoutKey, actorId));
      }
      addTransitions(descriptor, list);
    };
    addInvoke('onDone', 'xstate.done.actor', true);
    addInvoke('onError', 'xstate.error.actor', true);
    for (const [type, handler] of Object.entries(invokeDef.onEmit ?? {})) {
      if (!handler) continue;
      const descriptor = 'xstate.emit.actor';
      addTransitions(descriptor, [
        formatTransition(stateNode, descriptor, {
          matches: { actorId, stateId: stateNode.id },
          _eventMatcher: (event: any, snapshot: AnyMachineSnapshot) =>
            event.emitted?.type === type && matchActor(event, snapshot),
          to: (args, enq) => {
            const event = args.event.emitted;
            const result = handler({ ...args, event }, enq);
            if (!result || !('ensures' in result) || !result.ensures) {
              return result;
            }
            // Postconditions check the event that the handler received.
            return {
              ...result,
              ensures: Object.fromEntries(
                Object.entries(result.ensures).map(([name, assertion]) => [
                  name,
                  (contract) => assertion({ ...contract, event })
                ])
              )
            };
          }
        } as AnyTransitionConfig)
      ]);
    }
    addInvoke('onSnapshot', 'xstate.snapshot.actor', false);
    addInvoke('onRejection', 'xstate.rejection.actor', false);
  }

  for (const delayed of stateNode.after) {
    addTransitions(delayed.eventType, [
      delayed as TransitionDefinition<TContext, AnyEventObject>
    ]);
  }
  return transitions as Map<string, TransitionDefinition<TContext, any>[]>;
}

function formatInitialTransition(
  stateNode: AnyStateNode,
  _target:
    | string
    | {
        target: string | string[];
        input?: any;
        to?: (...args: any[]) => any;
        meta?: any;
        description?: string;
      }
    | undefined
): InitialTransitionDefinition {
  const cfg: any = isObj(_target) ? _target : { target: _target };
  const targetStrings = toArray(cfg.target).filter(Boolean) as string[];
  const resolved = targetStrings.map((t) =>
    t.startsWith('#')
      ? stateNode.machine.getStateNodeById(t.slice(1))
      : Object.hasOwn(stateNode.states, t)
        ? stateNode.states[t]
        : undefined
  );
  const missing = targetStrings.find((_, i) => !resolved[i]);
  if (missing !== undefined) {
    fail(
      isDevelopment
        ? `Initial state node "${missing}" not found on parent state node #${stateNode.id}`
        : xstateError(64, missing, stateNode.id)
    );
  }
  return {
    source: stateNode,
    target: resolved.length ? (resolved as AnyStateNode[]) : undefined,
    input: cfg.input,
    to: cfg.to,
    meta: cfg.meta,
    description: cfg.description
  };
}
