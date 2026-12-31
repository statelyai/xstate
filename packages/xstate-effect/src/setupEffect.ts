import * as Effect from 'effect/Effect';
import {
  setup,
  type ActorLogicValidator,
  type AnyStateMachine,
  type AnyActorRef,
  type AnySetupConfig,
  type EventObject,
  type MachineContext,
  type InferEvents,
  type StandardSchemaV1,
  type SetupConfig,
  type SetupReturn,
  type SetupSchemas,
  type SetupStateSchema,
  type Sources,
  type SystemRegistry,
  type SystemRuntime
} from 'xstate';
import { runHostedEffect } from './internal.ts';
import type { EffectRequirements } from './types.ts';
import {
  toStandardSetupSchemas,
  toStandardSetupStates,
  type EffectSetupSchemas,
  type EffectSetupStateSchema,
  type ToStandardSetupSchemas,
  type ToStandardSetupStates,
  type ValidateEffectSetupSchemas,
  type ValidateEffectSetupStates
} from './schema.ts';

/**
 * Argument an Effect action receives. It mirrors the v6 action argument
 * object: the machine's `context` and the `event` that caused the transition,
 * the actor itself and its family (`self`, `parent`, `children`), the
 * registered `actions`, `actors`, `guards` and `delays`, the actor `system`,
 * and the `params` and `output` the transition passed along.
 *
 * @experimental
 */
export type EffectActionArgs<
  TContext extends MachineContext = MachineContext,
  TEvent extends EventObject = EventObject
> = {
  readonly context: TContext;
  readonly event: TEvent;
  readonly self: AnyActorRef;
  readonly parent: AnyActorRef | undefined;
  readonly children: Record<string, AnyActorRef | undefined>;
  readonly actions: Record<string, unknown>;
  readonly actors: Record<string, unknown>;
  readonly guards: Record<string, unknown>;
  readonly delays: Record<string, unknown>;
  readonly system: SystemRuntime<SystemRegistry>;
  readonly params?: unknown;
  readonly output?: unknown;
};

/**
 * An action registered with `setupEffect({ actions })`. It is called
 * synchronously during the transition with the arguments the transition
 * enqueued, and returns an Effect that runs afterwards in the actor's Effect
 * context. The Effect is interrupted when the actor stops; its failures and
 * defects route to the state's `onError`.
 *
 * @experimental
 */
export type EffectAction<
  TContext extends MachineContext = MachineContext,
  TEvent extends EventObject = EventObject,
  TError = unknown,
  TRequirements = never
> = (
  args: EffectActionArgs<TContext, TEvent>
) => Effect.Effect<void, TError, TRequirements>;

type AnyEffectAction = EffectAction<any, any, any, any>;
type EffectActionSource = (...args: never[]) => Effect.Effect<void, any, any>;

type ActionContext<TSchemas> = TSchemas extends {
  context: infer TContext extends StandardSchemaV1;
}
  ? Extract<StandardSchemaV1.InferOutput<TContext>, MachineContext>
  : Record<string, unknown>;

type ActionEvents<TSchemas> =
  | (TSchemas extends {
      events: infer TEvents extends Record<string, StandardSchemaV1>;
    }
      ? InferEvents<TEvents>
      : EventObject)
  | (TSchemas extends {
      internalEvents: infer TEvents extends Record<string, StandardSchemaV1>;
    }
      ? string extends keyof TEvents
        ? never
        : InferEvents<TEvents>
      : never);

type ActionInput<TSchemas, TKey extends PropertyKey> = TSchemas extends {
  actions: {
    [K in TKey]: { params: infer TParams extends StandardSchemaV1 };
  };
}
  ? StandardSchemaV1.InferOutput<TParams> & Pick<EffectActionArgs, 'self'>
  : EffectActionArgs<ActionContext<TSchemas>, ActionEvents<TSchemas>>;

type ActionSources<TSchemas, TActionMap> = {
  [K in keyof TActionMap]: (
    args: ActionInput<TSchemas, K>
  ) => Effect.Effect<void, any, any>;
};

type AnnotatedActionSources<TSchemas, TActionMap> = TActionMap extends {
  [K in keyof TActionMap]: TSchemas extends {
    actions: { [P in K]: { params: StandardSchemaV1 } };
  }
    ? ActionSources<TSchemas, TActionMap>[K]
    : AnyEffectAction;
}
  ? unknown
  : never;

type EffectActionRequirements<TAction> = TAction extends (
  ...args: any[]
) => infer TResult
  ? EffectRequirements<TResult>
  : never;

type CoreEffectAction<TAction, TInput = never> = TAction extends (
  ...args: infer TArgs
) => any
  ? ((...args: [TInput] extends [never] ? TArgs : [args: TInput]) => void) & {
      // String key, not a `unique symbol`: inferred types in consumer
      // declarations must be able to name it.
      readonly '~effectRequirements'?: EffectActionRequirements<TAction>;
    }
  : never;

type CoreEffectActionMap<TActionMap, TSchemas> = {
  [K in keyof TActionMap]: CoreEffectAction<
    TActionMap[K],
    TSchemas extends { actions: { [P in K]: { params: StandardSchemaV1 } } }
      ? ActionInput<TSchemas, K>
      : never
  >;
};

type EffectSetupConfig<
  TSchemas extends EffectSetupSchemas,
  TStates extends Record<string, EffectSetupStateSchema>,
  TActionMap extends Record<string, EffectActionSource>,
  TActorMap extends Sources['actors'],
  TGuardMap extends Sources['guards'],
  TDelayMap extends Sources['delays'],
  TValidator extends ActorLogicValidator | undefined,
  TSourceSchemas extends SetupSchemas = ToStandardSetupSchemas<TSchemas>,
  TContextualActions extends boolean = true
> = {
  validator?: TValidator;
  actions?: TActionMap &
    (TContextualActions extends true
      ? ActionSources<NoInfer<TSourceSchemas>, TActionMap>
      : AnnotatedActionSources<NoInfer<TSourceSchemas>, TActionMap>);
  actors?: TActorMap;
  guards?: NonNullable<
    SetupConfig<
      NormalizeRepliesForSetupReturn<TSourceSchemas>,
      ToStandardSetupStates<TStates>,
      CoreEffectActionMap<TActionMap, TSourceSchemas>,
      TActorMap,
      TGuardMap,
      TDelayMap,
      TValidator
    >['guards']
  >;
  delays?: NonNullable<
    SetupConfig<
      NormalizeRepliesForSetupReturn<TSourceSchemas>,
      ToStandardSetupStates<TStates>,
      CoreEffectActionMap<TActionMap, TSourceSchemas>,
      TActorMap,
      TGuardMap,
      TDelayMap,
      TValidator
    >['delays']
  >;
  schemas?: TSchemas &
    ([TValidator] extends [ActorLogicValidator]
      ? ValidateEffectSetupSchemas<TSchemas>
      : unknown);
  states?: TStates &
    ([TValidator] extends [ActorLogicValidator]
      ? ValidateEffectSetupStates<TStates>
      : unknown);
};

type MergeRecord<TBase, TExtension> = TBase extends unknown
  ? TExtension extends unknown
    ? Omit<TBase, keyof TExtension> &
        Omit<TExtension, keyof TBase> & {
          [K in keyof TBase as K extends keyof TExtension
            ? {} extends Pick<TExtension, K>
              ? K
              : never
            : never]:
            | TBase[K]
            | Exclude<TExtension[K & keyof TExtension], undefined>;
        } & {
          [K in keyof TExtension as K extends keyof TBase
            ? {} extends Pick<TExtension, K>
              ? never
              : K
            : never]: TExtension[K];
        }
    : never
  : never;

type IsOptionalSchemaMap<
  TSchemas,
  TKey extends keyof TSchemas
> = undefined extends TSchemas[TKey]
  ? true
  : {} extends Pick<TSchemas, TKey>
    ? true
    : false;

type MergeOptionalSchemaMap<
  TBaseSchemas extends SetupSchemas,
  TExtensionSchemas extends SetupSchemas,
  TKey extends 'rejections' | 'replies'
> = TKey extends keyof TExtensionSchemas
  ? IsOptionalSchemaMap<TExtensionSchemas, TKey> extends true
    ? TKey extends keyof TBaseSchemas
      ? IsOptionalSchemaMap<TBaseSchemas, TKey> extends true
        ? {
            [P in TKey]?:
              | NonNullable<TBaseSchemas[TKey]>
              | NonNullable<TExtensionSchemas[TKey]>
              | MergeRecord<
                  NonNullable<TBaseSchemas[TKey]>,
                  NonNullable<TExtensionSchemas[TKey]>
                >;
          }
        : {
            [P in TKey]:
              | NonNullable<TBaseSchemas[TKey]>
              | MergeRecord<
                  NonNullable<TBaseSchemas[TKey]>,
                  NonNullable<TExtensionSchemas[TKey]>
                >;
          }
      : { [P in TKey]?: NonNullable<TExtensionSchemas[TKey]> }
    : TKey extends keyof TBaseSchemas
      ? IsOptionalSchemaMap<TBaseSchemas, TKey> extends true
        ? {
            [P in TKey]:
              | NonNullable<TExtensionSchemas[TKey]>
              | MergeRecord<
                  NonNullable<TBaseSchemas[TKey]>,
                  NonNullable<TExtensionSchemas[TKey]>
                >;
          }
        : {
            [P in TKey]: MergeRecord<
              NonNullable<TBaseSchemas[TKey]>,
              NonNullable<TExtensionSchemas[TKey]>
            >;
          }
      : { [P in TKey]: NonNullable<TExtensionSchemas[TKey]> }
  : TKey extends keyof TBaseSchemas
    ? IsOptionalSchemaMap<TBaseSchemas, TKey> extends true
      ? { [P in TKey]?: NonNullable<TBaseSchemas[TKey]> }
      : { [P in TKey]: NonNullable<TBaseSchemas[TKey]> }
    : {};

type MergeSetupSchemas<
  TBaseSchemas extends SetupSchemas,
  TExtensionSchemas extends SetupSchemas
> = {
  [K in Exclude<
    keyof TBaseSchemas | keyof TExtensionSchemas,
    'rejections' | 'replies'
  >]: K extends
    | 'events'
    | 'internalEvents'
    | 'emitted'
    | 'children'
    | 'actions'
    | 'guards'
    ? MergeRecord<
        K extends keyof TBaseSchemas ? NonNullable<TBaseSchemas[K]> : {},
        K extends keyof TExtensionSchemas
          ? NonNullable<TExtensionSchemas[K]>
          : {}
      >
    : K extends keyof TExtensionSchemas
      ? TExtensionSchemas[K]
      : K extends keyof TBaseSchemas
        ? TBaseSchemas[K]
        : never;
} & MergeOptionalSchemaMap<TBaseSchemas, TExtensionSchemas, 'rejections'> &
  MergeOptionalSchemaMap<
    TBaseSchemas,
    TExtensionSchemas,
    'replies'
  > extends infer TMergedSchemas extends SetupSchemas
  ? TMergedSchemas
  : never;

type FlattenUnionReplyMap<TReplies> = [NonNullable<TReplies>] extends [never]
  ? never
  : NonNullable<TReplies> extends infer TMap
    ? {
        [K in TMap extends unknown
          ? keyof TMap & string
          : never]: TMap extends unknown
          ? K extends keyof TMap
            ? TMap[K]
            : never
          : never;
      }
    : never;

type NormalizeRepliesForSetupReturn<TSchemas extends SetupSchemas> = (
  'replies' extends keyof TSchemas
    ? [FlattenUnionReplyMap<TSchemas['replies']>] extends [never]
      ? Omit<TSchemas, 'replies'>
      : Omit<TSchemas, 'replies'> & {
          replies: FlattenUnionReplyMap<TSchemas['replies']>;
        }
    : TSchemas
) extends infer TNormalized extends SetupSchemas
  ? TNormalized
  : TSchemas;

interface RuntimeValidationDoesNotSupportTransformingSchemas {
  readonly __xstate_effect_error: 'Runtime validation does not support schemas with different encoded and decoded types';
}

type RuntimeValidationCompatibility<TSchemas, TStates, TValidator> = [
  TValidator
] extends [ActorLogicValidator]
  ? [TSchemas] extends [ValidateEffectSetupSchemas<TSchemas>]
    ? [TStates] extends [ValidateEffectSetupStates<TStates>]
      ? unknown
      : RuntimeValidationDoesNotSupportTransformingSchemas
    : RuntimeValidationDoesNotSupportTransformingSchemas
  : unknown;

declare const inheritedEffectValidator: unique symbol;
type InheritedEffectValidator = typeof inheritedEffectValidator;

type ResolveExtendedValidator<TBase, TExtension> = [TExtension] extends [
  InheritedEffectValidator
]
  ? TBase
  : Exclude<TExtension, InheritedEffectValidator>;

type ExtendValidatorConfig<TExtension> = [TExtension] extends [
  InheritedEffectValidator
]
  ? { validator?: never }
  : { validator: TExtension };

type EffectSetupExtensionConfig<
  TBaseSchemas extends SetupSchemas,
  TBaseStates extends Record<string, SetupStateSchema>,
  TBaseValidator extends ActorLogicValidator | undefined,
  TExtensionSchemas extends EffectSetupSchemas,
  TExtensionStates extends Record<string, EffectSetupStateSchema>,
  TExtensionActionMap extends Record<string, EffectActionSource>,
  TExtensionActorMap extends Sources['actors'],
  TExtensionGuardMap extends Sources['guards'],
  TExtensionDelayMap extends Sources['delays'],
  TExtensionValidator extends
    | ActorLogicValidator
    | undefined
    | InheritedEffectValidator,
  TContextualActions extends boolean = true
> = EffectSetupConfig<
  TExtensionSchemas,
  TExtensionStates,
  TExtensionActionMap,
  TExtensionActorMap,
  TExtensionGuardMap,
  TExtensionDelayMap,
  ResolveExtendedValidator<TBaseValidator, TExtensionValidator>,
  MergeSetupSchemas<TBaseSchemas, ToStandardSetupSchemas<TExtensionSchemas>>,
  TContextualActions
> &
  ExtendValidatorConfig<TExtensionValidator> &
  RuntimeValidationCompatibility<
    NoInfer<TBaseSchemas>,
    NoInfer<TBaseStates>,
    ResolveExtendedValidator<TBaseValidator, TExtensionValidator>
  >;

/**
 * What `setupEffect` returns: the XState `SetupReturn` with an `extend` method
 * that also accepts Effect schemas and Effect-returning actions. Call
 * `createMachine` on it to build a machine whose registered actions and actors
 * contribute to `RequirementsFrom`.
 *
 * @experimental
 */
export type EffectSetupReturn<
  TStates extends Record<string, SetupStateSchema> = Record<
    string,
    SetupStateSchema
  >,
  TSchemas extends SetupSchemas = {},
  TSetupActionMap extends Sources['actions'] = {},
  TSetupActorMap extends Sources['actors'] = {},
  TSetupGuardMap extends Sources['guards'] = {},
  TSetupDelayMap extends Sources['delays'] = {},
  TSetupDelays extends string = Extract<keyof TSetupDelayMap, string>,
  TValidator extends ActorLogicValidator | undefined = undefined
> = Omit<
  SetupReturn<
    TStates,
    NormalizeRepliesForSetupReturn<TSchemas>,
    TSetupActionMap,
    TSetupActorMap,
    TSetupGuardMap,
    TSetupDelayMap,
    TSetupDelays,
    SystemRegistry,
    TValidator
  >,
  'extend' | 'schemas'
> & {
  schemas: TSchemas;
  extend<
    const TExtensionSchemas extends EffectSetupSchemas = {},
    const TExtensionStates extends Record<string, EffectSetupStateSchema> = {},
    TExtensionActionMap extends Record<string, EffectActionSource> = {},
    TExtensionActorMap extends Sources['actors'] = {},
    TExtensionGuardMap extends Sources['guards'] = {},
    TExtensionDelayMap extends Sources['delays'] = {},
    const TExtensionValidator extends
      | ActorLogicValidator
      | undefined
      | InheritedEffectValidator = InheritedEffectValidator
  >(
    config: EffectSetupExtensionConfig<
      TSchemas,
      TStates,
      TValidator,
      TExtensionSchemas,
      TExtensionStates,
      TExtensionActionMap,
      TExtensionActorMap,
      TExtensionGuardMap,
      TExtensionDelayMap,
      TExtensionValidator
    >
  ): EffectSetupReturn<
    MergeRecord<TStates, ToStandardSetupStates<TExtensionStates>>,
    MergeSetupSchemas<TSchemas, ToStandardSetupSchemas<TExtensionSchemas>>,
    MergeRecord<
      TSetupActionMap,
      CoreEffectActionMap<
        TExtensionActionMap,
        MergeSetupSchemas<TSchemas, ToStandardSetupSchemas<TExtensionSchemas>>
      >
    >,
    MergeRecord<TSetupActorMap, TExtensionActorMap>,
    MergeRecord<TSetupGuardMap, TExtensionGuardMap>,
    MergeRecord<TSetupDelayMap, TExtensionDelayMap>,
    TSetupDelays | Extract<keyof TExtensionDelayMap, string>,
    ResolveExtendedValidator<TValidator, TExtensionValidator>
  >;
  extend<
    const TExtensionSchemas extends EffectSetupSchemas = {},
    const TExtensionStates extends Record<string, EffectSetupStateSchema> = {},
    TExtensionActionMap extends Record<string, EffectActionSource> = {},
    TExtensionActorMap extends Sources['actors'] = {},
    TExtensionGuardMap extends Sources['guards'] = {},
    TExtensionDelayMap extends Sources['delays'] = {},
    const TExtensionValidator extends
      | ActorLogicValidator
      | undefined
      | InheritedEffectValidator = InheritedEffectValidator
  >(
    config: EffectSetupExtensionConfig<
      TSchemas,
      TStates,
      TValidator,
      TExtensionSchemas,
      TExtensionStates,
      TExtensionActionMap,
      TExtensionActorMap,
      TExtensionGuardMap,
      TExtensionDelayMap,
      TExtensionValidator,
      false
    >
  ): EffectSetupReturn<
    MergeRecord<TStates, ToStandardSetupStates<TExtensionStates>>,
    MergeSetupSchemas<TSchemas, ToStandardSetupSchemas<TExtensionSchemas>>,
    MergeRecord<
      TSetupActionMap,
      CoreEffectActionMap<
        TExtensionActionMap,
        MergeSetupSchemas<TSchemas, ToStandardSetupSchemas<TExtensionSchemas>>
      >
    >,
    MergeRecord<TSetupActorMap, TExtensionActorMap>,
    MergeRecord<TSetupGuardMap, TExtensionGuardMap>,
    MergeRecord<TSetupDelayMap, TExtensionDelayMap>,
    TSetupDelays | Extract<keyof TExtensionDelayMap, string>,
    ResolveExtendedValidator<TValidator, TExtensionValidator>
  >;
};

type AnyEffectSetupConfig = Omit<
  AnySetupConfig,
  'actions' | 'schemas' | 'states'
> & {
  actions?: Record<string, AnyEffectAction>;
  schemas?: EffectSetupSchemas;
  states?: Record<string, EffectSetupStateSchema>;
};

function wrapActions(
  actions: Record<string, AnyEffectAction> | undefined
): Record<string, (...args: any[]) => void | PromiseLike<void>> | undefined {
  if (!actions) {
    return undefined;
  }

  const wrapped: Record<string, (...args: any[]) => void | PromiseLike<void>> =
    {};
  for (const key of Object.keys(actions)) {
    const action = actions[key];
    wrapped[key] = (args) => {
      // machine.provide can replace Effect actions with plain actions.
      let result: unknown;
      try {
        result = action(args);
      } catch (error) {
        result = Effect.die(error);
      }
      return Effect.isEffect(result)
        ? runHostedEffect(
            args.self,
            result as Effect.Effect<void, unknown>,
            `action.${key}`
          )
        : (result as void | PromiseLike<void>);
    };
    // Built-in effect descriptors use these reserved prefixes.
    if (!key.startsWith('xstate.') && !key.startsWith('@xstate.')) {
      Object.defineProperty(wrapped[key], 'name', { value: key });
    }
  }
  return wrapped;
}

/**
 * Makes `machine.provide` host Effect-returning action overrides the same way
 * `setupEffect` hosts declared actions.
 */
function decorateMachine<TMachine extends AnyStateMachine>(
  machine: TMachine
): TMachine {
  const provide = machine.provide.bind(machine) as (
    sources: Record<string, unknown>
  ) => AnyStateMachine;
  machine.provide = ((sources: Record<string, unknown>) =>
    decorateMachine(
      provide({
        ...sources,
        actions: wrapActions(
          sources.actions as Record<string, AnyEffectAction> | undefined
        )
      })
    )) as TMachine['provide'];
  return machine;
}

function decorateEffectSetup(effectSetup: SetupReturn): SetupReturn {
  const createMachine = effectSetup.createMachine.bind(effectSetup) as (
    config: unknown
  ) => AnyStateMachine;
  effectSetup.createMachine = ((config: unknown) =>
    decorateMachine(createMachine(config))) as typeof effectSetup.createMachine;
  const extend = effectSetup.extend;
  const extendAny = extend as (extension: any) => SetupReturn;
  effectSetup.extend = ((extension: AnySetupConfig) =>
    decorateEffectSetup(
      extendAny({
        ...extension,
        schemas: toStandardSetupSchemas(extension.schemas),
        states: toStandardSetupStates(extension.states),
        actions: wrapActions(
          extension.actions as Record<string, AnyEffectAction> | undefined
        )
      })
    )) as typeof effectSetup.extend;
  return effectSetup;
}

/**
 * The Effect-aware form of XState's `setup`. It accepts Effect `Schema` values
 * wherever `setup` accepts Standard Schemas, and actions that return an
 * Effect, which it wraps so the transition stays synchronous while the Effect
 * runs in the actor's Effect context. Everything else, including `actors`,
 * `guards`, `delays` and `extend`, behaves as in `setup`. Machines built from
 * it must be started with `createEffectActor`.
 *
 * @experimental
 */
export function setupEffect(): EffectSetupReturn;
export function setupEffect<
  const TSchemas extends EffectSetupSchemas = {},
  const TStates extends Record<string, EffectSetupStateSchema> = Record<
    string,
    EffectSetupStateSchema
  >,
  TActionMap extends Record<string, EffectActionSource> = {},
  TActorMap extends Sources['actors'] = {},
  TGuardMap extends Sources['guards'] = {},
  TDelayMap extends Sources['delays'] = {},
  const TValidator extends ActorLogicValidator | undefined = undefined
>(
  config: EffectSetupConfig<
    TSchemas,
    TStates,
    TActionMap,
    TActorMap,
    TGuardMap,
    TDelayMap,
    TValidator
  >
): EffectSetupReturn<
  ToStandardSetupStates<TStates>,
  ToStandardSetupSchemas<TSchemas>,
  CoreEffectActionMap<TActionMap, ToStandardSetupSchemas<TSchemas>>,
  TActorMap,
  TGuardMap,
  TDelayMap,
  Extract<keyof TDelayMap, string>,
  TValidator
>;
export function setupEffect<
  const TSchemas extends EffectSetupSchemas = {},
  const TStates extends Record<string, EffectSetupStateSchema> = Record<
    string,
    EffectSetupStateSchema
  >,
  TActionMap extends Record<string, EffectActionSource> = {},
  TActorMap extends Sources['actors'] = {},
  TGuardMap extends Sources['guards'] = {},
  TDelayMap extends Sources['delays'] = {},
  const TValidator extends ActorLogicValidator | undefined = undefined
>(
  config: EffectSetupConfig<
    TSchemas,
    TStates,
    TActionMap,
    TActorMap,
    TGuardMap,
    TDelayMap,
    TValidator,
    ToStandardSetupSchemas<TSchemas>,
    false
  >
): EffectSetupReturn<
  ToStandardSetupStates<TStates>,
  ToStandardSetupSchemas<TSchemas>,
  CoreEffectActionMap<TActionMap, ToStandardSetupSchemas<TSchemas>>,
  TActorMap,
  TGuardMap,
  TDelayMap,
  Extract<keyof TDelayMap, string>,
  TValidator
>;
export function setupEffect(
  config: AnyEffectSetupConfig = {}
): EffectSetupReturn {
  return decorateEffectSetup(
    setup({
      ...config,
      schemas: toStandardSetupSchemas(config.schemas),
      states: toStandardSetupStates(config.states),
      actions: wrapActions(config.actions)
    } as AnySetupConfig) as SetupReturn
  ) as EffectSetupReturn;
}
