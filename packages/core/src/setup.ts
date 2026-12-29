import type { WithReplyTo } from './ask.ts';
import type { TransitionEnsures } from './contracts.ts';
import type {
  Reject,
  RejectionFromLogic,
  RejectionResult,
  RejectionsFromConfig
} from './rejections.ts';
import isDevelopment from '#is-development';
import { diagnoseAuthorConfig, diagnoseSetupConfig } from './devDiagnostics.ts';
import { xstateError } from './xstateError.ts';
import { SetupStateSchemas, StandardSchemaV1 } from './schema.types.ts';
import type {
  SetupSchemas,
  SetupStateSchema,
  SetupStateType
} from './base.types.ts';
import type { ActorLogicValidator } from './validation.types.ts';
import {
  StateMachine,
  type CompatibleProvidedActorSource,
  type ProvidedActionContracts
} from './StateMachine.ts';
import {
  createActor as createActorFromLogic,
  type Actor,
  type RequiredActorOptionsFor,
  type RequiredActorOptionsKeys
} from './createActor.ts';
import {
  AnyActorRef,
  AnyStateMachine,
  AnyActorLogic,
  ActorRefFrom,
  ActorSelf,
  AnyStateNode,
  EventObject,
  AnyEventObject,
  EventDescriptor,
  EventPayloadPattern,
  ReservedMachineEvent,
  ReservedEventFromDescriptor,
  ExtractEvent,
  MachineContext,
  ProvidedActor,
  RoutableStateId,
  RouteEvent,
  StateSchema,
  StateValue,
  StateValueFromStateSchema,
  ToChildren,
  MetaObject,
  EnqueueObject,
  DoneActorEvent,
  DoneStateEvent,
  ErrorFrom,
  ErrorActorEvent,
  SystemRegistry,
  SystemActorMap,
  SystemRuntime,
  RegistryKeyForLogic,
  ActorOptions,
  Observer,
  Subscription,
  OutputArg,
  SnapshotEvent,
  RejectionActorEvent,
  EventFromLogic,
  AfterEvent,
  TimeoutEvent,
  ErrorEvent,
  CallbackActors,
  InputFrom,
  OutputFrom,
  SnapshotFrom,
  ActorTimeoutEvent,
  TransitionTargetString
} from './types.ts';
import type {
  Cast,
  Compute,
  SingleOrArray,
  NonReducibleUnknown
} from './typeUtils.ts';
import { AnyActorSystem } from './system.ts';
import { InspectionEvent } from './inspection.ts';
import type { MachineSnapshot } from './State.ts';
import {
  createAsyncLogic,
  type AsyncActorLogic,
  type AsyncSnapshot,
  type AsyncLogicFunction
} from './actors/promise.ts';
import {
  ActionSchemas,
  DelayMapFromNames,
  DelaySourceMap,
  GuardSourceMap,
  GuardSchemas,
  InferChildren,
  InferredInvokeChildren,
  InferActions,
  InferGuards,
  Sources,
  InferMachineInput,
  InferOutput,
  InferEvents,
  InferInternalEvents,
  Next_MachineConfig,
  Next_InvokeConfig,
  Next_InvokeConfigBase,
  InvokeInputArgs,
  Next_StateNodeConfig,
  Next_TransitionConfigOrTarget,
  type createdInvokeConfig,
  FinalStateConfigOutput,
  OutputFromConfig,
  ChildCompletionEvents,
  DelayDurationKey,
  ValidateDelayNames,
  ValidateEventDescriptors,
  ValidateHistoryDefaults,
  ValidateInvokeInputs,
  ValidateVersionedMachineId,
  ValidateStateTargets,
  WithDefault
} from './types.v6.ts';

/** @public */
export type SetupConfig<
  TSchemas extends SetupSchemas,
  TStates extends Record<string, SetupStateSchema>,
  TActionMap extends Sources['actions'],
  TActorMap extends Sources['actors'],
  TGuardMap extends Sources['guards'],
  TDelayMap extends Sources['delays'],
  TValidator extends ActorLogicValidator | undefined =
    | ActorLogicValidator
    | undefined
> = {
  validator?: TValidator;
  schemas?: TSchemas;
  states?: TStates;
  actions?: TActionMap;
  actors?: TActorMap;
  guards?: TGuardMap & SetupGuardSources<NoInfer<TSchemas>>;
  delays?: TDelayMap & SetupDelaySources<NoInfer<TSchemas>>;
  /**
   * Declared only so that a misplaced `internalEvents` key is rejected instead
   * of being accepted and silently ignored: private events are declared under
   * `schemas.internalEvents`.
   */
  internalEvents?: MisplacedInternalEventsKey;
};

/**
 * `setup()` has no `internalEvents` option. Typing the key as this message
 * makes the compiler print the replacement rather than accepting dead
 * configuration.
 */
type MisplacedInternalEventsKey =
  '`internalEvents` is not a setup() option. Declare private events under `schemas.internalEvents`, e.g. `setup({ schemas: { internalEvents: { tick: types<{}>() } } })`.';

/**
 * Contextual types for guard/delay source maps passed to `setup()`, derived
 * from the same call's `schemas` (context/events). These intersect the
 * inferred source-map type parameters so inline functions get typed args
 * without hand-annotating.
 */
type SetupGuardSources<TSchemas> = GuardSourceMap<
  SetupContext<TSchemas, StandardSchemaV1>,
  SetupEvents<TSchemas, Record<string, StandardSchemaV1>>
>;

type SetupDelaySources<TSchemas> = DelaySourceMap<
  SetupContext<TSchemas, StandardSchemaV1>,
  SetupEvents<TSchemas, Record<string, StandardSchemaV1>>
>;

/**
 * Contextual companion for the whole-config `setup()` overload: gives inline
 * `guards`/`delays` functions typed args from the config's own `schemas`.
 */
type SetupSourceCompanions<TSchemas> = {
  guards?: SetupGuardSources<TSchemas>;
  delays?: SetupDelaySources<TSchemas>;
};

type MergeRecord<TBase, TExtend> = Omit<TBase, keyof TExtend> & TExtend;

/**
 * Mirrors the runtime `mergeSchemas`: scalar schema keys (`context`, `input`,
 * ...) are overridden whole, while map-valued keys (`events`, `emitted`,
 * `children`, `actions`, `guards`) are merged entry-by-entry with extension
 * entries winning, so base-declared entries stay visible to extension sources.
 */
type MergedSetupSchemas<TBaseSchemas, TExtendSchemas> = {
  [K in keyof TBaseSchemas | keyof TExtendSchemas]: K extends
    | 'events'
    | 'emitted'
    | 'rejections'
    | 'replies'
    | 'children'
    | 'actions'
    | 'guards'
    ? MergeRecord<
        K extends keyof TBaseSchemas ? NonNullable<TBaseSchemas[K]> : {},
        K extends keyof TExtendSchemas ? NonNullable<TExtendSchemas[K]> : {}
      >
    : K extends keyof TExtendSchemas
      ? TExtendSchemas[K]
      : K extends keyof TBaseSchemas
        ? TBaseSchemas[K]
        : never;
};

/** @public */
export type AnySetupConfig = SetupConfig<
  SetupSchemas,
  Record<string, SetupStateSchema>,
  Sources['actions'],
  Sources['actors'],
  Sources['guards'],
  Sources['delays'],
  ActorLogicValidator | undefined
>;

interface RuntimeValidationDoesNotSupportTransformingSchemas {
  readonly __xstate_error: 'Runtime validation does not support schemas with different input and output types';
}

type IsAny<T> = 0 extends 1 & T ? true : false;

type AssertNonTransformingSchema<TSchema extends StandardSchemaV1> =
  IsAny<StandardSchemaV1.InferInput<TSchema>> extends true
    ? TSchema
    : IsAny<StandardSchemaV1.InferOutput<TSchema>> extends true
      ? TSchema
      : [
            StandardSchemaV1.InferInput<TSchema>,
            StandardSchemaV1.InferOutput<TSchema>
          ] extends [
            StandardSchemaV1.InferOutput<TSchema>,
            StandardSchemaV1.InferInput<TSchema>
          ]
        ? TSchema
        : RuntimeValidationDoesNotSupportTransformingSchemas;

type ValidateSchemaMap<TMap> =
  TMap extends Record<string, StandardSchemaV1>
    ? {
        [K in keyof TMap]: TMap[K] extends StandardSchemaV1
          ? AssertNonTransformingSchema<TMap[K]>
          : TMap[K];
      }
    : TMap;

type ValidateSetupSchemas<TSchemas> = TSchemas extends SetupSchemas
  ? {
      [K in keyof TSchemas]: K extends
        | 'events'
        | 'internalEvents'
        | 'emitted'
        | 'children'
        | 'replies'
        ? ValidateSchemaMap<TSchemas[K]>
        : K extends 'context' | 'input' | 'output'
          ? TSchemas[K] extends StandardSchemaV1
            ? AssertNonTransformingSchema<TSchemas[K]>
            : TSchemas[K]
          : TSchemas[K];
    }
  : TSchemas;

// Only constrains `schemas`, recursing into `states`, and never returns the
// state configs themselves: `createMachine` intersects this type with the
// config it is inferring, so a copy of the config would duplicate every
// transition type. Each state is checked on its own, so a state without
// `schemas` (such as `{ on: ... }`) doesn't affect its siblings.
type ValidateSetupStates<TStates> = TStates extends object
  ? {
      [K in keyof TStates]?: TStates[K] extends object
        ? {
            schemas?: TStates[K] extends { schemas?: infer TStateSchemas }
              ? TStateSchemas extends SetupStateSchemas
                ? {
                    [P in keyof TStateSchemas]: TStateSchemas[P] extends StandardSchemaV1
                      ? AssertNonTransformingSchema<TStateSchemas[P]>
                      : TStateSchemas[P];
                  }
                : TStateSchemas
              : unknown;
            states?: TStates[K] extends { states?: infer TChildStates }
              ? ValidateSetupStates<TChildStates>
              : unknown;
          }
        : unknown;
    }
  : unknown;

type RuntimeValidationConstraint<TSchemas, TStates, TValidator> = [
  TValidator
] extends [ActorLogicValidator]
  ? {
      schemas?: ValidateSetupSchemas<TSchemas>;
      states?: ValidateSetupStates<TStates>;
    }
  : unknown;

type RuntimeValidationCompatibility<TSchemas, TStates, TValidator> = [
  TValidator
] extends [ActorLogicValidator]
  ? [TSchemas] extends [ValidateSetupSchemas<TSchemas>]
    ? [TStates] extends [ValidateSetupStates<TStates>]
      ? unknown
      : RuntimeValidationDoesNotSupportTransformingSchemas
    : RuntimeValidationDoesNotSupportTransformingSchemas
  : unknown;

declare const inheritedValidator: unique symbol;
type InheritedValidator = typeof inheritedValidator;

type ResolveExtendedValidator<TBase, TExtension> = [TExtension] extends [
  InheritedValidator
]
  ? TBase
  : Exclude<TExtension, InheritedValidator>;

type ExtendValidatorConfig<TExtension> = [TExtension] extends [
  InheritedValidator
]
  ? { validator?: never }
  : { validator: TExtension };

type SourceName<TKey> = TKey extends number ? `${TKey}` : TKey;

type NormalizeSourceNames<TSources> = {
  [K in keyof TSources as SourceName<K>]: TSources[K];
};

type SourceIndexKeys<TKey extends PropertyKey> = TKey extends unknown
  ? {} extends Record<TKey, unknown>
    ? TKey
    : never
  : never;

// TypeScript checks named properties against each other but does not check
// index signatures against optional named properties.
type CheckIndexedSourceOverrides<TOverrides, TContracts> = {
  [K in keyof TContracts & keyof TOverrides as K extends SourceIndexKeys<
    keyof TOverrides
  >
    ? TOverrides[K] extends TContracts[K]
      ? never
      : K
    : never]: never;
};

type CheckSourceOverrides<TOverrides, TContracts> = Record<string, unknown> &
  Partial<TContracts> &
  CheckIndexedSourceOverrides<TOverrides, TContracts>;

type ActorOverride<TBase, TOverride> = [TBase] extends [AnyActorLogic]
  ? [TOverride] extends [AnyActorLogic]
    ? CompatibleProvidedActorSource<TBase, TOverride>
    : never
  : never;

type ActorOverrideContracts<
  TBase,
  TOverrides,
  TNormalizedOverrides = NormalizeSourceNames<TOverrides>
> = {
  [K in keyof TOverrides]: SourceName<K> extends keyof TBase
    ? ActorOverride<TBase[SourceName<K>], TOverrides[K]>
    : TOverrides[K];
} & CheckIndexedSourceOverrides<
  TNormalizedOverrides,
  {
    [K in keyof TBase & keyof TNormalizedOverrides]: ActorOverride<
      TBase[K],
      TNormalizedOverrides[K]
    >;
  }
>;

// A source that reuses a base name replaces it at runtime, so it must
// satisfy the base contract, the same rule `machine.provide(...)` applies.
type SourceOverrideContracts<
  TBaseActionMap,
  TBaseActorMap,
  TBaseGuardMap,
  TOverrideActionMap,
  TOverrideActorMap,
  TOverrideGuardMap
> = {
  actions?: CheckSourceOverrides<
    NormalizeSourceNames<NoInfer<TOverrideActionMap>>,
    ProvidedActionContracts<NormalizeSourceNames<TBaseActionMap>>
  >;
  guards?: CheckSourceOverrides<
    NormalizeSourceNames<NoInfer<TOverrideGuardMap>>,
    NormalizeSourceNames<TBaseGuardMap>
  >;
  actors?: ActorOverrideContracts<
    NormalizeSourceNames<TBaseActorMap>,
    NoInfer<TOverrideActorMap>
  >;
};
type SetupExtensionConfig<
  TBaseSchemas,
  TBaseStates,
  TBaseValidator,
  TBaseActionMap extends Sources['actions'],
  TBaseActorMap,
  TBaseGuardMap extends Sources['guards'],
  TExtendSchemas extends SetupSchemas,
  TExtendStates extends Record<string, SetupStateSchema>,
  TExtendActionMap extends Sources['actions'],
  TExtendActorMap extends Sources['actors'],
  TExtendGuardMap extends Sources['guards'],
  TExtendDelayMap extends Sources['delays'],
  TExtendValidator extends ActorLogicValidator | undefined | InheritedValidator
> = Omit<
  SetupConfig<
    TExtendSchemas,
    TExtendStates,
    TExtendActionMap,
    TExtendActorMap,
    TExtendGuardMap,
    TExtendDelayMap
  >,
  'validator' | 'guards' | 'delays'
> & {
  guards?: TExtendGuardMap &
    SetupGuardSources<
      NoInfer<MergedSetupSchemas<TBaseSchemas, TExtendSchemas>>
    >;
  delays?: TExtendDelayMap &
    SetupDelaySources<
      NoInfer<MergedSetupSchemas<TBaseSchemas, TExtendSchemas>>
    >;
} & ExtendValidatorConfig<TExtendValidator> &
  SourceOverrideContracts<
    SetupActions<TBaseSchemas, TBaseActionMap>,
    TBaseActorMap,
    SetupGuards<TBaseSchemas, TBaseGuardMap>,
    TExtendActionMap,
    TExtendActorMap,
    TExtendGuardMap
  > &
  RuntimeValidationCompatibility<
    NoInfer<TBaseSchemas>,
    NoInfer<TBaseStates>,
    ResolveExtendedValidator<TBaseValidator, TExtendValidator>
  > &
  RuntimeValidationConstraint<
    NoInfer<TExtendSchemas>,
    NoInfer<TExtendStates>,
    ResolveExtendedValidator<TBaseValidator, TExtendValidator>
  >;

type InlineMachineSchemas<
  TContextSchema,
  TEventSchemaMap,
  TInternalEventSchemaMap,
  TEmittedSchemaMap,
  TActionSchemaMap,
  TGuardSchemaMap,
  TInputSchema,
  TOutputSchema,
  TMetaSchema,
  TTransitionMetaSchema,
  TTagSchema,
  TChildrenSchemaMap,
  TRejectionSchemaMap
> = {
  context?: TContextSchema;
  events?: TEventSchemaMap;
  internalEvents?: TInternalEventSchemaMap;
  emitted?: TEmittedSchemaMap;
  actions?: TActionSchemaMap;
  guards?: TGuardSchemaMap;
  input?: TInputSchema;
  output?: TOutputSchema;
  meta?: TMetaSchema;
  transitionMeta?: TTransitionMetaSchema;
  tags?: TTagSchema;
  children?: TChildrenSchemaMap;
  rejections?: TRejectionSchemaMap;
};

type MachineConfigStates<TConfig> = TConfig extends {
  states?: infer TStates;
}
  ? TStates
  : {};

type MachineConfigSchemas<TConfig> = TConfig extends {
  schemas?: infer TSchemas;
}
  ? TSchemas
  : {};

/** @public */
export type SystemConfig<TSystemRegistry extends SystemRegistry> = {
  registry?: TSystemRegistry;
  onEmitted?: Parameters<AnyActorSystem['onEmitted']>[0];
};

type MachineIdentity<TConfig> = {
  readonly id: TConfig extends { id: infer TId extends string } ? TId : '';
  readonly version: TConfig extends { version: infer TVersion extends string }
    ? TVersion
    : undefined;
};

type LogicMatchesRegistryKey<TLogic, TSystemLogic> =
  TLogic extends AnyActorLogic
    ? TSystemLogic extends AnyActorLogic
      ? [TLogic] extends [TSystemLogic]
        ? true
        : [TSystemLogic] extends [TLogic]
          ? true
          : ActorRefFrom<TLogic> extends ActorRefFrom<TSystemLogic>
            ? true
            : false
      : false
    : false;

type RegistryKeyMatchesSrc<
  TKey extends string,
  TSrc,
  TSystemRegistry extends SystemRegistry,
  TActorMap extends Sources['actors']
> = TKey extends keyof TSystemRegistry & string
  ? TSrc extends keyof TActorMap & string
    ? LogicMatchesRegistryKey<TActorMap[TSrc], TSystemRegistry[TKey]>
    : TSrc extends AnyActorLogic
      ? LogicMatchesRegistryKey<TSrc, TSystemRegistry[TKey]>
      : // A resolver function: every actor it can return must match the key.
        TSrc extends (...args: any[]) => infer TResult
        ? [0] extends [1 & TResult]
          ? true
          : RegistryKeyMatchesSrc<TKey, TResult, TSystemRegistry, TActorMap>
        : true
  : false;

type ValidateSystemInvoke<
  TInvoke,
  TSystemRegistry extends SystemRegistry,
  TActorMap extends Sources['actors']
> = TInvoke extends readonly unknown[]
  ? {
      [K in keyof TInvoke]: TInvoke[K] &
        ValidateSystemInvoke<TInvoke[K], TSystemRegistry, TActorMap>;
    }
  : TInvoke extends { registryKey: infer TKey }
    ? TKey extends string
      ? TInvoke extends { src: infer TSrc }
        ? RegistryKeyMatchesSrc<
            TKey,
            TSrc,
            TSystemRegistry,
            TActorMap
          > extends true
          ? unknown
          : { registryKey: never }
        : TKey extends keyof TSystemRegistry & string
          ? unknown
          : { registryKey: never }
      : { registryKey: never }
    : unknown;

type ValidateRegistryKeys<
  TConfig,
  TSystemRegistry extends SystemRegistry,
  TActorMap extends Sources['actors']
> = string extends keyof TSystemRegistry
  ? unknown
  : (TConfig extends { invoke: infer TInvoke }
      ? {
          invoke: TInvoke &
            ValidateSystemInvoke<TInvoke, TSystemRegistry, TActorMap>;
        }
      : unknown) &
      (TConfig extends { states: infer TStates }
        ? {
            states: {
              [K in keyof TStates]: TStates[K] &
                ValidateRegistryKeys<TStates[K], TSystemRegistry, TActorMap>;
            };
          }
        : unknown);

export type { SetupStateSchemas };

export type {
  SetupSchemas,
  SetupStateSchema,
  SetupStateType
} from './base.types.ts';

type SetupSchema<
  TSchemas,
  TKey extends keyof SetupSchemas
> = TKey extends keyof TSchemas
  ? TSchemas[TKey] extends StandardSchemaV1
    ? TSchemas[TKey]
    : never
  : never;

type SetupSchemaMap<
  TSchemas,
  TKey extends
    | 'events'
    | 'internalEvents'
    | 'emitted'
    | 'children'
    | 'rejections'
> = TKey extends keyof TSchemas
  ? TKey extends 'rejections'
    ? NonNullable<TSchemas[TKey]> extends Record<string, StandardSchemaV1>
      ? NonNullable<TSchemas[TKey]>
      : never
    : TSchemas[TKey] extends Record<string, StandardSchemaV1>
      ? TSchemas[TKey]
      : never
  : never;

type SetupActionSchemaMap<TSchemas> = 'actions' extends keyof TSchemas
  ? TSchemas['actions'] extends ActionSchemas
    ? TSchemas['actions']
    : never
  : never;

type SetupGuardSchemaMap<TSchemas> = 'guards' extends keyof TSchemas
  ? TSchemas['guards'] extends GuardSchemas
    ? TSchemas['guards']
    : never
  : never;

type SetupOrConfigSchema<
  TSchemas,
  TKey extends Exclude<
    keyof SetupSchemas,
    'events' | 'actions' | 'guards' | 'emitted' | 'children' | 'rejections'
  >,
  TConfigSchema extends StandardSchemaV1
> = [SetupSchema<TSchemas, TKey>] extends [never]
  ? TConfigSchema
  : SetupSchema<TSchemas, TKey>;

type SetupOrConfigSchemaMap<
  TSchemas,
  TKey extends
    | 'events'
    | 'internalEvents'
    | 'emitted'
    | 'children'
    | 'rejections',
  TConfigSchemaMap extends Record<string, StandardSchemaV1>
> = [SetupSchemaMap<TSchemas, TKey>] extends [never]
  ? TConfigSchemaMap
  : SetupSchemaMap<TSchemas, TKey>;

type SetupRejectionSchemas<
  TSchemas,
  TConfigSchemaMap extends Record<string, StandardSchemaV1>
> = [SetupSchemaMap<TSchemas, 'rejections'>] extends [never]
  ? TConfigSchemaMap
  : [TConfigSchemaMap] extends [never]
    ? SetupSchemaMap<TSchemas, 'rejections'>
    : MergeRecord<TConfigSchemaMap, SetupSchemaMap<TSchemas, 'rejections'>>;

type SetupRejections<
  TSchemas,
  TConfigSchemaMap extends Record<string, StandardSchemaV1>
> = RejectionsFromConfig<{
  schemas: { rejections: SetupRejectionSchemas<TSchemas, TConfigSchemaMap> };
}>;

// Callbacks see merged schemas, while the config declares only its own entries.
type WithInlineRejectionSchemas<TConfig, TRejectionSchemaMap> = {
  [K in keyof TConfig]: K extends 'schemas'
    ? Omit<NonNullable<TConfig[K]>, 'rejections'> & {
        rejections?: TRejectionSchemaMap;
      }
    : TConfig[K];
};

type SetupStateKeys<TStateSchemas extends Record<string, SetupStateSchema>> =
  keyof TStateSchemas & string;

type HasExplicitSetupStateContracts<
  TStateSchemas extends Record<string, SetupStateSchema>
> = string extends keyof TStateSchemas
  ? false
  : [keyof TStateSchemas] extends [never]
    ? false
    : true;

type UncheckedSetupStateSchema = {
  schemas?: never;
  states?: never;
};

type UncheckedSetupStateSchemas = Record<string, UncheckedSetupStateSchema>;

type SetupStateKey<TStateSchemas extends Record<string, SetupStateSchema>> =
  string extends SetupStateKeys<TStateSchemas>
    ? string
    : [SetupStateKeys<TStateSchemas>] extends [never]
      ? string
      : SetupStateKeys<TStateSchemas>;

type StrictSetupStatePaths<
  TStateSchemas extends Record<string, SetupStateSchema>
> = [SetupStateKeys<TStateSchemas>] extends [never]
  ? never
  : StatePaths<TStateSchemas>;

type SetupRelativeStateTarget<
  TStateSchemas extends Record<string, SetupStateSchema>
> =
  string extends SetupStateKeys<TStateSchemas>
    ? `.${string}`
    : [SetupStateKeys<TStateSchemas>] extends [never]
      ? '.'
      : '.' | `.${StatePaths<TStateSchemas> & string}`;

type SetupStateTarget<TStateSchemas extends Record<string, SetupStateSchema>> =
  TStateSchemas extends StrictSetupStateTargetsMarker
    ?
        | StrictSetupStatePaths<TStateSchemas>
        | SetupRelativeStateTarget<RelativeSetupStateSchemas<TStateSchemas>>
        | `#${string}`
    : string extends SetupStateKeys<TStateSchemas>
      ? TransitionTargetString
      : [SetupStateKeys<TStateSchemas>] extends [never]
        ? TransitionTargetString
        : StatePaths<TStateSchemas> | `.${string}` | `#${string}`;

type KnownSetupStateTarget<
  TStateSchemas extends Record<string, SetupStateSchema>
> =
  string extends StatePaths<TStateSchemas>
    ? string extends StatePaths<RelativeSetupStateSchemas<TStateSchemas>>
      ? never
      :
          | SetupRelativeStateTarget<RelativeSetupStateSchemas<TStateSchemas>>
          | RootSetupStateIdTarget<RootSetupStateSchemas<TStateSchemas>>
    :
        | (StrictSetupStatePaths<TStateSchemas> & string)
        | SetupRelativeStateTarget<RelativeSetupStateSchemas<TStateSchemas>>
        | RootSetupStateIdTarget<RootSetupStateSchemas<TStateSchemas>>;

declare const strictSetupStateTargets: unique symbol;
declare const relativeSetupStateSchemas: unique symbol;
declare const rootSetupStateSchemas: unique symbol;
declare const currentSetupStateSchema: unique symbol;
declare const parentSetupStateType: unique symbol;
declare const ancestorSetupStateContext: unique symbol;

/** @experimental Type-level plumbing for context retained by sibling-relative targets. */
export type SetupStateAncestorContextMarker<TContext> = {
  readonly [ancestorSetupStateContext]: TContext;
};

type SetupStateAncestorContext<TStates> =
  TStates extends SetupStateAncestorContextMarker<infer TContext>
    ? TContext
    : {};

type SetupStateContextWithAncestors<TStates, TContext> =
  TStates extends SetupStateAncestorContextMarker<infer TAncestorContext>
    ? TContext & TAncestorContext & RootContextMarker<TContext>
    : TContext;

// Named, like `RootContextMarker`, so declaration emit can reference these
// markers instead of expanding their private unique-symbol keys into exported
// types. They are split one key apiece because the conditional types below
// match on a single key at a time, and those conditionals are emitted too.
/** @experimental Type-level plumbing referenced by emitted declarations of strict transition targets; not for direct use. */
export type StrictSetupStateTargetsMarker = {
  readonly [strictSetupStateTargets]: true;
};

/** @experimental Type-level plumbing referenced by emitted declarations of strict transition targets; not for direct use. */
export type RelativeSetupStateSchemasMarker<
  TRelativeStateSchemas extends Record<string, SetupStateSchema>
> = {
  readonly [relativeSetupStateSchemas]: TRelativeStateSchemas;
};

/** @experimental Type-level plumbing referenced by emitted declarations of strict transition targets; not for direct use. */
export type CurrentSetupStateSchemaMarker<
  TCurrentStateSchema extends SetupStateSchema
> = {
  readonly [currentSetupStateSchema]: TCurrentStateSchema;
};

/** @experimental Type-level plumbing referenced by emitted declarations of strict transition targets; not for direct use. */
export type StrictSetupStateMarkers<
  TRelativeStateSchemas extends Record<string, SetupStateSchema>,
  TRootStateSchemas extends Record<string, SetupStateSchema>,
  TCurrentStateSchema extends SetupStateSchema
> = StrictSetupStateTargetsMarker &
  RelativeSetupStateSchemasMarker<TRelativeStateSchemas> &
  RootSetupStateSchemasMarker<TRootStateSchemas> &
  CurrentSetupStateSchemaMarker<TCurrentStateSchema>;

/** @public Referenced by emitted declarations of strict transition targets. */
export type StrictSetupStateSchemas<
  TStateSchemas extends Record<string, SetupStateSchema>,
  TRelativeStateSchemas extends Record<string, SetupStateSchema> = Record<
    string,
    SetupStateSchema
  >,
  TRootStateSchemas extends Record<string, SetupStateSchema> =
    RootSetupStateSchemas<TStateSchemas>,
  TCurrentStateSchema extends SetupStateSchema = never
> = TStateSchemas &
  StrictSetupStateMarkers<
    TRelativeStateSchemas,
    TRootStateSchemas,
    TCurrentStateSchema
  >;

type RelativeSetupStateSchemas<
  TStateSchemas extends Record<string, SetupStateSchema>
> =
  TStateSchemas extends RelativeSetupStateSchemasMarker<
    infer TRelativeStateSchemas
  >
    ? TRelativeStateSchemas
    : TStateSchemas;

type RootSetupStateSchemas<
  TStateSchemas extends Record<string, SetupStateSchema>
> =
  TStateSchemas extends RootSetupStateSchemasMarker<infer TRootStateSchemas>
    ? TRootStateSchemas
    : TStateSchemas;

type CurrentSetupStateSchema<
  TStateSchemas extends Record<string, SetupStateSchema>
> =
  TStateSchemas extends CurrentSetupStateSchemaMarker<infer TCurrentStateSchema>
    ? TCurrentStateSchema
    : never;

type SetupStateSelfSchema<TStateSchema extends SetupStateSchema> =
  TStateSchema extends { schemas: infer TSchemas extends SetupStateSchemas }
    ? { schemas: TSchemas }
    : {};

/** @experimental Type-level plumbing referenced by emitted declarations of strict transition targets; not for direct use. */
export type SetupStateParentTypeMarker<
  TParentStateType extends SetupStateType | never
> = {
  readonly [parentSetupStateType]: TParentStateType;
};

/** @public Referenced by emitted declarations of strict transition targets. */
export type SetupStateSchemasWithParentType<
  TStateSchemas extends Record<string, SetupStateSchema>,
  TParentStateType extends SetupStateType | never
> = TStateSchemas & SetupStateParentTypeMarker<TParentStateType>;

type SetupStateParentType<
  TStateSchemas extends Record<string, SetupStateSchema>
> =
  TStateSchemas extends SetupStateParentTypeMarker<infer TParentStateType>
    ? TParentStateType
    : never;

type IsParallelSetupStateParent<
  TStateSchemas extends Record<string, SetupStateSchema>
> = [SetupStateParentType<TStateSchemas>] extends [never]
  ? false
  : SetupStateParentType<TStateSchemas> extends 'parallel'
    ? true
    : false;

type ResolveStateSiblingsForPath<
  TStates extends Record<string, SetupStateSchema>,
  TPath extends string
> =
  SetupStateParentAtPath<TStates, TPath> extends infer TParent
    ? [TParent] extends [SetupStateSchema]
      ? SetupStateSchemasWithParentType<
          ResolveStateSiblings<TStates, TPath>,
          TParent extends { type: infer TType extends SetupStateType }
            ? TType
            : never
        >
      : ResolveStateSiblings<TStates, TPath>
    : never;

/** @experimental Type-level plumbing referenced by emitted declarations of strict transition targets; not for direct use. */
export type RootSetupStateSchemasMarker<
  TRootStateSchemas extends Record<string, SetupStateSchema>
> = {
  readonly [rootSetupStateSchemas]: TRootStateSchemas;
};

/** @public Referenced by emitted declarations of strict transition targets. */
export type WithRootSetupStateSchemas<
  TStateSchemas extends Record<string, SetupStateSchema>,
  TRootStateSchemas extends Record<string, SetupStateSchema>
> = TStateSchemas & RootSetupStateSchemasMarker<TRootStateSchemas>;

type RootSetupStateTransitionSchemas<
  TStateSchemas extends Record<string, SetupStateSchema>
> = StrictSetupStateSchemas<{}, TStateSchemas, TStateSchemas>;

type RootSetupStateTarget<
  TStateSchemas extends Record<string, SetupStateSchema>
> =
  | SetupRelativeStateTarget<TStateSchemas>
  | RootSetupStateIdTarget<TStateSchemas>;

type SetupStateTransitionChildSchemas<TStateSchema extends SetupStateSchema> =
  TStateSchema extends {
    states: infer TChildStateSchemas extends Record<string, SetupStateSchema>;
  }
    ? TChildStateSchemas
    : {};

type SetupStateTransitionSchemasBase<
  TSiblingStateSchemas extends Record<string, SetupStateSchema>,
  TStateSchema extends SetupStateSchema
> =
  IsParallelSetupStateParent<TSiblingStateSchemas> extends true
    ? StrictSetupStateSchemas<
        {},
        SetupStateTransitionChildSchemas<TStateSchema>,
        RootSetupStateSchemas<TSiblingStateSchemas>,
        SetupStateSelfSchema<TStateSchema>
      >
    : string extends SetupStateKeys<TSiblingStateSchemas>
      ? TSiblingStateSchemas
      : keyof SetupStateSchema extends keyof TStateSchema
        ? TSiblingStateSchemas
        : TStateSchema extends { states: Record<string, SetupStateSchema> }
          ? TStateSchema extends { type: SetupStateType }
            ? StrictSetupStateSchemas<
                TSiblingStateSchemas,
                SetupStateTransitionChildSchemas<TStateSchema>,
                RootSetupStateSchemas<TSiblingStateSchemas>,
                SetupStateSelfSchema<TStateSchema>
              >
            : TSiblingStateSchemas
          : StrictSetupStateSchemas<
              TSiblingStateSchemas,
              {},
              RootSetupStateSchemas<TSiblingStateSchemas>,
              SetupStateSelfSchema<TStateSchema>
            >;

type SetupStateContextKeys<TContext> = TContext extends unknown
  ? keyof TContext
  : never;

type SetupStateTransitionSchemas<
  TSiblingStateSchemas extends Record<string, SetupStateSchema>,
  TStateSchema extends SetupStateSchema,
  TAncestorContext = SetupStateAncestorContext<TSiblingStateSchemas>
> = [keyof TAncestorContext | SetupStateContextKeys<TAncestorContext>] extends [
  never
]
  ? SetupStateTransitionSchemasBase<TSiblingStateSchemas, TStateSchema>
  : SetupStateAncestorContextMarker<TAncestorContext> &
      SetupStateTransitionSchemasBase<TSiblingStateSchemas, TStateSchema>;

type SetupStateChildSchemas<TStateSchema extends SetupStateSchema> =
  TStateSchema['states'] extends Record<string, SetupStateSchema>
    ? TStateSchema['states']
    : Record<string, SetupStateSchema>;

type SetupStateIds<TStateSchemas extends Record<string, SetupStateSchema>> =
  | {
      [K in keyof TStateSchemas & string]: TStateSchemas[K] extends {
        id: infer TId extends string;
      }
        ? TId
        : never;
    }[keyof TStateSchemas & string]
  | {
      [K in keyof TStateSchemas &
        string]: TStateSchemas[K]['states'] extends Record<
        string,
        SetupStateSchema
      >
        ? SetupStateIds<TStateSchemas[K]['states']>
        : never;
    }[keyof TStateSchemas & string];

// `#id` names a state by its whole id; it is never followed by a path.
type SetupStateIdTarget<TId extends string> = `#${TId}`;

type RootSetupStateIdTarget<
  TStateSchemas extends Record<string, SetupStateSchema>
> =
  SetupStateIds<TStateSchemas> extends infer TIds extends string
    ? [TIds] extends [never]
      ? never
      : SetupStateIdTarget<TIds>
    : never;

type SetupStateSchemaAtTarget<
  TStateSchemas extends Record<string, SetupStateSchema>,
  TTarget extends string
> = (
  TTarget extends '.'
    ? CurrentSetupStateSchema<TStateSchemas>
    : TTarget extends `.${infer TPath}`
      ? ResolveStatePath<RelativeSetupStateSchemas<TStateSchemas>, TPath>
      : TTarget extends `#${string}`
        ? SetupStateSchemaAtIdTarget<
            RootSetupStateSchemas<TStateSchemas>,
            TTarget
          >
        : ResolveStatePath<TStateSchemas, TTarget>
) extends infer TStateSchema
  ? TStateSchema extends SetupStateSchema
    ? TStateSchema
    : never
  : never;

type SetupStateContextRefinement<TState extends SetupStateSchema> =
  TState['schemas'] extends { context: infer TSchema extends StandardSchemaV1 }
    ? StandardSchemaV1.InferOutput<TSchema>
    : {};

type SetupStateContextAtPath<
  TStates extends Record<string, SetupStateSchema>,
  TSegments extends readonly string[],
  TAncestorContext = {}
> = TSegments extends [
  infer THead extends keyof TStates,
  ...infer TRest extends string[]
]
  ? TRest extends []
    ? TAncestorContext & SetupStateContextRefinement<TStates[THead]>
    : TStates[THead] extends {
          states: infer TChildren extends Record<string, SetupStateSchema>;
        }
      ? SetupStateContextAtPath<
          TChildren,
          TRest,
          TAncestorContext & SetupStateContextRefinement<TStates[THead]>
        >
      : never
  : never;

type SetupStateContextAtId<
  TStates extends Record<string, SetupStateSchema>,
  TId extends string,
  TAncestorContext = {}
> = {
  [K in keyof TStates & string]: TStates[K] extends { id: TId }
    ? TAncestorContext & SetupStateContextRefinement<TStates[K]>
    : TStates[K] extends {
          states: infer TChildren extends Record<string, SetupStateSchema>;
        }
      ? SetupStateContextAtId<
          TChildren,
          TId,
          TAncestorContext & SetupStateContextRefinement<TStates[K]>
        >
      : never;
}[keyof TStates & string];

type SetupStateContextAtTarget<
  TStates extends Record<string, SetupStateSchema>,
  TTarget extends string,
  TFallbackContext
> = RootContext<TFallbackContext> &
  (TTarget extends '.'
    ? TFallbackContext
    : TTarget extends `.${infer TPath}`
      ? SetupStateContextAtPath<
          RelativeSetupStateSchemas<TStates>,
          SplitSetupStatePath<TPath>,
          TFallbackContext
        >
      : TTarget extends `#${infer TId}`
        ? SetupStateContextAtId<RootSetupStateSchemas<TStates>, TId>
        : SetupStateContextAtPath<
            TStates,
            SplitSetupStatePath<TTarget>,
            SetupStateAncestorContext<TStates>
          >);

type SetupStateSchemaAtId<
  TStateSchemas extends Record<string, SetupStateSchema>,
  TId extends string
> = {
  [K in keyof TStateSchemas & string]: TStateSchemas[K] extends {
    id: TId;
  }
    ? TStateSchemas[K]
    : TStateSchemas[K]['states'] extends Record<string, SetupStateSchema>
      ? SetupStateSchemaAtId<TStateSchemas[K]['states'], TId>
      : never;
}[keyof TStateSchemas & string];

type SetupStateSchemaAtIdTarget<
  TStateSchemas extends Record<string, SetupStateSchema>,
  TTarget extends string
> = TTarget extends `#${infer TId}`
  ? SetupStateSchemaAtId<TStateSchemas, TId>
  : never;

type StateSchemasWithKeys<
  TStateSchemas extends Record<string, SetupStateSchema>,
  TStateKeys extends string
> = TStateSchemas & {
  [K in Exclude<TStateKeys, keyof TStateSchemas>]: {};
};

type ProtectSetupStatePathDots<TValue extends string> =
  TValue extends `${infer THead}\\.${infer TTail}`
    ? `${THead}__XSTATE_ESCAPED_DOT__${ProtectSetupStatePathDots<TTail>}`
    : TValue;

type RestoreSetupStatePathDots<TValue extends string> =
  TValue extends `${infer THead}__XSTATE_ESCAPED_DOT__${infer TTail}`
    ? `${THead}\\.${RestoreSetupStatePathDots<TTail>}`
    : TValue;

type SplitSetupStatePath<TPath extends string> =
  ProtectSetupStatePathDots<TPath> extends infer TProtected extends string
    ? TProtected extends ''
      ? []
      : TProtected extends `${infer THead}.${infer TTail}`
        ? [RestoreSetupStatePathDots<THead>, ...SplitSetupStatePath<TTail>]
        : [RestoreSetupStatePathDots<TProtected>]
    : never;

type ResolveStatePathSegments<
  TStates extends Record<string, SetupStateSchema>,
  TSegments extends readonly string[]
> = TSegments extends [
  infer THead extends string,
  ...infer TRest extends string[]
]
  ? THead extends keyof TStates
    ? TRest extends []
      ? TStates[THead]
      : TStates[THead]['states'] extends Record<string, SetupStateSchema>
        ? ResolveStatePathSegments<TStates[THead]['states'], TRest>
        : never
    : never
  : never;

type ResolveStatePath<
  TStates extends Record<string, SetupStateSchema>,
  TPath extends string
> = ResolveStatePathSegments<TStates, SplitSetupStatePath<TPath>>;

type ResolveStateSiblingsSegments<
  TStates extends Record<string, SetupStateSchema>,
  TSegments extends readonly string[],
  TAncestorContext = {}
> = TSegments extends [
  infer THead extends string,
  ...infer TRest extends string[]
]
  ? TRest extends []
    ? TStates & SetupStateAncestorContextMarker<TAncestorContext>
    : THead extends keyof TStates
      ? TStates[THead]['states'] extends Record<string, SetupStateSchema>
        ? ResolveStateSiblingsSegments<
            TStates[THead]['states'],
            TRest,
            TAncestorContext & SetupStateContextRefinement<TStates[THead]>
          >
        : never
      : never
  : never;

/**
 * The sibling state schemas of a dotted path: the children of the path's
 * parent. A bare transition target resolves relative to the parent, so the
 * valid targets for a path's config are its siblings. For a dotless (top-level)
 * path the siblings are the root states.
 */
type ResolveStateSiblings<
  TStates extends Record<string, SetupStateSchema>,
  TPath extends string
> = ResolveStateSiblingsSegments<TStates, SplitSetupStatePath<TPath>>;

type SetupStateParentAtSegments<
  TStates extends Record<string, SetupStateSchema>,
  TSegments extends readonly string[]
> = TSegments extends [
  infer THead extends string,
  ...infer TRest extends string[]
]
  ? THead extends keyof TStates
    ? TRest extends [string]
      ? TStates[THead]
      : TStates[THead]['states'] extends Record<string, SetupStateSchema>
        ? SetupStateParentAtSegments<TStates[THead]['states'], TRest>
        : never
    : never
  : never;

type SetupStateParentAtPath<
  TStates extends Record<string, SetupStateSchema>,
  TPath extends string
> = SetupStateParentAtSegments<TStates, SplitSetupStatePath<TPath>>;

/** Union of every addressable dotted path into a setup states tree */
type StatePathsInner<TStates extends Record<string, SetupStateSchema>> = {
  [K in SetupStateKeys<TStates>]:
    | K
    | (TStates[K]['states'] extends Record<string, SetupStateSchema>
        ? `${K}.${StatePathsInner<TStates[K]['states']>}`
        : never);
}[SetupStateKeys<TStates>];

type StatePaths<TStates extends Record<string, SetupStateSchema>> =
  string extends SetupStateKeys<TStates>
    ? string
    : [SetupStateKeys<TStates>] extends [never]
      ? string
      : StatePathsInner<TStates>;

type SetupStatePath = readonly string[];

type SetupStatePathAtId<
  TStates extends Record<string, SetupStateSchema>,
  TId extends string,
  TPrefix extends SetupStatePath = []
> = {
  [K in SetupStateKeys<TStates>]: TStates[K] extends { id: TId }
    ? [...TPrefix, K]
    : TStates[K]['states'] extends Record<string, SetupStateSchema>
      ? SetupStatePathAtId<TStates[K]['states'], TId, [...TPrefix, K]>
      : never;
}[SetupStateKeys<TStates>];

type SetupParentStatePath<TPath extends SetupStatePath> =
  TPath extends readonly [...infer TParent extends string[], string]
    ? TParent
    : [];

type SetupResolvedStatePath<
  TRootStateSchemas extends Record<string, SetupStateSchema>,
  TSourcePath extends string,
  TTarget extends string
> = TTarget extends `#${infer TId}`
  ? SetupStatePathAtId<TRootStateSchemas, TId>
  : TTarget extends '.'
    ? SplitSetupStatePath<TSourcePath>
    : TTarget extends `.${infer TDescendant}`
      ? [
          ...SplitSetupStatePath<TSourcePath>,
          ...SplitSetupStatePath<TDescendant>
        ]
      : [
          ...SetupParentStatePath<SplitSetupStatePath<TSourcePath>>,
          ...SplitSetupStatePath<TTarget>
        ];

type SetupCommonStatePath<
  TLeft extends SetupStatePath,
  TRight extends SetupStatePath,
  TCommon extends SetupStatePath = []
> = TLeft extends readonly [
  infer TLeftHead extends string,
  ...infer TLeftTail extends string[]
]
  ? TRight extends readonly [
      infer TRightHead extends string,
      ...infer TRightTail extends string[]
    ]
    ? TLeftHead extends TRightHead
      ? SetupCommonStatePath<TLeftTail, TRightTail, [...TCommon, TLeftHead]>
      : TCommon
    : TCommon
  : TCommon;

type SetupIsParallelStatePath<
  TRootStateSchemas extends Record<string, SetupStateSchema>,
  TPath extends SetupStatePath
> = TPath extends []
  ? false
  : ResolveStatePathSegments<
        TRootStateSchemas,
        TPath
      > extends infer TStateSchema
    ? TStateSchema extends { type: 'parallel' }
      ? true
      : TStateSchema extends { type: SetupStateType }
        ? false
        : 'unknown'
    : 'unknown';

type SetupInvalidTargetPair<
  TRootStateSchemas extends Record<string, SetupStateSchema>,
  TLeft extends SetupStatePath,
  TRight extends SetupStatePath
> = [TLeft] extends [never]
  ? false
  : [TRight] extends [never]
    ? false
    : TLeft extends TRight
      ? true
      : TRight extends TLeft
        ? true
        : SetupIsParallelStatePath<
              TRootStateSchemas,
              SetupCommonStatePath<TLeft, TRight>
            > extends true
          ? false
          : SetupIsParallelStatePath<
                TRootStateSchemas,
                SetupCommonStatePath<TLeft, TRight>
              > extends false
            ? true
            : false;

type SetupInvalidTargetPairsWithHead<
  TRootStateSchemas extends Record<string, SetupStateSchema>,
  TSourcePath extends string,
  THead,
  TRest extends readonly unknown[]
> = TRest extends readonly [infer TNext, ...infer TTail]
  ? SetupInvalidTargetPair<
      TRootStateSchemas,
      SetupResolvedStatePath<
        TRootStateSchemas,
        TSourcePath,
        Extract<THead, string>
      >,
      SetupResolvedStatePath<
        TRootStateSchemas,
        TSourcePath,
        Extract<TNext, string>
      >
    > extends true
    ? true
    : SetupInvalidTargetPairsWithHead<
        TRootStateSchemas,
        TSourcePath,
        THead,
        TTail
      >
  : false;

type SetupInvalidTargetSet<
  TRootStateSchemas extends Record<string, SetupStateSchema>,
  TSourcePath extends string,
  TTargets
> = TTargets extends readonly [infer THead, ...infer TRest]
  ? SetupInvalidTargetPairsWithHead<
      TRootStateSchemas,
      TSourcePath,
      THead,
      TRest
    > extends true
    ? true
    : SetupInvalidTargetSet<TRootStateSchemas, TSourcePath, TRest>
  : false;

type SetupTargetSetLegality<
  TTransition,
  TRootStateSchemas extends Record<string, SetupStateSchema>,
  TSourcePath extends string
> = TTransition extends (...args: infer TArgs) => infer TResult
  ? (
      ...args: TArgs
    ) => TResult &
      SetupTargetSetLegality<TResult, TRootStateSchemas, TSourcePath>
  : TTransition extends readonly unknown[]
    ? {
        [K in keyof TTransition]: TTransition[K] &
          SetupTargetSetLegality<
            TTransition[K],
            TRootStateSchemas,
            TSourcePath
          >;
      }
    : TTransition extends {
          target: infer TTargets extends readonly string[];
        }
      ? string extends TTargets[number]
        ? unknown
        : SetupInvalidTargetSet<
              TRootStateSchemas,
              TSourcePath,
              TTargets
            > extends true
          ? never
          : unknown
      : unknown;

type SetupTargetSetMapLegality<
  TMap,
  TRootStateSchemas extends Record<string, SetupStateSchema>,
  TSourcePath extends string
> =
  TMap extends Record<string, unknown>
    ? {
        [K in keyof TMap]?: TMap[K] &
          SetupTargetSetLegality<TMap[K], TRootStateSchemas, TSourcePath>;
      }
    : unknown;

type SetupInvokeTargetSetLegality<
  TInvoke,
  TRootStateSchemas extends Record<string, SetupStateSchema>,
  TSourcePath extends string
> = TInvoke extends {
  readonly [createdInvokeConfig]: infer TConfig;
}
  ? {
      readonly [createdInvokeConfig]: TConfig &
        SetupInvokeTargetSetLegality<TConfig, TRootStateSchemas, TSourcePath>;
    }
  : TInvoke extends readonly unknown[]
    ? {
        [K in keyof TInvoke]: TInvoke[K] &
          SetupInvokeTargetSetLegality<
            TInvoke[K],
            TRootStateSchemas,
            TSourcePath
          >;
      }
    : TInvoke extends Record<string, unknown>
      ? (TInvoke extends { onDone: infer TOnDone }
          ? {
              onDone?: TInvoke['onDone'] &
                SetupTargetSetLegality<TOnDone, TRootStateSchemas, TSourcePath>;
            }
          : unknown) &
          (TInvoke extends { onError: infer TOnError }
            ? {
                onError?: TInvoke['onError'] &
                  SetupTargetSetLegality<
                    TOnError,
                    TRootStateSchemas,
                    TSourcePath
                  >;
              }
            : unknown) &
          (TInvoke extends { onSnapshot: infer TOnSnapshot }
            ? {
                onSnapshot?: TInvoke['onSnapshot'] &
                  SetupTargetSetLegality<
                    TOnSnapshot,
                    TRootStateSchemas,
                    TSourcePath
                  >;
              }
            : unknown) &
          (TInvoke extends { onRejection: infer TOnRejection }
            ? {
                onRejection?: TInvoke['onRejection'] &
                  SetupTargetSetLegality<
                    TOnRejection,
                    TRootStateSchemas,
                    TSourcePath
                  >;
              }
            : unknown) &
          (TInvoke extends { onTimeout: infer TOnTimeout }
            ? {
                onTimeout?: TInvoke['onTimeout'] &
                  SetupTargetSetLegality<
                    TOnTimeout,
                    TRootStateSchemas,
                    TSourcePath
                  >;
              }
            : unknown)
      : unknown;

type SetupStateTargetSetLegality<
  TConfig,
  TRootStateSchemas extends Record<string, SetupStateSchema>,
  TSourcePath extends string
> = (TConfig extends { on: infer TOn }
  ? {
      on?: TConfig['on'] &
        SetupTargetSetMapLegality<TOn, TRootStateSchemas, TSourcePath>;
    }
  : unknown) &
  (TConfig extends { always: infer TAlways }
    ? {
        always?: TConfig['always'] &
          SetupTargetSetLegality<TAlways, TRootStateSchemas, TSourcePath>;
      }
    : unknown) &
  (TConfig extends { after: infer TAfter }
    ? {
        after?: TConfig['after'] &
          SetupTargetSetMapLegality<TAfter, TRootStateSchemas, TSourcePath>;
      }
    : unknown) &
  (TConfig extends { onDone: infer TOnDone }
    ? {
        onDone?: TConfig['onDone'] &
          SetupTargetSetLegality<TOnDone, TRootStateSchemas, TSourcePath>;
      }
    : unknown) &
  (TConfig extends { onError: infer TOnError }
    ? {
        onError?: TConfig['onError'] &
          SetupTargetSetLegality<TOnError, TRootStateSchemas, TSourcePath>;
      }
    : unknown) &
  (TConfig extends { onTimeout: infer TOnTimeout }
    ? {
        onTimeout?: TConfig['onTimeout'] &
          SetupTargetSetLegality<TOnTimeout, TRootStateSchemas, TSourcePath>;
      }
    : unknown) &
  (TConfig extends { choice: infer TChoice }
    ? {
        choice?: TConfig['choice'] &
          SetupTargetSetLegality<TChoice, TRootStateSchemas, TSourcePath>;
      }
    : unknown) &
  (TConfig extends { invoke: infer TInvoke }
    ? {
        invoke?: TConfig['invoke'] &
          SetupInvokeTargetSetLegality<TInvoke, TRootStateSchemas, TSourcePath>;
      }
    : unknown);

/**
 * Shared body of both `createStateConfig` overloads: the
 * `StateNodeConfigWithNestedInput` instantiation whose only varying parts are
 * the leading sibling-schemas and state-schema arguments.
 */
type SetupStateNodeConfig<
  TStates extends Record<string, SetupStateSchema>,
  TStateSchema extends SetupStateSchema,
  TSchemas extends SetupSchemas,
  TSetupActionMap extends Sources['actions'],
  TSetupActorMap extends Sources['actors'],
  TSetupGuardMap extends Sources['guards'],
  TSetupDelayMap extends Sources['delays'],
  TSystemRegistry extends SystemRegistry
> = StateNodeConfigWithNestedInput<
  TStates,
  TStateSchema,
  SetupContext<TSchemas, StandardSchemaV1>,
  SetupStateContextWithAncestors<
    TStates,
    SetupContextShape<
      TSchemas,
      StandardSchemaV1,
      SetupContext<TSchemas, StandardSchemaV1>
    >
  >,
  SetupEvents<TSchemas, Record<string, StandardSchemaV1>>,
  Cast<
    SetupChildren<TSchemas, Record<string, StandardSchemaV1>>,
    Record<string, AnyActorRef | undefined>
  >,
  string,
  SetupTags<TSchemas, StandardSchemaV1>,
  SetupOutput<TSchemas, StandardSchemaV1>,
  SetupEmitted<TSchemas, Record<string, StandardSchemaV1>>,
  SetupMeta<TSchemas, StandardSchemaV1>,
  SetupTransitionMeta<TSchemas, StandardSchemaV1, StandardSchemaV1>,
  SetupActions<TSchemas, TSetupActionMap>,
  TSetupActorMap,
  SetupGuards<TSchemas, TSetupGuardMap>,
  TSetupDelayMap,
  TSystemRegistry,
  RejectionsFromConfig<{ schemas: TSchemas }>
>;

type SetupContext<TSchemas, TContextSchema extends StandardSchemaV1> = Cast<
  [SetupSchema<TSchemas, 'context'>] extends [never]
    ? unknown extends StandardSchemaV1.InferOutput<TContextSchema>
      ? MachineContext
      : StandardSchemaV1.InferOutput<TContextSchema>
    : StandardSchemaV1.InferOutput<SetupSchema<TSchemas, 'context'>>,
  MachineContext
>;

type SetupContextShape<
  TSchemas,
  TContextSchema extends StandardSchemaV1,
  TFallbackContext
> = [SetupSchema<TSchemas, 'context'>] extends [never]
  ? unknown extends StandardSchemaV1.InferOutput<TContextSchema>
    ? TFallbackContext
    : StandardSchemaV1.InferOutput<TContextSchema>
  : StandardSchemaV1.InferOutput<SetupSchema<TSchemas, 'context'>>;

type SetupContextRequired<TSchemas, TContextSchema extends StandardSchemaV1> = [
  SetupSchema<TSchemas, 'context'>
] extends [never]
  ? unknown extends StandardSchemaV1.InferOutput<TContextSchema>
    ? false
    : true
  : true;

type SetupReplies<TSchemas> = 'replies' extends keyof TSchemas
  ? NonNullable<TSchemas['replies']> extends infer TReplies extends Record<
      string,
      StandardSchemaV1
    >
    ? TReplies
    : {}
  : {};

type SetupPublicEvents<
  TSchemas,
  TEventSchemaMap extends Record<string, StandardSchemaV1>,
  TInlineReplies extends Record<string, StandardSchemaV1> = {}
> = WithReplyTo<
  [SetupSchemaMap<TSchemas, 'events'>] extends [never]
    ? InferEvents<TEventSchemaMap>
    : InferEvents<SetupSchemaMap<TSchemas, 'events'>>,
  // Kept identical to the setup-only map when there are no inline replies:
  // a different (even equivalent) type here multiplies config unions.
  [keyof TInlineReplies] extends [never]
    ? SetupReplies<TSchemas>
    : SetupReplies<TSchemas> & TInlineReplies
>;

type SetupInternalEvents<
  TSchemas,
  TInternalEventSchemaMap extends Record<string, StandardSchemaV1>
> = [SetupSchemaMap<TSchemas, 'internalEvents'>] extends [never]
  ? InferInternalEvents<TInternalEventSchemaMap>
  : InferInternalEvents<SetupSchemaMap<TSchemas, 'internalEvents'>>;

// Without internal events this must be `SetupPublicEvents` itself, not a union
// with `never`: such a union has the same members but is a different type, so
// the config types computed from it are not shared with the ones computed from
// `SetupPublicEvents`. With a validator, `setup().createMachine()` sees both
// copies of each state's config, and TypeScript multiplies their unions out
// (invoke sources per registered actor, targets per state contract).
type SetupEvents<
  TSchemas,
  TEventSchemaMap extends Record<string, StandardSchemaV1>,
  TInternalEventSchemaMap extends Record<string, StandardSchemaV1> = {},
  TInlineReplies extends Record<string, StandardSchemaV1> = {}
> = [SetupInternalEvents<TSchemas, TInternalEventSchemaMap>] extends [never]
  ? SetupPublicEvents<TSchemas, TEventSchemaMap, TInlineReplies>
  :
      | SetupPublicEvents<TSchemas, TEventSchemaMap, TInlineReplies>
      | SetupInternalEvents<TSchemas, TInternalEventSchemaMap>;

type SetupTags<TSchemas, TTagSchema extends StandardSchemaV1> = [
  SetupSchema<TSchemas, 'tags'>
] extends [never]
  ? StandardSchemaV1.InferOutput<TTagSchema> & string
  : StandardSchemaV1.InferOutput<SetupSchema<TSchemas, 'tags'>> & string;

type SetupInput<TSchemas, TInputSchema extends StandardSchemaV1> = [
  SetupSchema<TSchemas, 'input'>
] extends [never]
  ? InferMachineInput<TInputSchema>
  : InferOutput<SetupSchema<TSchemas, 'input'>, unknown>;

type SetupOutput<TSchemas, TOutputSchema extends StandardSchemaV1> = [
  SetupSchema<TSchemas, 'output'>
] extends [never]
  ? InferOutput<TOutputSchema, unknown>
  : InferOutput<SetupSchema<TSchemas, 'output'>, unknown>;

/**
 * Whether an output schema was declared, either in `setup({ schemas })` or in
 * the machine config's own `schemas.output`. A declared schema is always
 * authoritative for the machine's output type.
 */
type HasOutputSchema<TSchemas, TOutputSchema extends StandardSchemaV1> = [
  SetupSchema<TSchemas, 'output'>
] extends [never]
  ? StandardSchemaV1 extends TOutputSchema
    ? false
    : true
  : true;

/**
 * Whether a state is final, per the authored config or the setup-declared
 * state contract.
 */
type IsFinalState<TStateConfig, TStateSchema> = TStateConfig extends {
  type: 'final';
}
  ? true
  : TStateSchema extends { type: 'final' }
    ? true
    : false;

/**
 * The union of output types across the config's top-level final states, or
 * `never` when it has none. A setup-declared per-state `schemas.output` wins
 * over the state's inline `schemas.output`, which wins over the state's
 * `output` mapper; a final state with none of these contributes `undefined`.
 */
type SetupTopLevelFinalOutput<
  TConfig,
  TStates extends Record<string, SetupStateSchema>
> = TConfig extends { states: infer TConfigStates }
  ? {
      [K in keyof TConfigStates]: IsFinalState<
        TConfigStates[K],
        K extends keyof TStates ? TStates[K] : never
      > extends true
        ? K extends keyof TStates
          ? StateOutput<TStates[K], FinalStateConfigOutput<TConfigStates[K]>>
          : FinalStateConfigOutput<TConfigStates[K]>
        : never;
    }[keyof TConfigStates]
  : never;

/**
 * The machine's output type. A declared output schema wins; otherwise the type
 * is inferred from the config's `output` property (a mapper's return type, or
 * the static value's type), falling back to the union of top-level
 * final-state output types.
 */
type SetupOrConfigOutput<
  TSchemas,
  TOutputSchema extends StandardSchemaV1,
  TConfig,
  TStates extends Record<string, SetupStateSchema>
> =
  HasOutputSchema<TSchemas, TOutputSchema> extends true
    ? SetupOutput<TSchemas, TOutputSchema>
    : OutputFromConfig<
        TConfig,
        [SetupTopLevelFinalOutput<TConfig, TStates>] extends [never]
          ? SetupOutput<TSchemas, TOutputSchema>
          : SetupTopLevelFinalOutput<TConfig, TStates>
      >;

type SetupEmitted<
  TSchemas,
  TEmittedSchemaMap extends Record<string, StandardSchemaV1>
> = [SetupSchemaMap<TSchemas, 'emitted'>] extends [never]
  ? WithDefault<InferEvents<TEmittedSchemaMap>, AnyEventObject>
  : WithDefault<
      InferEvents<SetupSchemaMap<TSchemas, 'emitted'>>,
      AnyEventObject
    >;

type SetupMeta<TSchemas, TMetaSchema extends StandardSchemaV1> = [
  SetupSchema<TSchemas, 'meta'>
] extends [never]
  ? InferOutput<TMetaSchema, MetaObject>
  : InferOutput<SetupSchema<TSchemas, 'meta'>, MetaObject>;

type SetupTransitionMeta<
  TSchemas,
  TMetaSchema extends StandardSchemaV1,
  TTransitionMetaSchema extends StandardSchemaV1
> = [SetupSchema<TSchemas, 'transitionMeta'>] extends [never]
  ? StandardSchemaV1 extends TTransitionMetaSchema
    ? SetupMeta<TSchemas, TMetaSchema>
    : InferOutput<TTransitionMetaSchema, MetaObject>
  : InferOutput<SetupSchema<TSchemas, 'transitionMeta'>, MetaObject>;

type SetupChildren<
  TSchemas,
  TChildrenSchemaMap extends Record<string, StandardSchemaV1>
> = [SetupSchemaMap<TSchemas, 'children'>] extends [never]
  ? InferChildren<TChildrenSchemaMap>
  : InferChildren<SetupSchemaMap<TSchemas, 'children'>>;

type SetupActions<TSchemas, TActionMap extends Sources['actions']> = [
  SetupActionSchemaMap<TSchemas>
] extends [never]
  ? TActionMap
  : MergeSourceMaps<InferActions<SetupActionSchemaMap<TSchemas>>, TActionMap>;

type SetupGuards<TSchemas, TGuardMap extends Sources['guards']> = [
  SetupGuardSchemaMap<TSchemas>
] extends [never]
  ? TGuardMap
  : MergeSourceMaps<InferGuards<SetupGuardSchemaMap<TSchemas>>, TGuardMap>;

type MergeChildren<
  TChildren extends Record<string, AnyActorRef | undefined>,
  TActor extends ProvidedActor
> = [keyof TChildren] extends [never]
  ? Compute<ToChildren<TActor>>
  : Compute<TChildren>;

type MergeSourceMaps<
  TBase extends Record<string, unknown>,
  TExtension extends Record<string, unknown>
> = Compute<TBase & TExtension>;

type MergeSetupExtensionRejections<
  TBase extends SetupSchemas,
  TExtension extends SetupSchemas
> = 'rejections' extends keyof TExtension
  ? {} extends Pick<TExtension, 'rejections'>
    ? 'rejections' extends keyof TBase
      ? {} extends Pick<TBase, 'rejections'>
        ? {
            rejections?:
              | NonNullable<TBase['rejections']>
              | MergeRecord<
                  NonNullable<TBase['rejections']>,
                  NonNullable<TExtension['rejections']>
                >;
          }
        : {
            rejections:
              | NonNullable<TBase['rejections']>
              | MergeRecord<
                  NonNullable<TBase['rejections']>,
                  NonNullable<TExtension['rejections']>
                >;
          }
      : { rejections?: NonNullable<TExtension['rejections']> }
    : 'rejections' extends keyof TBase
      ? {} extends Pick<TBase, 'rejections'>
        ? {
            rejections:
              | NonNullable<TExtension['rejections']>
              | MergeRecord<
                  NonNullable<TBase['rejections']>,
                  NonNullable<TExtension['rejections']>
                >;
          }
        : {
            rejections: MergeRecord<
              NonNullable<TBase['rejections']>,
              NonNullable<TExtension['rejections']>
            >;
          }
      : { rejections: NonNullable<TExtension['rejections']> }
  : Pick<TBase, Extract<'rejections', keyof TBase>>;

// Like the runtime merge, an extension's reply schema replaces the base's
// schema for the same event type.
type MergeSetupExtensionReplies<
  TBase extends SetupSchemas,
  TExtension extends SetupSchemas
> = 'replies' extends keyof TExtension
  ? 'replies' extends keyof TBase
    ? {
        replies: MergeRecord<
          NonNullable<TBase['replies']>,
          NonNullable<TExtension['replies']>
        >;
      }
    : Pick<TExtension, 'replies'>
  : Pick<TBase, Extract<'replies', keyof TBase>>;

type MergeSetupExtensionSchemas<
  TBase extends SetupSchemas,
  TExtension extends SetupSchemas
> = Compute<
  Omit<TBase & TExtension, 'rejections' | 'replies'> &
    MergeSetupExtensionRejections<TBase, TExtension> &
    MergeSetupExtensionReplies<TBase, TExtension>
>;

type MergeSetupStateSchemaField<
  TBase extends SetupStateSchema,
  TExtension extends SetupStateSchema,
  TKey extends 'schemas' | 'states'
> = TKey extends keyof TExtension
  ? TKey extends keyof TBase
    ? TKey extends 'schemas'
      ? {
          [K in TKey]: MergeRecord<
            NonNullable<TBase[TKey]>,
            NonNullable<TExtension[TKey]>
          >;
        }
      : NonNullable<TBase[TKey]> extends Record<string, SetupStateSchema>
        ? NonNullable<TExtension[TKey]> extends Record<string, SetupStateSchema>
          ? {
              [K in TKey]: MergeSetupStateSchemas<
                NonNullable<TBase[TKey]>,
                NonNullable<TExtension[TKey]>
              >;
            }
          : Pick<TExtension, TKey>
        : Pick<TExtension, TKey>
    : Pick<TExtension, TKey>
  : TKey extends keyof TBase
    ? Pick<TBase, TKey>
    : {};

type MergeSetupStateSchema<
  TBase extends SetupStateSchema,
  TExtension extends SetupStateSchema
> = Omit<TBase, keyof TExtension> &
  Omit<TExtension, 'schemas' | 'states'> &
  MergeSetupStateSchemaField<TBase, TExtension, 'schemas'> &
  MergeSetupStateSchemaField<TBase, TExtension, 'states'>;

type MergeSetupStateSchemas<
  TBase extends Record<string, SetupStateSchema>,
  TExtension extends Record<string, SetupStateSchema>
> = {
  [K in keyof TBase | keyof TExtension]: K extends keyof TExtension
    ? K extends keyof TBase
      ? MergeSetupStateSchema<TBase[K], TExtension[K]>
      : TExtension[K]
    : K extends keyof TBase
      ? TBase[K]
      : never;
};

type DelayNamesFromConfigOrString<TConfig> = TConfig extends {
  delays: infer TDelays;
}
  ? Extract<keyof TDelays, string>
  : string;

type DelayNamesFromConfig<TConfig> = TConfig extends { delays: infer TDelays }
  ? Extract<keyof TDelays, string>
  : never;

type ValidateSetupDelayReferences<
  TConfig,
  TSetupDelays extends string
> = ValidateDelayNames<
  TConfig,
  [TSetupDelays] extends [never]
    ? DelayNamesFromConfigOrString<TConfig>
    : TSetupDelays | DelayNamesFromConfig<TConfig>
>;

/** Extracts input type from a state schema */
type StateInput<TStateSchema extends SetupStateSchema> =
  TStateSchema['schemas'] extends { input: infer TInputSchema }
    ? TInputSchema extends StandardSchemaV1
      ? StandardSchemaV1.InferOutput<TInputSchema>
      : undefined
    : undefined;

/** Extracts the completion output type from a state schema. */
type StateOutput<
  TStateSchema extends SetupStateSchema,
  TFallback
> = TStateSchema['schemas'] extends { output: infer TOutputSchema }
  ? TOutputSchema extends StandardSchemaV1
    ? StandardSchemaV1.InferOutput<TOutputSchema>
    : TFallback
  : TFallback;

type StateCompletionOutput<TStateSchema extends SetupStateSchema> = StateOutput<
  TStateSchema,
  unknown
>;

type StateContext<
  TStateSchema extends SetupStateSchema,
  TFallbackContext extends MachineContext
> = TStateSchema['schemas'] extends { context: infer TContextSchema }
  ? TContextSchema extends StandardSchemaV1
    ? StandardSchemaV1.InferOutput<TContextSchema> &
        RootContext<TFallbackContext> &
        RootContextMarker<TFallbackContext>
    : RootContext<TFallbackContext>
  : RootContext<TFallbackContext>;

declare const rootContext: unique symbol;

// Keep this marker named so declaration emit can reference it without expanding
// the private unique-symbol key into exported machine config types.
/** @experimental Type-level plumbing referenced by emitted declarations of narrowed state contexts; not for direct use. */
export interface RootContextMarker<TContext> {
  readonly [rootContext]?: RootContext<TContext>;
}

type RootContext<TContext> = typeof rootContext extends keyof TContext
  ? TContext[typeof rootContext]
  : TContext;

type StateContextShape<
  TStateSchema extends SetupStateSchema,
  TFallbackContext
> = TStateSchema['schemas'] extends { context: infer TContextSchema }
  ? TContextSchema extends StandardSchemaV1
    ? StandardSchemaV1.InferOutput<TContextSchema> &
        RootContext<TFallbackContext> &
        RootContextMarker<TFallbackContext>
    : RootContext<TFallbackContext>
  : RootContext<TFallbackContext>;

// Exported for the same reason as `RootContextMarker`: this is the context type
// a narrowed state's transition receives, so it appears in the emitted
// declarations of any machine that declares per-state `context`.
/** @public Referenced by emitted declarations of narrowed state contexts. */
export type ActiveStateContext<
  TStateSchema extends SetupStateSchema,
  TRootContext extends MachineContext,
  TAncestorContext
> = StateContext<TStateSchema, TRootContext> & TAncestorContext;

type ActiveStateContextShape<
  TStateSchema extends SetupStateSchema,
  TAncestorContext
> = StateContextShape<TStateSchema, TAncestorContext> & TAncestorContext;

type WithNestedStates<TConfig, TNestedStates> = TConfig extends {
  type: 'choice' | 'fork' | 'join';
}
  ? TConfig
  : Omit<TConfig, 'states'> & { states?: TNestedStates };

type HasStateInputSchema<TStateSchema extends SetupStateSchema> =
  TStateSchema['schemas'] extends { input: infer TInputSchema }
    ? TInputSchema extends StandardSchemaV1
      ? true
      : false
    : false;

type RequiresStateInput<TStateSchema extends SetupStateSchema> =
  HasStateInputSchema<TStateSchema> extends true
    ? undefined extends StateInput<TStateSchema>
      ? false
      : true
    : false;

type HasRequiredStateInput<TStates extends Record<string, SetupStateSchema>> =
  true extends {
    [K in keyof TStates]: RequiresStateInput<TStates[K]>;
  }[keyof TStates]
    ? true
    : false;

type SetupStateSchemaForChild<
  TStateSchema extends SetupStateSchema,
  TTarget extends string
> = TStateSchema['states'] extends infer TStates extends Record<
  string,
  SetupStateSchema
>
  ? TTarget extends keyof TStates & string
    ? TStates[TTarget]
    : {}
  : {};

type SetupStateInputConfig<
  TStateSchema extends SetupStateSchema,
  TContext extends MachineContext,
  TEvent extends EventObject,
  TInputArgs extends { context: TContext; event: TEvent } = {
    context: TContext;
    event: TEvent;
  },
  TAllowOmittedInput extends boolean = false
> =
  HasStateInputSchema<TStateSchema> extends true
    ? undefined extends StateInput<TStateSchema>
      ? {
          input?:
            | StateInput<TStateSchema>
            | ((args: TInputArgs) => StateInput<TStateSchema>);
        }
      : TAllowOmittedInput extends true
        ? {
            input?:
              | StateInput<TStateSchema>
              | ((args: TInputArgs) => StateInput<TStateSchema>);
          }
        : {
            input:
              | StateInput<TStateSchema>
              | ((args: TInputArgs) => StateInput<TStateSchema>);
          }
    : {
        input?:
          | Record<string, unknown>
          | ((args: TInputArgs) => Record<string, unknown>);
      };

type SetupChoiceTargetContextConfig<
  TStateSchemas extends Record<string, SetupStateSchema>,
  TTarget extends string,
  TContext extends MachineContext,
  TContextShape = TContext,
  TTargetContextShape = SetupStateContextAtTarget<
    TStateSchemas,
    TTarget,
    TContextShape
  >,
  TTargetContext extends MachineContext = SetupStateContextAtTarget<
    TStateSchemas,
    TTarget,
    TContext
  >
> = [TContextShape] extends [TTargetContextShape]
  ? {
      context?: ContextPatch<
        TContextShape,
        TTargetContextShape,
        TTargetContext
      >;
    }
  : {
      context: ContextPatch<TContextShape, TTargetContextShape, TTargetContext>;
    };

type SetupChoiceTargetConfig<
  TStateSchemas extends Record<string, SetupStateSchema>,
  TContext extends MachineContext,
  TEvent extends EventObject,
  TContextShape = TContext
> =
  | {
      [K in KnownSetupStateTarget<TStateSchemas>]: {
        target: K;
      } & SetupStateInputConfig<
        SetupStateSchemaAtTarget<TStateSchemas, K>,
        TContext,
        TEvent
      > &
        SetupChoiceTargetContextConfig<
          TStateSchemas,
          K,
          TContext,
          TContextShape
        >;
    }[KnownSetupStateTarget<TStateSchemas>]
  | (TStateSchemas extends StrictSetupStateTargetsMarker
      ? {
          target: KnownSetupStateTarget<TStateSchemas>[];
          input?: Record<string, unknown>;
        }
      : {
          target: SetupStateTarget<TStateSchemas>[];
          input?: Record<string, unknown>;
        });

type SetupChoiceFunction<
  TChoice,
  TStateSchemas extends Record<string, SetupStateSchema>,
  TContext extends MachineContext,
  TEvent extends EventObject,
  TContextShape = TContext
> = TChoice extends (...args: infer TArgs) => infer TResult
  ? (
      ...args: TArgs
    ) =>
      | (TResult extends { target: unknown }
          ? Omit<TResult, 'target' | 'input' | 'context'> &
              SetupChoiceTargetConfig<
                TStateSchemas,
                TContext,
                TEvent,
                TContextShape
              >
          : TResult)
      | void
  : never;

type SetupChoiceTargetArrayInputConstraint<
  TChoice,
  TStateSchemas extends Record<string, SetupStateSchema>,
  TContext extends MachineContext,
  TEvent extends EventObject,
  TContextShape = TContext
> = TChoice extends (...args: infer TArgs) => infer TResult
  ? (
      ...args: TArgs
    ) => Omit<TResult, 'context'> &
      SetupTargetArrayInputConstraint<
        TResult,
        TStateSchemas,
        TContext,
        TEvent,
        TContextShape
      >
  : never;

type SetupTargetInput<TStateSchema extends SetupStateSchema> =
  HasStateInputSchema<TStateSchema> extends true
    ? Exclude<StateInput<TStateSchema>, undefined>
    : Record<string, unknown>;

type SetupUnionToIntersection<T> = (
  T extends any ? (value: T) => void : never
) extends (value: infer I) => void
  ? I
  : never;

type SetupTargetArrayInput<
  TStateSchemas extends Record<string, SetupStateSchema>,
  TTargets extends readonly string[]
> = SetupUnionToIntersection<
  SetupTargetInputForTarget<TStateSchemas, TTargets[number]>
>;

type SetupTargetInputForTarget<
  TStateSchemas extends Record<string, SetupStateSchema>,
  TTarget extends string
> =
  SetupStateSchemaAtTarget<TStateSchemas, TTarget> extends infer TStateSchema
    ? TStateSchema extends SetupStateSchema
      ? SetupTargetInput<TStateSchema>
      : Record<string, unknown>
    : Record<string, unknown>;

type SetupTargetArrayRequiresInput<
  TStateSchemas extends Record<string, SetupStateSchema>,
  TTargets extends readonly string[]
> = true extends {
  [K in TTargets[number]]: RequiresStateInput<
    SetupStateSchemaAtTarget<TStateSchemas, K>
  >;
}[TTargets[number]]
  ? true
  : false;

type SetupTargetArrayInputConfig<
  TStateSchemas extends Record<string, SetupStateSchema>,
  TTargets extends readonly string[],
  TContext extends MachineContext = MachineContext,
  TEvent extends EventObject = EventObject
> =
  SetupTargetArrayRequiresInput<TStateSchemas, TTargets> extends true
    ? {
        input:
          | SetupTargetArrayInput<TStateSchemas, TTargets>
          | ((args: {
              context: TContext;
              event: TEvent;
            }) => SetupTargetArrayInput<TStateSchemas, TTargets>);
      }
    : {
        input?:
          | SetupTargetArrayInput<TStateSchemas, TTargets>
          | ((args: {
              context: TContext;
              event: TEvent;
            }) => SetupTargetArrayInput<TStateSchemas, TTargets>);
      };

type SetupTargetArrayContext<
  TStates extends Record<string, SetupStateSchema>,
  TTargets extends readonly string[],
  TContext
> = Cast<
  SetupUnionToIntersection<
    {
      [K in TTargets[number]]: {
        context: SetupStateContextAtTarget<TStates, K, TContext>;
      };
    }[TTargets[number]]
  >,
  { context: MachineContext }
>['context'];

type SetupTargetArrayContextConfig<
  TTransition,
  TStates extends Record<string, SetupStateSchema>,
  TTargets extends readonly string[],
  TContext extends MachineContext,
  TContextShape = TContext,
  TTargetContextShape = SetupTargetArrayContext<
    TStates,
    TTargets,
    TContextShape
  >,
  TTargetContext extends MachineContext = SetupTargetArrayContext<
    TStates,
    TTargets,
    TContext
  >,
  TPatch = ContextPatch<TContextShape, TTargetContextShape, TTargetContext>,
  TContextValue = TTransition extends {
    context: (...args: infer TArgs) => unknown;
  }
    ? (...args: TArgs) => TPatch
    : TPatch
> = [TContextShape] extends [TTargetContextShape]
  ? { context?: TContextValue }
  : { context: TContextValue };

/**
 * The runtime applies one transition input to every target in a target set.
 * Keep the array's input correlated to its literal targets by requiring the
 * intersection of their direct input types. Widened string arrays remain
 * permissive for compatibility.
 */
type SetupTargetArrayInputConstraint<
  TTransition,
  TStateSchemas extends Record<string, SetupStateSchema>,
  TContext extends MachineContext = MachineContext,
  TEvent extends EventObject = EventObject,
  TContextShape = TContext
> = TTransition extends (...args: infer TArgs) => infer TResult
  ? (
      ...args: TArgs
    ) => TResult &
      SetupTargetArrayInputConstraint<
        TResult,
        TStateSchemas,
        TContext,
        TEvent,
        TContextShape
      >
  : [TTransition] extends [{ target: infer TTargets extends readonly string[] }]
    ? string extends TTargets[number]
      ? unknown
      : [TTargets[number]] extends [never]
        ? unknown
        : KnownSetupStateTarget<TStateSchemas> extends never
          ? unknown
          : Exclude<
                TTargets[number],
                KnownSetupStateTarget<TStateSchemas>
              > extends never
            ? SetupTargetArrayInputConfig<
                TStateSchemas,
                TTargets,
                TContext,
                TEvent
              > &
                SetupTargetArrayContextConfig<
                  TTransition,
                  TStateSchemas,
                  TTargets,
                  TContext,
                  TContextShape
                >
            : never
    : unknown;

type SetupTransitionValueTargetArrayInputConstraint<
  TValue,
  TStateSchemas extends Record<string, SetupStateSchema>,
  TContext extends MachineContext = MachineContext
> = [TValue] extends [readonly unknown[]]
  ? {
      [K in keyof TValue]: TValue[K] &
        SetupTransitionValueTargetArrayInputConstraint<
          TValue[K],
          TStateSchemas,
          TContext
        >;
    }
  : SetupTargetArrayInputConstraint<TValue, TStateSchemas, TContext>;

type SetupTransitionMapTargetArrayInputConstraint<
  TValue,
  TStateSchemas extends Record<string, SetupStateSchema>,
  TContext extends MachineContext = MachineContext
> = [TValue] extends [Record<string, unknown>]
  ? {
      [K in keyof TValue]?: TValue[K] &
        SetupTransitionValueTargetArrayInputConstraint<
          TValue[K],
          TStateSchemas,
          TContext
        >;
    }
  : unknown;

type SetupTransitionPropertyTargetArrayInputConstraint<
  TConfig,
  TKey extends PropertyKey,
  TStateSchemas extends Record<string, SetupStateSchema>,
  TIsMap extends boolean = false,
  TContext extends MachineContext = MachineContext
> = TKey extends keyof TConfig
  ? {
      [K in TKey]?: TConfig[K] &
        (TIsMap extends true
          ? SetupTransitionMapTargetArrayInputConstraint<
              TConfig[K],
              TStateSchemas,
              TContext
            >
          : SetupTransitionValueTargetArrayInputConstraint<
              TConfig[K],
              TStateSchemas,
              TContext
            >);
    }
  : unknown;

type SetupInvokeTargetArrayInputConstraint<
  TInvoke,
  TStateSchemas extends Record<string, SetupStateSchema>,
  TContext extends MachineContext = MachineContext
> = TInvoke extends {
  readonly [createdInvokeConfig]: infer TConfig;
}
  ? {
      readonly [createdInvokeConfig]: TConfig &
        SetupInvokeTargetArrayInputConstraint<TConfig, TStateSchemas, TContext>;
    }
  : [TInvoke] extends [readonly unknown[]]
    ? {
        [K in keyof TInvoke]: TInvoke[K] &
          SetupInvokeTargetArrayInputConstraint<
            TInvoke[K],
            TStateSchemas,
            TContext
          >;
      }
    : [TInvoke] extends [Record<string, unknown>]
      ? SetupTransitionPropertyTargetArrayInputConstraint<
          TInvoke,
          'onDone',
          TStateSchemas,
          false,
          TContext
        > &
          SetupTransitionPropertyTargetArrayInputConstraint<
            TInvoke,
            'onError',
            TStateSchemas,
            false,
            TContext
          > &
          SetupTransitionPropertyTargetArrayInputConstraint<
            TInvoke,
            'onSnapshot',
            TStateSchemas,
            false,
            TContext
          > &
          SetupTransitionPropertyTargetArrayInputConstraint<
            TInvoke,
            'onRejection',
            TStateSchemas,
            false,
            TContext
          > &
          SetupTransitionPropertyTargetArrayInputConstraint<
            TInvoke,
            'onTimeout',
            TStateSchemas,
            false,
            TContext
          >
      : unknown;

type SetupStateNodeTargetArrayInputConstraint<
  TConfig,
  TSiblingStateSchemas extends Record<string, SetupStateSchema>,
  TStateSchema extends SetupStateSchema,
  TChildStateSchemas extends Record<string, SetupStateSchema>,
  TContext extends MachineContext = MachineContext,
  TActiveContext extends MachineContext = ActiveStateContext<
    TStateSchema,
    TContext,
    TContext
  >
> = SetupTransitionPropertyTargetArrayInputConstraint<
  TConfig,
  'on',
  SetupStateTransitionSchemas<TSiblingStateSchemas, TStateSchema>,
  true,
  TActiveContext
> &
  SetupTransitionPropertyTargetArrayInputConstraint<
    TConfig,
    'always',
    SetupStateTransitionSchemas<TSiblingStateSchemas, TStateSchema>,
    false,
    TActiveContext
  > &
  SetupTransitionPropertyTargetArrayInputConstraint<
    TConfig,
    'after',
    SetupStateTransitionSchemas<TSiblingStateSchemas, TStateSchema>,
    true,
    TActiveContext
  > &
  SetupTransitionPropertyTargetArrayInputConstraint<
    TConfig,
    'onDone',
    SetupStateTransitionSchemas<TSiblingStateSchemas, TStateSchema>,
    false,
    TActiveContext
  > &
  SetupTransitionPropertyTargetArrayInputConstraint<
    TConfig,
    'onError',
    SetupStateTransitionSchemas<TSiblingStateSchemas, TStateSchema>,
    false,
    TActiveContext
  > &
  SetupTransitionPropertyTargetArrayInputConstraint<
    TConfig,
    'onTimeout',
    SetupStateTransitionSchemas<TSiblingStateSchemas, TStateSchema>,
    false,
    TActiveContext
  > &
  SetupTransitionPropertyTargetArrayInputConstraint<
    TConfig,
    'choice',
    SetupStateTransitionSchemas<TSiblingStateSchemas, TStateSchema>,
    false,
    TActiveContext
  > &
  (TConfig extends { invoke: infer TInvoke }
    ? {
        invoke?: TConfig['invoke'] &
          SetupInvokeTargetArrayInputConstraint<
            TInvoke,
            SetupStateTransitionSchemas<TSiblingStateSchemas, TStateSchema>,
            TActiveContext
          >;
      }
    : unknown) &
  (TConfig extends {
    states: infer TChildren extends Record<string, unknown>;
  }
    ? {
        states?: {
          [K in keyof TChildren]?: TChildren[K] &
            SetupStateNodeTargetArrayInputConstraint<
              TChildren[K],
              WithRootSetupStateSchemas<
                TChildStateSchemas &
                  SetupStateAncestorContextMarker<TActiveContext>,
                RootSetupStateSchemas<TSiblingStateSchemas>
              >,
              K extends keyof TChildStateSchemas
                ? TChildStateSchemas[K]
                : SetupStateSchema,
              SetupStateChildSchemas<
                K extends keyof TChildStateSchemas
                  ? TChildStateSchemas[K]
                  : SetupStateSchema
              >,
              TActiveContext
            >;
        };
      }
    : unknown);

type ValidateSetupTargetArrayInputs<
  TConfig,
  TRootStateSchemas extends Record<string, SetupStateSchema>,
  TContext extends MachineContext = MachineContext
> = SetupStateNodeTargetArrayInputConstraint<
  TConfig,
  TRootStateSchemas,
  SetupStateSchema,
  TRootStateSchemas,
  TContext
>;

type ValidateSetupStateContracts<
  TConfig,
  TStateSchemas extends Record<string, SetupStateSchema>,
  TContext extends MachineContext = MachineContext
> = ValidateStateTargets<MergeSetupConfig<TConfig, TStateSchemas>> &
  (HasExplicitSetupStateContracts<TStateSchemas> extends true
    ? ValidateSetupHistoryInputs<TConfig, TStateSchemas> &
        ValidateHistoryDefaults<MergeSetupConfig<TConfig, TStateSchemas>> &
        NoInfer<
          ValidateSetupTargetArrayInputs<TConfig, TStateSchemas, TContext>
        >
    : unknown);

type SetupInitialTransitionConfig<
  TStateSchema extends SetupStateSchema,
  TTarget extends string,
  TConfig,
  TContext extends MachineContext,
  TEvent extends EventObject
> =
  Extract<
    SetupConfigInitial<TConfig>,
    { target: TTarget }
  > extends infer TInitial
    ? [TInitial] extends [never]
      ? { target: TTarget } & SetupStateInputConfig<
          SetupStateSchemaForChild<TStateSchema, TTarget>,
          TContext,
          TEvent
        >
      : Omit<TInitial, 'target' | 'input'> & {
          target: TTarget;
        } & SetupStateInputConfig<
            SetupStateSchemaForChild<TStateSchema, TTarget>,
            TContext,
            TEvent
          >
    : never;

type SetupConfigInitial<TConfig> = TConfig extends {
  initial?: infer TInitial;
}
  ? NonNullable<TInitial>
  : never;

type SetupInitialTransition<
  TStateSchema extends SetupStateSchema,
  TTarget extends string = string,
  TConfig = unknown,
  TContext extends MachineContext = MachineContext,
  TEvent extends EventObject = EventObject
> =
  | (RequiresStateInput<
      SetupStateSchemaForChild<TStateSchema, TTarget>
    > extends true
      ? never
      : TTarget)
  | SetupInitialTransitionConfig<
      TStateSchema,
      TTarget,
      TConfig,
      TContext,
      TEvent
    >;

type SetupInitialTransitionForStates<
  TStateSchema extends SetupStateSchema,
  TConfig,
  TContext extends MachineContext,
  TEvent extends EventObject
> = TStateSchema['states'] extends infer TStates extends Record<
  string,
  SetupStateSchema
>
  ? {
      [K in keyof TStates & string]: SetupInitialTransition<
        TStateSchema,
        K,
        TConfig,
        TContext,
        TEvent
      >;
    }[keyof TStates & string]
  : never;

type SetupInitialTransitionForOtherStates<
  TStateSchema extends SetupStateSchema,
  TInitial extends string,
  TContext extends MachineContext,
  TEvent extends EventObject
> = TStateSchema['states'] extends infer TStates extends Record<
  string,
  SetupStateSchema
>
  ? {
      [K in Exclude<keyof TStates & string, TInitial>]: SetupInitialTransition<
        TStateSchema,
        K,
        unknown,
        TContext,
        TEvent
      >;
    }[Exclude<keyof TStates & string, TInitial>]
  : never;

type SetupStateInitial<
  TStateSchema extends SetupStateSchema,
  TContext extends MachineContext,
  TEvent extends EventObject
> = TStateSchema extends { initial: infer TInitial extends string }
  ? RequiresStateInput<
      SetupStateSchemaForChild<TStateSchema, TInitial>
    > extends true
    ? {
        initial:
          | SetupInitialTransition<
              TStateSchema,
              TInitial,
              unknown,
              TContext,
              TEvent
            >
          | SetupInitialTransitionForOtherStates<
              TStateSchema,
              TInitial,
              TContext,
              TEvent
            >;
      }
    : {
        initial?:
          | SetupInitialTransition<
              TStateSchema,
              TInitial,
              unknown,
              TContext,
              TEvent
            >
          | SetupInitialTransitionForOtherStates<
              TStateSchema,
              TInitial,
              TContext,
              TEvent
            >;
      }
  : TStateSchema['states'] extends Record<string, SetupStateSchema>
    ? HasRequiredStateInput<TStateSchema['states']> extends true
      ? {
          initial: SetupInitialTransitionForStates<
            TStateSchema,
            unknown,
            TContext,
            TEvent
          >;
        }
      : {
          initial:
            | string
            | {
                target: string;
                input?: Record<string, unknown>;
              };
        }
    : {
        initial:
          | string
          | {
              target: string;
              input?: Record<string, unknown>;
            };
      };

type SetupStateNodeContract<
  TStateSchema extends SetupStateSchema,
  TConfig,
  TContext extends MachineContext = MachineContext,
  TEvent extends EventObject = EventObject,
  TSiblingStateSchemas extends Record<string, SetupStateSchema> = Record<
    string,
    SetupStateSchema
  >,
  TContextShape = TContext
> = TStateSchema extends { type: infer TType }
  ? TType extends 'atomic'
    ? Omit<TConfig, 'type' | 'states' | 'initial' | 'history' | 'target'> & {
        type?: 'atomic';
        states?: never;
        initial?: never;
        history?: never;
        target?: never;
      }
    : TType extends 'compound'
      ? Omit<TConfig, 'type' | 'initial'> &
          ({ type?: 'compound' } & SetupStateChildrenContract<
            TStateSchema,
            TConfig
          > &
            SetupStateInitial<TStateSchema, TContext, TEvent>)
      : TType extends 'parallel'
        ? Omit<TConfig, 'type' | 'initial'> & {
            type?: 'parallel';
            initial?: never;
            states: NonNullable<
              TConfig extends { states?: infer TStates } ? TStates : unknown
            >;
          }
        : TType extends 'final'
          ? Omit<
              TConfig,
              | 'type'
              | 'states'
              | 'initial'
              | 'history'
              | 'target'
              | 'invoke'
              | 'on'
              | 'always'
              | 'after'
              | 'timeout'
              | 'onTimeout'
              | 'onDone'
              | 'onError'
            > & {
              type?: 'final';
              states?: never;
              initial?: never;
              history?: never;
              target?: never;
              invoke?: never;
              on?: never;
              always?: never;
              after?: never;
              timeout?: never;
              onTimeout?: never;
              onDone?: never;
              onError?: never;
            }
          : TType extends 'history'
            ? SetupHistoryStateContract<
                TStateSchema,
                TConfig,
                TSiblingStateSchemas
              >
            : TType extends 'choice'
              ? Omit<
                  TConfig,
                  | 'type'
                  | 'choice'
                  | 'states'
                  | 'initial'
                  | 'history'
                  | 'target'
                  | 'invoke'
                  | 'on'
                  | 'entry'
                  | 'exit'
                  | 'onDone'
                  | 'onError'
                  | 'after'
                  | 'timeout'
                  | 'onTimeout'
                  | 'always'
                > & {
                  type?: 'choice';
                  choice: Extract<
                    TConfig,
                    { choice: (...args: any[]) => any }
                  > extends { choice: infer TChoice }
                    ? SetupChoiceFunction<
                        TChoice,
                        SetupStateTransitionSchemas<
                          TSiblingStateSchemas,
                          TStateSchema
                        >,
                        TContext,
                        TEvent,
                        TContextShape
                      > &
                        SetupChoiceTargetArrayInputConstraint<
                          TChoice,
                          SetupStateTransitionSchemas<
                            TSiblingStateSchemas,
                            TStateSchema
                          >,
                          TContext,
                          TEvent,
                          TContextShape
                        >
                    : (...args: any[]) => any;
                  states?: never;
                  initial?: never;
                  history?: never;
                  target?: never;
                  invoke?: never;
                  on?: never;
                  entry?: never;
                  exit?: never;
                  onDone?: never;
                  onError?: never;
                  after?: never;
                  timeout?: never;
                  onTimeout?: never;
                  always?: never;
                }
              : TStateSchema extends { history: unknown }
                ? SetupHistoryStateContract<
                    TStateSchema,
                    TConfig,
                    TSiblingStateSchemas
                  >
                : TConfig
  : TConfig;

type SetupHistoryStateContract<
  TStateSchema extends SetupStateSchema,
  TConfig,
  TSiblingStateSchemas extends Record<string, SetupStateSchema>
> = Omit<TConfig, 'type' | 'states' | 'initial' | 'target'> & {
  type?: 'history';
  states?: never;
  initial?: never;
} & (TStateSchema extends {
    target: infer TTarget extends string | readonly [string, ...string[]];
  }
    ? {
        target?:
          | TTarget
          | KnownSetupStateTarget<TSiblingStateSchemas>
          | readonly KnownSetupStateTarget<TSiblingStateSchemas>[];
      }
    : {
        target:
          | KnownSetupStateTarget<TSiblingStateSchemas>
          | readonly KnownSetupStateTarget<TSiblingStateSchemas>[];
      });

type SetupStateChildrenContract<
  TStateSchema extends SetupStateSchema,
  TConfig
> = TStateSchema extends {
  states: Record<string, SetupStateSchema>;
}
  ? {
      states: NonNullable<
        TConfig extends { states?: infer TStates } ? TStates : unknown
      >;
    }
  : {};

type HistoryTargetRequiresInput<
  TSiblingStateSchemas extends Record<string, SetupStateSchema>,
  TTarget extends string | readonly string[]
> = TTarget extends readonly (infer TTargets extends string)[]
  ? true extends {
      [K in TTargets]: RequiresStateInput<
        SetupStateSchemaAtTarget<TSiblingStateSchemas, K>
      >;
    }[TTargets]
    ? true
    : false
  : TTarget extends string
    ? RequiresStateInput<
        SetupStateSchemaAtTarget<TSiblingStateSchemas, TTarget>
      >
    : false;

type SetupHistoryTarget<
  TStateSchema extends SetupStateSchema,
  TConfig
> = TConfig extends {
  target: infer TTarget extends string | readonly [string, ...string[]];
}
  ? TTarget
  : TStateSchema extends {
        target: infer TTarget extends string | readonly [string, ...string[]];
      }
    ? TTarget
    : never;

type ValidateSetupHistoryStateInput<
  TConfig,
  TStateSchema extends SetupStateSchema,
  TSiblingStateSchemas extends Record<string, SetupStateSchema>
> = TStateSchema extends { type: 'history' } | { history: unknown }
  ? SetupHistoryTarget<TStateSchema, TConfig> extends infer TTarget
    ? [TTarget] extends [never]
      ? unknown
      : TTarget extends string | readonly [string, ...string[]]
        ? HistoryTargetRequiresInput<TSiblingStateSchemas, TTarget> extends true
          ? never
          : unknown
        : unknown
    : unknown
  : unknown;

type ValidateSetupHistoryInputs<
  TConfig,
  TStateSchemas extends Record<string, SetupStateSchema>,
  TRootStateSchemas extends Record<string, SetupStateSchema> = TStateSchemas
> = TConfig extends { states: infer TStates extends Record<string, unknown> }
  ? {
      states: {
        [K in keyof TStates & string]: K extends keyof TStateSchemas
          ? TStates[K] &
              ValidateSetupHistoryStateInput<
                TStates[K],
                TStateSchemas[K],
                WithRootSetupStateSchemas<TStateSchemas, TRootStateSchemas>
              > &
              (TStateSchemas[K]['states'] extends Record<
                string,
                SetupStateSchema
              >
                ? ValidateSetupHistoryInputs<
                    TStates[K],
                    TStateSchemas[K]['states'],
                    TRootStateSchemas
                  >
                : unknown)
          : TStates[K];
      };
    }
  : unknown;

type DistributiveOmit<T, K extends keyof any> = T extends any
  ? Omit<T, K>
  : never;

type SetupStateSchemaMetadata<TSetupSchema extends SetupStateSchema> =
  (TSetupSchema extends { type: infer TType } ? { type: TType } : {}) &
    (TSetupSchema extends { id: infer TId } ? { id: TId } : {}) &
    (TSetupSchema extends { initial: infer TInitial }
      ? { initial: TInitial }
      : {}) &
    (TSetupSchema extends { history: infer THistory }
      ? { history: THistory }
      : {}) &
    (TSetupSchema extends { target: infer TTarget }
      ? { target: TTarget }
      : {}) &
    (TSetupSchema extends { route: infer TRoute } ? { route: TRoute } : {});

/**
 * Converts SetupStateSchema to StateSchema with input types included. This
 * allows getInputs() to be strongly typed.
 */
type SetupStateSchemaToStateSchema<TSetupSchema extends SetupStateSchema> = {
  input: StateInput<TSetupSchema>;
  contextSchema: TSetupSchema['schemas'] extends {
    context: infer TContextSchema;
  }
    ? TContextSchema extends StandardSchemaV1
      ? TContextSchema
      : undefined
    : undefined;
  outputSchema: TSetupSchema['schemas'] extends {
    output: infer TOutputSchema;
  }
    ? TOutputSchema extends StandardSchemaV1
      ? TOutputSchema
      : undefined
    : undefined;
  states: TSetupSchema['states'] extends Record<string, SetupStateSchema>
    ? {
        [K in keyof TSetupSchema['states'] &
          string]: SetupStateSchemaToStateSchema<TSetupSchema['states'][K]>;
      }
    : undefined;
} & SetupStateSchemaMetadata<TSetupSchema>;

/** Converts the root setup states config to a StateSchema. */
type SetupStatesToStateSchema<
  TStates extends Record<string, SetupStateSchema>
> = {
  states: {
    [K in keyof TStates & string]: SetupStateSchemaToStateSchema<TStates[K]>;
  };
};

type EmptyStateSchema = {
  input: undefined;
  states: undefined;
};

type StateSchemaInput<
  TConfig extends StateSchema,
  TSetup extends StateSchema
> = TSetup extends { input: infer TInput }
  ? TInput
  : TConfig extends { input: infer TInput }
    ? TInput
    : undefined;

type StateSchemaContextSchema<
  TConfig extends StateSchema,
  TSetup extends StateSchema
> = TSetup extends { contextSchema: infer TContextSchema }
  ? TContextSchema extends StandardSchemaV1
    ? TContextSchema
    : undefined
  : TConfig extends { contextSchema: infer TContextSchema }
    ? TContextSchema extends StandardSchemaV1
      ? TContextSchema
      : undefined
    : undefined;

type StateSchemaOutputSchema<
  TConfig extends StateSchema,
  TSetup extends StateSchema
> = TSetup extends { outputSchema: infer TOutputSchema }
  ? TOutputSchema extends StandardSchemaV1
    ? TOutputSchema
    : undefined
  : TConfig extends { outputSchema: infer TOutputSchema }
    ? TOutputSchema extends StandardSchemaV1
      ? TOutputSchema
      : undefined
    : undefined;

type StateSchemaChild<
  TSetup extends StateSchema,
  K extends string
> = TSetup extends { states: infer TStates }
  ? K extends keyof TStates
    ? Cast<TStates[K], StateSchema>
    : EmptyStateSchema
  : EmptyStateSchema;

type StateMetadataField<
  TConfig,
  TSetup extends StateSchema,
  TKey extends keyof StateSchema
> =
  TConfig extends Record<TKey, infer TValue>
    ? { [K in TKey]: TValue }
    : TSetup extends Record<TKey, infer TValue>
      ? { [K in TKey]: TValue }
      : {};

type MergeStateSchemaMetadata<
  TConfig extends StateSchema,
  TSetup extends StateSchema
> = StateMetadataField<TConfig, TSetup, 'id'> &
  StateMetadataField<TConfig, TSetup, 'route'> &
  StateMetadataField<TConfig, TSetup, 'type'> &
  StateMetadataField<TConfig, TSetup, 'initial'> &
  StateMetadataField<TConfig, TSetup, 'history'> &
  StateMetadataField<TConfig, TSetup, 'target'>;

/** Adds setup-declared topology to authored config for structural validation. */
type MergeSetupConfigState<TConfig, TSetup extends StateSchema> = Omit<
  TConfig,
  'id' | 'route' | 'type' | 'initial' | 'history' | 'target' | 'states'
> &
  StateMetadataField<TConfig, TSetup, 'id'> &
  StateMetadataField<TConfig, TSetup, 'route'> &
  StateMetadataField<TConfig, TSetup, 'type'> &
  StateMetadataField<TConfig, TSetup, 'initial'> &
  StateMetadataField<TConfig, TSetup, 'history'> &
  StateMetadataField<TConfig, TSetup, 'target'> &
  (TConfig extends { states: infer TStates }
    ? TStates extends Record<string, unknown>
      ? {
          states: {
            [K in keyof TStates & string]: MergeSetupConfigState<
              TStates[K],
              StateSchemaChild<TSetup, K>
            >;
          };
        }
      : { states: TStates }
    : {});

type MergeSetupConfig<
  TConfig,
  TStates extends Record<string, SetupStateSchema>
> = MergeSetupConfigState<TConfig, SetupStatesToStateSchema<TStates>>;

type MergeStateSchema<
  TConfig extends StateSchema,
  TSetup extends StateSchema
> = Omit<TConfig, 'contextSchema' | 'input' | 'states'> & {
  contextSchema: StateSchemaContextSchema<TConfig, TSetup>;
  outputSchema: StateSchemaOutputSchema<TConfig, TSetup>;
  input: StateSchemaInput<TConfig, TSetup>;
  states: TConfig extends { states: infer TStates }
    ? TStates extends Record<string, StateSchema>
      ? {
          [K in keyof TStates & string]: MergeStateSchema<
            TStates[K],
            StateSchemaChild<TSetup, K>
          >;
        }
      : undefined
    : undefined;
} & MergeStateSchemaMetadata<TConfig, TSetup>;

type SetupMachineStateSchema<
  TConfig,
  TStateSchemas extends Record<string, SetupStateSchema>
> =
  HasExplicitSetupStateContracts<TStateSchemas> extends true
    ? // `infer` keeps the constraint of the deferred type at `StateSchema`. Without
      // it, TypeScript expands the merge over the whole union of state configs.
      MergeStateSchema<
        Cast<TConfig, StateSchema>,
        SetupStatesToStateSchema<TStateSchemas>
      > extends infer TMerged extends StateSchema
      ? TMerged
      : never
    : Cast<TConfig, StateSchema>;

// Keep inline invoke logic visible to consumers such as @xstate/effect while
// excluding contextual callback types from the emitted state schema.
type PublicInvoke<T> = T extends readonly (infer TEntry)[]
  ? readonly PublicInvoke<TEntry>[]
  : T extends { src: infer TSrc }
    ? { src: TSrc }
    : never;

// Do not use Pick<T, K>: declaration emit embeds the entire inferred T in it.
type PublicStateField<T, K extends PropertyKey> =
  T extends Record<K, infer TValue> ? { [P in K]: TValue } : {};

type PublicStateSchema<T extends StateSchema> = {
  input: T extends { input: infer TInput } ? TInput : undefined;
} & PublicStateField<T, 'id'> &
  PublicStateField<T, 'version'> &
  PublicStateField<T, 'route'> &
  PublicStateField<T, 'type'> &
  PublicStateField<T, 'history'> &
  PublicStateField<T, 'target'> &
  PublicStateField<T, 'initial'> &
  PublicStateField<T, 'contextSchema'> &
  PublicStateField<T, 'outputSchema'> &
  PublicStateField<T, 'internalEvents'> &
  (T extends { invoke: infer TInvoke }
    ? { invoke: PublicInvoke<TInvoke> }
    : {}) &
  (T extends { states: infer TStates extends Record<string, StateSchema> }
    ? { states: { [K in keyof TStates]: PublicStateSchema<TStates[K]> } }
    : {});

/** Machine config without setup-declared state contracts. */
type SetupMachineConfigBase<
  _TStateSchemas extends Record<string, SetupStateSchema>,
  TStateKeys extends string,
  TSchemas extends SetupSchemas,
  TContextSchema extends StandardSchemaV1,
  TEventSchemaMap extends Record<string, StandardSchemaV1>,
  TInternalEventSchemaMap extends Record<string, StandardSchemaV1>,
  TEmittedSchemaMap extends Record<string, StandardSchemaV1>,
  TInputSchema extends StandardSchemaV1,
  TOutputSchema extends StandardSchemaV1,
  TMetaSchema extends StandardSchemaV1,
  TTransitionMetaSchema extends StandardSchemaV1,
  TTagSchema extends StandardSchemaV1,
  TChildrenSchemaMap extends Record<string, StandardSchemaV1>,
  TRejectionSchemaMap extends Record<string, StandardSchemaV1>,
  TContext extends MachineContext,
  TEvent extends EventObject,
  TChildren extends Record<string, AnyActorRef | undefined>,
  TDelays extends string,
  TTag extends string,
  TEmitted extends EventObject,
  TStateMeta extends MetaObject,
  TTransitionMeta extends MetaObject,
  TActionMap extends Sources['actions'],
  TActorMap extends Sources['actors'],
  TGuardMap extends Sources['guards'],
  TDelayMap extends Sources['delays'],
  TSystemRegistry extends SystemRegistry,
  TContextRequired extends boolean,
  TRootDelays extends string = TDelays,
  TRootActionMap extends Sources['actions'] = TActionMap,
  TRootActorMap extends Sources['actors'] = TActorMap,
  TRootGuardMap extends Sources['guards'] = TGuardMap
> = Omit<
  WithInlineRejectionSchemas<
    Next_MachineConfig<
      SetupOrConfigSchema<TSchemas, 'context', TContextSchema>,
      SetupOrConfigSchemaMap<TSchemas, 'events', TEventSchemaMap>,
      SetupOrConfigSchemaMap<
        TSchemas,
        'internalEvents',
        TInternalEventSchemaMap
      >,
      SetupOrConfigSchemaMap<TSchemas, 'emitted', TEmittedSchemaMap>,
      SetupOrConfigSchema<TSchemas, 'input', TInputSchema>,
      SetupOrConfigSchema<TSchemas, 'output', TOutputSchema>,
      SetupOrConfigSchema<TSchemas, 'meta', TMetaSchema>,
      SetupOrConfigSchema<TSchemas, 'transitionMeta', TTransitionMetaSchema>,
      SetupOrConfigSchema<TSchemas, 'tags', TTagSchema>,
      SetupOrConfigSchemaMap<TSchemas, 'children', TChildrenSchemaMap>,
      TContext,
      TEvent,
      TChildren,
      TDelays,
      TTag,
      TActionMap,
      TActorMap,
      TGuardMap,
      TDelayMap,
      TContextRequired,
      TSystemRegistry,
      SetupRejectionSchemas<TSchemas, TRejectionSchemaMap>
    >,
    TRejectionSchemaMap
  >,
  | 'states'
  | 'initial'
  | 'on'
  | 'always'
  | 'invoke'
  | 'actions'
  | 'actors'
  | 'guards'
  | 'delays'
> & {
  actions?: TRootActionMap;
  actors?: TRootActorMap;
  guards?: TRootGuardMap & GuardSourceMap<TContext, TEvent>;
  delays?: {
    [K in TRootDelays | number]?:
      | number
      | (({
          context,
          event,
          stateNode
        }: {
          context: TContext;
          event: TEvent;
          stateNode: AnyStateNode;
        }) => number);
  };
  initial?:
    | string
    | {
        target: string;
        meta?: TTransitionMeta;
        description?: string;
        input?: unknown;
      }
    | undefined;
  on?: StateTransitions<
    UncheckedSetupStateSchemas,
    TContext,
    SetupContextShape<TSchemas, TContextSchema, TContext>,
    TEvent,
    TEmitted,
    TChildren,
    TTransitionMeta,
    TActionMap,
    TActorMap,
    TGuardMap,
    TDelayMap,
    TSystemRegistry,
    undefined,
    SetupStateTarget<UncheckedSetupStateSchemas>,
    KnownSetupStateTarget<UncheckedSetupStateSchemas>,
    SetupRejections<TSchemas, TRejectionSchemaMap>
  >;
  always?: StateTransitionConfigOrTarget<
    UncheckedSetupStateSchemas,
    TContext,
    SetupContextShape<TSchemas, TContextSchema, TContext>,
    TEvent,
    TEvent,
    TEmitted,
    TChildren,
    TTransitionMeta,
    TActionMap,
    TActorMap,
    TGuardMap,
    TDelayMap,
    TSystemRegistry,
    undefined,
    SetupStateTarget<UncheckedSetupStateSchemas>,
    KnownSetupStateTarget<UncheckedSetupStateSchemas>,
    OutputArg<TEvent>['output'],
    SetupRejections<TSchemas, TRejectionSchemaMap>
  >;
  invoke?: SingleOrArray<
    SetupInvokeConfig<
      UncheckedSetupStateSchemas,
      TContext,
      SetupContextShape<TSchemas, TContextSchema, TContext>,
      TEvent,
      TEmitted,
      TChildren,
      TTransitionMeta,
      TActionMap,
      TActorMap,
      TGuardMap,
      TDelayMap,
      TSystemRegistry,
      SetupInput<TSchemas, TInputSchema>,
      SetupRejections<TSchemas, TRejectionSchemaMap>
    >
  >;
  states?: StatesWithInput<
    UncheckedSetupStateSchemas,
    UncheckedSetupStateSchemas,
    TContext,
    SetupContextShape<TSchemas, TContextSchema, TContext>,
    TEvent,
    TChildren,
    TDelays,
    TTag,
    SetupOutput<TSchemas, TOutputSchema>,
    TEmitted,
    TStateMeta,
    TTransitionMeta,
    TActionMap,
    TActorMap,
    TGuardMap,
    TDelayMap,
    TSystemRegistry,
    TStateKeys,
    SetupRejections<TSchemas, TRejectionSchemaMap>
  >;
};

/** Machine config with typed state input */
type SetupMachineConfig<
  TStateSchemas extends Record<string, SetupStateSchema>,
  TStateKeys extends string,
  TSchemas extends SetupSchemas,
  TContextSchema extends StandardSchemaV1,
  TEventSchemaMap extends Record<string, StandardSchemaV1>,
  TInternalEventSchemaMap extends Record<string, StandardSchemaV1>,
  TEmittedSchemaMap extends Record<string, StandardSchemaV1>,
  TInputSchema extends StandardSchemaV1,
  TOutputSchema extends StandardSchemaV1,
  TMetaSchema extends StandardSchemaV1,
  TTransitionMetaSchema extends StandardSchemaV1,
  TTagSchema extends StandardSchemaV1,
  TChildrenSchemaMap extends Record<string, StandardSchemaV1>,
  TRejectionSchemaMap extends Record<string, StandardSchemaV1>,
  TContext extends MachineContext,
  TEvent extends EventObject,
  TChildren extends Record<string, AnyActorRef | undefined>,
  TDelays extends string,
  TTag extends string,
  TEmitted extends EventObject,
  TStateMeta extends MetaObject,
  TTransitionMeta extends MetaObject,
  TActionMap extends Sources['actions'],
  TActorMap extends Sources['actors'],
  TGuardMap extends Sources['guards'],
  TDelayMap extends Sources['delays'],
  TSystemRegistry extends SystemRegistry,
  TContextRequired extends boolean,
  TRootDelays extends string = TDelays,
  TRootActionMap extends Sources['actions'] = TActionMap,
  TRootActorMap extends Sources['actors'] = TActorMap,
  TRootGuardMap extends Sources['guards'] = TGuardMap
> =
  HasExplicitSetupStateContracts<TStateSchemas> extends true
    ? Omit<
        SetupMachineConfigBase<
          TStateSchemas,
          TStateKeys,
          TSchemas,
          TContextSchema,
          TEventSchemaMap,
          TInternalEventSchemaMap,
          TEmittedSchemaMap,
          TInputSchema,
          TOutputSchema,
          TMetaSchema,
          TTransitionMetaSchema,
          TTagSchema,
          TChildrenSchemaMap,
          TRejectionSchemaMap,
          TContext,
          TEvent,
          TChildren,
          TDelays,
          TTag,
          TEmitted,
          TStateMeta,
          TTransitionMeta,
          TActionMap,
          TActorMap,
          TGuardMap,
          TDelayMap,
          TSystemRegistry,
          TContextRequired,
          TRootDelays,
          TRootActionMap,
          TRootActorMap,
          TRootGuardMap
        >,
        'states' | 'initial' | 'on' | 'always' | 'invoke'
      > & {
        initial?:
          | SetupInitialStateKey<TStateSchemas, TStateKeys>
          | RootInitialTransitionWithInput<
              TStateSchemas,
              TContext,
              TEvent,
              TTransitionMeta
            >
          | undefined;
        on?: StateTransitions<
          TStateSchemas,
          TContext,
          SetupContextShape<TSchemas, TContextSchema, TContext>,
          TEvent,
          TEmitted,
          TChildren,
          TTransitionMeta,
          TActionMap,
          TActorMap,
          TGuardMap,
          TDelayMap,
          TSystemRegistry,
          undefined,
          RootSetupStateTarget<TStateSchemas>,
          RootSetupStateTarget<TStateSchemas>,
          SetupRejections<TSchemas, TRejectionSchemaMap>
        >;
        always?: StateTransitionConfigOrTarget<
          TStateSchemas,
          TContext,
          SetupContextShape<TSchemas, TContextSchema, TContext>,
          TEvent,
          TEvent,
          TEmitted,
          TChildren,
          TTransitionMeta,
          TActionMap,
          TActorMap,
          TGuardMap,
          TDelayMap,
          TSystemRegistry,
          undefined,
          RootSetupStateTarget<TStateSchemas>,
          RootSetupStateTarget<TStateSchemas>,
          OutputArg<TEvent>['output'],
          SetupRejections<TSchemas, TRejectionSchemaMap>
        >;
        invoke?: SingleOrArray<
          SetupInvokeConfig<
            RootSetupStateTransitionSchemas<TStateSchemas>,
            TContext,
            SetupContextShape<TSchemas, TContextSchema, TContext>,
            TEvent,
            TEmitted,
            TChildren,
            TTransitionMeta,
            TActionMap,
            TActorMap,
            TGuardMap,
            TDelayMap,
            TSystemRegistry,
            SetupInput<TSchemas, TInputSchema>,
            SetupRejections<TSchemas, TRejectionSchemaMap>
          >
        >;
        states?: StatesWithInput<
          TStateSchemas,
          TStateSchemas,
          TContext,
          SetupContextShape<TSchemas, TContextSchema, TContext>,
          TEvent,
          TChildren,
          TDelays,
          TTag,
          SetupOutput<TSchemas, TOutputSchema>,
          TEmitted,
          TStateMeta,
          TTransitionMeta,
          TActionMap,
          TActorMap,
          TGuardMap,
          TDelayMap,
          TSystemRegistry,
          TStateKeys,
          SetupRejections<TSchemas, TRejectionSchemaMap>
        >;
      }
    : SetupMachineConfigBase<
        TStateSchemas,
        TStateKeys,
        TSchemas,
        TContextSchema,
        TEventSchemaMap,
        TInternalEventSchemaMap,
        TEmittedSchemaMap,
        TInputSchema,
        TOutputSchema,
        TMetaSchema,
        TTransitionMetaSchema,
        TTagSchema,
        TChildrenSchemaMap,
        TRejectionSchemaMap,
        TContext,
        TEvent,
        TChildren,
        TDelays,
        TTag,
        TEmitted,
        TStateMeta,
        TTransitionMeta,
        TActionMap,
        TActorMap,
        TGuardMap,
        TDelayMap,
        TSystemRegistry,
        TContextRequired,
        TRootDelays,
        TRootActionMap,
        TRootActorMap,
        TRootGuardMap
      >;

/** States config type that provides typed input for known states */
type StatesWithInput<
  TRootStateSchemas extends Record<string, SetupStateSchema>,
  TStateSchemas extends Record<string, SetupStateSchema>,
  TContext extends MachineContext,
  TContextShape,
  TEvent extends EventObject,
  TChildren extends Record<string, AnyActorRef | undefined>,
  TDelays extends string,
  TTag extends string,
  TOutput,
  TEmitted extends EventObject,
  TStateMeta extends MetaObject,
  TTransitionMeta extends MetaObject,
  TActionMap extends Sources['actions'],
  TActorMap extends Sources['actors'],
  TGuardMap extends Sources['guards'],
  TDelayMap extends Sources['delays'],
  TSystemRegistry extends SystemRegistry,
  TStateKeys extends string = SetupStateKey<TStateSchemas>,
  TRejection extends EventObject = EventObject
> = {
  [K in TStateKeys]?: StateNodeConfigWithNestedInput<
    StateSchemasWithKeys<TRootStateSchemas, TStateKeys>,
    K extends keyof TStateSchemas ? TStateSchemas[K] : {},
    TContext,
    TContextShape,
    TEvent,
    TChildren,
    TDelays,
    TTag,
    TOutput,
    TEmitted,
    TStateMeta,
    TTransitionMeta,
    TActionMap,
    TActorMap,
    TGuardMap,
    TDelayMap,
    TSystemRegistry,
    TRejection
  >;
};

/** State node config that recursively applies typed input for nested states */
type StateNodeConfigWithNestedInputBase<
  TSiblingStateSchemas extends Record<string, SetupStateSchema>,
  TStateSchema extends SetupStateSchema,
  TContext extends MachineContext,
  TContextShape,
  TEvent extends EventObject,
  TChildren extends Record<string, AnyActorRef | undefined>,
  TDelays extends string,
  TTag extends string,
  TOutput,
  TEmitted extends EventObject,
  TStateMeta extends MetaObject,
  TTransitionMeta extends MetaObject,
  TActionMap extends Sources['actions'],
  TActorMap extends Sources['actors'],
  TGuardMap extends Sources['guards'],
  TDelayMap extends Sources['delays'],
  TSystemRegistry extends SystemRegistry,
  TRejection extends EventObject = EventObject
> = WithNestedStates<
  DistributiveOmit<
    Next_StateNodeConfig<
      ActiveStateContext<TStateSchema, TContext, TContextShape>,
      TEvent,
      TDelays,
      TTag,
      StateOutput<TStateSchema, TOutput>,
      TEmitted,
      TStateMeta,
      TChildren,
      TActionMap,
      TActorMap,
      TGuardMap,
      TDelayMap,
      StateInput<TStateSchema>,
      Record<string, unknown>,
      TSystemRegistry,
      StateCompletionOutput<TStateSchema>,
      TTransitionMeta,
      TRejection
    >,
    | 'on'
    | 'always'
    | 'initial'
    | 'invoke'
    | 'onDone'
    | 'onError'
    | 'onTimeout'
    | 'after'
  > & {
    initial?: TStateSchema['states'] extends Record<string, SetupStateSchema>
      ?
          | SetupStateKey<TStateSchema['states']>
          | (string & {})
          | InitialTransitionWithInput<
              TStateSchema['states'],
              ActiveStateContext<TStateSchema, TContext, TContextShape>,
              TEvent,
              TTransitionMeta
            >
      :
          | string
          | {
              target: string;
              meta?: TTransitionMeta;
              description?: string;
              input?: Record<string, unknown>;
            }
          | undefined;
  } & {
    on?: StateTransitions<
      SetupStateTransitionSchemas<TSiblingStateSchemas, TStateSchema>,
      ActiveStateContext<TStateSchema, TContext, TContextShape>,
      ActiveStateContextShape<TStateSchema, TContextShape>,
      TEvent,
      TEmitted,
      TChildren,
      TTransitionMeta,
      TActionMap,
      TActorMap,
      TGuardMap,
      TDelayMap,
      TSystemRegistry,
      StateInput<TStateSchema>,
      SetupStateTarget<
        SetupStateTransitionSchemas<TSiblingStateSchemas, TStateSchema>
      >,
      KnownSetupStateTarget<
        SetupStateTransitionSchemas<TSiblingStateSchemas, TStateSchema>
      >,
      TRejection
    >;
    always?: StateTransitionConfigOrTarget<
      SetupStateTransitionSchemas<TSiblingStateSchemas, TStateSchema>,
      ActiveStateContext<TStateSchema, TContext, TContextShape>,
      ActiveStateContextShape<TStateSchema, TContextShape>,
      TEvent,
      TEvent,
      TEmitted,
      TChildren,
      TTransitionMeta,
      TActionMap,
      TActorMap,
      TGuardMap,
      TDelayMap,
      TSystemRegistry,
      StateInput<TStateSchema>,
      SetupStateTarget<
        SetupStateTransitionSchemas<TSiblingStateSchemas, TStateSchema>
      >,
      KnownSetupStateTarget<
        SetupStateTransitionSchemas<TSiblingStateSchemas, TStateSchema>
      >,
      OutputArg<TEvent>['output'],
      TRejection
    >;
    invoke?: SingleOrArray<
      SetupInvokeConfig<
        SetupStateTransitionSchemas<TSiblingStateSchemas, TStateSchema>,
        ActiveStateContext<TStateSchema, TContext, TContextShape>,
        ActiveStateContextShape<TStateSchema, TContextShape>,
        TEvent,
        TEmitted,
        TChildren,
        TTransitionMeta,
        TActionMap,
        TActorMap,
        TGuardMap,
        TDelayMap,
        TSystemRegistry,
        StateInput<TStateSchema>,
        TRejection
      >
    >;
    onDone?: StateTransitionConfigOrTarget<
      SetupStateTransitionSchemas<TSiblingStateSchemas, TStateSchema>,
      ActiveStateContext<TStateSchema, TContext, TContextShape>,
      ActiveStateContextShape<TStateSchema, TContextShape>,
      DoneStateEvent<StateCompletionOutput<TStateSchema>>,
      TEvent,
      TEmitted,
      TChildren,
      TTransitionMeta,
      TActionMap,
      TActorMap,
      TGuardMap,
      TDelayMap,
      TSystemRegistry,
      StateInput<TStateSchema>,
      SetupStateTarget<
        SetupStateTransitionSchemas<TSiblingStateSchemas, TStateSchema>
      >,
      KnownSetupStateTarget<
        SetupStateTransitionSchemas<TSiblingStateSchemas, TStateSchema>
      >,
      OutputArg<DoneStateEvent<StateCompletionOutput<TStateSchema>>>['output'],
      TRejection
    >;
    onError?: StateTransitionConfigOrTarget<
      SetupStateTransitionSchemas<TSiblingStateSchemas, TStateSchema>,
      ActiveStateContext<TStateSchema, TContext, TContextShape>,
      ActiveStateContextShape<TStateSchema, TContextShape>,
      ErrorEvent,
      TEvent,
      TEmitted,
      TChildren,
      TTransitionMeta,
      TActionMap,
      TActorMap,
      TGuardMap,
      TDelayMap,
      TSystemRegistry,
      StateInput<TStateSchema>,
      SetupStateTarget<
        SetupStateTransitionSchemas<TSiblingStateSchemas, TStateSchema>
      >,
      KnownSetupStateTarget<
        SetupStateTransitionSchemas<TSiblingStateSchemas, TStateSchema>
      >,
      OutputArg<ErrorEvent>['output'],
      TRejection
    >;
    onTimeout?: StateTransitionConfigOrTarget<
      SetupStateTransitionSchemas<TSiblingStateSchemas, TStateSchema>,
      ActiveStateContext<TStateSchema, TContext, TContextShape>,
      ActiveStateContextShape<TStateSchema, TContextShape>,
      TimeoutEvent,
      TEvent,
      TEmitted,
      TChildren,
      TTransitionMeta,
      TActionMap,
      TActorMap,
      TGuardMap,
      TDelayMap,
      TSystemRegistry,
      StateInput<TStateSchema>,
      SetupStateTarget<
        SetupStateTransitionSchemas<TSiblingStateSchemas, TStateSchema>
      >,
      KnownSetupStateTarget<
        SetupStateTransitionSchemas<TSiblingStateSchemas, TStateSchema>
      >,
      OutputArg<TimeoutEvent>['output'],
      TRejection
    >;
    after?: {
      [K in
        | NoInfer<TDelays>
        | number
        | DelayDurationKey]?: StateTransitionConfigOrTarget<
        SetupStateTransitionSchemas<TSiblingStateSchemas, TStateSchema>,
        ActiveStateContext<TStateSchema, TContext, TContextShape>,
        ActiveStateContextShape<TStateSchema, TContextShape>,
        AfterEvent,
        TEvent,
        TEmitted,
        TChildren,
        TTransitionMeta,
        TActionMap,
        TActorMap,
        TGuardMap,
        TDelayMap,
        TSystemRegistry,
        StateInput<TStateSchema>,
        SetupStateTarget<
          SetupStateTransitionSchemas<TSiblingStateSchemas, TStateSchema>
        >,
        KnownSetupStateTarget<
          SetupStateTransitionSchemas<TSiblingStateSchemas, TStateSchema>
        >,
        OutputArg<AfterEvent>['output'],
        TRejection
      >;
    };
  },
  TStateSchema['states'] extends Record<string, SetupStateSchema>
    ? StatesWithInput<
        SetupStateSchemasWithParentType<
          WithRootSetupStateSchemas<
            TStateSchema['states'] &
              SetupStateAncestorContextMarker<
                ActiveStateContextShape<TStateSchema, TContextShape>
              >,
            RootSetupStateSchemas<TSiblingStateSchemas>
          >,
          TStateSchema extends { type: infer TType extends SetupStateType }
            ? TType
            : never
        >,
        TStateSchema['states'],
        TContext,
        ActiveStateContextShape<TStateSchema, TContextShape>,
        TEvent,
        TChildren,
        TDelays,
        TTag,
        TOutput,
        TEmitted,
        TStateMeta,
        TTransitionMeta,
        TActionMap,
        TActorMap,
        TGuardMap,
        TDelayMap,
        TSystemRegistry,
        SetupStateKey<TStateSchema['states']>,
        TRejection
      >
    : {
        [K in string]?: StateNodeConfigWithNestedInput<
          UncheckedSetupStateSchemas,
          SetupStateSchema,
          TContext,
          ActiveStateContextShape<TStateSchema, TContextShape>,
          TEvent,
          TChildren,
          TDelays,
          TTag,
          TOutput,
          TEmitted,
          TStateMeta,
          TTransitionMeta,
          TActionMap,
          TActorMap,
          TGuardMap,
          TDelayMap,
          TSystemRegistry,
          TRejection
        >;
      }
>;

type StateNodeConfigWithNestedInput<
  TSiblingStateSchemas extends Record<string, SetupStateSchema>,
  TStateSchema extends SetupStateSchema,
  TContext extends MachineContext,
  TContextShape,
  TEvent extends EventObject,
  TChildren extends Record<string, AnyActorRef | undefined>,
  TDelays extends string,
  TTag extends string,
  TOutput,
  TEmitted extends EventObject,
  TStateMeta extends MetaObject,
  TTransitionMeta extends MetaObject,
  TActionMap extends Sources['actions'],
  TActorMap extends Sources['actors'],
  TGuardMap extends Sources['guards'],
  TDelayMap extends Sources['delays'],
  TSystemRegistry extends SystemRegistry,
  TRejection extends EventObject = EventObject
> = SetupStateNodeContract<
  TStateSchema,
  StateNodeConfigWithNestedInputBase<
    TSiblingStateSchemas,
    TStateSchema,
    TContext,
    TContextShape,
    TEvent,
    TChildren,
    TDelays,
    TTag,
    TOutput,
    TEmitted,
    TStateMeta,
    TTransitionMeta,
    TActionMap,
    TActorMap,
    TGuardMap,
    TDelayMap,
    TSystemRegistry,
    TRejection
  >,
  TContext,
  TEvent,
  TSiblingStateSchemas,
  ActiveStateContextShape<TStateSchema, TContextShape>
>;

type StateTransitions<
  TStateSchemas extends Record<string, SetupStateSchema>,
  TContext extends MachineContext,
  TContextShape,
  TEvent extends EventObject,
  TEmitted extends EventObject,
  TChildren extends Record<string, AnyActorRef | undefined>,
  TMeta extends MetaObject,
  TActionMap extends Sources['actions'],
  TActorMap extends Sources['actors'],
  TGuardMap extends Sources['guards'],
  TDelayMap extends Sources['delays'],
  TSystemRegistry extends SystemRegistry,
  TInput = undefined,
  TTarget extends string = SetupStateTarget<TStateSchemas>,
  TKnownTarget extends string = KnownSetupStateTarget<TStateSchemas>,
  TRejection extends EventObject = EventObject
> = {
  [K in EventDescriptor<TEvent>]?: StateTransitionConfigOrTarget<
    TStateSchemas,
    TContext,
    TContextShape,
    ExtractEvent<TEvent, K>,
    TEvent,
    TEmitted,
    TChildren,
    TMeta,
    TActionMap,
    TActorMap,
    TGuardMap,
    TDelayMap,
    TSystemRegistry,
    TInput,
    TTarget,
    TKnownTarget,
    OutputArg<ExtractEvent<TEvent, K>>['output'],
    TRejection
  >;
} & (string extends TEvent['type']
  ? unknown
  : {
      [K in Exclude<
        EventDescriptor<ReservedMachineEvent>,
        EventDescriptor<TEvent>
      >]?: StateTransitionConfigOrTarget<
        TStateSchemas,
        TContext,
        TContextShape,
        ReservedEventFromDescriptor<K>,
        TEvent,
        TEmitted,
        TChildren,
        TMeta,
        TActionMap,
        TActorMap,
        TGuardMap,
        TDelayMap,
        TSystemRegistry,
        TInput,
        TTarget,
        TKnownTarget,
        OutputArg<ReservedEventFromDescriptor<K>>['output'],
        TRejection
      >;
    });

type InvokeDoneEvent<TInvoke> = TInvoke extends {
  onDone?: Next_TransitionConfigOrTarget<
    infer _TContext,
    infer TDoneEvent,
    infer _TEvent,
    infer _TEmitted,
    infer _TActionMap,
    infer _TActorMap,
    infer _TGuardMap,
    infer _TDelayMap,
    infer _TMeta,
    infer _TInput,
    infer _TChildren,
    infer _TRejection
  >;
}
  ? Cast<TDoneEvent, EventObject>
  : DoneActorEvent;

type PlainSetupInvokeConfig<
  TStateSchemas extends Record<string, SetupStateSchema>,
  TContext extends MachineContext,
  TContextShape,
  TEvent extends EventObject,
  TEmitted extends EventObject,
  TChildren extends Record<string, AnyActorRef | undefined>,
  TMeta extends MetaObject,
  TActionMap extends Sources['actions'],
  TActorMap extends Sources['actors'],
  TGuardMap extends Sources['guards'],
  TDelayMap extends Sources['delays'],
  TSystemRegistry extends SystemRegistry,
  TStateInput = undefined,
  TRejection extends EventObject = EventObject
> =
  Next_InvokeConfig<
    TContext,
    TEvent,
    TEmitted,
    TChildren,
    TActionMap,
    TActorMap,
    TGuardMap,
    TDelayMap,
    TMeta,
    TSystemRegistry,
    TStateInput,
    TRejection
  > extends infer TInvoke
    ? TInvoke extends any
      ? DistributiveOmit<
          TInvoke,
          'onDone' | 'onError' | 'onSnapshot' | 'onRejection' | 'onTimeout'
        > & {
          // Inline (unregistered-logic) invoke branches have no function-form
          // `onDone` when actors are registered (see InlineInvokeOnDone), and
          // that must be preserved when rebuilding `onDone` here: when a
          // registered logic value is passed as `src`, TypeScript narrows the
          // invoke union to the matching registered branch plus the inline
          // branch, and contextual typing of `onDone` callbacks (and their
          // per-actor `event.output`) only works if the registered branch
          // provides the union's only call signature.
          onDone?: TInvoke extends {
            onDone?: infer TOnDone;
          }
            ? [
                Extract<NonNullable<TOnDone>, (...args: any[]) => unknown>
              ] extends [never]
              ?
                  | undefined
                  | StateTransitionObjectConfig<
                      TStateSchemas,
                      TContext,
                      TContextShape,
                      DoneActorEvent,
                      TEmitted,
                      TChildren,
                      TMeta,
                      TActionMap,
                      TActorMap,
                      TGuardMap,
                      TDelayMap,
                      TSystemRegistry,
                      false
                    >
              : StateTransitionConfigOrTarget<
                  TStateSchemas,
                  TContext,
                  TContextShape,
                  InvokeDoneEvent<TInvoke>,
                  TEvent,
                  TEmitted,
                  TChildren,
                  TMeta,
                  TActionMap,
                  TActorMap,
                  TGuardMap,
                  TDelayMap,
                  TSystemRegistry,
                  TStateInput,
                  SetupStateTarget<TStateSchemas>,
                  KnownSetupStateTarget<TStateSchemas>,
                  OutputArg<InvokeDoneEvent<TInvoke>>['output'],
                  TRejection
                >
            : never;
          onError?: StateTransitionConfigOrTarget<
            TStateSchemas,
            TContext,
            TContextShape,
            InvokeErrorEvent<TInvoke, TActorMap>,
            TEvent,
            TEmitted,
            TChildren,
            TMeta,
            TActionMap,
            TActorMap,
            TGuardMap,
            TDelayMap,
            TSystemRegistry,
            TStateInput,
            SetupStateTarget<TStateSchemas>,
            KnownSetupStateTarget<TStateSchemas>,
            OutputArg<InvokeErrorEvent<TInvoke, TActorMap>>['output'],
            TRejection
          >;
          onSnapshot?: StateTransitionConfigOrTarget<
            TStateSchemas,
            TContext,
            TContextShape,
            SnapshotEvent<any>,
            TEvent,
            TEmitted,
            TChildren,
            TMeta,
            TActionMap,
            TActorMap,
            TGuardMap,
            TDelayMap,
            TSystemRegistry,
            TStateInput,
            SetupStateTarget<TStateSchemas>,
            KnownSetupStateTarget<TStateSchemas>,
            OutputArg<SnapshotEvent<any>>['output'],
            TRejection
          >;
          onRejection?: StateTransitionConfigOrTarget<
            TStateSchemas,
            TContext,
            TContextShape,
            InvokeRejectionEvent<TInvoke, TActorMap>,
            TEvent,
            TEmitted,
            TChildren,
            TMeta,
            TActionMap,
            TActorMap,
            TGuardMap,
            TDelayMap,
            TSystemRegistry,
            TStateInput,
            SetupStateTarget<TStateSchemas>,
            KnownSetupStateTarget<TStateSchemas>,
            OutputArg<InvokeRejectionEvent<TInvoke, TActorMap>>['output'],
            TRejection
          >;
          onTimeout?: StateTransitionConfigOrTarget<
            TStateSchemas,
            TContext,
            TContextShape,
            TEvent,
            TEvent,
            TEmitted,
            TChildren,
            TMeta,
            TActionMap,
            TActorMap,
            TGuardMap,
            TDelayMap,
            TSystemRegistry,
            TStateInput,
            SetupStateTarget<TStateSchemas>,
            KnownSetupStateTarget<TStateSchemas>,
            OutputArg<TEvent>['output'],
            TRejection
          >;
        }
      : never
    : never;

// Lifecycle handlers are checked by createInvoke, then hidden from the outer
// invoke union so they do not add competing contextual call signatures for raw
// registered sources. The phantom scope lets an inline call infer its state's
// context, input and target schemas from its expected result type.
declare const createdInvoke: unique symbol;

/** @public Type-only scope carried by setup-created invoke configs. */
export interface CreatedInvoke<
  TLogic extends AnyActorLogic,
  TContext extends MachineContext,
  TContextShape,
  TStateSchemas extends Record<string, SetupStateSchema>,
  TStateInput,
  TConfig = unknown,
  TSrc = NoInfer<TLogic>
> {
  src: TSrc;
  readonly [createdInvoke]: {
    context: TContext;
    contextShape: TContextShape;
    states: TStateSchemas;
    input: TStateInput;
    child: NoInfer<{
      id: TConfig extends { id: infer TId } ? TId : undefined;
      ref: ActorRefFrom<TLogic>;
    }>;
  };
  readonly [createdInvokeConfig]: NoInfer<TConfig>;
}

// Outer validators need authored targets and resolved input/context patches.
// Retaining callback arguments here can expose private actor-ref markers in
// consumer declarations, so keep their result data only.
type CreatedInvokeTransitionData<
  TTransition,
  TFallbackTransition = TTransition
> = TTransition extends (...args: any[]) => infer TResult
  ? CreatedInvokeTransitionData<TResult, TFallbackTransition>
  : TTransition extends { to: infer TTo }
    ? CreatedInvokeTransitionData<TTo, TTransition>
    : TTransition extends { target: infer TTarget }
      ? { target: TTarget } & (TTransition extends { input: unknown }
          ? CreatedInvokeTransitionInput<TTransition>
          : CreatedInvokeTransitionInput<TFallbackTransition>) &
          (TTransition extends { context: infer TContext }
            ? {
                context: TContext extends (...args: any[]) => infer TResult
                  ? TResult
                  : TContext;
              }
            : unknown)
      : {};

type CreatedInvokeTransitionInput<TTransition> = TTransition extends {
  input: infer TInput;
}
  ? {
      input: TInput extends (...args: any[]) => infer TResult
        ? TResult
        : TInput;
    }
  : unknown;

type CreatedInvokeValidationConfig<TConfig> = TConfig extends unknown
  ? {
      [K in keyof TConfig as K extends
        | 'id'
        | 'onDone'
        | 'onError'
        | 'onSnapshot'
        | 'onRejection'
        | 'onTimeout'
        ? K
        : never]: K extends 'id'
        ? TConfig[K]
        : CreatedInvokeTransitionData<TConfig[K]>;
    }
  : never;

type CreatedInvokeId<
  TLogic extends AnyActorLogic,
  TChildren
> = string extends keyof TChildren
  ? { id?: string }
  : [keyof TChildren] extends [never]
    ? { id?: string }
    : {
        id: {
          [K in keyof TChildren &
            string]: ActorRefFrom<TLogic> extends NonNullable<TChildren[K]>
            ? K
            : never;
        }[keyof TChildren & string];
      };

// Check the authored id/ref as well as the contextual scope. This also checks
// hoisted helper results, whose scope cannot inherit machine-local children.
type CreatedInvokeChildContract<TChildren> = string extends keyof TChildren
  ? unknown
  : [keyof TChildren] extends [never]
    ? unknown
    : {
        [K in keyof TChildren & string]: {
          id: K;
          ref: NonNullable<TChildren[K]>;
        };
      }[keyof TChildren & string];

type ValidateCreatedInvokeChild<TInvoke, TChildren> = TInvoke extends {
  readonly [createdInvoke]: unknown;
}
  ? {
      readonly [createdInvoke]: {
        child: CreatedInvokeChildContract<TChildren>;
      };
    }
  : TInvoke extends readonly unknown[]
    ? {
        [K in keyof TInvoke]: ValidateCreatedInvokeChild<TInvoke[K], TChildren>;
      }
    : unknown;

type ValidateCreatedInvokeChildren<TConfig, TChildren> = (TConfig extends {
  invoke: infer TInvoke;
}
  ? { invoke?: ValidateCreatedInvokeChild<TInvoke, TChildren> }
  : unknown) &
  (TConfig extends { states: infer TStates }
    ? {
        states?: {
          [K in keyof TStates]: ValidateCreatedInvokeChildren<
            TStates[K],
            TChildren
          >;
        };
      }
    : unknown);

type CreatedInvokeInput<
  TLogic extends AnyActorLogic,
  TArgs,
  TInput = InputFrom<NoInfer<TLogic>>,
  TValue = TInput | ((args: TArgs) => TInput)
> = undefined extends TInput ? { input?: TValue } : { input: TValue };

/** @public An invoke config whose callbacks are checked against its source logic. */
export type CreateInvokeConfig<
  TLogic extends AnyActorLogic,
  TStateSchemas extends Record<string, SetupStateSchema>,
  TContext extends MachineContext,
  TContextShape,
  TEvent extends EventObject,
  TEmitted extends EventObject,
  TChildren extends Record<string, AnyActorRef | undefined>,
  TMeta extends MetaObject,
  TActionMap extends Sources['actions'],
  TActorMap extends Sources['actors'],
  TGuardMap extends Sources['guards'],
  TDelayMap extends Sources['delays'],
  TSystemRegistry extends SystemRegistry,
  TStateInput = undefined,
  TRejection extends EventObject = EventObject
> = CreatedInvokeId<NoInfer<TLogic>, TChildren> &
  CreatedInvokeInput<
    TLogic,
    InvokeInputArgs<
      TContext,
      TEvent,
      TEmitted,
      TChildren,
      TStateInput,
      TSystemRegistry
    >
  > &
  Omit<
    Next_InvokeConfigBase<
      TContext,
      TEvent,
      TEmitted,
      TChildren,
      TActionMap,
      TActorMap,
      TGuardMap,
      TDelayMap,
      TMeta,
      TSystemRegistry,
      DoneActorEvent<OutputFrom<NoInfer<TLogic>>>,
      ErrorActorEvent<ErrorFrom<NoInfer<TLogic>>>,
      TRejection
    >,
    'id' | 'onDone' | 'onError' | 'onSnapshot' | 'onRejection' | 'onTimeout'
  > & {
    src: TLogic;
    schemas?: never;
    onDone?: StateTransitionConfigOrTarget<
      TStateSchemas,
      TContext,
      TContextShape,
      DoneActorEvent<OutputFrom<NoInfer<TLogic>>>,
      TEvent,
      TEmitted,
      TChildren,
      TMeta,
      TActionMap,
      TActorMap,
      TGuardMap,
      TDelayMap,
      TSystemRegistry,
      undefined,
      SetupStateTarget<TStateSchemas>,
      KnownSetupStateTarget<TStateSchemas>,
      OutputArg<DoneActorEvent<OutputFrom<NoInfer<TLogic>>>>['output'],
      TRejection
    >;
    onError?: StateTransitionConfigOrTarget<
      TStateSchemas,
      TContext,
      TContextShape,
      ErrorActorEvent<ErrorFrom<NoInfer<TLogic>>>,
      TEvent,
      TEmitted,
      TChildren,
      TMeta,
      TActionMap,
      TActorMap,
      TGuardMap,
      TDelayMap,
      TSystemRegistry,
      undefined,
      SetupStateTarget<TStateSchemas>,
      KnownSetupStateTarget<TStateSchemas>,
      OutputArg<ErrorActorEvent<ErrorFrom<NoInfer<TLogic>>>>['output'],
      TRejection
    >;
    onSnapshot?: StateTransitionConfigOrTarget<
      TStateSchemas,
      TContext,
      TContextShape,
      SnapshotEvent<SnapshotFrom<NoInfer<TLogic>>>,
      TEvent,
      TEmitted,
      TChildren,
      TMeta,
      TActionMap,
      TActorMap,
      TGuardMap,
      TDelayMap,
      TSystemRegistry,
      undefined,
      SetupStateTarget<TStateSchemas>,
      KnownSetupStateTarget<TStateSchemas>,
      OutputArg<SnapshotEvent<SnapshotFrom<NoInfer<TLogic>>>>['output'],
      TRejection
    >;
    onRejection?: StateTransitionConfigOrTarget<
      TStateSchemas,
      TContext,
      TContextShape,
      RejectionActorEvent<
        RejectionFromLogic<NoInfer<TLogic>>,
        EventFromLogic<NoInfer<TLogic>>
      >,
      TEvent,
      TEmitted,
      TChildren,
      TMeta,
      TActionMap,
      TActorMap,
      TGuardMap,
      TDelayMap,
      TSystemRegistry,
      undefined,
      SetupStateTarget<TStateSchemas>,
      KnownSetupStateTarget<TStateSchemas>,
      OutputArg<
        RejectionActorEvent<
          RejectionFromLogic<NoInfer<TLogic>>,
          EventFromLogic<NoInfer<TLogic>>
        >
      >['output'],
      TRejection
    >;
    onTimeout?: StateTransitionConfigOrTarget<
      TStateSchemas,
      TContext,
      TContextShape,
      ActorTimeoutEvent,
      TEvent,
      TEmitted,
      TChildren,
      TMeta,
      TActionMap,
      TActorMap,
      TGuardMap,
      TDelayMap,
      TSystemRegistry,
      undefined,
      SetupStateTarget<TStateSchemas>,
      KnownSetupStateTarget<TStateSchemas>,
      OutputArg<ActorTimeoutEvent>['output'],
      TRejection
    >;
  };

type AsyncInvokeSchemaOutput<
  TSchema extends StandardSchemaV1,
  TFallback
> = StandardSchemaV1 extends TSchema
  ? TFallback
  : StandardSchemaV1.InferOutput<TSchema>;

/** @public An inline async invoke whose schemas and function determine its actor types. */
export type CreateAsyncInvokeConfig<
  TOutput,
  TInputSchema extends StandardSchemaV1,
  TOutputSchema extends StandardSchemaV1,
  TErrorSchema extends StandardSchemaV1,
  TStateSchemas extends Record<string, SetupStateSchema>,
  TContext extends MachineContext,
  TContextShape,
  TEvent extends EventObject,
  TEmitted extends EventObject,
  TChildren extends Record<string, AnyActorRef | undefined>,
  TMeta extends MetaObject,
  TActionMap extends Sources['actions'],
  TActorMap extends Sources['actors'],
  TGuardMap extends Sources['guards'],
  TDelayMap extends Sources['delays'],
  TSystemRegistry extends SystemRegistry,
  TStateInput = undefined,
  TRejection extends EventObject = EventObject
> = CreatedInvokeId<
  AsyncActorLogic<
    NoInfer<TOutput>,
    AsyncInvokeSchemaOutput<NoInfer<TInputSchema>, NonReducibleUnknown>,
    EventObject,
    AsyncInvokeSchemaOutput<NoInfer<TErrorSchema>, unknown>
  >,
  TChildren
> &
  CreatedInvokeInput<
    AsyncActorLogic<
      unknown,
      AsyncInvokeSchemaOutput<NoInfer<TInputSchema>, NonReducibleUnknown>
    >,
    InvokeInputArgs<
      TContext,
      TEvent,
      TEmitted,
      TChildren,
      TStateInput,
      TSystemRegistry
    >
  > &
  Omit<
    Next_InvokeConfigBase<
      TContext,
      TEvent,
      TEmitted,
      TChildren,
      TActionMap,
      TActorMap,
      TGuardMap,
      TDelayMap,
      TMeta,
      TSystemRegistry,
      [keyof TActorMap & string] extends [never]
        ? DoneActorEvent<any>
        : DoneActorEvent<OutputFrom<TActorMap[keyof TActorMap & string]>>,
      [keyof TActorMap & string] extends [never]
        ? ErrorActorEvent<any>
        : ErrorActorEvent<ErrorFrom<TActorMap[keyof TActorMap & string]>>,
      TRejection
    >,
    'id' | 'onDone' | 'onError' | 'onSnapshot' | 'onRejection' | 'onTimeout'
  > & {
    schemas?: {
      input?: TInputSchema;
      output?: StandardSchemaV1 extends TOutputSchema ? never : TOutputSchema;
      error?: TErrorSchema;
    };
    src: (
      ...args: Parameters<
        AsyncLogicFunction<
          AsyncInvokeSchemaOutput<NoInfer<TOutputSchema>, unknown>,
          AsyncInvokeSchemaOutput<NoInfer<TInputSchema>, NonReducibleUnknown>
        >
      >
    ) => PromiseLike<TOutput>;
    // Resolving OutputArg's conditional here would lock input-dependent async
    // output to unknown before src's return value has been inferred.
    onDone?: StateTransitionConfigOrTarget<
      TStateSchemas,
      TContext,
      TContextShape,
      DoneActorEvent<NoInfer<TOutput>>,
      TEvent,
      TEmitted,
      TChildren,
      TMeta,
      TActionMap,
      TActorMap,
      TGuardMap,
      TDelayMap,
      TSystemRegistry,
      undefined,
      SetupStateTarget<TStateSchemas>,
      KnownSetupStateTarget<TStateSchemas>,
      NoInfer<TOutput>,
      TRejection
    >;
    onError?: NoInfer<
      StateTransitionConfigOrTarget<
        TStateSchemas,
        TContext,
        TContextShape,
        ErrorActorEvent<
          NoInfer<AsyncInvokeSchemaOutput<TErrorSchema, unknown>>
        >,
        TEvent,
        TEmitted,
        TChildren,
        TMeta,
        TActionMap,
        TActorMap,
        TGuardMap,
        TDelayMap,
        TSystemRegistry,
        undefined,
        SetupStateTarget<TStateSchemas>,
        KnownSetupStateTarget<TStateSchemas>,
        OutputArg<
          ErrorActorEvent<
            NoInfer<AsyncInvokeSchemaOutput<TErrorSchema, unknown>>
          >
        >['output'],
        TRejection
      >
    >;
    onSnapshot?: NoInfer<
      StateTransitionConfigOrTarget<
        TStateSchemas,
        TContext,
        TContextShape,
        SnapshotEvent<
          AsyncSnapshot<
            TOutput,
            NoInfer<AsyncInvokeSchemaOutput<TInputSchema, NonReducibleUnknown>>,
            NoInfer<AsyncInvokeSchemaOutput<TErrorSchema, unknown>>
          >
        >,
        TEvent,
        TEmitted,
        TChildren,
        TMeta,
        TActionMap,
        TActorMap,
        TGuardMap,
        TDelayMap,
        TSystemRegistry,
        undefined,
        SetupStateTarget<TStateSchemas>,
        KnownSetupStateTarget<TStateSchemas>,
        OutputArg<
          SnapshotEvent<
            AsyncSnapshot<
              TOutput,
              NoInfer<
                AsyncInvokeSchemaOutput<TInputSchema, NonReducibleUnknown>
              >,
              NoInfer<AsyncInvokeSchemaOutput<TErrorSchema, unknown>>
            >
          >
        >['output'],
        TRejection
      >
    >;
    onTimeout?: StateTransitionConfigOrTarget<
      TStateSchemas,
      TContext,
      TContextShape,
      ActorTimeoutEvent,
      TEvent,
      TEmitted,
      TChildren,
      TMeta,
      TActionMap,
      TActorMap,
      TGuardMap,
      TDelayMap,
      TSystemRegistry,
      undefined,
      SetupStateTarget<TStateSchemas>,
      KnownSetupStateTarget<TStateSchemas>,
      OutputArg<ActorTimeoutEvent>['output'],
      TRejection
    >;
  };

type SetupInvokeConfig<
  TStateSchemas extends Record<string, SetupStateSchema>,
  TContext extends MachineContext,
  TContextShape,
  TEvent extends EventObject,
  TEmitted extends EventObject,
  TChildren extends Record<string, AnyActorRef | undefined>,
  TMeta extends MetaObject,
  TActionMap extends Sources['actions'],
  TActorMap extends Sources['actors'],
  TGuardMap extends Sources['guards'],
  TDelayMap extends Sources['delays'],
  TSystemRegistry extends SystemRegistry,
  TStateInput = undefined,
  TRejection extends EventObject = EventObject
> =
  | (PlainSetupInvokeConfig<
      TStateSchemas,
      TContext,
      TContextShape,
      TEvent,
      TEmitted,
      TChildren,
      TMeta,
      TActionMap,
      TActorMap,
      TGuardMap,
      TDelayMap,
      TSystemRegistry,
      TStateInput,
      TRejection
    > & { readonly [createdInvoke]?: never })
  | {
      readonly [createdInvoke]: {
        context: TContext;
        contextShape: TContextShape;
        states: TStateSchemas extends UncheckedSetupStateSchemas
          ? Record<string, SetupStateSchema>
          : TStateSchemas;
        input: TStateInput;
      };
    };

type InvokeErrorEvent<
  TInvoke,
  TActorMap extends Sources['actors']
> = TInvoke extends { src: infer TSrc }
  ? TSrc extends keyof TActorMap & string
    ? ErrorActorEvent<ErrorFrom<TActorMap[TSrc]>>
    : TSrc extends AnyActorLogic
      ? ErrorActorEvent<ErrorFrom<TSrc>>
      : ErrorActorEvent
  : ErrorActorEvent;

type InvokeRejectionEvent<
  TInvoke,
  TActorMap extends Sources['actors']
> = TInvoke extends { src: infer TSrc }
  ? TSrc extends keyof TActorMap & string
    ? RejectionActorEvent<
        RejectionFromLogic<TActorMap[TSrc]>,
        EventFromLogic<TActorMap[TSrc]>
      >
    : TSrc extends AnyActorLogic
      ? RejectionActorEvent<RejectionFromLogic<TSrc>, EventFromLogic<TSrc>>
      : RejectionActorEvent
  : RejectionActorEvent;

type StateTransitionConfigOrTarget<
  TStateSchemas extends Record<string, SetupStateSchema>,
  TContext extends MachineContext,
  TContextShape,
  TExpressionEvent extends EventObject,
  TEvent extends EventObject,
  TEmitted extends EventObject,
  TChildren extends Record<string, AnyActorRef | undefined>,
  TMeta extends MetaObject,
  TActionMap extends Sources['actions'],
  TActorMap extends Sources['actors'],
  TGuardMap extends Sources['guards'],
  TDelayMap extends Sources['delays'],
  TSystemRegistry extends SystemRegistry,
  TInput = undefined,
  TTarget extends string = SetupStateTarget<TStateSchemas>,
  TKnownTarget extends string = KnownSetupStateTarget<TStateSchemas>,
  TOutput = OutputArg<TExpressionEvent>['output'],
  TRejection extends EventObject = EventObject
> =
  | undefined
  | (StateTransitionObjectConfig<
      TStateSchemas,
      TContext,
      TContextShape,
      TExpressionEvent,
      TEmitted,
      TChildren,
      TMeta,
      TActionMap,
      TActorMap,
      TGuardMap,
      TDelayMap,
      TSystemRegistry,
      true,
      TTarget,
      TKnownTarget
    > & { to?: never })
  | ({
      matches?: EventPayloadPattern<TExpressionEvent>;
      to: StateTransitionFunction<
        TStateSchemas,
        TContext,
        TContextShape,
        TExpressionEvent,
        TEvent,
        TEmitted,
        TChildren,
        TMeta,
        TActionMap,
        TActorMap,
        TGuardMap,
        TDelayMap,
        TSystemRegistry,
        TInput,
        TTarget,
        TKnownTarget,
        TOutput,
        TRejection,
        true
      >;
      target?: never;
      context?: never;
      reenter?: never;
      description?: string;
      meta?: TMeta;
      input?:
        | Record<string, unknown>
        | ((
            args: {
              context: TContext;
              event: TExpressionEvent;
            } & OutputArg<TExpressionEvent>
          ) => Record<string, unknown>);
    } & RemovedTransitionKeys)
  | StateTransitionFunction<
      TStateSchemas,
      TContext,
      TContextShape,
      TExpressionEvent,
      TEvent,
      TEmitted,
      TChildren,
      TMeta,
      TActionMap,
      TActorMap,
      TGuardMap,
      TDelayMap,
      TSystemRegistry,
      TInput,
      TTarget,
      TKnownTarget,
      TOutput,
      TRejection
    >;

type StateTransitionObjectConfig<
  TStateSchemas extends Record<string, SetupStateSchema>,
  TContext extends MachineContext,
  TContextShape,
  TExpressionEvent extends EventObject,
  TEmitted extends EventObject,
  TChildren extends Record<string, AnyActorRef | undefined>,
  TMeta extends MetaObject,
  TActionMap extends Sources['actions'],
  TActorMap extends Sources['actors'],
  TGuardMap extends Sources['guards'],
  TDelayMap extends Sources['delays'],
  TSystemRegistry extends SystemRegistry,
  TAllowContextMapper extends boolean = true,
  TTarget extends string = SetupStateTarget<TStateSchemas>,
  TKnownTarget extends string = KnownSetupStateTarget<TStateSchemas>
> =
  | (StateTransitionResult<
      TStateSchemas,
      TContext,
      TContextShape,
      TMeta,
      TExpressionEvent,
      TEmitted,
      TChildren,
      TActionMap,
      TActorMap,
      TGuardMap,
      TDelayMap,
      TSystemRegistry,
      TAllowContextMapper,
      TTarget,
      TKnownTarget
    > & {
      description?: string;
    } & RemovedTransitionKeys)
  | ({
      target: TTarget[];
      // The inferred target set constrains this patch. Contextual typing uses
      // root context so transitions can leave a source refinement.
      context?: StateTransitionContext<
        TAllowContextMapper,
        TContext,
        TContextShape,
        RootContext<TContextShape>,
        Cast<RootContext<TContext>, MachineContext>,
        TExpressionEvent,
        TChildren,
        TEmitted,
        TActionMap,
        TActorMap,
        TGuardMap,
        TDelayMap,
        TSystemRegistry
      >;
      description?: string;
      reenter?: boolean;
      meta?: TMeta;
      input?:
        | Record<string, unknown>
        | ((
            args: {
              context: TContext;
              event: TExpressionEvent;
            } & OutputArg<TExpressionEvent>
          ) => Record<string, unknown>);
    } & RemovedTransitionKeys);

/**
 * v5 keys that transition objects no longer have. Typing each one as a message
 * makes the compiler print the replacement instead of accepting config that
 * the runtime rejects.
 */
type RemovedTransitionKeys = {
  cond?: '`cond` was removed from transition objects in v6. Use a transition function that returns { target } when the condition passes, or undefined to reject the event.';
  guard?: '`guard` was removed from transition objects in v6. Use a transition function that returns { target } when the condition passes; named guards are available as `guards.name(...)` in its arguments.';
  actions?: '`actions` was removed from transition objects in v6. Use a transition function `(args, enq) => { ... }` and call named actions with `enq(actions.name, params)`.';
};

type StateTransitionContextMapper<
  TContext extends MachineContext,
  TContextShape,
  TTargetContextShape,
  TResolvedTargetContext extends MachineContext,
  TExpressionEvent extends EventObject,
  TChildren extends Record<string, AnyActorRef | undefined>,
  TEmitted extends EventObject,
  TActionMap extends Sources['actions'],
  TActorMap extends Sources['actors'],
  TGuardMap extends Sources['guards'],
  TDelayMap extends Sources['delays'],
  TSystemRegistry extends SystemRegistry
> = (
  args: {
    context: TContext;
    event: TExpressionEvent;
    self: ActorSelf<
      MachineSnapshot<
        TContext,
        AnyEventObject,
        TChildren,
        StateValue,
        string,
        unknown,
        MetaObject,
        StateSchema
      >,
      AnyEventObject,
      TEmitted
    >;
    parent: AnyActorRef | undefined;
    value: StateValue;
    children: TChildren;
    system: SystemRuntime<TSystemRegistry>;
    actions: TActionMap;
    actors: Compute<CallbackActors<TActorMap>>;
    guards: TGuardMap;
    delays: TDelayMap;
  } & OutputArg<TExpressionEvent>
) => ContextPatch<TContextShape, TTargetContextShape, TResolvedTargetContext>;

type StateTransitionContextOrMapper<
  TContext extends MachineContext,
  TContextShape,
  TTargetContextShape,
  TResolvedTargetContext extends MachineContext,
  TExpressionEvent extends EventObject,
  TChildren extends Record<string, AnyActorRef | undefined>,
  TEmitted extends EventObject,
  TActionMap extends Sources['actions'],
  TActorMap extends Sources['actors'],
  TGuardMap extends Sources['guards'],
  TDelayMap extends Sources['delays'],
  TSystemRegistry extends SystemRegistry
> =
  | ContextPatch<TContextShape, TTargetContextShape, TResolvedTargetContext>
  | StateTransitionContextMapper<
      TContext,
      TContextShape,
      TTargetContextShape,
      TResolvedTargetContext,
      TExpressionEvent,
      TChildren,
      TEmitted,
      TActionMap,
      TActorMap,
      TGuardMap,
      TDelayMap,
      TSystemRegistry
    >;

type StateTransitionContext<
  TAllowMapper extends boolean,
  TContext extends MachineContext,
  TContextShape,
  TTargetContextShape,
  TResolvedTargetContext extends MachineContext,
  TExpressionEvent extends EventObject,
  TChildren extends Record<string, AnyActorRef | undefined>,
  TEmitted extends EventObject,
  TActionMap extends Sources['actions'],
  TActorMap extends Sources['actors'],
  TGuardMap extends Sources['guards'],
  TDelayMap extends Sources['delays'],
  TSystemRegistry extends SystemRegistry
> = TAllowMapper extends true
  ? StateTransitionContextOrMapper<
      TContext,
      TContextShape,
      TTargetContextShape,
      TResolvedTargetContext,
      TExpressionEvent,
      TChildren,
      TEmitted,
      TActionMap,
      TActorMap,
      TGuardMap,
      TDelayMap,
      TSystemRegistry
    >
  : ContextPatch<TContextShape, TTargetContextShape, TResolvedTargetContext>;

type StateTransitionFunction<
  TStateSchemas extends Record<string, SetupStateSchema>,
  TContext extends MachineContext,
  TContextShape,
  TExpressionEvent extends EventObject,
  TEvent extends EventObject,
  TEmitted extends EventObject,
  TChildren extends Record<string, AnyActorRef | undefined>,
  TMeta extends MetaObject,
  TActionMap extends Sources['actions'],
  TActorMap extends Sources['actors'],
  TGuardMap extends Sources['guards'],
  TDelayMap extends Sources['delays'],
  TSystemRegistry extends SystemRegistry,
  TInput = undefined,
  TTarget extends string = SetupStateTarget<TStateSchemas>,
  TKnownTarget extends string = KnownSetupStateTarget<TStateSchemas>,
  TOutput = OutputArg<TExpressionEvent>['output'],
  TRejection extends EventObject = EventObject,
  TAllowOmittedInput extends boolean = false
> = (
  args: {
    context: TContext;
    event: TExpressionEvent;
    output: TOutput;
    self: ActorSelf<
      MachineSnapshot<
        TContext,
        TEvent,
        TChildren,
        StateValue,
        string,
        unknown,
        TMeta,
        StateSchema
      >,
      TEvent,
      TEmitted
    >;
    parent: AnyActorRef | undefined;
    value: StateValue;
    children: TChildren;
    system: SystemRuntime<TSystemRegistry>;
    actions: TActionMap;
    actors: Compute<CallbackActors<TActorMap>>;
    guards: TGuardMap;
    delays: TDelayMap;
    input: TInput;
    reject: Reject<TRejection>;
  },
  enq: EnqueueObject<
    TEvent,
    TEmitted,
    TSystemRegistry,
    Compute<CallbackActors<TActorMap>>,
    TChildren
  >
) =>
  | (StateTransitionResult<
      TStateSchemas,
      TContext,
      TContextShape,
      TMeta,
      TExpressionEvent,
      TEmitted,
      TChildren,
      TActionMap,
      TActorMap,
      TGuardMap,
      TDelayMap,
      TSystemRegistry,
      false,
      TTarget,
      TKnownTarget,
      TAllowOmittedInput
    > & {
      reject?: never;
      ensures?: TransitionEnsures<
        Cast<NonNullable<RootContext<TContext>>, MachineContext>,
        TExpressionEvent
      >;
    })
  | void
  | RejectionResult<TRejection>;

type StateTransitionResult<
  TStateSchemas extends Record<string, SetupStateSchema>,
  TContext extends MachineContext,
  TContextShape,
  TMeta extends MetaObject,
  TExpressionEvent extends EventObject,
  TEmitted extends EventObject,
  TChildren extends Record<string, AnyActorRef | undefined>,
  TActionMap extends Sources['actions'],
  TActorMap extends Sources['actors'],
  TGuardMap extends Sources['guards'],
  TDelayMap extends Sources['delays'],
  TSystemRegistry extends SystemRegistry,
  TAllowContextMapper extends boolean,
  TTarget extends string = SetupStateTarget<TStateSchemas>,
  TKnownTarget extends string = KnownSetupStateTarget<TStateSchemas>,
  TAllowOmittedInput extends boolean = false
> =
  | {
      target?: never;
      context?: StateTransitionContext<
        TAllowContextMapper,
        TContext,
        TContextShape,
        TContextShape,
        TContext,
        TExpressionEvent,
        TChildren,
        TEmitted,
        TActionMap,
        TActorMap,
        TGuardMap,
        TDelayMap,
        TSystemRegistry
      >;
      reenter?: boolean;
      meta?: TMeta;
    }
  | {
      [K in TKnownTarget]: {
        target: K;
        reenter?: boolean;
        meta?: TMeta;
      } & SetupStateInputConfig<
        SetupStateSchemaAtTarget<TStateSchemas, K>,
        TContext,
        TExpressionEvent,
        {
          context: TContext;
          event: TExpressionEvent;
        } & OutputArg<TExpressionEvent>,
        TAllowOmittedInput
      > &
        ([TContextShape] extends [
          SetupStateContextAtTarget<TStateSchemas, K, TContextShape>
        ]
          ? {
              context?: StateTransitionContext<
                TAllowContextMapper,
                TContext,
                TContextShape,
                SetupStateContextAtTarget<TStateSchemas, K, TContextShape>,
                SetupStateContextAtTarget<TStateSchemas, K, TContext>,
                TExpressionEvent,
                TChildren,
                TEmitted,
                TActionMap,
                TActorMap,
                TGuardMap,
                TDelayMap,
                TSystemRegistry
              >;
            }
          : {
              context: StateTransitionContext<
                TAllowContextMapper,
                TContext,
                TContextShape,
                SetupStateContextAtTarget<TStateSchemas, K, TContextShape>,
                SetupStateContextAtTarget<TStateSchemas, K, TContext>,
                TExpressionEvent,
                TChildren,
                TEmitted,
                TActionMap,
                TActorMap,
                TGuardMap,
                TDelayMap,
                TSystemRegistry
              >;
            });
    }[TKnownTarget]
  | {
      target: TStateSchemas extends StrictSetupStateTargetsMarker
        ? never
        : Exclude<TTarget, TKnownTarget>;
      context?: StateTransitionContext<
        TAllowContextMapper,
        TContext,
        TContextShape,
        TContextShape,
        TContext,
        TExpressionEvent,
        TChildren,
        TEmitted,
        TActionMap,
        TActorMap,
        TGuardMap,
        TDelayMap,
        TSystemRegistry
      >;
      reenter?: boolean;
      meta?: TMeta;
    };

type ContextPatch<
  TCurrentContext,
  TTargetContext,
  TResolvedTargetContext extends MachineContext
> = Compute<
  Partial<TResolvedTargetContext> &
    Pick<
      TResolvedTargetContext,
      Extract<RequiredContextKeys<TCurrentContext, TTargetContext>, string>
    > & {
      call?: never;
      apply?: never;
      bind?: never;
    }
>;

type RequiredContextKeys<TCurrentContext, TTargetContext> = {
  [K in keyof TTargetContext]-?: K extends keyof TCurrentContext
    ? [TCurrentContext[K]] extends [TTargetContext[K]]
      ? never
      : K
    : K;
}[keyof TTargetContext];

/** Initial transition with typed input based on target state */
type SetupInitialStateKey<
  TStateSchemas extends Record<string, SetupStateSchema>,
  TStateKeys extends string
> = {
  [K in TStateKeys]: K extends keyof TStateSchemas
    ? TStateSchemas[K] extends { type: SetupStateType }
      ? RequiresStateInput<TStateSchemas[K]> extends true
        ? never
        : K
      : K
    : K;
}[TStateKeys];

type InitialTransitionWithInput<
  TStateSchemas extends Record<string, SetupStateSchema>,
  TContext extends MachineContext,
  TEvent extends EventObject,
  TTransitionMeta extends MetaObject
> = {
  [K in keyof TStateSchemas & string]: {
    target: K;
    meta?: TTransitionMeta;
    description?: string;
  } & SetupStateInputConfig<TStateSchemas[K], TContext, TEvent>;
}[keyof TStateSchemas & string];

type RootInitialTransitionWithInput<
  TStateSchemas extends Record<string, SetupStateSchema>,
  TContext extends MachineContext,
  TEvent extends EventObject,
  TTransitionMeta extends MetaObject
> =
  | InitialTransitionWithInput<TStateSchemas, TContext, TEvent, TTransitionMeta>
  | {
      [K in RootSetupStateIdTarget<TStateSchemas>]: {
        target: K;
        meta?: TTransitionMeta;
        description?: string;
      } & SetupStateInputConfig<
        SetupStateSchemaAtTarget<TStateSchemas, K>,
        TContext,
        TEvent
      >;
    }[RootSetupStateIdTarget<TStateSchemas>];

/**
 * Return type of setup()
 *
 * @public
 */
export interface SetupReturn<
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
  TSystemRegistry extends SystemRegistry = SystemRegistry,
  TValidator extends ActorLogicValidator | undefined = undefined
> {
  /** Extends the setup configuration */
  extend<
    const TExtendSchemas extends SetupSchemas = {},
    const TExtendStates extends Record<string, SetupStateSchema> = {},
    TExtendActionMap extends Sources['actions'] = {},
    TExtendActorMap extends Sources['actors'] = {},
    TExtendGuardMap extends Sources['guards'] = {},
    TExtendDelayMap extends Sources['delays'] = {},
    const TExtendValidator extends
      | ActorLogicValidator
      | undefined
      | InheritedValidator = InheritedValidator
  >(
    config: SetupExtensionConfig<
      TSchemas,
      TStates,
      TValidator,
      TSetupActionMap,
      TSetupActorMap,
      TSetupGuardMap,
      TExtendSchemas,
      TExtendStates,
      TExtendActionMap,
      TExtendActorMap,
      TExtendGuardMap,
      TExtendDelayMap,
      TExtendValidator
    >
  ): SetupReturn<
    MergeSetupStateSchemas<TStates, TExtendStates>,
    MergeSetupExtensionSchemas<TSchemas, TExtendSchemas>,
    MergeSourceMaps<TSetupActionMap, TExtendActionMap>,
    MergeSourceMaps<TSetupActorMap, TExtendActorMap>,
    MergeSourceMaps<TSetupGuardMap, TExtendGuardMap>,
    MergeSourceMaps<TSetupDelayMap, TExtendDelayMap>,
    TSetupDelays | Extract<keyof TExtendDelayMap, string>,
    TSystemRegistry,
    ResolveExtendedValidator<TValidator, TExtendValidator>
  >;

  /** Infers async output from src when no output schema is declared. */
  createInvoke<
    TOutput,
    TContext extends SetupContext<TSchemas, StandardSchemaV1>,
    const TInputSchema extends StandardSchemaV1 = StandardSchemaV1,
    const TErrorSchema extends StandardSchemaV1 = StandardSchemaV1,
    TContextShape = SetupContextShape<TSchemas, StandardSchemaV1, TContext>,
    TStateSchemas extends Record<string, SetupStateSchema> = TStates,
    TStateInput = undefined,
    const TConfig = unknown
  >(
    config: TConfig &
      CreateAsyncInvokeConfig<
        TOutput,
        TInputSchema,
        StandardSchemaV1,
        TErrorSchema,
        TStateSchemas,
        TContext,
        TContextShape,
        SetupEvents<TSchemas, Record<string, StandardSchemaV1>>,
        SetupEmitted<TSchemas, Record<string, StandardSchemaV1>>,
        SetupChildren<TSchemas, Record<string, StandardSchemaV1>>,
        SetupTransitionMeta<TSchemas, StandardSchemaV1, StandardSchemaV1>,
        SetupActions<TSchemas, TSetupActionMap>,
        TSetupActorMap,
        SetupGuards<TSchemas, TSetupGuardMap>,
        TSetupDelayMap,
        TSystemRegistry,
        TStateInput,
        RejectionsFromConfig<{ schemas: TSchemas }>
      >,
    ...check: unknown extends TConfig
      ? []
      : [TConfig] extends [
            NoInfer<
              CreateAsyncInvokeConfig<
                TOutput,
                TInputSchema,
                StandardSchemaV1,
                TErrorSchema,
                TStateSchemas,
                TContext,
                TContextShape,
                SetupEvents<TSchemas, Record<string, StandardSchemaV1>>,
                SetupEmitted<TSchemas, Record<string, StandardSchemaV1>>,
                SetupChildren<TSchemas, Record<string, StandardSchemaV1>>,
                SetupTransitionMeta<
                  TSchemas,
                  StandardSchemaV1,
                  StandardSchemaV1
                >,
                SetupActions<TSchemas, TSetupActionMap>,
                TSetupActorMap,
                SetupGuards<TSchemas, TSetupGuardMap>,
                TSetupDelayMap,
                TSystemRegistry,
                TStateInput,
                RejectionsFromConfig<{ schemas: TSchemas }>
              >
            > &
              ValidateSystemInvoke<
                Omit<TConfig, 'src'> & {
                  src: AsyncActorLogic<
                    AsyncInvokeSchemaOutput<StandardSchemaV1, TOutput>,
                    AsyncInvokeSchemaOutput<TInputSchema, NonReducibleUnknown>,
                    EventObject,
                    AsyncInvokeSchemaOutput<TErrorSchema, unknown>
                  >;
                },
                TSystemRegistry,
                TSetupActorMap
              >
          ]
        ? []
        : [invalidConfig: never]
  ): CreatedInvoke<
    AsyncActorLogic<
      AsyncInvokeSchemaOutput<StandardSchemaV1, TOutput>,
      AsyncInvokeSchemaOutput<TInputSchema, NonReducibleUnknown>,
      EventObject,
      AsyncInvokeSchemaOutput<TErrorSchema, unknown>
    >,
    TContext,
    TContextShape,
    TStateSchemas,
    TStateInput,
    CreatedInvokeValidationConfig<TConfig>
  >;

  /** Creates a typed inline invoke. Keep the call inline to infer its state scope. */
  createInvoke<
    TContext extends SetupContext<TSchemas, StandardSchemaV1>,
    const TInputSchema extends StandardSchemaV1 = StandardSchemaV1,
    const TOutputSchema extends StandardSchemaV1 = StandardSchemaV1,
    const TErrorSchema extends StandardSchemaV1 = StandardSchemaV1,
    TContextShape = SetupContextShape<TSchemas, StandardSchemaV1, TContext>,
    TStateSchemas extends Record<string, SetupStateSchema> = TStates,
    TStateInput = undefined,
    const TConfig = unknown
  >(
    config: TConfig &
      CreateAsyncInvokeConfig<
        StandardSchemaV1.InferOutput<TOutputSchema>,
        TInputSchema,
        TOutputSchema,
        TErrorSchema,
        TStateSchemas,
        TContext,
        TContextShape,
        SetupEvents<TSchemas, Record<string, StandardSchemaV1>>,
        SetupEmitted<TSchemas, Record<string, StandardSchemaV1>>,
        SetupChildren<TSchemas, Record<string, StandardSchemaV1>>,
        SetupTransitionMeta<TSchemas, StandardSchemaV1, StandardSchemaV1>,
        SetupActions<TSchemas, TSetupActionMap>,
        TSetupActorMap,
        SetupGuards<TSchemas, TSetupGuardMap>,
        TSetupDelayMap,
        TSystemRegistry,
        TStateInput,
        RejectionsFromConfig<{ schemas: TSchemas }>
      > & { schemas: { output: TOutputSchema } },
    ...check: unknown extends TConfig
      ? []
      : [TConfig] extends [
            NoInfer<
              CreateAsyncInvokeConfig<
                StandardSchemaV1.InferOutput<TOutputSchema>,
                TInputSchema,
                TOutputSchema,
                TErrorSchema,
                TStateSchemas,
                TContext,
                TContextShape,
                SetupEvents<TSchemas, Record<string, StandardSchemaV1>>,
                SetupEmitted<TSchemas, Record<string, StandardSchemaV1>>,
                SetupChildren<TSchemas, Record<string, StandardSchemaV1>>,
                SetupTransitionMeta<
                  TSchemas,
                  StandardSchemaV1,
                  StandardSchemaV1
                >,
                SetupActions<TSchemas, TSetupActionMap>,
                TSetupActorMap,
                SetupGuards<TSchemas, TSetupGuardMap>,
                TSetupDelayMap,
                TSystemRegistry,
                TStateInput,
                RejectionsFromConfig<{ schemas: TSchemas }>
              >
            > &
              ValidateSystemInvoke<
                Omit<TConfig, 'src'> & {
                  src: AsyncActorLogic<
                    StandardSchemaV1.InferOutput<TOutputSchema>,
                    AsyncInvokeSchemaOutput<TInputSchema, NonReducibleUnknown>,
                    EventObject,
                    AsyncInvokeSchemaOutput<TErrorSchema, unknown>
                  >;
                },
                TSystemRegistry,
                TSetupActorMap
              >
          ]
        ? []
        : [invalidConfig: never]
  ): CreatedInvoke<
    AsyncActorLogic<
      StandardSchemaV1.InferOutput<TOutputSchema>,
      AsyncInvokeSchemaOutput<TInputSchema, NonReducibleUnknown>,
      EventObject,
      AsyncInvokeSchemaOutput<TErrorSchema, unknown>
    >,
    TContext,
    TContextShape,
    TStateSchemas,
    TStateInput,
    CreatedInvokeValidationConfig<TConfig>
  >;

  /** Creates an invoke from a registered actor source. */
  createInvoke<
    TSrc extends keyof TSetupActorMap & string,
    TContext extends SetupContext<TSchemas, StandardSchemaV1> = SetupContext<
      TSchemas,
      StandardSchemaV1
    >,
    TContextShape = SetupContextShape<TSchemas, StandardSchemaV1, TContext>,
    TStateSchemas extends Record<string, SetupStateSchema> = TStates,
    TStateInput = undefined,
    const TConfig = unknown
  >(
    config: TConfig &
      Omit<
        CreateInvokeConfig<
          TSetupActorMap[TSrc],
          TStateSchemas,
          TContext,
          TContextShape,
          SetupEvents<TSchemas, Record<string, StandardSchemaV1>>,
          SetupEmitted<TSchemas, Record<string, StandardSchemaV1>>,
          SetupChildren<TSchemas, Record<string, StandardSchemaV1>>,
          SetupTransitionMeta<TSchemas, StandardSchemaV1, StandardSchemaV1>,
          SetupActions<TSchemas, TSetupActionMap>,
          TSetupActorMap,
          SetupGuards<TSchemas, TSetupGuardMap>,
          TSetupDelayMap,
          TSystemRegistry,
          TStateInput
        >,
        'src'
      > & { src: TSrc },
    ...check: unknown extends TConfig
      ? []
      : [TConfig] extends [
            NoInfer<
              Omit<
                CreateInvokeConfig<
                  TSetupActorMap[TSrc],
                  TStateSchemas,
                  TContext,
                  TContextShape,
                  SetupEvents<TSchemas, Record<string, StandardSchemaV1>>,
                  SetupEmitted<TSchemas, Record<string, StandardSchemaV1>>,
                  SetupChildren<TSchemas, Record<string, StandardSchemaV1>>,
                  SetupTransitionMeta<
                    TSchemas,
                    StandardSchemaV1,
                    StandardSchemaV1
                  >,
                  SetupActions<TSchemas, TSetupActionMap>,
                  TSetupActorMap,
                  SetupGuards<TSchemas, TSetupGuardMap>,
                  TSetupDelayMap,
                  TSystemRegistry,
                  TStateInput
                >,
                'src'
              > & { src: TSrc }
            > &
              ValidateSystemInvoke<TConfig, TSystemRegistry, TSetupActorMap>
          ]
        ? []
        : [invalidConfig: never]
  ): CreatedInvoke<
    TSetupActorMap[TSrc],
    TContext,
    TContextShape,
    TStateSchemas,
    TStateInput,
    CreatedInvokeValidationConfig<TConfig>,
    TSrc
  >;

  /** Creates an invoke from actor logic with its existing source types. */
  createInvoke<
    TLogic extends AnyActorLogic,
    TContext extends SetupContext<TSchemas, StandardSchemaV1>,
    TContextShape = SetupContextShape<TSchemas, StandardSchemaV1, TContext>,
    TStateSchemas extends Record<string, SetupStateSchema> = TStates,
    TStateInput = undefined,
    const TConfig = unknown
  >(
    config: TConfig &
      CreateInvokeConfig<
        TLogic,
        TStateSchemas,
        TContext,
        TContextShape,
        SetupEvents<TSchemas, Record<string, StandardSchemaV1>>,
        SetupEmitted<TSchemas, Record<string, StandardSchemaV1>>,
        SetupChildren<TSchemas, Record<string, StandardSchemaV1>>,
        SetupTransitionMeta<TSchemas, StandardSchemaV1, StandardSchemaV1>,
        SetupActions<TSchemas, TSetupActionMap>,
        TSetupActorMap,
        SetupGuards<TSchemas, TSetupGuardMap>,
        TSetupDelayMap,
        TSystemRegistry,
        TStateInput,
        RejectionsFromConfig<{ schemas: TSchemas }>
      >,
    ...check: unknown extends TConfig
      ? []
      : [TConfig] extends [
            NoInfer<
              CreateInvokeConfig<
                TLogic,
                TStateSchemas,
                TContext,
                TContextShape,
                SetupEvents<TSchemas, Record<string, StandardSchemaV1>>,
                SetupEmitted<TSchemas, Record<string, StandardSchemaV1>>,
                SetupChildren<TSchemas, Record<string, StandardSchemaV1>>,
                SetupTransitionMeta<
                  TSchemas,
                  StandardSchemaV1,
                  StandardSchemaV1
                >,
                SetupActions<TSchemas, TSetupActionMap>,
                TSetupActorMap,
                SetupGuards<TSchemas, TSetupGuardMap>,
                TSetupDelayMap,
                TSystemRegistry,
                TStateInput,
                RejectionsFromConfig<{ schemas: TSchemas }>
              >
            > &
              ValidateSystemInvoke<TConfig, TSystemRegistry, TSetupActorMap>
          ]
        ? []
        : [invalidConfig: never]
  ): CreatedInvoke<
    TLogic,
    TContext,
    TContextShape,
    TStateSchemas,
    TStateInput,
    CreatedInvokeValidationConfig<TConfig>
  >;

  /** Creates a state machine with the setup configuration */
  createMachine<
    TContextSchema extends StandardSchemaV1 = StandardSchemaV1,
    const TEventSchemaMap extends Record<string, StandardSchemaV1> = Record<
      string,
      StandardSchemaV1
    >,
    const TInternalEventSchemaMap extends Record<string, StandardSchemaV1> = {},
    const TReplySchemaMap extends Record<string, StandardSchemaV1> = {},
    TEmittedSchemaMap extends Record<string, StandardSchemaV1> = Record<
      string,
      StandardSchemaV1
    >,
    TInputSchema extends StandardSchemaV1 = StandardSchemaV1,
    TOutputSchema extends StandardSchemaV1 = StandardSchemaV1,
    TMetaSchema extends StandardSchemaV1 = StandardSchemaV1,
    TTransitionMetaSchema extends StandardSchemaV1 = TMetaSchema,
    TTagSchema extends StandardSchemaV1 = StandardSchemaV1,
    const TChildrenSchemaMap extends Record<string, StandardSchemaV1> = Record<
      string,
      StandardSchemaV1
    >,
    const TInlineSchemas extends SetupSchemas = {},
    const TActionSchemaMap extends ActionSchemas = {},
    const TGuardSchemaMap extends GuardSchemas = {},
    _TEvent extends EventObject = EventObject,
    TActor extends ProvidedActor = ProvidedActor,
    TActionMap extends Sources['actions'] = {},
    TActorMap extends Sources['actors'] = {},
    TGuardMap extends Sources['guards'] = {},
    TDelayMap extends Sources['delays'] = {},
    TDelays extends string = Extract<keyof TDelayMap, string>,
    TTag extends SetupTags<TSchemas, TTagSchema> = SetupTags<
      TSchemas,
      TTagSchema
    >,
    _TInput = unknown,
    const TStateKeys extends string = SetupStateKey<TStates>,
    const TConfig extends SetupMachineConfig<
      TStates,
      TStateKeys,
      TSchemas,
      TContextSchema,
      TEventSchemaMap,
      TInternalEventSchemaMap,
      TEmittedSchemaMap,
      TInputSchema,
      TOutputSchema,
      TMetaSchema,
      TTransitionMetaSchema,
      TTagSchema,
      TChildrenSchemaMap,
      SetupSchemaMap<TInlineSchemas, 'rejections'>,
      SetupContext<TSchemas, TContextSchema>,
      | SetupEvents<
          TSchemas,
          TEventSchemaMap,
          TInternalEventSchemaMap,
          TReplySchemaMap
        >
      | ChildCompletionEvents<
          Cast<
            MergeChildren<SetupChildren<TSchemas, TChildrenSchemaMap>, TActor>,
            Record<string, AnyActorRef | undefined>
          >
        >,
      Cast<
        MergeChildren<SetupChildren<TSchemas, TChildrenSchemaMap>, TActor>,
        Record<string, AnyActorRef | undefined>
      >,
      TSetupDelays | TDelays,
      TTag,
      SetupEmitted<TSchemas, TEmittedSchemaMap>,
      SetupMeta<TSchemas, TMetaSchema>,
      SetupTransitionMeta<TSchemas, TMetaSchema, TTransitionMetaSchema>,
      MergeSourceMaps<
        SetupActions<TSchemas, TSetupActionMap>,
        MergeSourceMaps<InferActions<TActionSchemaMap>, TActionMap>
      >,
      MergeSourceMaps<TSetupActorMap, TActorMap>,
      MergeSourceMaps<
        SetupGuards<TSchemas, TSetupGuardMap>,
        MergeSourceMaps<InferGuards<TGuardSchemaMap>, TGuardMap>
      >,
      MergeSourceMaps<TSetupDelayMap, TDelayMap>,
      TSystemRegistry,
      SetupContextRequired<TSchemas, TContextSchema>,
      TDelays,
      TActionMap,
      TActorMap,
      TGuardMap
    > = SetupMachineConfig<
      TStates,
      TStateKeys,
      TSchemas,
      TContextSchema,
      TEventSchemaMap,
      TInternalEventSchemaMap,
      TEmittedSchemaMap,
      TInputSchema,
      TOutputSchema,
      TMetaSchema,
      TTransitionMetaSchema,
      TTagSchema,
      TChildrenSchemaMap,
      SetupSchemaMap<TInlineSchemas, 'rejections'>,
      SetupContext<TSchemas, TContextSchema>,
      | SetupEvents<
          TSchemas,
          TEventSchemaMap,
          TInternalEventSchemaMap,
          TReplySchemaMap
        >
      | ChildCompletionEvents<
          Cast<
            MergeChildren<SetupChildren<TSchemas, TChildrenSchemaMap>, TActor>,
            Record<string, AnyActorRef | undefined>
          >
        >,
      Cast<
        MergeChildren<SetupChildren<TSchemas, TChildrenSchemaMap>, TActor>,
        Record<string, AnyActorRef | undefined>
      >,
      TSetupDelays | TDelays,
      TTag,
      SetupEmitted<TSchemas, TEmittedSchemaMap>,
      SetupMeta<TSchemas, TMetaSchema>,
      SetupTransitionMeta<TSchemas, TMetaSchema, TTransitionMetaSchema>,
      MergeSourceMaps<
        SetupActions<TSchemas, TSetupActionMap>,
        MergeSourceMaps<InferActions<TActionSchemaMap>, TActionMap>
      >,
      MergeSourceMaps<TSetupActorMap, TActorMap>,
      MergeSourceMaps<
        SetupGuards<TSchemas, TSetupGuardMap>,
        MergeSourceMaps<InferGuards<TGuardSchemaMap>, TGuardMap>
      >,
      MergeSourceMaps<TSetupDelayMap, TDelayMap>,
      TSystemRegistry,
      SetupContextRequired<TSchemas, TContextSchema>,
      TDelays,
      TActionMap,
      TActorMap,
      TGuardMap
    >
  >(
    config: {
      schemas?: TInlineSchemas & {
        events?: TEventSchemaMap;
        internalEvents?: TInternalEventSchemaMap;
        replies?: TReplySchemaMap;
        context?: TContextSchema;
        emitted?: TEmittedSchemaMap;
        actions?: TActionSchemaMap;
        guards?: TGuardSchemaMap;
        input?: TInputSchema;
        output?: TOutputSchema;
        meta?: TMetaSchema;
        transitionMeta?: TTransitionMetaSchema;
        tags?: TTagSchema;
        children?: TChildrenSchemaMap;
      } & ([TValidator] extends [ActorLogicValidator]
          ? ValidateSetupSchemas<
              InlineMachineSchemas<
                TContextSchema,
                TEventSchemaMap,
                TInternalEventSchemaMap,
                TEmittedSchemaMap,
                TActionSchemaMap,
                TGuardSchemaMap,
                TInputSchema,
                TOutputSchema,
                TMetaSchema,
                TTransitionMetaSchema,
                TTagSchema,
                TChildrenSchemaMap,
                SetupSchemaMap<TInlineSchemas, 'rejections'>
              >
            >
          : unknown);
      actions?: TActionMap;
      actors?: TActorMap;
      guards?: TGuardMap;
      delays?: TDelayMap;
      states?: Record<TStateKeys, unknown>;
    } & TConfig &
      SourceOverrideContracts<
        SetupActions<TSchemas, TSetupActionMap>,
        TSetupActorMap,
        SetupGuards<TSchemas, TSetupGuardMap>,
        TActionMap,
        TActorMap,
        TGuardMap
      > &
      RuntimeValidationConstraint<
        NoInfer<MachineConfigSchemas<TConfig>>,
        NoInfer<MachineConfigStates<TConfig>>,
        TValidator
      > &
      ValidateSetupDelayReferences<TConfig, TSetupDelays> &
      ValidateSetupStateContracts<
        TConfig,
        TStates,
        SetupContext<TSchemas, TContextSchema>
      > &
      NoInfer<
        ValidateCreatedInvokeChildren<
          TConfig,
          MergeChildren<SetupChildren<TSchemas, TChildrenSchemaMap>, TActor>
        >
      > &
      ValidateEventDescriptors<
        TConfig,
        NoInfer<
          SetupEvents<
            TSchemas,
            TEventSchemaMap,
            TInternalEventSchemaMap,
            TReplySchemaMap
          >
        >
      > &
      ValidateRegistryKeys<
        TConfig,
        TSystemRegistry,
        MergeSourceMaps<TSetupActorMap, TActorMap>
      > &
      ValidateInvokeInputs<
        TConfig,
        MergeSourceMaps<TSetupActorMap, TActorMap>
      > &
      ValidateVersionedMachineId<TConfig>
  ): [TConfig] extends [never]
    ? AnyStateMachine
    : StateMachine<
        SetupContext<TSchemas, TContextSchema>,
        | SetupEvents<
            TSchemas,
            TEventSchemaMap,
            TInternalEventSchemaMap,
            TReplySchemaMap
          >
        | ([
            RoutableStateId<SetupMachineStateSchema<TConfig, TStates>>
          ] extends [never]
            ? never
            : RouteEvent<`${RoutableStateId<SetupMachineStateSchema<TConfig, TStates>>}`>),
        Cast<
          MergeChildren<SetupChildren<TSchemas, TChildrenSchemaMap>, TActor> &
            InferredInvokeChildren<
              TConfig,
              MergeSourceMaps<TSetupActorMap, TActorMap>
            >,
          Record<string, AnyActorRef | undefined>
        >,
        StateValueFromStateSchema<SetupMachineStateSchema<TConfig, TStates>>,
        TTag & string,
        SetupInput<TSchemas, TInputSchema>,
        SetupOrConfigOutput<TSchemas, TOutputSchema, TConfig, TStates>,
        SetupEmitted<TSchemas, TEmittedSchemaMap>,
        SetupMeta<TSchemas, TMetaSchema>,
        PublicStateSchema<SetupMachineStateSchema<TConfig, TStates>> & {
          schemas: MergedSetupSchemas<SetupConfigSchemas<TConfig>, TSchemas>;
        },
        MergeSourceMaps<
          SetupActions<TSchemas, TSetupActionMap>,
          MergeSourceMaps<InferActions<TActionSchemaMap>, TActionMap>
        >,
        MergeSourceMaps<TSetupActorMap, TActorMap>,
        MergeSourceMaps<
          SetupGuards<TSchemas, TSetupGuardMap>,
          MergeSourceMaps<InferGuards<TGuardSchemaMap>, TGuardMap>
        >,
        DelayMapFromNames<
          TSetupDelays | TDelays,
          MergeSourceMaps<TSetupDelayMap, TDelayMap>
        >,
        SetupInternalEvents<TSchemas, TInternalEventSchemaMap>,
        SetupTransitionMeta<TSchemas, TMetaSchema, TTransitionMetaSchema>,
        string extends keyof TSystemRegistry ? {} : TSystemRegistry
      > &
        MachineIdentity<TConfig>;

  /**
   * Creates a state node config bound to a specific setup-declared state,
   * addressed by a dotted path (e.g. `'loading'` or `'parent.child'`). The
   * addressed state's own `input` schema is typed inside `entry`/`exit` args.
   */
  createStateConfig<
    const TPath extends StatePaths<TStates>,
    const TConfig extends SetupStateNodeConfig<
      StrictSetupStateSchemas<
        ResolveStateSiblingsForPath<TStates, TPath>,
        SetupStateTransitionChildSchemas<ResolveStatePath<TStates, TPath>>,
        TStates,
        SetupStateSelfSchema<ResolveStatePath<TStates, TPath>>
      >,
      ResolveStatePath<TStates, TPath>,
      TSchemas,
      TSetupActionMap,
      TSetupActorMap,
      TSetupGuardMap,
      TSetupDelayMap,
      TSystemRegistry
    >
  >(
    path: TPath,
    config: TConfig &
      ValidateEventDescriptors<
        TConfig,
        NoInfer<SetupEvents<TSchemas, Record<string, StandardSchemaV1>>>
      > &
      NoInfer<
        SetupStateNodeTargetArrayInputConstraint<
          TConfig,
          StrictSetupStateSchemas<
            ResolveStateSiblingsForPath<TStates, TPath>,
            SetupStateTransitionChildSchemas<ResolveStatePath<TStates, TPath>>,
            TStates,
            SetupStateSelfSchema<ResolveStatePath<TStates, TPath>>
          >,
          ResolveStatePath<TStates, TPath>,
          SetupStateChildSchemas<ResolveStatePath<TStates, TPath>>,
          SetupStateContextWithAncestors<
            ResolveStateSiblingsForPath<TStates, TPath>,
            SetupContext<TSchemas, StandardSchemaV1>
          >
        >
      > &
      NoInfer<SetupStateTargetSetLegality<TConfig, TStates, TPath>> &
      ValidateSetupHistoryStateInput<
        TConfig,
        ResolveStatePath<TStates, TPath>,
        WithRootSetupStateSchemas<
          ResolveStateSiblingsForPath<TStates, TPath>,
          TStates
        >
      > &
      ValidateInvokeInputs<TConfig, TSetupActorMap>
  ): TConfig;

  /** Creates a state node config with the setup configuration */
  createStateConfig<
    const TConfig extends SetupStateNodeConfig<
      TStates,
      SetupStateSchema,
      TSchemas,
      TSetupActionMap,
      TSetupActorMap,
      TSetupGuardMap,
      TSetupDelayMap,
      TSystemRegistry
    >
  >(
    config: TConfig &
      ValidateEventDescriptors<
        TConfig,
        NoInfer<SetupEvents<TSchemas, Record<string, StandardSchemaV1>>>
      > &
      ValidateInvokeInputs<TConfig, TSetupActorMap>
  ): TConfig;

  /** State input schemas from setup config */
  states: TStates;

  /** Schemas from setup config */
  schemas: TSchemas;
}

type SetupConfigSchemas<TConfig> = TConfig extends { schemas?: infer TSchemas }
  ? TSchemas extends SetupSchemas
    ? TSchemas
    : {}
  : {};

type SetupConfigStates<TConfig> = TConfig extends { states?: infer TStates }
  ? TStates extends Record<string, SetupStateSchema>
    ? TStates
    : Record<string, SetupStateSchema>
  : Record<string, SetupStateSchema>;

type SetupConfigActions<TConfig> = TConfig extends { actions?: infer TActions }
  ? TActions extends Sources['actions']
    ? MergeSourceMaps<SetupActions<SetupConfigSchemas<TConfig>, {}>, TActions>
    : SetupActions<SetupConfigSchemas<TConfig>, {}>
  : SetupActions<SetupConfigSchemas<TConfig>, {}>;

type SetupConfigActors<TConfig> = TConfig extends {
  actors?: infer TActors;
}
  ? TActors extends Sources['actors']
    ? TActors
    : {}
  : {};

type SetupConfigGuards<TConfig> = TConfig extends { guards?: infer TGuards }
  ? TGuards extends Sources['guards']
    ? MergeSourceMaps<SetupGuards<SetupConfigSchemas<TConfig>, {}>, TGuards>
    : SetupGuards<SetupConfigSchemas<TConfig>, {}>
  : SetupGuards<SetupConfigSchemas<TConfig>, {}>;

type SetupConfigDelays<TConfig> = TConfig extends { delays?: infer TDelays }
  ? TDelays extends Sources['delays']
    ? TDelays
    : {}
  : {};

/** @public */
export type SetupReturnFromConfig<
  TConfig extends AnySetupConfig,
  TSystemRegistry extends SystemRegistry = SystemRegistry
> = SetupReturn<
  SetupConfigStates<TConfig>,
  SetupConfigSchemas<TConfig>,
  SetupConfigActions<TConfig>,
  SetupConfigActors<TConfig>,
  SetupConfigGuards<TConfig>,
  SetupConfigDelays<TConfig>,
  Extract<keyof SetupConfigDelays<TConfig>, string>,
  TSystemRegistry,
  TConfig extends { validator: infer TValidator extends ActorLogicValidator }
    ? TValidator
    : undefined
>;

type SetupFunction<TSystemRegistry extends SystemRegistry = SystemRegistry> = {
  (): SetupReturn<
    Record<string, SetupStateSchema>,
    {},
    {},
    {},
    {},
    {},
    never,
    TSystemRegistry
  >;
  <
    const TSchemas extends SetupSchemas = {},
    const TStates extends Record<string, SetupStateSchema> = Record<
      string,
      SetupStateSchema
    >,
    TActionMap extends Sources['actions'] = {},
    TActorMap extends Sources['actors'] = {},
    TGuardMap extends Sources['guards'] = {},
    TDelayMap extends Sources['delays'] = {},
    const TValidator extends ActorLogicValidator | undefined = undefined
  >(
    config: SetupConfig<
      TSchemas,
      TStates,
      TActionMap,
      TActorMap,
      TGuardMap,
      TDelayMap,
      TValidator
    > &
      RuntimeValidationConstraint<
        NoInfer<TSchemas>,
        NoInfer<TStates>,
        TValidator
      >
  ): SetupReturn<
    TStates,
    TSchemas,
    TActionMap,
    TActorMap,
    TGuardMap,
    TDelayMap,
    Extract<keyof TDelayMap, string>,
    TSystemRegistry,
    TValidator
  >;
  <const TConfig extends AnySetupConfig>(
    config: TConfig &
      SetupSourceCompanions<SetupConfigSchemas<TConfig>> &
      RuntimeValidationConstraint<
        NoInfer<SetupConfigSchemas<TConfig>>,
        NoInfer<SetupConfigStates<TConfig>>,
        TConfig extends { validator: infer TValidator } ? TValidator : undefined
      >
  ): SetupReturnFromConfig<TConfig, TSystemRegistry>;
};

/**
 * Sets up a state machine with state input schemas and other configuration.
 *
 * @example
 *
 * ```ts
 * import { setup } from 'xstate';
 * import z from 'zod';
 *
 * const s = setup({
 *   states: {
 *     loading: {
 *       schemas: {
 *         input: z.object({
 *           userId: z.string()
 *         })
 *       }
 *     }
 *   }
 * });
 *
 * const machine = s.createMachine({
 *   initial: {
 *     target: 'loading',
 *     input: { userId: '123' }
 *   },
 *   states: {
 *     loading: {
 *       entry: ({ input }) => {
 *         console.log(input.userId);
 *       }
 *     }
 *   }
 * });
 * ```
 * @public
 */
export const setup = function setupImplementation<
  const TSchemas extends SetupSchemas = {},
  const TStates extends Record<string, SetupStateSchema> = Record<
    string,
    SetupStateSchema
  >,
  TActionMap extends Sources['actions'] = {},
  TActorMap extends Sources['actors'] = {},
  TGuardMap extends Sources['guards'] = {},
  TDelayMap extends Sources['delays'] = {},
  TValidator extends ActorLogicValidator | undefined =
    | ActorLogicValidator
    | undefined
>(
  config: SetupConfig<
    TSchemas,
    TStates,
    TActionMap,
    TActorMap,
    TGuardMap,
    TDelayMap,
    TValidator
  > = {}
): SetupReturn<
  TStates,
  TSchemas,
  TActionMap,
  TActorMap,
  TGuardMap,
  TDelayMap,
  Extract<keyof TDelayMap, string>,
  SystemRegistry,
  TValidator
> {
  diagnoseSetupConfig(config);
  const {
    validator,
    states = {} as TStates,
    schemas,
    actions,
    actors,
    guards,
    delays
  } = config;

  return {
    extend<
      const TExtendSchemas extends SetupSchemas = {},
      const TExtendStates extends Record<string, SetupStateSchema> = {},
      TExtendActionMap extends Sources['actions'] = {},
      TExtendActorMap extends Sources['actors'] = {},
      TExtendGuardMap extends Sources['guards'] = {},
      TExtendDelayMap extends Sources['delays'] = {},
      const TExtendValidator extends
        | ActorLogicValidator
        | undefined
        | InheritedValidator = InheritedValidator
    >(
      extension: SetupExtensionConfig<
        TSchemas,
        TStates,
        TValidator,
        TActionMap,
        TActorMap,
        TGuardMap,
        TExtendSchemas,
        TExtendStates,
        TExtendActionMap,
        TExtendActorMap,
        TExtendGuardMap,
        TExtendDelayMap,
        TExtendValidator
      >
    ) {
      return setup(
        mergeSetupConfigs(config, extension as AnySetupConfig) as any
      ) as unknown as SetupReturn<
        MergeSetupStateSchemas<TStates, TExtendStates>,
        MergeSetupExtensionSchemas<TSchemas, TExtendSchemas>,
        MergeSourceMaps<TActionMap, TExtendActionMap>,
        MergeSourceMaps<TActorMap, TExtendActorMap>,
        MergeSourceMaps<TGuardMap, TExtendGuardMap>,
        MergeSourceMaps<TDelayMap, TExtendDelayMap>,
        | Extract<keyof TDelayMap, string>
        | Extract<keyof TExtendDelayMap, string>,
        SystemRegistry,
        ResolveExtendedValidator<TValidator, TExtendValidator>
      >;
    },
    createMachine(machineConfig, ...rest: unknown[]) {
      if (rest[0] !== undefined) {
        throw new Error(
          isDevelopment
            ? 'createMachine(config) takes one argument; the second argument (implementations) was removed. Declare implementations in setup({ actions, guards, actors, delays }), or pass them to machine.provide({ ... }).'
            : xstateError(71)
        );
      }
      const configSchemas = machineConfig.schemas;
      const mergedSchemas = mergeSchemas(configSchemas, schemas);
      const mergedStates = mergeStateSchemas(machineConfig.states, states);
      const mergedActions = mergeMaps(actions, machineConfig.actions);
      const mergedActors = mergeMaps(actors, machineConfig.actors);
      const mergedGuards = mergeMaps(guards, machineConfig.guards);
      const mergedDelays = mergeMaps(delays, machineConfig.delays);

      const config = {
        ...machineConfig,
        ...(mergedSchemas ? { schemas: mergedSchemas } : undefined),
        ...(mergedStates ? { states: mergedStates } : undefined),
        ...(mergedActions ? { actions: mergedActions } : undefined),
        ...(mergedActors ? { actors: mergedActors } : undefined),
        ...(mergedGuards ? { guards: mergedGuards } : undefined),
        ...(mergedDelays ? { delays: mergedDelays } : undefined)
      } as any;
      diagnoseAuthorConfig(config);
      return new StateMachine(config, undefined, validator) as any;
    },
    createInvoke(
      invokeConfig: {
        src: AnyActorLogic | AsyncLogicFunction<unknown, any>;
        schemas?: {
          input?: StandardSchemaV1;
          output?: StandardSchemaV1;
          error?: StandardSchemaV1;
        };
      },
      ..._check: unknown[]
    ) {
      return (
        typeof invokeConfig.src === 'function'
          ? {
              ...invokeConfig,
              src: createAsyncLogic({
                schemas: invokeConfig.schemas as any,
                run: invokeConfig.src
              })
            }
          : invokeConfig
      ) as any;
    },
    createStateConfig(...args: unknown[]) {
      return args.length > 1 ? args[1] : args[0];
    },
    states,
    schemas: schemas ?? ({} as TSchemas)
  };
} as SetupFunction;

type SystemActorOptions<
  TLogic extends AnyActorLogic,
  TSystemRegistry extends SystemRegistry
> = Omit<ActorOptions<TLogic>, 'registryKey'> & {
  registryKey?: RegistryKeyForLogic<TLogic, TSystemRegistry>;
};

/** Keys a machine's own registry declares that a system does not satisfy. */
type UnsatisfiedKeys<TNeeded, TSystemRegistry> = [TSystemRegistry] extends [
  TNeeded
]
  ? never
  : {
      [K in keyof TNeeded & string]: K extends keyof TSystemRegistry
        ? [TSystemRegistry[K]] extends [TNeeded[K]]
          ? never
          : TSystemRegistry[K] extends AnyActorLogic
            ? TNeeded[K] extends AnyActorLogic
              ? ActorRefFrom<TSystemRegistry[K]> extends ActorRefFrom<
                  TNeeded[K]
                >
                ? never
                : K
              : never
            : K
        : K;
    }[keyof TNeeded & string];

/** Unsatisfied keys of a machine and of the machines in its `actors`. */
type UnsatisfiedRegistryKeys<TLogic, TSystemRegistry> = [0] extends [1 & TLogic]
  ? never
  : TLogic extends {
        _systemRegistry: infer TNeeded;
        _actorMap: infer TActorMap;
      }
    ?
        | ([0] extends [1 & TNeeded]
            ? never
            : UnsatisfiedKeys<TNeeded, TSystemRegistry>)
        | (string extends keyof TActorMap
            ? never
            : {
                [K in keyof TActorMap & string]: UnsatisfiedRegistryKeys<
                  TActorMap[K],
                  TSystemRegistry
                >;
              }[keyof TActorMap & string])
    : never;

/**
 * Rejects a machine whose declared registry the system does not satisfy. A
 * system without a declared registry is not checked.
 */
type ValidateSystemRegistry<TLogic, TSystemRegistry> = [
  keyof TSystemRegistry
] extends [never]
  ? unknown
  : [UnsatisfiedRegistryKeys<TLogic, TSystemRegistry>] extends [never]
    ? unknown
    : {
        _systemRegistry: `This machine needs a compatible '${UnsatisfiedRegistryKeys<
          TLogic,
          TSystemRegistry
        >}' in the system's registry.`;
      };

type SystemBuilder<TSystemRegistry extends SystemRegistry> = {
  createActor<TLogic extends AnyActorLogic>(
    logic: TLogic & ValidateSystemRegistry<TLogic, TSystemRegistry>,
    ...[options]: [RequiredActorOptionsKeys<TLogic>] extends [never]
      ? [options?: SystemActorOptions<TLogic, TSystemRegistry>]
      : [
          options: SystemActorOptions<TLogic, TSystemRegistry> &
            RequiredActorOptionsFor<TLogic>
        ]
  ): Actor<TLogic>;
  get: SystemRuntime<TSystemRegistry>['get'];
  getAll: SystemRuntime<TSystemRegistry>['getAll'];
  inspect(
    observer:
      | Observer<InspectionEvent>
      | ((inspectionEvent: InspectionEvent) => void)
  ): Subscription;
  onRejectedEvent: AnyActorSystem['onRejectedEvent'];
  onEmitted: AnyActorSystem['onEmitted'];
  setup: SetupFunction<TSystemRegistry>;
};

/** @public */
export function createSystem<const TSystemRegistry extends SystemRegistry = {}>(
  config: SystemConfig<TSystemRegistry> = {}
): SystemBuilder<TSystemRegistry> {
  const runtimeRef: NonNullable<ActorOptions<AnyActorLogic>['_systemRef']> = {
    initialize: () => flushObservers()
  };
  type PendingSubscription = {
    subscribe: (system: AnyActorSystem) => Subscription;
    subscription?: Subscription;
  };
  const pending = new Set<PendingSubscription>();

  const flushObservers = () => {
    const runtime = runtimeRef.current;
    if (!runtime) {
      return;
    }

    for (const entry of pending) {
      const subscription = entry.subscribe(runtime);
      if (pending.delete(entry)) {
        entry.subscription = subscription;
      } else {
        subscription.unsubscribe();
      }
    }
  };

  // Subscribes now if the system exists; otherwise once the first actor
  // creates it.
  const subscribeToSystem = (
    subscribe: (system: AnyActorSystem) => Subscription
  ): Subscription => {
    const runtime = runtimeRef.current;

    if (runtime) {
      return subscribe(runtime);
    }

    const entry: PendingSubscription = { subscribe };
    pending.add(entry);

    return {
      unsubscribe() {
        pending.delete(entry);
        entry.subscription?.unsubscribe();
      }
    };
  };

  if (config.onEmitted) {
    const listener = config.onEmitted;
    subscribeToSystem((system) => system.onEmitted(listener));
  }

  return {
    createActor(logic, ...[options]) {
      const actor = createActorFromLogic(logic, {
        ...options,
        _systemRef: runtimeRef
      } as any);
      return actor as any;
    },
    get(key) {
      return runtimeRef.current?.get(key as any);
    },
    getAll() {
      return (runtimeRef.current?.getAll() ?? {}) as Partial<
        SystemActorMap<TSystemRegistry>
      >;
    },
    inspect(observer) {
      return subscribeToSystem((system) =>
        system.inspect(observer as Parameters<AnyActorSystem['inspect']>[0])
      );
    },
    onEmitted(listener) {
      return subscribeToSystem((system) => system.onEmitted(listener));
    },
    onRejectedEvent(listener) {
      return subscribeToSystem((system) => system.onRejectedEvent(listener));
    },
    setup: setup as unknown as SetupFunction<TSystemRegistry>
  };
}

function mergeMaps<TLeft, TRight>(
  left: TLeft | undefined,
  right: TRight | undefined
): (TLeft & TRight) | undefined {
  return left || right ? ({ ...left, ...right } as TLeft & TRight) : undefined;
}

function mergeSetupStateSchemas(
  left: Record<string, SetupStateSchema> | undefined,
  right: Record<string, SetupStateSchema> | undefined
): Record<string, SetupStateSchema> | undefined {
  if (!left && !right) {
    return undefined;
  }

  if (!left) {
    return right;
  }

  if (!right) {
    return left;
  }

  return Object.fromEntries(
    Array.from(new Set([...Object.keys(left), ...Object.keys(right)])).map(
      (key) => {
        const leftState = left[key];
        const rightState = right[key];

        if (!leftState) {
          return [key, rightState];
        }

        if (!rightState) {
          return [key, leftState];
        }

        const schemas = mergeSchemas(leftState.schemas, rightState.schemas);
        const states = mergeSetupStateSchemas(
          leftState.states,
          rightState.states
        );

        return [
          key,
          {
            ...leftState,
            ...rightState,
            ...(schemas ? { schemas } : undefined),
            ...(states ? { states } : undefined)
          }
        ];
      }
    )
  );
}

function mergeSchemas(
  left: SetupSchemas | undefined,
  right: SetupSchemas | undefined
): SetupSchemas | undefined {
  if (!left && !right) {
    return undefined;
  }

  return {
    ...left,
    ...right,
    events: mergeMaps(left?.events, right?.events),
    internalEvents: mergeMaps(left?.internalEvents, right?.internalEvents),
    actions: mergeMaps(left?.actions, right?.actions),
    guards: mergeMaps(left?.guards, right?.guards),
    emitted: mergeMaps(left?.emitted, right?.emitted),
    rejections: mergeMaps(left?.rejections, right?.rejections),
    replies: mergeMaps(left?.replies, right?.replies),
    children: mergeMaps(left?.children, right?.children)
  };
}

/**
 * Setup schemas win over inline config schemas (same precedence as root
 * `mergeSchemas`); setup states with no matching config state are skipped.
 */
function mergeStateSchemas(
  configStates: Record<string, SetupStateSchema> | undefined,
  setupStates: Record<string, SetupStateSchema> | undefined
): Record<string, SetupStateSchema> | undefined {
  if (!configStates || !setupStates) {
    return configStates;
  }

  return Object.fromEntries(
    Object.entries(configStates).map(([key, configState]) => {
      const setupState = setupStates[key];

      if (!setupState) {
        return [key, configState];
      }

      const schemas = mergeMaps(configState.schemas, setupState.schemas);
      const states = mergeStateSchemas(configState.states, setupState.states);

      const structuralFields = [
        'type',
        'id',
        'initial',
        'history',
        'target',
        'route'
      ] as const;
      const structural = Object.fromEntries(
        structuralFields.flatMap((field) =>
          configState[field] === undefined && setupState[field] !== undefined
            ? [[field, setupState[field]]]
            : []
        )
      );

      return [
        key,
        {
          ...configState,
          ...structural,
          ...(schemas ? { schemas } : undefined),
          ...(states ? { states } : undefined)
        }
      ];
    })
  );
}

function mergeSetupConfigs<
  TBase extends SetupConfig<any, any, any, any, any, any>,
  TExtension extends SetupConfig<any, any, any, any, any, any>
>(base: TBase, extension: TExtension): TBase & TExtension {
  return {
    ...base,
    ...extension,
    schemas: mergeSchemas(base.schemas, extension.schemas),
    states: mergeSetupStateSchemas(base.states, extension.states),
    actions: mergeMaps(base.actions, extension.actions),
    actors: mergeMaps(base.actors, extension.actors),
    guards: mergeMaps(base.guards, extension.guards),
    delays: mergeMaps(base.delays, extension.delays)
  } as TBase & TExtension;
}
