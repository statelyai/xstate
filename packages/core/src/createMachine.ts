import type { WithReplyTo } from './ask.ts';
import isDevelopment from '#is-development';
import { diagnoseAuthorConfig } from './devDiagnostics.ts';
import { xstateError } from './xstateError.ts';
import { StandardSchemaV1 } from './schema.types.ts';
import { StateMachine } from './StateMachine.ts';
import type { IsNever } from './typeUtils.ts';
import type { SystemRegistry } from './types.ts';
import type { Spawner } from './spawn.ts';
import type { ActorLogicValidator } from './validation.types.ts';
import {
  AnyActorRef,
  ContextFactory,
  AnyStateMachine,
  EventObject,
  AnyEventObject,
  MachineContext,
  ProvidedActor,
  StateValueFromStateSchema,
  ToChildren,
  MetaObject,
  StateSchema,
  RoutableStateId,
  RouteEvent
} from './types.ts';
import type { Cast, DoNotInfer, Compute } from './typeUtils.ts';
import {
  ChildCompletionEvents,
  Sources,
  DelayMapFromNames,
  InferChildren,
  InferredInvokeChildren,
  InferMachineInput,
  InferOutput,
  SchemaOrConfigOutput,
  InferEvents,
  InferInternalEvents,
  Next_MachineConfig,
  Next_StateNodeConfig,
  ValidateDelayReferences,
  ValidateEventDescriptors,
  ValidateHistoryDefaults,
  ValidateInvokeInputs,
  ValidateVersionedMachineId,
  ValidateStateTargets,
  ValidateTopLevelFinalOutputs,
  WidenLiterals,
  WithDefault
} from './types.v6.ts';

type MergeChildren<
  TChildren extends Record<string, AnyActorRef | undefined>,
  TActor extends ProvidedActor
> = [keyof TChildren] extends [never]
  ? Compute<ToChildren<TActor>>
  : Compute<TChildren>;

type ConfigActors<
  TConfig,
  TActorMap extends Sources['actors']
> = TConfig extends { actors: infer TActors extends Sources['actors'] }
  ? TActors
  : TActorMap;

type MachineIdentity<TConfig> = {
  readonly id: TConfig extends { id: infer TId extends string } ? TId : '';
  readonly version: TConfig extends { version: infer TVersion extends string }
    ? TVersion
    : undefined;
};

type TransitionMetaFromSchemas<
  TMetaSchema extends StandardSchemaV1,
  TTransitionMetaSchema extends StandardSchemaV1
> = StandardSchemaV1 extends TTransitionMetaSchema
  ? InferOutput<TMetaSchema, MetaObject>
  : InferOutput<TTransitionMetaSchema, MetaObject>;

type TestValue =
  | string
  | {
      [k: string]: TestValue | undefined;
    };

type _GroupTestValues<TTestValue extends string | TestValue> =
  TTestValue extends string
    ? TTestValue extends `${string}.${string}`
      ? [never, never]
      : [TTestValue, never]
    : [never, TTestValue];

/**
 * Creates a state machine (statechart) with the given configuration.
 *
 * The state machine represents the pure logic of a state machine actor.
 * Provide named actions, guards, actors, and delays with
 * `setup({ ... }).createMachine(config)` or `machine.provide({ ... })`.
 *
 * @example
 *
 * ```ts
 * import { createActor, createMachine } from 'xstate';
 *
 * const lightMachine = createMachine({
 *   id: 'light',
 *   initial: 'green',
 *   states: {
 *     green: {
 *       on: {
 *         TIMER: { target: 'yellow' }
 *       }
 *     },
 *     yellow: {
 *       on: {
 *         TIMER: { target: 'red' }
 *       }
 *     },
 *     red: {
 *       on: {
 *         TIMER: { target: 'green' }
 *       }
 *     }
 *   }
 * });
 *
 * const lightActor = createActor(lightMachine);
 * lightActor.start();
 *
 * lightActor.send({ type: 'TIMER' });
 * ```
 *
 * @param config The state machine configuration.
 * @public
 */
// Overload 1: With schemas.context — context type inferred from schema
export function createMachine<
  TContextSchema extends StandardSchemaV1,
  const TEventSchemaMap extends Record<string, StandardSchemaV1>,
  const TInternalEventSchemaMap extends Record<string, StandardSchemaV1>,
  TEmittedSchemaMap extends Record<string, StandardSchemaV1>,
  TInputSchema extends StandardSchemaV1,
  const TOutputSchema extends StandardSchemaV1,
  TMetaSchema extends StandardSchemaV1,
  TTransitionMetaSchema extends StandardSchemaV1,
  TTagSchema extends StandardSchemaV1,
  const TChildrenSchemaMap extends Record<string, StandardSchemaV1>,
  _TEvent extends EventObject,
  TActor extends ProvidedActor,
  TActionMap extends Sources['actions'],
  TActorMap extends Sources['actors'],
  TGuardMap extends Sources['guards'],
  TDelayMap extends Sources['delays'],
  TDelays extends string,
  TTag extends StandardSchemaV1.InferOutput<TTagSchema> & string,
  _TInput,
  const TSS extends StateSchema,
  const TRejectionSchemaMap extends Record<string, StandardSchemaV1> = Record<
    string,
    StandardSchemaV1
  >,
  const TReplySchemaMap extends Record<string, StandardSchemaV1> = {}
>(
  config: TSS &
    ValidateDelayReferences<TSS> &
    ValidateHistoryDefaults<TSS> &
    ValidateInvokeInputs<TSS> &
    ValidateVersionedMachineId<TSS> &
    ValidateStateTargets<TSS> &
    ValidateEventDescriptors<
      TSS,
      NoInfer<
        | WithReplyTo<InferEvents<TEventSchemaMap>, TReplySchemaMap>
        | InferInternalEvents<TInternalEventSchemaMap>
      >
    > &
    Next_MachineConfig<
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
      InferOutput<TContextSchema, MachineContext>,
      | WithReplyTo<InferEvents<TEventSchemaMap>, TReplySchemaMap>
      | InferInternalEvents<TInternalEventSchemaMap>
      | ChildCompletionEvents<
          Cast<
            MergeChildren<InferChildren<TChildrenSchemaMap>, TActor>,
            Record<string, AnyActorRef | undefined>
          >
        >,
      Cast<
        MergeChildren<InferChildren<TChildrenSchemaMap>, TActor>,
        Record<string, AnyActorRef | undefined>
      >,
      TDelays,
      TTag,
      TActionMap,
      TActorMap,
      TGuardMap,
      TDelayMap,
      IsNever<InferOutput<TContextSchema, MachineContext>> extends true
        ? false
        : true,
      SystemRegistry,
      TRejectionSchemaMap,
      TReplySchemaMap
    > & {
      schemas: { context: TContextSchema; children?: TChildrenSchemaMap };
    } & ValidateTopLevelFinalOutputs<
      TSS,
      InferOutput<TContextSchema, MachineContext>,
      | WithReplyTo<InferEvents<TEventSchemaMap>, TReplySchemaMap>
      | InferInternalEvents<TInternalEventSchemaMap>,
      InferEvents<TEmittedSchemaMap>
    >
): [TSS] extends [never]
  ? AnyStateMachine
  : StateMachine<
      InferOutput<TContextSchema, MachineContext>,
      | (
          | WithReplyTo<InferEvents<TEventSchemaMap>, TReplySchemaMap>
          | InferInternalEvents<TInternalEventSchemaMap>
        )
      | ([RoutableStateId<TSS>] extends [never]
          ? never
          : RouteEvent<`${RoutableStateId<TSS>}`>),
      Cast<
        MergeChildren<InferChildren<TChildrenSchemaMap>, TActor> &
          InferredInvokeChildren<TSS, ConfigActors<TSS, TActorMap>>,
        Record<string, AnyActorRef | undefined>
      >,
      StateValueFromStateSchema<TSS>,
      TTag & string,
      InferMachineInput<TInputSchema>,
      SchemaOrConfigOutput<TOutputSchema, TSS>,
      WithDefault<InferEvents<TEmittedSchemaMap>, AnyEventObject>,
      InferOutput<TMetaSchema, MetaObject>, // TMeta
      TSS & {
        schemas: { rejections: TRejectionSchemaMap; replies: TReplySchemaMap };
      }, // TStateSchema
      TActionMap,
      TActorMap,
      TGuardMap,
      DelayMapFromNames<TDelays, TDelayMap>,
      InferInternalEvents<TInternalEventSchemaMap>,
      TransitionMetaFromSchemas<TMetaSchema, TTransitionMetaSchema>
    > & {
      states: TSS;
    } & MachineIdentity<TSS>;

// Overload 2: Without schemas.context — context type inferred from config.context
export function createMachine<
  TContext extends MachineContext = never,
  const TEventSchemaMap extends Record<string, StandardSchemaV1> = Record<
    string,
    StandardSchemaV1
  >,
  TEmittedSchemaMap extends Record<string, StandardSchemaV1> = Record<
    string,
    StandardSchemaV1
  >,
  TInputSchema extends StandardSchemaV1 = StandardSchemaV1,
  const TOutputSchema extends StandardSchemaV1 = StandardSchemaV1,
  TMetaSchema extends StandardSchemaV1 = StandardSchemaV1,
  TTransitionMetaSchema extends StandardSchemaV1 = TMetaSchema,
  TTagSchema extends StandardSchemaV1 = StandardSchemaV1,
  const TChildrenSchemaMap extends Record<string, StandardSchemaV1> = Record<
    string,
    StandardSchemaV1
  >,
  const TInternalEventSchemaMap extends Record<string, StandardSchemaV1> = {},
  _TEvent extends EventObject = EventObject,
  TActor extends ProvidedActor = ProvidedActor,
  TActionMap extends Sources['actions'] = Sources['actions'],
  TActorMap extends Sources['actors'] = Sources['actors'],
  TGuardMap extends Sources['guards'] = Sources['guards'],
  TDelayMap extends Sources['delays'] = Sources['delays'],
  TDelays extends string = string,
  TTag extends StandardSchemaV1.InferOutput<TTagSchema> & string =
    StandardSchemaV1.InferOutput<TTagSchema> & string,
  _TInput = unknown,
  const TSS extends StateSchema = StateSchema,
  const TRejectionSchemaMap extends Record<string, StandardSchemaV1> = Record<
    string,
    StandardSchemaV1
  >,
  const TReplySchemaMap extends Record<string, StandardSchemaV1> = {}
>(
  config: TSS &
    ValidateDelayReferences<TSS> &
    ValidateHistoryDefaults<TSS> &
    ValidateInvokeInputs<TSS> &
    ValidateVersionedMachineId<TSS> &
    ValidateStateTargets<TSS> &
    ValidateEventDescriptors<
      TSS,
      NoInfer<
        | WithReplyTo<InferEvents<TEventSchemaMap>, TReplySchemaMap>
        | InferInternalEvents<TInternalEventSchemaMap>
      >
    > &
    Omit<
      Next_MachineConfig<
        StandardSchemaV1,
        TEventSchemaMap,
        TInternalEventSchemaMap,
        TEmittedSchemaMap,
        TInputSchema,
        TOutputSchema,
        TMetaSchema,
        TTransitionMetaSchema,
        TTagSchema,
        TChildrenSchemaMap,
        WidenLiterals<TContext>,
        | WithReplyTo<InferEvents<TEventSchemaMap>, TReplySchemaMap>
        | InferInternalEvents<TInternalEventSchemaMap>
        | ChildCompletionEvents<
            Cast<
              MergeChildren<InferChildren<TChildrenSchemaMap>, TActor>,
              Record<string, AnyActorRef | undefined>
            >
          >,
        Cast<
          MergeChildren<InferChildren<TChildrenSchemaMap>, TActor>,
          Record<string, AnyActorRef | undefined>
        >,
        TDelays,
        TTag,
        TActionMap,
        TActorMap,
        TGuardMap,
        TDelayMap,
        false,
        SystemRegistry,
        TRejectionSchemaMap,
        TReplySchemaMap
      >,
      'context'
    > & {
      schemas?: { context?: never };
      // TContext inference site: the `const` state-schema inference above
      // suppresses literal widening, so context is widened explicitly via
      // WidenLiterals before being consumed by handlers and the snapshot.
      // It must be the only `context` member, and its argument type must not
      // mention TContext: typing a context function's parameter fixes every
      // type parameter in it. `Next_MachineConfig`'s `ContextFactory` types
      // `self` from TContext, which fixed TContext to `never` before the
      // function's return value was seen, and its value branch let
      // TypeScript 5.9 and 6.0 infer the function itself as the context.
      context?:
        | TContext
        | ((_: {
            spawn: Spawner;
            actors: TActorMap;
            input: InferOutput<TInputSchema, unknown>;
            self: Parameters<
              ContextFactory<
                MachineContext,
                TActorMap,
                InferOutput<TInputSchema, unknown>,
                | WithReplyTo<InferEvents<TEventSchemaMap>, TReplySchemaMap>
                | InferInternalEvents<TInternalEventSchemaMap>,
                InferEvents<TEmittedSchemaMap>
              >
            >[0]['self'];
          }) => TContext);
    } & ValidateTopLevelFinalOutputs<
      TSS,
      WidenLiterals<TContext>,
      | WithReplyTo<InferEvents<TEventSchemaMap>, TReplySchemaMap>
      | InferInternalEvents<TInternalEventSchemaMap>,
      InferEvents<TEmittedSchemaMap>
    >
): [TSS] extends [never]
  ? AnyStateMachine
  : StateMachine<
      WidenLiterals<TContext>,
      | (
          | WithReplyTo<InferEvents<TEventSchemaMap>, TReplySchemaMap>
          | InferInternalEvents<TInternalEventSchemaMap>
        )
      | ([RoutableStateId<TSS>] extends [never]
          ? never
          : RouteEvent<`${RoutableStateId<TSS>}`>),
      Cast<
        MergeChildren<InferChildren<TChildrenSchemaMap>, TActor> &
          InferredInvokeChildren<TSS, ConfigActors<TSS, TActorMap>>,
        Record<string, AnyActorRef | undefined>
      >,
      StateValueFromStateSchema<TSS>,
      TTag & string,
      InferMachineInput<TInputSchema>,
      SchemaOrConfigOutput<TOutputSchema, TSS>,
      WithDefault<InferEvents<TEmittedSchemaMap>, AnyEventObject>,
      InferOutput<TMetaSchema, MetaObject>, // TMeta
      TSS & {
        schemas: { rejections: TRejectionSchemaMap; replies: TReplySchemaMap };
      }, // TStateSchema
      TActionMap,
      TActorMap,
      TGuardMap,
      DelayMapFromNames<TDelays, TDelayMap>,
      InferInternalEvents<TInternalEventSchemaMap>,
      TransitionMetaFromSchemas<TMetaSchema, TTransitionMetaSchema>
    > & {
      states: TSS;
    } & MachineIdentity<TSS>;

// Implementation
export function createMachine(config: any, ...rest: unknown[]): any {
  if (rest[0] !== undefined) {
    throw new Error(
      isDevelopment
        ? 'createMachine(config) takes one argument; the second argument (implementations) was removed. Declare implementations with setup({ actions, guards, actors, delays }).createMachine(config), or pass them to machine.provide({ ... }).'
        : xstateError(71)
    );
  }
  diagnoseAuthorConfig(config);
  return new StateMachine(config) as any;
}

/**
 * Builds a machine from a config produced by a compiler (JSON, SCXML) without
 * running the author-config v5 diagnostics.
 *
 * @experimental Used by `@xstate/scxml`; not part of the stable API.
 */
export function createMachineFromCompiledConfig(
  config: any,
  validator?: ActorLogicValidator
): any {
  return new StateMachine(config, undefined, validator) as any;
}

/** @public */
export function createStateConfig<
  TContextSchema extends StandardSchemaV1,
  TEventSchema extends StandardSchemaV1,
  TEmittedSchema extends StandardSchemaV1,
  _TInputSchema extends StandardSchemaV1,
  const TOutputSchema extends StandardSchemaV1,
  TMetaSchema extends StandardSchemaV1,
  TTransitionMetaSchema extends StandardSchemaV1,
  TTagSchema extends StandardSchemaV1,
  // TContext extends MachineContext,
  _TEvent extends StandardSchemaV1.InferOutput<TEventSchema> & EventObject, // TODO: consider using a stricter `EventObject` here
  _TActor extends ProvidedActor,
  TActionMap extends Sources['actions'],
  TActorMap extends Sources['actors'],
  TGuardMap extends Sources['guards'],
  TDelayMap extends Sources['delays'],
  TDelays extends string,
  _TTag extends StandardSchemaV1.InferOutput<TTagSchema> & string,
  _TInput,
  const TSS extends StateSchema
>(
  config: TSS &
    Next_StateNodeConfig<
      InferOutput<TContextSchema, MachineContext>,
      DoNotInfer<StandardSchemaV1.InferOutput<TEventSchema> & EventObject>,
      DoNotInfer<TDelays>,
      DoNotInfer<StandardSchemaV1.InferOutput<TTagSchema> & string>,
      DoNotInfer<StandardSchemaV1.InferOutput<TOutputSchema>>,
      DoNotInfer<StandardSchemaV1.InferOutput<TEmittedSchema> & EventObject>,
      DoNotInfer<InferOutput<TMetaSchema, MetaObject>>,
      DoNotInfer<Record<string, AnyActorRef | undefined>>,
      DoNotInfer<TActionMap>,
      DoNotInfer<TActorMap>,
      DoNotInfer<TGuardMap>,
      DoNotInfer<TDelayMap>,
      any,
      any,
      any,
      any,
      DoNotInfer<TransitionMetaFromSchemas<TMetaSchema, TTransitionMetaSchema>>
    >
): typeof config {
  return config;
}
