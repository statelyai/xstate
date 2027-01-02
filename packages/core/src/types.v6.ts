/** Type-only metadata for validating setup-created invoke transitions. */
export declare const createdInvokeConfig: unique symbol;

import { SetupStateSchemas, StandardSchemaV1 } from './schema.types.ts';
import type { MachineInvariants } from './contracts.ts';
import type { RejectionFromLogic, RejectionsFromConfig } from './rejections.ts';
import type {
  ActionSchemas,
  GuardSchemas,
  InferEvents,
  InferInternalEvents
} from './base.types.ts';

export type { ActionSchemas, GuardSchemas, InferEvents, InferInternalEvents };
import { MachineSnapshot } from './State';
import {
  Action,
  ActorTimeoutEvent,
  AfterEvent,
  ActorLogic,
  ActorRef,
  ActorRefFrom,
  ActorFromLogic,
  ActorSelf,
  AnyActor,
  AnyActorLogic,
  AnyActorRef,
  DoneActorEvent,
  ErrorFrom,
  ErrorActorEvent,
  EventFromLogic,
  EnqueueObject,
  EventDescriptor,
  ReservedEventDescriptor,
  ReservedMachineEvent,
  ReservedEventFromDescriptor,
  ErrorEvent,
  EventObject,
  EventPayloadPattern,
  ExtractEvent,
  InitialContext,
  InputFrom,
  MetaObject,
  OutputFrom,
  SnapshotEvent,
  RejectionActorEvent,
  StateValue,
  TransitionContextMapper,
  TransitionContextPatch,
  TransitionConfigFunction,
  TransitionTargetString,
  Values,
  AnyStateNode,
  SystemRegistry,
  SystemRuntime,
  TimeoutEvent,
  RequiredLogicInput
} from './types';
import type {
  Compute,
  DoNotInfer,
  IsNever,
  IsUnion,
  NonReducibleUnknown,
  SingleOrArray
} from './typeUtils.ts';
import { MachineContext, Mapper } from './types';
import type { LowInfer } from './typeUtils.ts';
import { DoneStateEvent } from './types';

export type InferOutput<T extends StandardSchemaV1, U> = Compute<
  StandardSchemaV1.InferOutput<T> extends U
    ? StandardSchemaV1.InferOutput<T>
    : never
>;

/**
 * The machine input type declared by an input schema, or `unknown` when no
 * input schema is declared (the unresolved schema parameter infers `unknown`).
 */
export type InferMachineInput<T extends StandardSchemaV1> =
  unknown extends StandardSchemaV1.InferOutput<T>
    ? unknown
    : InferOutput<T, unknown>;

/**
 * Extracts the machine output type from the config's `output` property: the
 * return type of an output mapper, or the type of a static output value.
 * Falls back to `TFallback` when the config declares no `output`.
 */
export type OutputFromConfig<TConfig, TFallback> = TConfig extends {
  output: infer TOutput;
}
  ? TOutput extends (...args: never[]) => infer TResult
    ? TResult
    : TOutput
  : TFallback;

/**
 * The output type contributed by a single top-level final state: its
 * `schemas.output` if declared, otherwise its `output` mapper's return type
 * (or static value), otherwise `undefined` (a final state with no `output`
 * completes the machine with `undefined` output).
 */
export type FinalStateConfigOutput<TStateConfig> = TStateConfig extends {
  schemas: { output: infer TOutputSchema extends StandardSchemaV1 };
}
  ? StandardSchemaV1.InferOutput<TOutputSchema>
  : OutputFromConfig<TStateConfig, undefined>;

/**
 * The union of output types across the config's top-level final states, or
 * `never` when it has none. Reaching a top-level final state completes the
 * machine with that state's output when no root `output` mapper is declared.
 */
type TopLevelFinalOutput<TConfig> = TConfig extends {
  states: infer TStates;
}
  ? {
      [K in keyof TStates]: TStates[K] extends { type: 'final' }
        ? FinalStateConfigOutput<TStates[K]>
        : never;
    }[keyof TStates]
  : never;

/**
 * The machine's output type when no output schema is declared in `setup()`: a
 * declared `schemas.output` is authoritative, otherwise the output type is
 * inferred from the config's `output` property, falling back to the union of
 * top-level final-state output types.
 */
export type SchemaOrConfigOutput<
  TOutputSchema extends StandardSchemaV1,
  TConfig
> = StandardSchemaV1 extends TOutputSchema
  ? OutputFromConfig<
      TConfig,
      [TopLevelFinalOutput<TConfig>] extends [never]
        ? InferOutput<TOutputSchema, unknown>
        : TopLevelFinalOutput<TConfig>
    >
  : InferOutput<TOutputSchema, unknown>;

export type InferChildren<
  TChildrenSchemaMap extends Record<string, StandardSchemaV1>
> = string extends keyof TChildrenSchemaMap
  ? {}
  : {
      [K in keyof TChildrenSchemaMap & string]?: StandardSchemaV1.InferOutput<
        TChildrenSchemaMap[K]
      > extends AnyActorRef
        ? NormalizeActorRef<StandardSchemaV1.InferOutput<TChildrenSchemaMap[K]>>
        : never;
    };

type InvokeSourceLogic<TSrc, TActors extends Sources['actors']> = [0] extends [
  1 & TSrc
]
  ? never
  : TSrc extends keyof TActors
    ? TActors[TSrc]
    : TSrc extends AnyActorLogic
      ? TSrc
      : TSrc extends (...args: any[]) => infer TResult
        ? InvokeSourceLogic<TResult, TActors>
        : never;

type InvokedChild<
  TInvoke,
  TActors extends Sources['actors']
> = TInvoke extends readonly (infer TItem)[]
  ? InvokedChild<TItem, TActors>
  : TInvoke extends {
        readonly [createdInvokeConfig]: infer TConfig;
        src: infer TLogic;
      }
    ? TConfig extends { id: infer TId extends string }
      ? string extends TId
        ? never
        : TLogic extends AnyActorLogic
          ? { id: TId; ref: ActorFromLogic<TLogic> }
          : never
      : never
    : TInvoke extends { id: infer TId extends string; src: infer TSrc }
      ? string extends TId
        ? never
        : InvokeSourceLogic<TSrc, TActors> extends infer TLogic extends
              AnyActorLogic
          ? { id: TId; ref: ActorFromLogic<TLogic> }
          : never
      : never;

type InvokedChildren<TConfig, TActors extends Sources['actors']> =
  | (TConfig extends { invoke: infer TInvoke }
      ? InvokedChild<TInvoke, TActors>
      : never)
  | (TConfig extends { states: infer TStates }
      ? {
          [K in keyof TStates]: InvokedChildren<TStates[K], TActors>;
        }[keyof TStates]
      : never);

/** Type-level plumbing for children inferred from literal invoke IDs. */
export type InferredInvokeChildren<
  TConfig,
  TActors extends Sources['actors'],
  TChild extends { id: string; ref: AnyActorRef } = InvokedChildren<
    TConfig,
    TActors
  >
> = [TChild] extends [never]
  ? {}
  : {
      [K in TChild['id']]?: TChild extends { id: string; ref: AnyActorRef }
        ? K extends TChild['id']
          ? TChild['ref']
          : never
        : never;
    };

export type InferActions<TActionSchemaMap extends ActionSchemas> =
  string extends keyof TActionSchemaMap
    ? {}
    : {
        [K in keyof TActionSchemaMap & string]: (
          params: StandardSchemaV1.InferOutput<TActionSchemaMap[K]['params']>
        ) => void | { context?: any; children?: any };
      };

export type InferGuards<TGuardSchemaMap extends GuardSchemas> =
  string extends keyof TGuardSchemaMap
    ? {}
    : {
        [K in keyof TGuardSchemaMap & string]: (
          params: StandardSchemaV1.InferOutput<TGuardSchemaMap[K]['params']>
        ) => boolean;
      };

type OutputMapper<
  TContext extends MachineContext,
  TEvent extends EventObject,
  TResult,
  TInput = Record<string, unknown> | undefined,
  TEmitted extends EventObject = EventObject
> = (
  args: Parameters<
    Mapper<TContext, TEvent, TResult, TEvent, TContext, TEmitted>
  >[0] & {
    input: TInput;
  }
) => TResult;

type OutputConfig<
  TContext extends MachineContext,
  TEvent extends EventObject,
  TOutput,
  TInput = Record<string, unknown> | undefined,
  TEmitted extends EventObject = EventObject
> = unknown extends TOutput
  ?
      | OutputMapper<TContext, TEvent, NonReducibleUnknown, TInput, TEmitted>
      | NonReducibleUnknown
  : OutputMapper<TContext, TEvent, TOutput, TInput, TEmitted> | TOutput;

export type ValidateTopLevelFinalOutputs<
  TConfig,
  TContext extends MachineContext,
  TEvent extends EventObject,
  TEmitted extends EventObject = EventObject
> = TConfig extends {
  schemas: { output: infer TOutputSchema extends StandardSchemaV1 };
  states: infer TStates;
}
  ? {
      states?: {
        [K in keyof TStates]: TStates[K] extends { type: 'final' }
          ? TStates[K] & {
              output?: OutputConfig<
                TContext,
                TEvent,
                StandardSchemaV1.InferOutput<TOutputSchema>,
                Record<string, unknown> | undefined,
                TEmitted
              >;
            }
          : TStates[K];
      };
    }
  : {};

type NormalizeActorRef<TActorRef> =
  TActorRef extends ActorRef<
    infer TSnapshot,
    infer TEvent,
    infer TEmitted,
    infer TSendEvent
  >
    ? ActorRef<TSnapshot, TEvent, TEmitted, TSendEvent>
    : never;

// Forks and joins require a parent. Exclude them before expanding the root
// configuration so they do not multiply the machine's schema combinations.
type RootStateConfig<T> = T extends { type: 'fork' | 'join' }
  ? never
  : Omit<T, 'output' | 'schemas'>;

/**
 * Runtime options for state machine execution.
 *
 * @example
 *
 * ```ts
 * const machine = createMachine({
 *   // ... machine config
 *   options: {
 *     maxIterations: 5000
 *     // other runtime options can be added here
 *   }
 * });
 * ```
 */
export interface MachineOptions {
  /**
   * Maximum number of microsteps one macrostep may take before an
   * `InfiniteTransitionError` is thrown. Unbounded by default; development
   * builds warn once per machine when a macrostep passes 1000 microsteps. Set
   * a bound to turn a runaway cycle of eventless transitions or raised events
   * into an error instead of a hang.
   *
   * @default Infinity
   */
  maxIterations?: number;
}

type MachineSchemas<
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
  TRejectionSchemaMap extends Record<string, StandardSchemaV1> = Record<
    string,
    StandardSchemaV1
  >,
  TReplySchemaMap extends Record<string, StandardSchemaV1> = Record<
    string,
    StandardSchemaV1
  >
> = {
  events?: TEventSchemaMap;
  internalEvents?: TInternalEventSchemaMap;
  actions?: ActionSchemas;
  guards?: GuardSchemas;
  context?: TContextSchema;
  emitted?: TEmittedSchemaMap;
  rejections?: TRejectionSchemaMap;
  /**
   * Reply schemas for askable events, keyed by event type. An event listed
   * here arrives with a `replyTo` token and is answered with
   * `enq.reply(event.replyTo, value)`; callers use `actor.ask(event)`.
   */
  replies?: TReplySchemaMap;
  input?: TInputSchema;
  output?: TOutputSchema;
  meta?: TMetaSchema;
  transitionMeta?: TTransitionMetaSchema;
  tags?: TTagSchema;
  children?: TChildrenSchemaMap;
};

export type AnyMachineSchemas = MachineSchemas<
  StandardSchemaV1,
  Record<string, StandardSchemaV1>,
  Record<string, StandardSchemaV1>,
  Record<string, StandardSchemaV1>,
  StandardSchemaV1,
  StandardSchemaV1,
  StandardSchemaV1,
  StandardSchemaV1,
  StandardSchemaV1,
  Record<string, StandardSchemaV1>
>;

/**
 * The v5 `types` key has no v6 equivalent. Typing it as this message makes the
 * compiler print the replacement rather than accepting dead configuration.
 */
type RemovedTypesKey =
  '`types` was replaced by `schemas` in v6. Declare `context`, `events` and the other contracts under `schemas`, or run `xstate-codemod migrate --transform types-to-schemas`.';

/** @public */
export type Next_MachineConfig<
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
  TContext extends MachineContext = InferOutput<TContextSchema, MachineContext>,
  TEvent extends EventObject =
    | InferEvents<TEventSchemaMap>
    | InferInternalEvents<TInternalEventSchemaMap>,
  TChildren extends Record<string, AnyActorRef | undefined> =
    InferChildren<TChildrenSchemaMap>,
  TDelays extends string = string,
  _TTag extends string = string,
  TActionMap extends Sources['actions'] = Sources['actions'],
  TActorMap extends Sources['actors'] = Sources['actors'],
  TGuardMap extends Sources['guards'] = Sources['guards'],
  TDelayMap extends Sources['delays'] = Sources['delays'],
  TContextRequired extends boolean = IsNever<TContext> extends true
    ? false
    : true,
  TSystemRegistry extends SystemRegistry = SystemRegistry,
  TRejectionSchemaMap extends Record<string, StandardSchemaV1> = Record<
    string,
    StandardSchemaV1
  >,
  TReplySchemaMap extends Record<string, StandardSchemaV1> = Record<
    string,
    StandardSchemaV1
  >
> = (RootStateConfig<
  Next_StateNodeConfig<
    TContext,
    DoNotInfer<TEvent>,
    DoNotInfer<TDelays>,
    DoNotInfer<StandardSchemaV1.InferOutput<TTagSchema> & string>,
    DoNotInfer<StandardSchemaV1.InferOutput<TOutputSchema>>,
    DoNotInfer<InferEvents<TEmittedSchemaMap>>,
    DoNotInfer<InferOutput<TMetaSchema, MetaObject>>,
    DoNotInfer<TChildren>,
    DoNotInfer<TActionMap>,
    DoNotInfer<TActorMap>,
    DoNotInfer<TGuardMap>,
    DoNotInfer<TDelayMap>,
    Record<string, unknown> | undefined,
    Record<string, unknown>,
    DoNotInfer<TSystemRegistry>,
    DoNotInfer<InferOutput<TOutputSchema, unknown>>,
    DoNotInfer<
      StandardSchemaV1 extends TTransitionMetaSchema
        ? InferOutput<TMetaSchema, MetaObject>
        : InferOutput<TTransitionMetaSchema, MetaObject>
    >,
    DoNotInfer<
      RejectionsFromConfig<{
        schemas: { rejections: TRejectionSchemaMap };
      }>
    >
  >
> & {
  /**
   * Declared only so that a leftover v5 `types` key is rejected instead of
   * being accepted and silently ignored: nothing reads it in v6.
   */
  types?: RemovedTypesKey;
  /** Named assertions checked on settled machine snapshots. */
  invariants?: MachineInvariants<DoNotInfer<TContext>>;
  /** Declared only so that the removed top-level key is rejected. */
  internalEvents?: '`internalEvents` moved to `schemas.internalEvents` in v6.';
  schemas?: MachineSchemas<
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
    TReplySchemaMap
  >;
  actions?: TActionMap;
  guards?: TGuardMap & GuardSourceMap<TContext, TEvent>;
  actors?: TActorMap;
  /** The machine's own version. */
  version?: string;
  /**
   * Migrates a persisted snapshot created by a different version of this
   * machine to the current `version`. Called during restore when the persisted
   * snapshot's `version` does not match the machine's `version` (`fromVersion`
   * is the persisted version, possibly `undefined`). Restoring a
   * version-mismatched snapshot without a `migrate` function throws.
   */
  migrate?: (
    persistedSnapshot: any,
    fromVersion: string | undefined
  ) => unknown;
  // TODO: make it conditionally required
  output?:
    | Mapper<
        TContext,
        DoneStateEvent<DoNotInfer<InferOutput<TOutputSchema, unknown>>>,
        DoNotInfer<InferOutput<TOutputSchema, unknown>>,
        TEvent,
        TContext,
        InferEvents<TEmittedSchemaMap>
      >
    | DoNotInfer<InferOutput<TOutputSchema, unknown>>;
  delays?: {
    [K in TDelays | number]?:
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
  options?: MachineOptions;
}) &
  (TContextRequired extends false
    ? {
        context?: InitialContext<
          LowInfer<TContext>,
          TActorMap,
          InferOutput<TInputSchema, unknown>,
          TEvent,
          InferEvents<TEmittedSchemaMap>
        >;
      }
    : {
        context: InitialContext<
          LowInfer<TContext>,
          TActorMap,
          InferOutput<TInputSchema, unknown>,
          TEvent,
          InferEvents<TEmittedSchemaMap>
        >;
      });

/**
 * Recursively widens literal types and strips `readonly`. Used to widen context
 * inferred from a literal initial value (e.g. `{ count: 0 }` becomes `{ count:
 * number }`), since `createMachine`'s `const` state-schema inference would
 * otherwise freeze context at its initial literal type and make every context
 * update a type error.
 *
 * @public
 */
export type WidenLiterals<T> = T extends string
  ? string
  : T extends number
    ? number
    : T extends boolean
      ? boolean
      : T extends bigint
        ? bigint
        : T extends (...args: any[]) => any
          ? T
          : T extends readonly (infer U)[]
            ? WidenLiterals<U>[]
            : T extends object
              ? { -readonly [K in keyof T]: WidenLiterals<T[K]> }
              : T;

type InvokeSrcArgs<
  TContext extends MachineContext,
  TEvent extends EventObject,
  TActorMap extends Sources['actors']
> = {
  actors: TActorMap;
  context: TContext;
  event: TEvent;
  self: AnyActorRef;
};

/** @public Arguments passed to an invoked actor input mapper. */
export type InvokeInputArgs<
  TContext extends MachineContext,
  TEvent extends EventObject,
  TEmitted extends EventObject,
  TChildren extends Record<string, AnyActorRef | undefined>,
  TInput = undefined,
  TSystemRegistry extends SystemRegistry = SystemRegistry
> = {
  context: TContext;
  event: TEvent;
  input: TInput;
  system: SystemRuntime<TSystemRegistry>;
  self: ActorSelf<
    MachineSnapshot<
      TContext,
      TEvent,
      TChildren,
      StateValue,
      string,
      unknown,
      MetaObject,
      any // the machine's state schema is not in scope; `any` keeps every state id indexable
    >,
    TEvent,
    TEmitted
  >;
};

type HasExplicitChildren<
  TChildren extends Record<string, AnyActorRef | undefined>
> = string extends keyof TChildren
  ? false
  : [keyof TChildren] extends [never]
    ? false
    : true;

/**
 * @public Completion events (`xstate.done.actor` / `xstate.error.actor`) of
 * the children declared in `schemas.children`, keyed by `actorId`. Folded into
 * the event union seen by `entry`, `exit`, guards and transition functions.
 */
export type ChildCompletionEvents<
  TChildren extends Record<string, AnyActorRef | undefined>
> =
  HasExplicitChildren<TChildren> extends true
    ? Values<{
        [K in keyof TChildren & string]:
          | DoneActorEvent<OutputFrom<NonNullable<TChildren[K]>>, K>
          | ErrorActorEvent<ErrorFrom<NonNullable<TChildren[K]>>, K>;
      }>
    : never;

// Distributes: when `src` can return several actors, each must match the child.
type ChildIdForLogic<
  TLogic extends AnyActorLogic,
  TChildren extends Record<string, AnyActorRef | undefined>
> =
  HasExplicitChildren<TChildren> extends true
    ? Values<{
        [K in keyof TChildren & string]: [
          TLogic extends AnyActorLogic
            ? ActorRefFrom<TLogic> extends NonNullable<TChildren[K]>
              ? true
              : false
            : never
        ] extends [true]
          ? K
          : never;
      }>
    : string;

type LogicForChildRef<TActorRef> =
  NonNullable<TActorRef> extends ActorRef<
    infer TSnapshot,
    infer TEvent,
    infer TEmitted,
    any
  >
    ? ActorLogic<TSnapshot, TEvent, any, any, TEmitted>
    : never;

/**
 * The `onDone` config for inline (unregistered-logic) invoke branches.
 *
 * When the actor map has registered sources, this deliberately has no
 * function forms (no transition function, no context mapper): passing a
 * registered logic value as `src` makes TypeScript narrow the invoke union to
 * the matching registered branch plus the inline branch, and per-actor
 * `event.output` inference in `onDone` callbacks only survives if the
 * registered branch contributes the union's only call signature. Inline
 * (unregistered) logic in such setups can use the object/target forms, or be
 * registered to get function-form transitions.
 *
 * With no registered sources (empty or permissive maps) there is no competing
 * branch, so the full transition config is allowed.
 */
type InlineInvokeOnDone<
  TContext extends MachineContext,
  TEvent extends EventObject,
  TEmitted extends EventObject,
  TActionMap extends Sources['actions'],
  TActorMap extends Sources['actors'],
  TGuardMap extends Sources['guards'],
  TDelayMap extends Sources['delays'],
  TMeta extends MetaObject,
  TChildren extends Record<string, AnyActorRef | undefined>,
  TRejection extends EventObject = EventObject,
  TInput = undefined
> = [keyof TActorMap & string] extends [never]
  ? Next_TransitionConfigOrTarget<
      TContext,
      DoneActorEvent<unknown>,
      TEvent,
      TEmitted,
      TActionMap,
      TActorMap,
      TGuardMap,
      TDelayMap,
      TMeta,
      TInput,
      TChildren,
      TRejection
    >
  : string extends keyof TActorMap
    ? Next_TransitionConfigOrTarget<
        TContext,
        DoneActorEvent<OutputFrom<TActorMap[keyof TActorMap & string]>>,
        TEvent,
        TEmitted,
        TActionMap,
        TActorMap,
        TGuardMap,
        TDelayMap,
        TMeta,
        TInput,
        TChildren,
        TRejection
      >
    :
        | undefined
        | {
            matches?: EventPayloadPattern<DoneActorEvent>;
            target?: string | string[];
            context?: TransitionContextPatch<TContext>;
            description?: string;
            reenter?: boolean;
            meta?: TMeta;
            input?:
              | Record<string, unknown>
              | ((args: {
                  context: any;
                  event: any;
                }) => Record<string, unknown>);
          };

/**
 * The `input` config for inline (unregistered-logic) invoke branches.
 *
 * When the actor map has registered sources, the mapper branch returns `never`
 * rather than `unknown`: passing a registered logic value as `src` makes
 * TypeScript narrow the invoke union to the matching registered branch plus the
 * inline branch, and a competing `(args) => unknown` (or
 * `=> NonReducibleUnknown`) signature subtype-reduces the registered branch's
 * `(args) => InputFrom<...>` out of the union, losing contextual return typing
 * (so literal properties widen to `string`). Returning `never` lets the
 * registered branch's signature win union reduction while still contextually
 * typing `args` for unregistered inline logic (whose mapper function is
 * accepted by `NonReducibleUnknown`).
 *
 * With no registered sources (empty or permissive maps) there is no competing
 * branch, so `=> unknown` is kept.
 */
type InlineInvokeInput<
  TContext extends MachineContext,
  TEvent extends EventObject,
  TEmitted extends EventObject,
  TChildren extends Record<string, AnyActorRef | undefined>,
  TActorMap extends Sources['actors'],
  TInput = undefined,
  TSystemRegistry extends SystemRegistry = SystemRegistry
> = [keyof TActorMap & string] extends [never]
  ?
      | ((
          args: InvokeInputArgs<
            TContext,
            TEvent,
            TEmitted,
            TChildren,
            TInput,
            TSystemRegistry
          >
        ) => unknown)
      | NonReducibleUnknown
  : string extends keyof TActorMap
    ?
        | ((
            args: InvokeInputArgs<
              TContext,
              TEvent,
              TEmitted,
              TChildren,
              TInput,
              TSystemRegistry
            >
          ) => unknown)
        | NonReducibleUnknown
    :
        | ((
            args: InvokeInputArgs<
              TContext,
              TEvent,
              TEmitted,
              TChildren,
              TInput,
              TSystemRegistry
            >
          ) => never)
        | NonReducibleUnknown;

/**
 * A `src` function returning unregistered logic. With registered sources, such
 * functions belong to `DynamicInvokeConfig`, which keeps
 * `input` checked.
 */
type InlineInvokeSrcFunction<
  TContext extends MachineContext,
  TEvent extends EventObject,
  TActorMap extends Sources['actors'],
  TLogic
> = [keyof TActorMap & string] extends [never]
  ? (args: InvokeSrcArgs<TContext, TEvent, TActorMap>) => TLogic
  : never;

type SourceInputs<TActorMap extends Sources['actors']> = {
  [J in keyof TActorMap & string]: InputFrom<TActorMap[J]>;
};

// An `any` input only guarantees compatibility with unknown inputs.
type CheckedInput<T> = 0 extends 1 & T ? unknown : T;

/** Skip pairwise comparisons when every source accepts the same inputs. */
type SourcesAcceptingInputOf<
  TActorMap extends Sources['actors'],
  K extends keyof TActorMap & string,
  TInputs extends SourceInputs<TActorMap> = SourceInputs<TActorMap>
> =
  Record<keyof TInputs, CheckedInput<Values<TInputs>>> extends TInputs
    ? keyof TActorMap & string
    : Values<{
        [J in keyof TActorMap & string]: [CheckedInput<TInputs[K]>] extends [
          TInputs[J]
        ]
          ? J
          : never;
      }>;

type InlineChildInvokeConfig<
  TContext extends MachineContext,
  TEvent extends EventObject,
  TEmitted extends EventObject,
  TChildren extends Record<string, AnyActorRef | undefined>,
  TActionMap extends Sources['actions'],
  TActorMap extends Sources['actors'],
  TGuardMap extends Sources['guards'],
  TDelayMap extends Sources['delays'],
  TMeta extends MetaObject,
  TSystemRegistry extends SystemRegistry,
  TInput = undefined,
  TRejection extends EventObject = EventObject
> = Values<{
  [K in keyof TChildren & string]: Omit<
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
      TRejection,
      RejectionActorEvent,
      TInput
    >,
    'onDone'
  > & {
    onDone?: InlineInvokeOnDone<
      TContext,
      TEvent,
      TEmitted,
      TActionMap,
      TActorMap,
      TGuardMap,
      TDelayMap,
      TMeta,
      TChildren,
      TRejection,
      TInput
    >;
    id: K;
    src:
      | LogicForChildRef<TChildren[K]>
      | InlineInvokeSrcFunction<
          TContext,
          TEvent,
          TActorMap,
          LogicForChildRef<TChildren[K]>
        >;
    input?: InlineInvokeInput<
      TContext,
      TEvent,
      TEmitted,
      TChildren,
      TActorMap,
      TInput,
      TSystemRegistry
    >;
  };
}>;

type InlineInvokeConfig<
  TContext extends MachineContext,
  TEvent extends EventObject,
  TEmitted extends EventObject,
  TChildren extends Record<string, AnyActorRef | undefined>,
  TActionMap extends Sources['actions'],
  TActorMap extends Sources['actors'],
  TGuardMap extends Sources['guards'],
  TDelayMap extends Sources['delays'],
  TMeta extends MetaObject,
  TSystemRegistry extends SystemRegistry,
  TInput = undefined,
  TRejection extends EventObject = EventObject
> =
  HasExplicitChildren<TChildren> extends true
    ? InlineChildInvokeConfig<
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
        TInput,
        TRejection
      >
    : Omit<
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
          TRejection,
          RejectionActorEvent,
          TInput
        >,
        'onDone'
      > & {
        onDone?: InlineInvokeOnDone<
          TContext,
          TEvent,
          TEmitted,
          TActionMap,
          TActorMap,
          TGuardMap,
          TDelayMap,
          TMeta,
          TChildren,
          TRejection,
          TInput
        >;
        src:
          | AnyActorLogic
          | InlineInvokeSrcFunction<TContext, TEvent, TActorMap, AnyActorLogic>;
        input?: InlineInvokeInput<
          TContext,
          TEvent,
          TEmitted,
          TChildren,
          TActorMap,
          TInput,
          TSystemRegistry
        >;
      };

// Symbol-keyed, so editors do not suggest the key.
declare const unsatisfiable: unique symbol;

// Unsatisfiable rather than `undefined`: a unit type would make `input` a
// discriminant and drop contextual typing from the other invoke branches.
// Errors show this name: register the logic in `actors` to give it `input`.
interface UnregisteredLogicInput {
  [unsatisfiable]: never;
}

/** Distributes, so a child declared as several refs accepts logic for each. */
type LogicForEachChildRef<TActorRef> = TActorRef extends unknown
  ? LogicForChildRef<TActorRef>
  : never;

/** Keys among `TKeys` whose actors match the child declared as `TChildRef`. */
type SourcesMatchingChild<
  TActorMap extends Sources['actors'],
  TKeys extends keyof TActorMap,
  TChildRef
> = TKeys extends unknown
  ? ActorRefFrom<TActorMap[TKeys]> extends NonNullable<TChildRef>
    ? TKeys
    : never
  : never;

// Has no call signature, so it leaves callback inference to other branches.
interface HandledByRegisteredBranch {
  [unsatisfiable]: never;
}

/**
 * With fewer than two `TKeys`, a registered branch already types the invoke,
 * and a second callback signature here would lose its `event.output` inference.
 * The check is per property: a conditional around the whole branch would stay
 * unresolved in generic functions and drop inference there.
 */
type DynamicInvokeHandlers<TBase, TKeys> = {
  [P in keyof TBase]: P extends 'onDone' | 'onError'
    ? true extends IsUnion<TKeys>
      ? TBase[P]
      : HandledByRegisteredBranch
    : TBase[P];
};

/**
 * An invoke whose `src` function returns one of `TKeys`, with `input` accepted
 * by source `K`.
 */
type DynamicInvokeBranch<
  TContext extends MachineContext,
  TEvent extends EventObject,
  TEmitted extends EventObject,
  TChildren extends Record<string, AnyActorRef | undefined>,
  TActionMap extends Sources['actions'],
  TActorMap extends Sources['actors'],
  TGuardMap extends Sources['guards'],
  TDelayMap extends Sources['delays'],
  TMeta extends MetaObject,
  TSystemRegistry extends SystemRegistry,
  TInput,
  TRejection extends EventObject,
  K extends keyof TActorMap,
  TKeys extends keyof TActorMap,
  TId
> = DynamicInvokeHandlers<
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
    DoneActorEvent<OutputFrom<TActorMap[TKeys]>>,
    ErrorActorEvent<ErrorFrom<TActorMap[TKeys]>>,
    TRejection,
    RejectionActorEvent<
      RejectionFromLogic<TActorMap[TKeys]>,
      EventFromLogic<TActorMap[TKeys]>
    >,
    TInput
  >,
  TKeys
> & {
  src: (
    args: InvokeSrcArgs<TContext, TEvent, TActorMap>
  ) => TKeys | TActorMap[TKeys];
  input?:
    | ((
        args: InvokeInputArgs<
          TContext,
          TEvent,
          TEmitted,
          TChildren,
          TInput,
          TSystemRegistry
        >
      ) => InputFrom<TActorMap[K]>)
    | ([unknown] extends [InputFrom<TActorMap[K]>]
        ? NonReducibleUnknown
        : InputFrom<TActorMap[K]>);
} & TId;

/**
 * Invoke config whose `src` function chooses between several actors. Registered
 * sources are grouped by the input they accept, so `input` stays checked
 * against every source the function can return. Unregistered logic has no
 * declared input to check, so it cannot take `input` here.
 */
type DynamicInvokeConfig<
  TContext extends MachineContext,
  TEvent extends EventObject,
  TEmitted extends EventObject,
  TChildren extends Record<string, AnyActorRef | undefined>,
  TActionMap extends Sources['actions'],
  TActorMap extends Sources['actors'],
  TGuardMap extends Sources['guards'],
  TDelayMap extends Sources['delays'],
  TMeta extends MetaObject,
  TSystemRegistry extends SystemRegistry,
  TInput = undefined,
  TRejection extends EventObject = EventObject
> =
  | (IsUnion<keyof TActorMap & string> extends true
      ? {
          [K in keyof TActorMap & string]:
            | DynamicInvokeBranch<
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
                TInput,
                TRejection,
                K,
                SourcesAcceptingInputOf<TActorMap, K>,
                HasExplicitChildren<TChildren> extends true
                  ? { id?: undefined }
                  : { id?: string }
              >
            // With an `id` declared in `schemas.children`, the function can only
            // return sources that match that child.
            | (HasExplicitChildren<TChildren> extends true
                ? Values<{
                    [C in keyof TChildren & string]: DynamicInvokeBranch<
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
                      TInput,
                      TRejection,
                      K,
                      SourcesMatchingChild<
                        TActorMap,
                        SourcesAcceptingInputOf<TActorMap, K>,
                        TChildren[C]
                      >,
                      { id: C }
                    >;
                  }>
                : never);
        }[keyof TActorMap & string]
      : never)
  | ([keyof TActorMap & string] extends [never]
      ? never
      : Omit<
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
            DoneActorEvent,
            ErrorActorEvent,
            TRejection,
            RejectionActorEvent,
            TInput
          >,
          'onDone'
        > & {
          onDone?: InlineInvokeOnDone<
            TContext,
            TEvent,
            TEmitted,
            TActionMap,
            TActorMap,
            TGuardMap,
            TDelayMap,
            TMeta,
            TChildren,
            TRejection,
            TInput
          >;
          input?: UnregisteredLogicInput;
        } & (HasExplicitChildren<TChildren> extends true
            ? Values<{
                [C in keyof TChildren & string]: {
                  id: C;
                  src: (
                    args: InvokeSrcArgs<TContext, TEvent, TActorMap>
                  ) => LogicForEachChildRef<NonNullable<TChildren[C]>>;
                };
              }>
            : {
                src: (
                  args: InvokeSrcArgs<TContext, TEvent, TActorMap>
                ) => AnyActorLogic;
              }));

/**
 * Invoke config. A union of:
 *
 * - One branch per registered actor source (distributed over the `actors` map),
 *   where `src` — a key, the logic itself, or a resolver function returning
 *   either — is correlated with `input`, so static and mapped inputs typecheck
 *   against that logic's input type.
 * - Branches for a resolver function that chooses between several actors.
 * - A branch for inline (unregistered) actor logic values, whose `input` cannot
 *   be correlated (the config is not generic over inline logic).
 *
 * @public
 */
export type Next_InvokeConfig<
  TContext extends MachineContext,
  TEvent extends EventObject,
  TEmitted extends EventObject,
  TChildren extends Record<string, AnyActorRef | undefined>,
  TActionMap extends Sources['actions'],
  TActorMap extends Sources['actors'],
  TGuardMap extends Sources['guards'],
  TDelayMap extends Sources['delays'],
  TMeta extends MetaObject,
  TSystemRegistry extends SystemRegistry = SystemRegistry,
  TInput = undefined,
  TRejection extends EventObject = EventObject
> = string extends keyof TActorMap
  ? // No registered actor sources (permissive map): `src`/`input` cannot be
    // correlated. A mapped type over `string` would also defer resolution and
    // break contextual typing, so this case is its own branch.
    HasExplicitChildren<TChildren> extends true
    ? InlineInvokeConfig<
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
        TInput,
        TRejection
      >
    : Next_InvokeConfigBase<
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
        TRejection,
        RejectionActorEvent,
        TInput
      > & {
        src:
          | string
          | AnyActorLogic
          | ((
              args: InvokeSrcArgs<TContext, TEvent, TActorMap>
            ) => string | AnyActorLogic);
        input?:
          | ((
              args: InvokeInputArgs<
                TContext,
                TEvent,
                TEmitted,
                TChildren,
                TInput,
                TSystemRegistry
              >
            ) => unknown)
          | NonReducibleUnknown;
      }
  :
      | {
          [K in keyof TActorMap & string]: Next_InvokeConfigBase<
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
            DoneActorEvent<OutputFrom<TActorMap[K]>>,
            ErrorActorEvent<ErrorFrom<TActorMap[K]>>,
            TRejection,
            RejectionActorEvent<
              RejectionFromLogic<TActorMap[K]>,
              EventFromLogic<TActorMap[K]>
            >,
            TInput
          > & {
            id?: ChildIdForLogic<TActorMap[K], TChildren>;
            input?:
              | ((
                  args: InvokeInputArgs<
                    TContext,
                    TEvent,
                    TEmitted,
                    TChildren,
                    TInput,
                    TSystemRegistry
                  >
                ) => InputFrom<TActorMap[K]>)
              | ([unknown] extends [InputFrom<TActorMap[K]>]
                  ? NonReducibleUnknown
                  : InputFrom<TActorMap[K]>);
          } & (
              | {
                  src: K;
                }
              | {
                  src: TActorMap[K];
                }
              | {
                  src: (
                    args: InvokeSrcArgs<TContext, TEvent, TActorMap>
                  ) => K | TActorMap[K];
                }
            );
        }[keyof TActorMap & string]
      | DynamicInvokeConfig<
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
          TInput,
          TRejection
        >
      | InlineInvokeConfig<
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
          TInput,
          TRejection
        >;

export interface Next_InvokeConfigBase<
  TContext extends MachineContext,
  TEvent extends EventObject,
  TEmitted extends EventObject,
  TChildren extends Record<string, AnyActorRef | undefined>,
  TActionMap extends Sources['actions'],
  TActorMap extends Sources['actors'],
  TGuardMap extends Sources['guards'],
  TDelayMap extends Sources['delays'],
  TMeta extends MetaObject,
  TSystemRegistry extends SystemRegistry,
  TDoneEvent extends EventObject = [keyof TActorMap & string] extends [never]
    ? DoneActorEvent<any>
    : DoneActorEvent<OutputFrom<TActorMap[keyof TActorMap & string]>>,
  TErrorEvent extends EventObject = [keyof TActorMap & string] extends [never]
    ? ErrorActorEvent<any>
    : ErrorActorEvent<ErrorFrom<TActorMap[keyof TActorMap & string]>>,
  TRejection extends EventObject = EventObject,
  TRejectionEvent extends EventObject = RejectionActorEvent,
  TInput = undefined
> {
  id?: string;
  registryKey?: keyof TSystemRegistry & string;
  onDone?: Next_TransitionConfigOrTarget<
    TContext,
    TDoneEvent,
    TEvent,
    TEmitted,
    TActionMap,
    TActorMap,
    TGuardMap,
    TDelayMap,
    TMeta,
    TInput,
    TChildren,
    TRejection
  >;
  onError?: Next_TransitionConfigOrTarget<
    TContext,
    TErrorEvent,
    TEvent,
    TEmitted,
    TActionMap,
    TActorMap,
    TGuardMap,
    TDelayMap,
    TMeta,
    TInput,
    TChildren,
    TRejection
  >;
  onSnapshot?: Next_TransitionConfigOrTarget<
    TContext,
    SnapshotEvent<any>,
    TEvent,
    TEmitted,
    TActionMap,
    TActorMap,
    TGuardMap,
    TDelayMap,
    TMeta,
    TInput,
    TChildren,
    TRejection
  >;
  /**
   * Transition taken when the invoked actor rejects an event with
   * `reject(...)`. The event carries the child's `rejections` and the
   * rejected `event`.
   */
  onRejection?: Next_TransitionConfigOrTarget<
    TContext,
    TRejectionEvent,
    TEvent,
    TEmitted,
    TActionMap,
    TActorMap,
    TGuardMap,
    TDelayMap,
    TMeta,
    TInput,
    TChildren,
    TRejection
  >;
  /**
   * The duration (in ms) after which this invocation will time out if it has
   * not completed. "This task is taking too long."
   *
   * When the timeout expires, the `onTimeout` transition is taken. If the
   * invoke completes first, the timeout is cancelled.
   */
  timeout?: number | ((args: { context: TContext; event: TEvent }) => number);
  /**
   * Transition taken when the invoke-level `timeout` expires. Required when
   * `timeout` is set on an invoke.
   */
  onTimeout?: Next_TransitionConfigOrTarget<
    TContext,
    ActorTimeoutEvent,
    TEvent,
    TEmitted,
    TActionMap,
    TActorMap,
    TGuardMap,
    TDelayMap,
    TMeta,
    TInput,
    TChildren,
    TRejection
  >;
}

/** Lookup state input type from an input map, with fallback to undefined */
type LookupInput<
  TInputMap extends Record<string, unknown>,
  K extends string
> = K extends keyof TInputMap ? TInputMap[K] : undefined;

type StateAction<
  TContext extends MachineContext,
  TEvent extends EventObject,
  TEmittedEvent extends EventObject,
  TActionMap extends Sources['actions'],
  TActorMap extends Sources['actors'],
  TGuardMap extends Sources['guards'],
  TDelayMap extends Sources['delays'],
  TInput = Record<string, unknown> | undefined,
  TChildren extends Record<string, AnyActorRef | undefined> = {}
> = (
  _: Omit<
    Parameters<
      Action<
        TContext,
        TEvent,
        TEmittedEvent,
        TActionMap,
        TActorMap,
        TGuardMap,
        TDelayMap,
        never
      >
    >[0],
    'params' | 'children'
  > & {
    children: HasExplicitChildren<TChildren> extends true
      ? TChildren
      : Record<string, AnyActor | undefined>;
    input: TInput;
    /** The state node being entered (`entry`) or exited (`exit`). */
    stateNode: AnyStateNode;
  },
  enqueue: EnqueueObject<
    TEvent,
    TEmittedEvent,
    SystemRegistry,
    TActorMap,
    TChildren
  >
) => {
  context?: Partial<[TContext] extends [never] ? any : TContext>;
  children?: HasExplicitChildren<TChildren> extends true
    ? Record<string, AnyActor | TChildren[keyof TChildren] | undefined> & {
        [K in keyof TChildren]?: TChildren[K] | AnyActor | undefined;
      }
    : Record<string, AnyActor | undefined>;
} | void;

type Next_ChoiceTarget<
  TContext extends MachineContext,
  TMeta extends MetaObject
> = {
  target: TransitionTargetString | TransitionTargetString[];
  context?: TransitionContextPatch<TContext>;
  description?: string;
  reenter?: boolean;
  meta?: TMeta;
  input?:
    | Record<string, unknown>
    | ((args: { context: any; event: any }) => Record<string, unknown>);
};

type Next_ChoiceArgs<
  TContext extends MachineContext,
  TCurrentEvent extends EventObject,
  TEvent extends EventObject,
  TEmitted extends EventObject,
  TActionMap extends Sources['actions'],
  TActorMap extends Sources['actors'],
  TGuardMap extends Sources['guards'],
  TDelayMap extends Sources['delays'],
  _TCtx extends MachineContext = [TContext] extends [never] ? any : TContext
> = Omit<
  Parameters<
    TransitionConfigFunction<
      TContext,
      TCurrentEvent,
      TEvent,
      TEmitted,
      TActionMap,
      TActorMap,
      TGuardMap,
      TDelayMap,
      MetaObject,
      undefined, // TInput
      _TCtx
    >
  >[0],
  'reject'
>;

/**
 * Use `true` or a static config object to enable a route unconditionally.
 * A transition-style function can block the route by returning `undefined` or
 * `false`, or allow it by returning `true` or a config object.
 *
 * Guard objects/strings on routes are only produced by the JSON layer
 * (`machineFromJSON`) — authoring uses the function form.
 */
type Next_RouteConfig<
  TContext extends MachineContext,
  TEvent extends EventObject,
  TEmitted extends EventObject,
  TMeta extends MetaObject,
  TActionMap extends Sources['actions'],
  TActorMap extends Sources['actors'],
  TGuardMap extends Sources['guards'],
  TDelayMap extends Sources['delays']
> =
  | true
  | {
      description?: string;
      reenter?: boolean;
      meta?: TMeta;
      input?:
        | Record<string, unknown>
        | ((args: { context: any; event: any }) => Record<string, unknown>);
    }
  | ((
      args: Next_ChoiceArgs<
        TContext,
        TEvent,
        TEvent,
        TEmitted,
        TActionMap,
        TActorMap,
        TGuardMap,
        TDelayMap
      >
    ) =>
      | boolean
      | void
      | {
          context?: TContext;
          reenter?: boolean;
          meta?: TMeta;
          input?:
            | Record<string, unknown>
            | ((args: { context: any; event: any }) => Record<string, unknown>);
        });

type Next_ChoiceConfigFunction<
  TContext extends MachineContext,
  TCurrentEvent extends EventObject,
  TEvent extends EventObject,
  TEmitted extends EventObject,
  TActionMap extends Sources['actions'],
  TActorMap extends Sources['actors'],
  TGuardMap extends Sources['guards'],
  TDelayMap extends Sources['delays'],
  TMeta extends MetaObject,
  _TCtx extends MachineContext = [TContext] extends [never] ? any : TContext
> = (
  args: Next_ChoiceArgs<
    TContext,
    TCurrentEvent,
    TEvent,
    TEmitted,
    TActionMap,
    TActorMap,
    TGuardMap,
    TDelayMap,
    _TCtx
  >
) => Next_ChoiceTarget<TContext, TMeta>;

/** @public */
export type Next_StateNodeConfig<
  TContext extends MachineContext,
  TEvent extends EventObject,
  TDelays extends string,
  TTag extends string,
  _TOutput,
  TEmitted extends EventObject,
  TStateMeta extends MetaObject,
  TChildren extends Record<string, AnyActorRef | undefined>,
  TActionMap extends Sources['actions'],
  TActorMap extends Sources['actors'],
  TGuardMap extends Sources['guards'],
  TDelayMap extends Sources['delays'],
  TInput = Record<string, unknown> | undefined,
  TInputMap extends Record<string, unknown> = Record<string, unknown>,
  TSystemRegistry extends SystemRegistry = SystemRegistry,
  TChildOutput = unknown,
  TTransitionMeta extends MetaObject = TStateMeta,
  TRejection extends EventObject = EventObject
> =
  | Next_RegularStateNodeConfig<
      TContext,
      TEvent,
      TDelays,
      TTag,
      _TOutput,
      TEmitted,
      TStateMeta,
      TTransitionMeta,
      TChildren,
      TActionMap,
      TActorMap,
      TGuardMap,
      TDelayMap,
      TInput,
      TInputMap,
      TSystemRegistry,
      TChildOutput,
      TRejection
    >
  | Next_ChoiceStateNodeConfig<
      TContext,
      TEvent,
      TTag,
      TStateMeta,
      TTransitionMeta,
      TActionMap,
      TActorMap,
      TGuardMap,
      TDelayMap,
      TEmitted
    >
  | ForkStateNodeConfig<TStateMeta>
  | JoinStateNodeConfig<TStateMeta>;

interface PassThroughStateNodeConfig<TStateMeta extends MetaObject> {
  schemas?: SetupStateSchemas;
  id?: string | undefined;
  order?: number;
  description?: string;
  meta?: TStateMeta;
  invoke?: never;
  after?: never;
  on?: never;
  entry?: never;
  exit?: never;
  always?: never;
  states?: never;
  initial?: never;
  onDone?: never;
  onError?: never;
  timeout?: never;
  onTimeout?: never;
  history?: never;
  output?: never;
  choice?: never;
  route?: never;
  tags?: never;
}

/**
 * A pass-through state that enters several regions of a parallel state.
 *
 * @public
 */
export interface ForkStateNodeConfig<
  TStateMeta extends MetaObject = MetaObject
> extends PassThroughStateNodeConfig<TStateMeta> {
  type: 'fork';
  /** One target in each region to enter. Other regions start by default. */
  target: readonly [string, string, ...string[]];
}

/**
 * A pass-through state that leaves a parallel state once every participating
 * region is ready.
 *
 * @public
 */
export interface JoinStateNodeConfig<
  TStateMeta extends MetaObject = MetaObject
> extends PassThroughStateNodeConfig<TStateMeta> {
  type: 'join';
  /** The state to enter once every participating region is ready. */
  target: string;
}

/** @public Referenced by emitted declarations of `Next_StateNodeConfig`. */
export interface Next_ChoiceStateNodeConfig<
  TContext extends MachineContext,
  TEvent extends EventObject,
  TTag extends string,
  TStateMeta extends MetaObject,
  TTransitionMeta extends MetaObject,
  TActionMap extends Sources['actions'],
  TActorMap extends Sources['actors'],
  TGuardMap extends Sources['guards'],
  TDelayMap extends Sources['delays'],
  TEmitted extends EventObject = EventObject
> {
  schemas?: SetupStateSchemas;
  type: 'choice';
  /** Function that resolves this choice state to a target. */
  choice: Next_ChoiceConfigFunction<
    TContext,
    TEvent,
    TEvent,
    TEmitted,
    TActionMap,
    TActorMap,
    TGuardMap,
    TDelayMap,
    TTransitionMeta
  >;
  id?: string | undefined;
  order?: number;
  tags?: TTag[];
  description?: string;
  meta?: TStateMeta;
  route?:
    | Next_RouteConfig<
        TContext,
        TEvent,
        TEmitted,
        TTransitionMeta,
        TActionMap,
        TActorMap,
        TGuardMap,
        TDelayMap
      >
    | undefined;
  initial?: never;
  history?: never;
  states?: never;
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
  output?: never;
  target?: never;
}

/** @public Referenced by emitted declarations of `Next_StateNodeConfig`. */
export interface Next_RegularStateNodeConfig<
  TContext extends MachineContext,
  TEvent extends EventObject,
  TDelays extends string,
  TTag extends string,
  TOutput,
  TEmitted extends EventObject,
  TStateMeta extends MetaObject,
  TTransitionMeta extends MetaObject,
  TChildren extends Record<string, AnyActorRef | undefined>,
  TActionMap extends Sources['actions'],
  TActorMap extends Sources['actors'],
  TGuardMap extends Sources['guards'],
  TDelayMap extends Sources['delays'],
  TInput = Record<string, unknown> | undefined,
  TInputMap extends Record<string, unknown> = Record<string, unknown>,
  TSystemRegistry extends SystemRegistry = SystemRegistry,
  TChildOutput = unknown,
  TRejection extends EventObject = EventObject
> {
  schemas?: SetupStateSchemas;
  /** The initial state transition. */
  initial?:
    | string
    | {
        target: string;
        meta?: TTransitionMeta;
        description?: string;
        input?:
          | Record<string, unknown>
          | ((args: {
              context: TContext;
              event: TEvent;
            }) => Record<string, unknown>);
      }
    | undefined;
  /**
   * The type of this state node:
   *
   * - `'atomic'` - no child state nodes
   * - `'compound'` - nested child state nodes (XOR)
   * - `'parallel'` - orthogonal nested child state nodes (AND)
   * - `'history'` - history state node
   * - `'final'` - final state node
   */
  type?: 'atomic' | 'compound' | 'parallel' | 'final' | 'history';
  /**
   * Indicates whether the state node is a history state node, and what type of
   * history: shallow, deep, true (shallow), false (none), undefined (none)
   */
  history?: 'shallow' | 'deep' | boolean | undefined;
  /**
   * The mapping of state node keys to their state node configurations
   * (recursive).
   */
  states?: {
    [K in string]: Next_StateNodeConfig<
      TContext,
      TEvent,
      TDelays,
      TTag,
      any, // TOutput,
      TEmitted,
      TStateMeta,
      TChildren,
      TActionMap,
      TActorMap,
      TGuardMap,
      TDelayMap,
      LookupInput<TInputMap, K>,
      TInputMap,
      TSystemRegistry,
      TChildOutput,
      TTransitionMeta,
      TRejection
    >;
  };
  /**
   * The services to invoke upon entering this state node. These services will
   * be stopped upon exiting this state node.
   */
  invoke?: SingleOrArray<
    Next_InvokeConfig<
      TContext,
      TEvent,
      TEmitted,
      TChildren,
      TActionMap,
      TActorMap,
      TGuardMap,
      TDelayMap,
      TTransitionMeta,
      TSystemRegistry,
      TInput,
      TRejection
    >
  >;
  /** The mapping of event types to their potential transition(s). */
  on?: {
    [K in EventDescriptor<TEvent>]?: Next_TransitionConfigOrTarget<
      TContext,
      ExtractEvent<TEvent, K>,
      TEvent,
      TEmitted,
      TActionMap,
      TActorMap,
      TGuardMap,
      TDelayMap,
      TTransitionMeta,
      TInput,
      TChildren,
      TRejection
    >;
  } & (string extends TEvent['type']
    ? unknown
    : {
        [K in Exclude<
          EventDescriptor<ReservedMachineEvent>,
          EventDescriptor<TEvent>
        >]?: Next_TransitionConfigOrTarget<
          TContext,
          ReservedEventFromDescriptor<K>,
          TEvent,
          TEmitted,
          TActionMap,
          TActorMap,
          TGuardMap,
          TDelayMap,
          TTransitionMeta,
          TInput,
          TChildren,
          TRejection
        >;
      });
  /**
   * Enables routing to this state via `{ type: 'xstate.route', to: '#id' }`.
   * Requires this state node to have an explicit `id`.
   */
  route?:
    | Next_RouteConfig<
        TContext,
        TEvent,
        TEmitted,
        TTransitionMeta,
        TActionMap,
        TActorMap,
        TGuardMap,
        TDelayMap
      >
    | undefined;
  entry?: StateAction<
    TContext,
    TEvent,
    TEmitted,
    TActionMap,
    TActorMap,
    TGuardMap,
    TDelayMap,
    TInput,
    TChildren
  >;
  exit?: StateAction<
    TContext,
    TEvent,
    TEmitted,
    TActionMap,
    TActorMap,
    TGuardMap,
    TDelayMap,
    TInput,
    TChildren
  >;
  /**
   * The potential transition(s) to be taken upon reaching a final child state
   * node.
   *
   * This is equivalent to defining a `[done(id)]` transition on this state
   * node's `on` property.
   */
  onDone?: Next_TransitionConfigOrTarget<
    TContext,
    DoneStateEvent<TChildOutput>,
    TEvent,
    TEmitted,
    TActionMap,
    TActorMap,
    TGuardMap,
    TDelayMap,
    TTransitionMeta,
    TInput,
    TChildren,
    TRejection
  >;
  /**
   * The transition to take when an `xstate.error.*` event is raised while this
   * state node or one of its descendants is active.
   */
  onError?: Next_TransitionConfigOrTarget<
    TContext,
    ErrorEvent,
    TEvent,
    TEmitted,
    TActionMap,
    TActorMap,
    TGuardMap,
    TDelayMap,
    TTransitionMeta,
    TInput,
    TChildren,
    TRejection
  >;
  /**
   * The mapping (or array) of delays (in milliseconds) to their potential
   * transition(s). The delayed transitions are taken after the specified delay
   * in an interpreter.
   */
  after?: {
    [K in NoInfer<TDelays> | number | DelayDurationKey]?:
      | Next_StaticTransitionConfig<
          TContext,
          AfterEvent,
          TEvent,
          TEmitted,
          TActionMap,
          TActorMap,
          TGuardMap,
          TDelayMap,
          TTransitionMeta
        >
      | TransitionConfigFunction<
          TContext,
          AfterEvent,
          TEvent,
          TEmitted,
          TActionMap,
          TActorMap,
          TGuardMap,
          TDelayMap,
          TTransitionMeta,
          TInput,
          [TContext] extends [never] ? any : TContext,
          TChildren,
          TRejection
        >;
  };

  /**
   * The duration (in ms) after which this state will transition via `onTimeout`
   * if still active. "We've been in this state too long."
   *
   * Independent of `after` - both can coexist on the same state. Both cancel on
   * state exit.
   *
   * Can be a static number, a delay reference string, or a dynamic function.
   */
  timeout?:
    | number
    | NoInfer<TDelays>
    | ((args: {
        context: TContext;
        event: TEvent;
        stateNode: AnyStateNode;
        input: TInput;
      }) => number);
  /** Transition taken when `timeout` expires. Required when `timeout` is set. */
  onTimeout?: Next_TransitionConfigOrTarget<
    TContext,
    TimeoutEvent,
    TEvent,
    TEmitted,
    TActionMap,
    TActorMap,
    TGuardMap,
    TDelayMap,
    TTransitionMeta,
    TInput,
    TChildren,
    TRejection
  >;

  /**
   * An eventless transition that is always taken when this state node is
   * active.
   */
  always?: Next_TransitionConfigOrTarget<
    TContext,
    TEvent,
    TEvent,
    TEmitted,
    TActionMap,
    TActorMap,
    TGuardMap,
    TDelayMap,
    TTransitionMeta,
    TInput,
    TChildren,
    TRejection
  >;
  choice?: never;
  /**
   * The meta data associated with this state node, which will be returned in
   * State instances.
   */
  meta?: TStateMeta;
  /**
   * The output data sent with the `xstate.done.state` event if this is a final
   * state node.
   *
   * The output data will be evaluated with the current `context` and placed on
   * the `.data` property of the event.
   */
  output?: OutputConfig<TContext, TEvent, TOutput, TInput, TEmitted>;
  /**
   * The unique ID of the state node, which can be referenced as a transition
   * target via the `#id` syntax.
   */
  id?: string | undefined;
  /**
   * The order this state node appears. Corresponds to the implicit document
   * order.
   */
  order?: number;

  /**
   * The tags for this state node, which are accumulated into the `state.tags`
   * property.
   */
  tags?: TTag[];
  /** A text description of the state node */
  description?: string;

  /** A default target for a history state */
  target?: string | string[] | undefined;
}

type Next_StaticTransitionConfig<
  TContext extends MachineContext,
  TExpressionEvent extends EventObject,
  TEvent extends EventObject,
  TEmitted extends EventObject,
  TActionMap extends Sources['actions'],
  TActorMap extends Sources['actors'],
  TGuardMap extends Sources['guards'],
  TDelayMap extends Sources['delays'],
  TMeta extends MetaObject
> = {
  matches?: EventPayloadPattern<TExpressionEvent>;
  target?: string | string[];
  context?:
    | TransitionContextPatch<TContext>
    | TransitionContextMapper<
        TContext,
        TExpressionEvent,
        TEvent,
        TActionMap,
        TActorMap,
        TGuardMap,
        TDelayMap,
        [TContext] extends [never] ? any : TContext,
        TEmitted
      >;
  description?: string;
  reenter?: boolean;
  meta?: TMeta;
  input?:
    | Record<string, unknown>
    | ((args: { context: any; event: any }) => Record<string, unknown>);
};

/** @public */
export type Next_TransitionConfigOrTarget<
  TContext extends MachineContext,
  TExpressionEvent extends EventObject,
  TEvent extends EventObject,
  TEmitted extends EventObject,
  TActionMap extends Sources['actions'],
  TActorMap extends Sources['actors'],
  TGuardMap extends Sources['guards'],
  TDelayMap extends Sources['delays'],
  TMeta extends MetaObject,
  TInput = undefined,
  TChildren extends Record<string, AnyActorRef | undefined> = {},
  TRejection extends EventObject = EventObject
> =
  | undefined
  | Next_StaticTransitionConfig<
      TContext,
      TExpressionEvent,
      TEvent,
      TEmitted,
      TActionMap,
      TActorMap,
      TGuardMap,
      TDelayMap,
      TMeta
    >
  | {
      matches?: EventPayloadPattern<TExpressionEvent>;
      to?: TransitionConfigFunction<
        TContext,
        TExpressionEvent,
        TEvent,
        TEmitted,
        TActionMap,
        TActorMap,
        TGuardMap,
        TDelayMap,
        TMeta,
        TInput,
        [TContext] extends [never] ? any : TContext,
        TChildren,
        TRejection
      >;
      context?:
        | TransitionContextPatch<TContext>
        | TransitionContextMapper<
            TContext,
            TExpressionEvent,
            TEvent,
            TActionMap,
            TActorMap,
            TGuardMap,
            TDelayMap,
            [TContext] extends [never] ? any : TContext,
            TEmitted
          >;
      description?: string;
      reenter?: boolean;
      meta?: TMeta;
      input?:
        | Record<string, unknown>
        | ((args: { context: any; event: any }) => Record<string, unknown>);
    }
  | TransitionConfigFunction<
      TContext,
      TExpressionEvent,
      TEvent,
      TEmitted,
      TActionMap,
      TActorMap,
      TGuardMap,
      TDelayMap,
      TMeta,
      TInput,
      [TContext] extends [never] ? any : TContext,
      TChildren,
      TRejection
    >;

export type WithDefault<T, Default> = IsNever<T> extends true ? Default : T;

/** @public */
export interface Sources {
  actions: Record<
    string,
    (...args: any[]) => void | { context?: any; children?: any }
  >;
  // `Function` (no call signature) rather than `(...args: any[]) => boolean`:
  // a call-signature constraint leaks `any` into the contextual type of
  // inline source functions, defeating the typed companions
  // (GuardSourceMap/DelaySourceMap) intersected at authoring sites.
  // oxlint-disable-next-line no-unsafe-function-type
  guards: Record<string, Function>;
  // oxlint-disable-next-line no-unsafe-function-type
  delays: Record<string, number | Function>;
  actors: Record<string, AnyActorLogic>;
}

/**
 * Contextually types the entries of a `guards: { ... }` source map. Guards
 * are plain predicates: they receive only caller-supplied params (no injected
 * transition args) and are called the same way they are declared.
 */
export type GuardSourceMap<
  _TContext extends MachineContext,
  _TEvent extends EventObject
> = Record<string, (...params: any[]) => boolean>;

/**
 * Contextually types the entries of a `delays: { ... }` source map. Delay
 * functions receive `{ context, event, stateNode }` at runtime.
 */
export type DelaySourceMap<
  TContext extends MachineContext,
  TEvent extends EventObject,
  _TCtx = [TContext] extends [never] ? any : TContext
> = Record<
  string,
  | number
  | ((args: {
      context: _TCtx;
      event: TEvent;
      stateNode: AnyStateNode;
    }) => number)
>;

export type DelayMapFromNames<
  TDelays extends string,
  TDelayMap extends Sources['delays']
> = string extends TDelays
  ? Sources['delays']
  : {
      // Preserve authored entry types so downstream consumers (e.g.
      // `machine.provide({ delays })`) keep the concrete signatures; names
      // referenced only from `after` keys fall back to the generic shape.
      [K in TDelays]: K extends keyof TDelayMap
        ? TDelayMap[K]
        : number | ((...args: any[]) => number);
    };

type DelayNamesFromConfig<TConfig> = TConfig extends {
  delays: infer TDelays;
}
  ? Extract<keyof TDelays, string>
  : string;

// Integer digits. `${bigint}` rejects decimals, exponents and whitespace.
type DurationInt = `${bigint}`;
// Fractional digits, which may have leading zeros (`1.05s`).
type DurationFraction = DurationInt | `0${DurationInt}` | `00${DurationInt}`;
type DurationDecimal =
  | DurationInt
  | `${DurationInt}.${DurationFraction}`
  | `.${DurationFraction}`;
type IsoDateParts =
  | `${DurationInt}W`
  | `${DurationInt}D`
  | `${DurationInt}W${DurationInt}D`;
// Only the seconds component may be fractional.
type IsoSeconds = `${DurationInt}` | `${DurationInt}.${DurationFraction}`;
type IsoTimeParts =
  | `${DurationInt}H`
  | `${DurationInt}M`
  | `${IsoSeconds}S`
  | `${DurationInt}H${DurationInt}M`
  | `${DurationInt}H${IsoSeconds}S`
  | `${DurationInt}M${IsoSeconds}S`
  | `${DurationInt}H${DurationInt}M${IsoSeconds}S`;

// Template patterns contextualize transition values. Check the exact grammar
// separately against the inferred keys, where leading zeros are preserved.
type ShorthandHours = '' | `${number}h`;
type ShorthandMinutes = `${ShorthandHours}${'' | `${number}m`}`;
type ShorthandSeconds = `${ShorthandMinutes}${'' | `${number}s`}`;
type ShorthandDuration =
  | `${number}h`
  | `${ShorthandHours}${number}m`
  | `${ShorthandMinutes}${number}s`
  | `${ShorthandSeconds}${number}ms`;

type LegacyDelayDurationKey =
  | `${number}`
  | `${DurationInt}${'ms' | 'MS' | 'Ms' | 'mS'}`
  | `${DurationDecimal}${'s' | 'S'}`
  | `P${IsoDateParts}`
  | `P${IsoDateParts | ''}T${IsoTimeParts}`;

/**
 * @public Duration-string `after` key patterns, including shorthand
 * (`1h10m10s`, `0.5h`) and ISO 8601 (`PT1M30S`, `P1D`).
 */
export type DelayDurationKey = LegacyDelayDurationKey | ShorthandDuration;

type ShorthandDigit = '0' | '1' | '2' | '3' | '4' | '5' | '6' | '7' | '8' | '9';

type TakeShorthandDigits<
  T extends string,
  TSeen extends boolean = false
> = T extends `${ShorthandDigit}${infer TRest}`
  ? TakeShorthandDigits<TRest, true>
  : [T, TSeen];

type SmallerShorthandUnits = {
  h: 'm' | 's' | 'ms';
  m: 's' | 'ms';
  s: 'ms';
  ms: never;
};

type ShorthandUnit = keyof SmallerShorthandUnits;

type IsShorthandSegment<
  T extends string,
  TAllowed extends ShorthandUnit,
  TWhole = TakeShorthandDigits<T>
> = TWhole extends [infer TRest extends string, infer THasDigits]
  ? TRest extends `.${infer TFraction}`
    ? TakeShorthandDigits<TFraction> extends [TAllowed, true]
      ? true
      : false
    : THasDigits extends true
      ? TRest extends TAllowed
        ? true
        : TRest extends `${infer TUnit extends 'h' | 'm' | 's'}${infer TNext}`
          ? TUnit extends TAllowed
            ? IsShorthandSegment<TNext, SmallerShorthandUnits[TUnit]>
            : false
          : false
      : false
  : false;

type InvalidDelayKeys<
  TKeys extends string,
  TDelays extends string
> = TKeys extends TDelays
  ? never
  : TKeys extends LegacyDelayDurationKey
    ? TKeys extends `-${string}${'s' | 'S'}`
      ? TKeys
      : never
    : IsShorthandSegment<TKeys, ShorthandUnit> extends true
      ? never
      : TKeys;

// Checks only `after` keys (and nested `states`): a bad `after` key is accepted
// structurally, so it needs validation here. A bad `timeout` string is already
// rejected by the `timeout?:` field type, so it needs no branch.
type InvalidDelayReferences<TConfig, TDelays extends string> = 0 extends 1 &
  TConfig
  ? never
  :
      | (TConfig extends { after: infer TAfter }
          ? InvalidDelayKeys<Extract<keyof TAfter, string>, TDelays>
          : never)
      | (TConfig extends { states: infer TStates }
          ? TStates extends Record<string, unknown>
            ? {
                [K in keyof TStates]: InvalidDelayReferences<
                  TStates[K],
                  TDelays
                >;
              }[keyof TStates]
            : never
          : never);

type InvalidDelayReferenceErrors<
  TConfig,
  TDelays extends string
> = (TConfig extends { after: infer TAfter }
  ? [InvalidDelayKeys<Extract<keyof TAfter, string>, TDelays>] extends [never]
    ? {}
    : {
        after: {
          [K in InvalidDelayKeys<
            Extract<keyof TAfter, string>,
            TDelays
          >]: `Delay '${K}' is not declared in delays.`;
        };
      }
  : {}) &
  (TConfig extends { states: infer TStates }
    ? TStates extends Record<string, unknown>
      ? {
          states: {
            [K in keyof TStates]: InvalidDelayReferenceErrors<
              TStates[K],
              TDelays
            >;
          };
        }
      : {}
    : {});

/**
 * @public Rejects `after` keys that are neither a declared delay name, a number nor a
 * duration string. Only applies when delay names are known; the error is
 * reported at the offending key.
 */
export type ValidateDelayNames<
  TConfig,
  TDelays extends string
> = string extends TDelays
  ? unknown
  : [InvalidDelayReferences<TConfig, TDelays>] extends [never]
    ? unknown
    : InvalidDelayReferenceErrors<TConfig, TDelays>;

export type ValidateDelayReferences<TConfig> = ValidateDelayNames<
  TConfig,
  DelayNamesFromConfig<TConfig>
>;

type UndeclaredEventDescriptors<
  TConfig,
  TAllowed extends string
> = 0 extends 1 & TConfig
  ? never
  :
      | (TConfig extends { on: infer TOn }
          ? Exclude<Extract<keyof TOn, string>, TAllowed>
          : never)
      | (TConfig extends { states: infer TStates }
          ? TStates extends Record<string, unknown>
            ? {
                [K in keyof TStates]: UndeclaredEventDescriptors<
                  TStates[K],
                  TAllowed
                >;
              }[keyof TStates]
            : never
          : never);

type UndeclaredEventDescriptorErrors<
  TConfig,
  TAllowed extends string
> = (TConfig extends { on: infer TOn }
  ? [Exclude<Extract<keyof TOn, string>, TAllowed>] extends [never]
    ? {}
    : {
        on: {
          [K in Exclude<
            Extract<keyof TOn, string>,
            TAllowed
          >]: `Event type '${K}' is not declared in schemas.events.`;
        };
      }
  : {}) &
  (TConfig extends { states: infer TStates }
    ? TStates extends Record<string, unknown>
      ? {
          states: {
            [K in keyof TStates]: UndeclaredEventDescriptorErrors<
              TStates[K],
              TAllowed
            >;
          };
        }
      : {}
    : {});

/**
 * @public Rejects `on` keys that match no declared event type. Only applies when the
 * event union is closed (e.g. `schemas.events` is declared); wildcards,
 * partial wildcards and known reserved machine descriptors are allowed.
 * The error is reported at the offending key.
 */
export type ValidateEventDescriptors<
  TConfig,
  TEvent extends EventObject
> = string extends TEvent['type']
  ? unknown
  : [
        UndeclaredEventDescriptors<
          TConfig,
          EventDescriptor<TEvent> | ReservedEventDescriptor
        >
      ] extends [never]
    ? unknown
    : UndeclaredEventDescriptorErrors<
        TConfig,
        EventDescriptor<TEvent> | ReservedEventDescriptor
      >;

type IsHistoryStateConfig<TConfig> = TConfig extends { type: 'history' }
  ? true
  : TConfig extends { history: false | undefined }
    ? false
    : TConfig extends { history: unknown }
      ? true
      : false;

type MissingHistoryDefault<TConfig> = 0 extends 1 & TConfig
  ? never
  : IsHistoryStateConfig<TConfig> extends true
    ? TConfig extends {
        target: string | readonly [string, ...string[]];
      }
      ? never
      : true
    : TConfig extends { states: infer TStates }
      ? TStates extends Record<string, unknown>
        ? {
            [K in keyof TStates]: MissingHistoryDefault<TStates[K]>;
          }[keyof TStates]
        : never
      : never;

/**
 * Rejects authored machines containing a history state without its SCXML
 * default target.
 */
export type ValidateHistoryDefaults<TConfig> =
  MissingHistoryDefault<TConfig> extends never ? unknown : never;

/** @public Error shown on an invoke that omits `input` its actor logic requires. */
export type MissingInvokeInputError =
  'This actor logic requires input. Add an `input` to this invoke.';

// Tuple-wrapped `any` checks: a bare `0 extends 1 & T` resolves to `any` when
// `T` comes from an erroneous expression (e.g. `src: () => actors.missing`).
type InvokeSrcLogic<TSrc, TActorMap> = [0] extends [1 & TSrc]
  ? never
  : TSrc extends AnyActorLogic
    ? TSrc
    : TSrc extends string
      ? TSrc extends keyof TActorMap
        ? TActorMap[TSrc] extends AnyActorLogic
          ? TActorMap[TSrc]
          : never
        : never
      : TSrc extends (...args: any[]) => infer TResult
        ? InvokeSrcLogic<TResult, TActorMap>
        : never;

// Helper-created invokes (`setup().createInvoke(...)`) carry symbol-keyed
// phantom data and validate their own input, so they are skipped here.
type InvokeMissesRequiredInput<TInvoke, TActorMap> = [0] extends [1 & TInvoke]
  ? false
  : TInvoke extends { src: infer TSrc }
    ? 'input' extends keyof TInvoke
      ? // An `input` that may be `undefined` (or a mapper that may return
        // it) does not provide required input either.
        [Extract<keyof TInvoke, symbol>] extends [never]
        ? [0] extends [1 & InvokeInputValue<TInvoke>]
          ? false
          : undefined extends InvokeInputValue<TInvoke>
            ? RequiresInput<InvokeSrcLogic<TSrc, TActorMap>>
            : false
        : false
      : [Extract<keyof TInvoke, symbol>] extends [never]
        ? [InvokeSrcLogic<TSrc, TActorMap>] extends [never]
          ? false
          : [RequiredInputOf<InvokeSrcLogic<TSrc, TActorMap>>] extends [never]
            ? false
            : true
        : false
    : false;

type InvokeInputValue<TInvoke> = TInvoke extends { input: infer TInput }
  ? TInput extends (...args: any[]) => infer TResult
    ? TResult
    : TInput
  : undefined;

// Distributes, so one actor that requires input is enough when `src` can
// return several.
type RequiredInputOf<TLogic> = TLogic extends AnyActorLogic
  ? RequiredLogicInput<TLogic>
  : never;

type RequiresInput<TLogic> = [TLogic] extends [never]
  ? false
  : [RequiredInputOf<TLogic>] extends [never]
    ? false
    : true;

type InvokeInputErrors<TInvoke, TActorMap> = TInvoke extends readonly unknown[]
  ? { [K in keyof TInvoke]: InvokeInputErrors<TInvoke[K], TActorMap> }
  : InvokeMissesRequiredInput<TInvoke, TActorMap> extends true
    ? { input: MissingInvokeInputError }
    : unknown;

type HasMissingInvokeInput<TConfig, TActorMap> = [0] extends [1 & TConfig]
  ? false
  :
      | (TConfig extends { invoke: infer TInvoke }
          ? TInvoke extends readonly unknown[]
            ? InvokeMissesRequiredInput<TInvoke[number], TActorMap>
            : InvokeMissesRequiredInput<TInvoke, TActorMap>
          : false)
      | (TConfig extends { states: infer TStates }
          ? TStates extends Record<string, unknown>
            ? {
                [K in keyof TStates]: HasMissingInvokeInput<
                  TStates[K],
                  TActorMap
                >;
              }[keyof TStates]
            : false
          : false);

type MissingInvokeInputErrors<TConfig, TActorMap> = (TConfig extends {
  invoke: infer TInvoke;
}
  ? { invoke: InvokeInputErrors<TInvoke, TActorMap> }
  : unknown) &
  (TConfig extends { states: infer TStates }
    ? TStates extends Record<string, unknown>
      ? {
          states: {
            [K in keyof TStates]: MissingInvokeInputErrors<
              TStates[K],
              TActorMap
            >;
          };
        }
      : unknown
    : unknown);

/**
 * @public Requires `input` on invokes whose actor logic requires input (its
 * input type does not accept `undefined`), like `createActor(logic, { input })`.
 * `src` may be actor logic, a key of `TActorMap`, or a function returning
 * either. The error is reported at the invoke that omits `input`.
 */
export type ValidateInvokeInputs<
  TConfig,
  TActorMap = TConfig extends { actors: infer TActors } ? TActors : {}
> =
  true extends HasMissingInvokeInput<TConfig, TActorMap>
    ? MissingInvokeInputErrors<TConfig, TActorMap>
    : unknown;

/** @public Error shown on a machine config that has a `version` but no `id`. */
export type MissingVersionedMachineIdError =
  'A machine with a `version` must declare an `id`.';

/**
 * @public Requires an `id` on machine configs that declare a `version`:
 * persisted snapshots record the machine's `{ id, version }`.
 */
export type ValidateVersionedMachineId<TConfig> = [0] extends [1 & TConfig]
  ? unknown
  : TConfig extends { version: string }
    ? TConfig extends { id: string }
      ? unknown
      : { id: MissingVersionedMachineIdError }
    : unknown;

type StatePath = readonly string[];

type AppendStatePath<TPrefix extends StatePath, TKey extends string> = [
  ...TPrefix,
  TKey
];

type ProtectEscapedStatePathDots<TValue extends string> =
  TValue extends `${infer THead}\\.${infer TTail}`
    ? `${THead}__XSTATE_ESCAPED_DOT__${ProtectEscapedStatePathDots<TTail>}`
    : TValue;

type RestoreEscapedStatePathDots<TValue extends string> =
  TValue extends `${infer THead}__XSTATE_ESCAPED_DOT__${infer TTail}`
    ? `${THead}\\.${RestoreEscapedStatePathDots<TTail>}`
    : TValue;

type SplitStatePath<TPath extends string> =
  ProtectEscapedStatePathDots<TPath> extends infer TProtected extends string
    ? TProtected extends ''
      ? []
      : TProtected extends `${infer THead}.${infer TTail}`
        ? [RestoreEscapedStatePathDots<THead>, ...SplitStatePath<TTail>]
        : [RestoreEscapedStatePathDots<TProtected>]
    : never;

type ParentStatePath<TPath extends StatePath> = TPath extends readonly [
  ...infer TParent extends string[],
  string
]
  ? TParent
  : [];

type StatePathsFromStates<TStates, TPrefix extends StatePath = []> =
  TStates extends Record<string, unknown>
    ? {
        [K in keyof TStates & string]:
          | AppendStatePath<TPrefix, K>
          | (0 extends 1 & TStates[K]
              ? never
              : TStates[K] extends { states: infer TChildren }
                ? StatePathsFromStates<TChildren, AppendStatePath<TPrefix, K>>
                : never);
      }[keyof TStates & string]
    : never;

type AuthoredStatePaths<TConfig> = TConfig extends { states: infer TStates }
  ? StatePathsFromStates<TStates>
  : never;

type OpaqueStatePathsFromStates<TStates, TPrefix extends StatePath = []> =
  TStates extends Record<string, unknown>
    ? {
        [K in keyof TStates & string]: 0 extends 1 & TStates[K]
          ? AppendStatePath<TPrefix, K>
          : TStates[K] extends { states: infer TChildren }
            ? OpaqueStatePathsFromStates<TChildren, AppendStatePath<TPrefix, K>>
            : never;
      }[keyof TStates & string]
    : never;

type OpaqueStatePaths<TConfig> = TConfig extends { states: infer TStates }
  ? OpaqueStatePathsFromStates<TStates>
  : never;

type IsWithinStatePath<
  TPath extends StatePath,
  TAncestor
> = TAncestor extends StatePath
  ? TPath extends readonly [...TAncestor, ...string[]]
    ? true
    : false
  : false;

type JoinStateTargetString<
  TPrefix extends string,
  TKey extends string
> = TPrefix extends '' ? TKey : `${TPrefix}.${TKey}`;

// The id a `#` target names a state node by: its explicit `id`, matched
// exactly, or its implicit id, the path from the root (keys keep their
// escaped dots) prefixed by the machine id when it has one. The root of a
// machine without an id has the empty implicit id, which `#` cannot name. A
// `#` target is never an id followed by a path.
type ReferenceIdForNode<TNode, TImplicitId extends string> = TNode extends {
  id: infer TId extends string;
}
  ? string extends TId
    ? never
    : TId
  : TImplicitId extends ''
    ? never
    : TImplicitId;

type IdTargetsForNode<TNode, TImplicitId extends string> =
  ReferenceIdForNode<TNode, TImplicitId> extends infer TRef extends string
    ? [TRef] extends [never]
      ? never
      : `#${TRef}`
    : never;

type IdTargetsFromStates<TStates, TPrefix extends string> =
  TStates extends Record<string, unknown>
    ? {
        [K in keyof TStates & string]:
          | IdTargetsForNode<TStates[K], JoinStateTargetString<TPrefix, K>>
          | (0 extends 1 & TStates[K]
              ? never
              : TStates[K] extends { states: infer TChildren }
                ? IdTargetsFromStates<
                    TChildren,
                    JoinStateTargetString<TPrefix, K>
                  >
                : never);
      }[keyof TStates & string]
    : never;

type MachineIdPrefix<TConfig> = TConfig extends { id: infer TId extends string }
  ? string extends TId
    ? never
    : TId
  : '';

type AuthoredIdTargets<TConfig> =
  | IdTargetsForNode<TConfig, MachineIdPrefix<TConfig>>
  | (TConfig extends { states: infer TStates }
      ? IdTargetsFromStates<TStates, MachineIdPrefix<TConfig>>
      : never);

type ResolveIdTargetAtNode<
  TNode,
  TNodePath extends StatePath,
  TTarget extends string,
  TImplicitId extends string
> =
  ReferenceIdForNode<TNode, TImplicitId> extends infer TRef extends string
    ? [TRef] extends [never]
      ? never
      : TTarget extends `#${TRef}`
        ? TNodePath
        : never
    : never;

type ResolveIdTargetInStates<
  TStates,
  TTarget extends string,
  TImplicitPrefix extends string,
  TPrefix extends StatePath = []
> =
  TStates extends Record<string, unknown>
    ? {
        [K in keyof TStates & string]:
          | ResolveIdTargetAtNode<
              TStates[K],
              AppendStatePath<TPrefix, K>,
              TTarget,
              JoinStateTargetString<TImplicitPrefix, K>
            >
          | (0 extends 1 & TStates[K]
              ? never
              : TStates[K] extends { states: infer TChildren }
                ? ResolveIdTargetInStates<
                    TChildren,
                    TTarget,
                    JoinStateTargetString<TImplicitPrefix, K>,
                    AppendStatePath<TPrefix, K>
                  >
                : never);
      }[keyof TStates & string]
    : never;

type ResolveIdTargetPath<TConfig, TTarget extends string> =
  | ResolveIdTargetAtNode<TConfig, [], TTarget, MachineIdPrefix<TConfig>>
  | (TConfig extends { states: infer TStates }
      ? ResolveIdTargetInStates<TStates, TTarget, MachineIdPrefix<TConfig>>
      : never);

type ResolveAuthoredTarget<
  TSourcePath extends StatePath,
  TTarget extends string
> = TTarget extends `#${string}`
  ? never
  : TTarget extends '.'
    ? TSourcePath
    : TTarget extends `.${infer TDescendant}`
      ? [...TSourcePath, ...SplitStatePath<TDescendant>]
      : [...ParentStatePath<TSourcePath>, ...SplitStatePath<TTarget>];

type StateNodeAtPath<TConfig, TPath extends StatePath> = TConfig extends {
  states: infer TStates;
}
  ? TPath extends readonly [
      infer THead extends string,
      ...infer TTail extends string[]
    ]
    ? THead extends keyof TStates
      ? TTail extends []
        ? TStates[THead]
        : StateNodeAtPath<TStates[THead], TTail>
      : never
    : TConfig
  : never;

type CommonStatePathSegments<
  TLeft extends readonly string[],
  TRight extends readonly string[],
  TCommon extends readonly string[] = []
> = TLeft extends readonly [
  infer TLeftHead extends string,
  ...infer TLeftTail extends string[]
]
  ? TRight extends readonly [
      infer TRightHead extends string,
      ...infer TRightTail extends string[]
    ]
    ? TLeftHead extends TRightHead
      ? CommonStatePathSegments<TLeftTail, TRightTail, [...TCommon, TLeftHead]>
      : TCommon
    : TCommon
  : TCommon;

type NearestCommonStatePath<
  TLeft extends StatePath,
  TRight extends StatePath
> = CommonStatePathSegments<TLeft, TRight>;

type IsAncestorStatePath<
  TAncestor extends StatePath,
  TDescendant extends StatePath
> = TDescendant extends readonly [...TAncestor, ...infer TRest]
  ? TRest extends []
    ? false
    : true
  : false;

type IsParallelStatePath<
  TConfig,
  TPath extends StatePath
> = TPath extends readonly []
  ? TConfig extends { type: 'parallel' }
    ? true
    : false
  : StateNodeAtPath<TConfig, TPath> extends { type: 'parallel' }
    ? true
    : false;

type ResolvedAuthoredTargetPath<
  TRootConfig,
  TSourcePath extends StatePath,
  TTarget
> = TTarget extends string
  ? TTarget extends `#${string}`
    ? ResolveIdTargetPath<TRootConfig, TTarget>
    : ResolveAuthoredTarget<TSourcePath, TTarget>
  : never;

type InvalidTargetPair<
  TRootConfig,
  TLeftPath extends StatePath,
  TRightPath extends StatePath
> = TLeftPath extends TRightPath
  ? TRightPath extends TLeftPath
    ? true
    : never
  : IsAncestorStatePath<TLeftPath, TRightPath> extends true
    ? true
    : IsAncestorStatePath<TRightPath, TLeftPath> extends true
      ? true
      : IsParallelStatePath<
            TRootConfig,
            NearestCommonStatePath<TLeftPath, TRightPath>
          > extends true
        ? never
        : true;

type InvalidTargetPairsWithHead<
  TRootConfig,
  TSourcePath extends StatePath,
  THead,
  TRest extends readonly unknown[]
> = TRest extends readonly [infer TNext, ...infer TTail]
  ?
      | (ResolvedAuthoredTargetPath<
          TRootConfig,
          TSourcePath,
          THead
        > extends infer THeadPath extends StatePath
          ? ResolvedAuthoredTargetPath<
              TRootConfig,
              TSourcePath,
              TNext
            > extends infer TNextPath extends StatePath
            ? InvalidTargetPair<TRootConfig, THeadPath, TNextPath>
            : never
          : never)
      | InvalidTargetPairsWithHead<TRootConfig, TSourcePath, THead, TTail>
  : never;

type InvalidTargetSet<
  TRootConfig,
  TSourcePath extends StatePath,
  TTargets
> = TTargets extends readonly [infer THead, ...infer TRest]
  ?
      | InvalidTargetPairsWithHead<TRootConfig, TSourcePath, THead, TRest>
      | InvalidTargetSet<TRootConfig, TSourcePath, TRest>
  : never;

type InvalidTargetValue<
  TRootConfig,
  TSourcePath extends StatePath,
  TTarget
> = TTarget extends string
  ? string extends TTarget
    ? never
    : TTarget extends `#${string}`
      ? TTarget extends AuthoredIdTargets<TRootConfig>
        ? never
        : TTarget
      : ResolveAuthoredTarget<
            TSourcePath,
            TTarget
          > extends infer TResolvedTarget extends StatePath
        ? TResolvedTarget extends AuthoredStatePaths<TRootConfig>
          ? never
          : true extends IsWithinStatePath<
                TResolvedTarget,
                OpaqueStatePaths<TRootConfig>
              >
            ? never
            : TTarget
        : TTarget
  : TTarget extends readonly unknown[]
    ? InvalidTargetValue<TRootConfig, TSourcePath, TTarget[number]>
    : never;

type InvalidTransitionTarget<
  TRootConfig,
  TSourcePath extends StatePath,
  TTransition
> = 0 extends 1 & TTransition
  ? never
  : TTransition extends (...args: any[]) => any
    ? InvalidTransitionTarget<TRootConfig, TSourcePath, ReturnType<TTransition>>
    : TTransition extends readonly unknown[]
      ? InvalidTransitionTarget<TRootConfig, TSourcePath, TTransition[number]>
      : TTransition extends { target: infer TTarget }
        ?
            | InvalidTargetValue<TRootConfig, TSourcePath, TTarget>
            | InvalidTargetSet<TRootConfig, TSourcePath, TTarget>
            | InvalidTransitionFunctionTarget<
                TRootConfig,
                TSourcePath,
                TTransition
              >
        : TTransition extends object
          ? InvalidTransitionFunctionTarget<
              TRootConfig,
              TSourcePath,
              TTransition
            >
          : never;

type InvalidTransitionFunctionTarget<
  TRootConfig,
  TSourcePath extends StatePath,
  TTransition
> = TTransition extends { to: infer TTo }
  ? TTo extends (...args: any[]) => any
    ? InvalidTransitionTarget<TRootConfig, TSourcePath, TTo>
    : never
  : never;

type InvalidTransitionMapTargets<
  TRootConfig,
  TSourcePath extends StatePath,
  TTransitionMap
> = 0 extends 1 & TTransitionMap
  ? never
  : TTransitionMap extends Record<string, unknown>
    ? {
        [K in keyof TTransitionMap]: InvalidTransitionTarget<
          TRootConfig,
          TSourcePath,
          TTransitionMap[K]
        >;
      }[keyof TTransitionMap]
    : never;

type InvalidInitialTarget<TRootConfig, TChildStates, TInitialTarget> =
  TInitialTarget extends string
    ? string extends TInitialTarget
      ? never
      : TInitialTarget extends keyof TChildStates
        ? never
        : TInitialTarget extends `#${string}`
          ? TInitialTarget extends AuthoredIdTargets<TRootConfig>
            ? never
            : TInitialTarget
          : TInitialTarget
    : never;

type InvalidInvokeTargets<
  TRootConfig,
  TSourcePath extends StatePath,
  TInvoke
> = 0 extends 1 & TInvoke
  ? never
  : TInvoke extends { readonly [createdInvokeConfig]: infer TConfig }
    ? InvalidInvokeTargets<TRootConfig, TSourcePath, TConfig>
    : TInvoke extends readonly unknown[]
      ? InvalidInvokeTargets<TRootConfig, TSourcePath, TInvoke[number]>
      : TInvoke extends Record<string, unknown>
        ?
            | (TInvoke extends { onDone: infer TOnDone }
                ? InvalidTransitionTarget<TRootConfig, TSourcePath, TOnDone>
                : never)
            | (TInvoke extends { onError: infer TOnError }
                ? InvalidTransitionTarget<TRootConfig, TSourcePath, TOnError>
                : never)
            | (TInvoke extends { onSnapshot: infer TOnSnapshot }
                ? InvalidTransitionTarget<TRootConfig, TSourcePath, TOnSnapshot>
                : never)
            | (TInvoke extends { onRejection: infer TOnRejection }
                ? InvalidTransitionTarget<
                    TRootConfig,
                    TSourcePath,
                    TOnRejection
                  >
                : never)
            | (TInvoke extends { onTimeout: infer TOnTimeout }
                ? InvalidTransitionTarget<TRootConfig, TSourcePath, TOnTimeout>
                : never)
        : never;

type InvalidNodeTargets<
  TRootConfig,
  TNode,
  TSourcePath extends StatePath
> = 0 extends 1 & TNode
  ? never
  :
      | (TNode extends {
          initial: infer TInitial;
          states: infer TChildStates;
        }
          ? (
              TInitial extends { target: infer TInitialTarget }
                ? TInitialTarget
                : TInitial
            ) extends infer TInitialTarget
            ? InvalidInitialTarget<TRootConfig, TChildStates, TInitialTarget>
            : never
          : never)
      | (TNode extends { on: infer TOn }
          ? InvalidTransitionMapTargets<TRootConfig, TSourcePath, TOn>
          : never)
      | (TNode extends { always: infer TAlways }
          ? InvalidTransitionTarget<TRootConfig, TSourcePath, TAlways>
          : never)
      | (TNode extends { choice: infer TChoice }
          ? InvalidTransitionTarget<TRootConfig, TSourcePath, TChoice>
          : never)
      | (TNode extends { after: infer TAfter }
          ? InvalidTransitionMapTargets<TRootConfig, TSourcePath, TAfter>
          : never)
      | (TNode extends { onDone: infer TOnDone }
          ? InvalidTransitionTarget<TRootConfig, TSourcePath, TOnDone>
          : never)
      | (TNode extends { onError: infer TOnError }
          ? InvalidTransitionTarget<TRootConfig, TSourcePath, TOnError>
          : never)
      | (TNode extends { onTimeout: infer TOnTimeout }
          ? InvalidTransitionTarget<TRootConfig, TSourcePath, TOnTimeout>
          : never)
      | (TNode extends { invoke: infer TInvoke }
          ? InvalidInvokeTargets<TRootConfig, TSourcePath, TInvoke>
          : never)
      | (TNode extends { target: infer THistoryTarget }
          ? InvalidTargetValue<TRootConfig, TSourcePath, THistoryTarget>
          : never);

type InvalidTargetsInStates<
  TRootConfig,
  TStates,
  TPrefix extends StatePath = []
> =
  TStates extends Record<string, unknown>
    ? {
        [K in keyof TStates & string]: 0 extends 1 & TStates[K]
          ? never
          :
              | InvalidNodeTargets<
                  TRootConfig,
                  TStates[K],
                  AppendStatePath<TPrefix, K>
                >
              | (TStates[K] extends { states: infer TChildren }
                  ? InvalidTargetsInStates<
                      TRootConfig,
                      TChildren,
                      AppendStatePath<TPrefix, K>
                    >
                  : never);
      }[keyof TStates & string]
    : never;

/**
 * Rejects authored literal transition targets that do not resolve in the
 * machine topology.
 */
export type ValidateStateTargets<TConfig> = 0 extends 1 & TConfig
  ? unknown
  : TConfig extends { states: infer TStates }
    ?
        | (TConfig extends { initial: infer TInitial }
            ? (
                TInitial extends { target: infer TInitialTarget }
                  ? TInitialTarget
                  : TInitial
              ) extends infer TInitialTarget
              ? InvalidInitialTarget<TConfig, TStates, TInitialTarget>
              : never
            : never)
        | InvalidNodeTargets<TConfig, TConfig, []>
        | InvalidTargetsInStates<TConfig, TStates> extends never
      ? unknown
      : never
    : unknown;
