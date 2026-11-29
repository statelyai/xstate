import type {
  EventObject,
  InferEvents,
  MachineContext,
  SetupSchemas,
  SetupStateSchema
} from './base.types.ts';
import type { StandardSchemaV1 } from './schema.types.ts';

type FSMInitEvent = { type: 'xstate.init' };

/** @public */
export type FSMArgs<
  TContext extends MachineContext,
  TEvent extends EventObject
> = {
  context: TContext;
  event: TEvent;
};

/** @public */
export type FSMContextPatch<TContext extends MachineContext> =
  Partial<TContext>;

/** @public */
export type FSMTransitionConfig<
  TContext extends MachineContext,
  TState extends string
> = {
  target?: TState;
  context?: FSMContextPatch<TContext>;
};

/** @public */
export type FSMTransitionFunction<
  TContext extends MachineContext,
  TEvent extends EventObject,
  TState extends string,
  TTransitionContext extends MachineContext = TContext
> = (
  args: FSMArgs<TContext, TEvent>
) => FSMTransitionConfig<TTransitionContext, TState> | undefined;

type EventForType<TEvent extends EventObject, TType extends string> = [
  Extract<TEvent, { type: TType }>
] extends [never]
  ? TEvent
  : Extract<TEvent, { type: TType }>;

/** @public */
export type FSMTransition<
  TContext extends MachineContext,
  TEvent extends EventObject,
  TState extends string,
  TTransitionContext extends MachineContext = TContext
> =
  | FSMTransitionConfig<TTransitionContext, TState>
  | FSMTransitionFunction<TContext, TEvent, TState, TTransitionContext>;

type FSMOn<
  TContext extends MachineContext,
  TEvent extends EventObject,
  TState extends string,
  TTransitionContext extends MachineContext = TContext
> = {
  [TType in TEvent['type'] & string]?: FSMTransition<
    TContext,
    EventForType<TEvent, TType>,
    TState,
    TTransitionContext
  >;
};

/** @public */
export type FSMStateConfig<
  TContext extends MachineContext,
  TEvent extends EventObject,
  TState extends string,
  TTransitionContext extends MachineContext = TContext
> = {
  on?: FSMOn<TContext, TEvent, TState, TTransitionContext>;
  always?: FSMTransition<
    TContext,
    TEvent | FSMInitEvent,
    TState,
    TTransitionContext
  >;
};

type FSMContextConfig<TContext extends MachineContext> =
  string extends keyof TContext
    ? { context?: TContext }
    : keyof TContext extends never
      ? { context?: TContext }
      : { context: TContext };

/** @public */
export type FSMConfig<
  TContext extends MachineContext = {},
  TEvent extends EventObject = EventObject,
  TState extends string = string
> = {
  id?: string;
  initial: TState;
  states: { [K in TState]: FSMStateConfig<TContext, TEvent, TState> };
} & FSMContextConfig<TContext>;

type FSMConfigForStates<
  TContext extends MachineContext,
  TEvent extends EventObject,
  TStates extends Record<string, unknown>
> = Omit<
  FSMConfig<TContext, TEvent, keyof TStates & string>,
  'initial' | 'states'
> & {
  initial: keyof TStates & string;
  states: {
    [K in keyof TStates]: FSMStateConfig<
      TContext,
      TEvent,
      keyof TStates & string
    >;
  };
};

/**
 * A snapshot of a compact FSM. `status`, `output`, and `error` match the
 * snapshot shape shared by all actor logic, so an FSM can run in
 * `createActor`. An FSM snapshot is always `'active'`.
 *
 * @public
 */
export type FSMSnapshot<
  TContext extends MachineContext,
  TState extends string
> = {
  status: 'active';
  value: TState;
  context: TContext;
  output: undefined;
  error: undefined;
};

/**
 * The result of an FSM transition: `[nextSnapshot, effects]`. FSMs have no
 * effects, so `effects` is always empty. The tuple matches the
 * `(snapshot, event) => [snapshot, effects]` protocol shared with full XState
 * actor logic.
 *
 * @public
 */
export type FSMTransitionResult<TSnapshot> = [
  nextSnapshot: TSnapshot,
  effects: never[]
];

/**
 * Pure logic returned by `createFSM`. It structurally satisfies `ActorLogic`,
 * so it works with `createActor`, `transition`, and `initialTransition` from
 * `xstate`.
 *
 * @public
 */
export type FSM<
  TContext extends MachineContext,
  TEvent extends EventObject,
  TState extends string,
  TSnapshot extends FSMSnapshot<MachineContext, TState> = FSMSnapshot<
    TContext,
    TState
  >,
  TConfig = FSMConfig<TContext, TEvent, TState>
> = {
  readonly id: string | undefined;
  readonly config: TConfig;
  readonly initialState: TSnapshot;
  transition(
    snapshot: TSnapshot,
    event: TEvent
  ): FSMTransitionResult<TSnapshot>;
  initialTransition(input?: unknown): FSMTransitionResult<TSnapshot>;
  getInitialSnapshot(actorScope?: unknown, input?: unknown): TSnapshot;
  getPersistedSnapshot(snapshot: TSnapshot): TSnapshot;
};

type FSMSetupSchemas = Pick<SetupSchemas, 'context' | 'events'>;
type FSMSetupStates = Record<string, SetupStateSchema>;

type FSMSchemaContext<TSchema extends StandardSchemaV1> =
  StandardSchemaV1.InferOutput<TSchema> extends MachineContext
    ? StandardSchemaV1.InferOutput<TSchema>
    : MachineContext;

type FSMSetupContext<TSchemas extends FSMSetupSchemas> = TSchemas extends {
  context: infer TSchema extends StandardSchemaV1;
}
  ? FSMSchemaContext<TSchema>
  : MachineContext;

type FSMSetupEvents<TSchemas extends FSMSetupSchemas> = TSchemas extends {
  events: infer TEventSchemas extends Record<string, StandardSchemaV1>;
}
  ? InferEvents<TEventSchemas>
  : EventObject;

type FSMStateContext<
  TStateSchema,
  TGlobalContext extends MachineContext
> = TStateSchema extends { schemas?: infer TSchemas }
  ? TSchemas extends {
      context?: infer TSchema extends StandardSchemaV1;
    }
    ? FSMSchemaContext<TSchema> &
        ([MachineContext] extends [TGlobalContext] ? unknown : TGlobalContext)
    : TGlobalContext
  : TGlobalContext;

type FSMContextFromDeclaredStates<
  TStates extends FSMSetupStates,
  TGlobalContext extends MachineContext
> = {
  [K in keyof TStates & string]: FSMStateContext<TStates[K], TGlobalContext>;
}[keyof TStates & string];

type FSMContextFromStates<
  TStates extends FSMSetupStates,
  TGlobalContext extends MachineContext
> = [keyof TStates] extends [never]
  ? TGlobalContext
  : [MachineContext] extends [TGlobalContext]
    ? FSMContextFromDeclaredStates<TStates, TGlobalContext>
    : TGlobalContext | FSMContextFromDeclaredStates<TStates, TGlobalContext>;

type FSMSetupStateContext<
  TState extends string,
  TStates extends FSMSetupStates,
  TGlobalContext extends MachineContext
> = TState extends keyof TStates
  ? FSMStateContext<TStates[TState], TGlobalContext>
  : TGlobalContext;

type FSMSetupSnapshot<
  TStates extends FSMSetupStates,
  TGlobalContext extends MachineContext,
  TMachineStates extends Record<string, unknown>
> = [keyof TStates] extends [never]
  ? FSMSnapshot<TGlobalContext, keyof TMachineStates & string>
  : {
      [K in keyof TMachineStates & string]: FSMSnapshot<
        FSMSetupStateContext<K, TStates, TGlobalContext>,
        K
      >;
    }[keyof TMachineStates & string];

type FSMSetupTargetTransitionConfig<
  TSourceContext extends MachineContext,
  TTarget extends string,
  TTargetContext extends MachineContext
> = [FSMRequiredTargetContextKeys<TSourceContext, TTargetContext>] extends [
  never
]
  ? {
      target: TTarget;
      context?: FSMTargetContextPatch<TSourceContext, TTargetContext>;
    }
  : {
      target: TTarget;
      context: FSMTargetContextPatch<TSourceContext, TTargetContext>;
    };

type FSMRequiredTargetContextKeys<TSourceContext, TTargetContext> = {
  [K in keyof TTargetContext]-?: K extends keyof TSourceContext
    ? [TSourceContext[K]] extends [TTargetContext[K]]
      ? never
      : K
    : K;
}[keyof TTargetContext];

type FSMTargetContextPatch<TSourceContext, TTargetContext> =
  Partial<TTargetContext> &
    Pick<
      TTargetContext,
      Extract<
        FSMRequiredTargetContextKeys<TSourceContext, TTargetContext>,
        string
      >
    >;

type FSMSetupTransitionConfig<
  TSourceContext extends MachineContext,
  TStates extends FSMSetupStates,
  TGlobalContext extends MachineContext
> =
  | { target?: undefined; context?: FSMContextPatch<TSourceContext> }
  | {
      [TTarget in keyof TStates & string]: FSMSetupTargetTransitionConfig<
        TSourceContext,
        TTarget,
        FSMSetupStateContext<TTarget, TStates, TGlobalContext>
      >;
    }[keyof TStates & string];

type FSMSetupTransitionFunction<
  TSourceContext extends MachineContext,
  TEvent extends EventObject,
  TStates extends FSMSetupStates,
  TGlobalContext extends MachineContext
> = (
  args: FSMArgs<TSourceContext, TEvent>
) =>
  | FSMSetupTransitionConfig<TSourceContext, TStates, TGlobalContext>
  | undefined;

type FSMSetupTransition<
  TSourceContext extends MachineContext,
  TEvent extends EventObject,
  TStates extends FSMSetupStates,
  TGlobalContext extends MachineContext,
  TMachineStates extends Record<string, unknown>
> = [keyof TStates] extends [never]
  ? FSMTransition<TSourceContext, TEvent, keyof TMachineStates & string>
  :
      | FSMSetupTransitionConfig<TSourceContext, TStates, TGlobalContext>
      | FSMSetupTransitionFunction<
          TSourceContext,
          TEvent,
          TStates,
          TGlobalContext
        >;

type FSMSetupStateConfig<
  TSourceContext extends MachineContext,
  TEvent extends EventObject,
  TStates extends FSMSetupStates,
  TGlobalContext extends MachineContext,
  TMachineStates extends Record<string, unknown>
> = {
  always?: FSMSetupTransition<
    TSourceContext,
    TEvent | FSMInitEvent,
    TStates,
    TGlobalContext,
    TMachineStates
  >;
  on?: {
    [TType in TEvent['type'] & string]?: FSMSetupTransition<
      TSourceContext,
      EventForType<TEvent, TType>,
      TStates,
      TGlobalContext,
      TMachineStates
    >;
  };
};

type FSMSetupMachineConfig<
  TSchemas extends FSMSetupSchemas,
  TStates extends FSMSetupStates,
  TMachineStates extends Record<string, unknown>
> = {
  id?: string;
  initial: keyof TMachineStates & string;
  states: {
    [K in keyof TMachineStates]: FSMSetupStateConfig<
      FSMStateContext<
        K extends keyof TStates ? TStates[K] : {},
        FSMSetupContext<TSchemas>
      >,
      FSMSetupEvents<TSchemas>,
      TStates,
      FSMSetupContext<TSchemas>,
      TMachineStates
    >;
  };
} & FSMContextConfig<FSMContextFromStates<TStates, FSMSetupContext<TSchemas>>>;

/** @public */
export type FSMSetupConfig<
  TSchemas extends FSMSetupSchemas = {},
  TStates extends FSMSetupStates = {}
> = {
  schemas?: TSchemas;
  states?: TStates;
};

/** @public */
export type FSMSetupReturn<
  TSchemas extends FSMSetupSchemas,
  TStates extends FSMSetupStates
> = {
  createFSM<const TMachineStates extends Record<string, unknown>>(
    config: FSMSetupMachineConfig<TSchemas, TStates, TMachineStates>
  ): FSM<
    FSMContextFromStates<TStates, FSMSetupContext<TSchemas>>,
    FSMSetupEvents<TSchemas>,
    keyof TMachineStates & string,
    FSMSetupSnapshot<TStates, FSMSetupContext<TSchemas>, TMachineStates>,
    FSMSetupMachineConfig<TSchemas, TStates, TMachineStates>
  >;
};

/** @public */
export function setup<
  const TSchemas extends FSMSetupSchemas = {},
  const TStates extends FSMSetupStates = {}
>(
  _config: FSMSetupConfig<TSchemas, TStates> = {}
): FSMSetupReturn<TSchemas, TStates> {
  return {
    createFSM: (config: FSMConfig) => createFSM(config)
  } as unknown as FSMSetupReturn<TSchemas, TStates>;
}

/** @public */
export function createFSM<
  TContext extends MachineContext = {},
  TEvent extends EventObject = EventObject,
  const TStates extends Record<string, unknown> = Record<string, unknown>
>(
  config: FSMConfigForStates<TContext, TEvent, TStates>
): FSM<
  TContext,
  TEvent,
  keyof TStates & string,
  FSMSnapshot<TContext, keyof TStates & string>,
  FSMConfigForStates<TContext, TEvent, TStates>
> {
  type TState = keyof TStates & string;
  type TSnapshot = FSMSnapshot<TContext, TState>;
  const createSnapshot = (value: TState, context: TContext) =>
    ({
      status: 'active',
      value,
      context,
      output: undefined,
      error: undefined
    }) as TSnapshot;
  const checkTransition = (transition: unknown) => {
    if (typeof transition === 'string') {
      throw new TypeError(
        `Use { target: ${JSON.stringify(transition)} } instead of a string transition. Run the @xstate/codemod string-targets transform.`
      );
    }
  };
  let hasAlways = false;
  for (const value of Object.getOwnPropertyNames(config.states)) {
    const state = config.states[value as TState];
    const always = state?.always;
    checkTransition(always);
    hasAlways ||= always !== undefined;
    if (
      always &&
      typeof always === 'object' &&
      Object.getOwnPropertyDescriptor(state, 'always')?.value === always
    ) {
      const target = Object.getOwnPropertyDescriptor(always, 'target');
      const selfLoop = target
        ? 'value' in target &&
          (target.value === undefined || target.value === value)
        : !('target' in always);
      if (selfLoop) {
        throw new TypeError(
          `State ${JSON.stringify(value)} has an unconditional eventless self-loop. Remove its "always" transition or use a function that returns undefined when the transition should stop.`
        );
      }
    }
    for (const type of Object.getOwnPropertyNames(state?.on ?? {})) {
      checkTransition((state!.on as Record<string, unknown>)[type]);
    }
  }
  const getState = (value: TState) =>
    Object.hasOwn(config.states, value) ? config.states[value] : undefined;
  const step = <TStepEvent extends EventObject>(
    snapshot: TSnapshot,
    selected: FSMTransition<TContext, TStepEvent, TState> | undefined,
    event: TStepEvent
  ): TSnapshot | undefined => {
    const result =
      typeof selected === 'function'
        ? selected({ context: snapshot.context, event })
        : selected;
    checkTransition(result);
    if (!result) {
      return undefined;
    }
    let { value, context } = snapshot;
    const { target = value, context: patch } = result;
    for (const key of Reflect.ownKeys({ ...patch }) as (keyof TContext)[]) {
      if (
        !Object.hasOwn(context, key) ||
        !Object.is(patch![key], context[key])
      ) {
        context = { ...context, ...patch };
      }
    }
    return target === value && context === snapshot.context
      ? snapshot
      : createSnapshot(target, context);
  };
  const settle = (
    snapshot: TSnapshot,
    event: TEvent | FSMInitEvent
  ): TSnapshot => {
    for (;;) {
      const next = step(snapshot, getState(snapshot.value)?.always, event);
      if (!next) {
        return snapshot;
      }
      snapshot = next;
    }
  };
  const initialSnapshot = createSnapshot(
    config.initial,
    config.context ?? ({} as TContext)
  );
  const initialState = hasAlways
    ? settle(initialSnapshot, { type: 'xstate.init' })
    : initialSnapshot;

  return {
    id: config.id,
    config,
    initialState,
    initialTransition: () => [initialState, []],
    getInitialSnapshot: () => initialState,
    getPersistedSnapshot: (snapshot) => snapshot,
    transition(snapshot, event) {
      const transitions = (
        Object.hasOwn(config.states, snapshot.value)
          ? config.states[snapshot.value]
          : undefined
      )?.on as
        | Record<string, FSMTransition<TContext, TEvent, TState> | undefined>
        | undefined;
      const selected = Object.hasOwn(transitions || {}, event.type)
        ? transitions![event.type]
        : undefined;
      const next = step(snapshot, selected, event);
      return [next ? (hasAlways ? settle(next, event) : next) : snapshot, []];
    }
  };
}
