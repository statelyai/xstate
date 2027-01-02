import type {
  AskableEventFromActorRef,
  ReplyFromActorRef,
  ReplyToken
} from './ask.ts';
import type { TransitionEnsures } from './contracts.ts';
import type {
  Reject,
  RejectionFrom,
  RejectionResult,
  TransitionCheck,
  TransitionRejection
} from './rejections.ts';
import type { SendableEventFromMachine } from './eventTypes.ts';
import type {
  MachineSnapshot,
  TestStateValueCheck,
  ToTestStateValue
} from './State.ts';
import type { StateMachine } from './StateMachine.ts';
import type { StateNode } from './StateNode.ts';
import type { Actor, ProcessingStatus } from './createActor.ts';
import { InspectionEvent } from './inspection.ts';
import { Spawner } from './spawn.ts';
import type {
  ActorSystemRuntime,
  AnyActorSystem,
  Clock,
  DeadLetterDetail,
  EventRejection,
  EventRejectionReason
} from './system.ts';
import type {
  NonReducibleUnknown,
  AnyFunction,
  IsNever,
  IsNotNever,
  Compute,
  Prop,
  IsAny,
  DoNotInfer,
  ConditionalRequired,
  SingleOrArray,
  HomomorphicOmit
} from './typeUtils.ts';
// Referenced by framework adapter declarations and by emitted declarations of
// inferred logic types, so the entry point keeps them.
export type {
  ConditionalRequired,
  IsNotNever,
  NonReducibleUnknown
} from './typeUtils.ts';

// this is needed to make JSDoc `@link` work properly
// oxlint-disable-next-line no-unused-vars
import type { SimulatedClock } from './SimulatedClock.ts';
import { Sources, Next_StateNodeConfig } from './types.v6.ts';
import { StandardSchemaV1 } from './schema.types.ts';
import { builtInActions } from './actions.ts';
import type { EventObject, MachineContext, Values } from './base.types.ts';

export type { EventObject, MachineContext, Values };

/** @internal */
export type Identity<T> = { [K in keyof T]: T[K] };

/** @internal */
export type HomomorphicPick<T, K extends keyof any> = {
  [P in keyof T as P & K]: T[P];
};

/** @internal */
export type Invert<T extends Record<PropertyKey, PropertyKey>> = {
  [K in keyof T as T[K]]: K;
};

/** @internal */
export type GetParameterizedParams<T extends ParameterizedObject | undefined> =
  T extends any ? ('params' extends keyof T ? T['params'] : undefined) : never;

type ReturnTypeOrValue<T> = T extends AnyFunction ? ReturnType<T> : T;

// https://github.com/microsoft/TypeScript/issues/23182#issuecomment-379091887

/** @internal */
export type Elements<T> = T[keyof T & `${number}`];
/** @internal */
export type Merge<M, N> = Omit<M, keyof N> & N;
/** @internal */
export type IndexByProp<T extends Record<P, string>, P extends keyof T> = {
  [E in T as E[P]]: E;
};

/** @internal */
export type IndexByType<T extends { type: string }> = IndexByProp<T, 'type'>;

/** @internal */
export type IsEmptyObject<T> = keyof T extends never ? true : false;

/** @public */
export type MetaObject = Record<string, any>;

/** @public */
export type Lazy<T> = () => T;

/** @public */
export type EventPayloadPattern<TEvent extends EventObject> = TEvent extends any
  ? Partial<Omit<TEvent, 'type'>>
  : never;

/** @public */
export interface AnyEventObject extends EventObject {
  [key: string]: any;
}

/** @public */
export interface ParameterizedObject {
  type: string;
  params?: NonReducibleUnknown;
}

/** @public */
export type UnifiedArg<
  TContext extends MachineContext,
  TExpressionEvent extends EventObject,
  TEvent extends EventObject,
  TEmitted extends EventObject = AnyEventObject
> = {
  context: TContext;
  event: TExpressionEvent;
  self: ActorSelf<
    MachineSnapshot<
      TContext,
      TEvent,
      Record<string, AnyActorRef | undefined>, // TODO: this should be replaced with `TChildren`
      StateValue,
      string,
      unknown,
      MetaObject, // TMeta
      any // the machine's state schema is not in scope; `any` keeps every state id indexable
    >,
    TEvent,
    TEmitted
  >;
  system: AnyActorSystem;
} & OutputArg<TExpressionEvent>;

type DoneEventType = 'xstate.done.actor' | 'xstate.done.state';

/** @public */
export type OutputArg<TEvent extends EventObject> = [TEvent] extends [never]
  ? // `never` (e.g. `schemas: { events: {} }`) must not distribute to `never`:
    // that collapses the whole `Mapper` argument, `context` included.
    { output: undefined }
  : TEvent extends {
        type: DoneEventType;
        output: infer TOutput;
      }
    ? { output: TOutput }
    : { output: undefined };

/** @public */
export type ActionArgs<
  TContext extends MachineContext,
  TExpressionEvent extends EventObject,
  TEvent extends EventObject,
  TEmitted extends EventObject = AnyEventObject
> = UnifiedArg<TContext, TExpressionEvent, TEvent, TEmitted> & {
  children: Record<string, AnyActor>;
};

/** @public */
export type InputFrom<T> =
  // Machines carry their exact declared input on `_inputType`; inferring it
  // from `getInitialSnapshot` would add `undefined` (the parameter is
  // optional there) and make every machine input look optional.
  T extends { _inputType: (input: infer TMachineInput) => void }
    ? TMachineInput
    : // Resolve the actor-logic contract first. Setup-created machines intersect
      // StateMachine with literal identity metadata; inferring StateMachine's
      // generic parameters through that intersection widens optional input.
      T extends ActorLogic<
          infer _TSnapshot,
          infer _TEvent,
          infer TInput,
          infer _TSystem,
          infer _TEmitted
        >
      ? TInput
      : T extends StateMachine<
            infer _TContext,
            infer _TEvent,
            infer _TChildren,
            infer _TStateValue,
            infer _TTag,
            infer TInput,
            infer _TOutput,
            infer _TEmitted,
            infer _TMeta,
            infer _TStateSchema,
            infer _TActionMap,
            infer _TActorMap,
            infer _TGuardMap,
            infer _TDelayMap,
            infer _TInternalEvent,
            infer _TTransitionMeta
          >
        ? TInput
        : never;

/** @public */
export type OutputFrom<T> =
  T extends ActorLogic<
    infer TSnapshot,
    infer _TEvent,
    infer _TInput,
    infer _TSystem,
    infer _TEmitted
  >
    ? (TSnapshot & { status: 'done' })['output']
    : T extends ActorRef<
          infer TSnapshot,
          infer _TEvent,
          infer _TEmitted,
          infer _TSendEvent
        >
      ? (TSnapshot & { status: 'done' })['output']
      : never;

type ErrorFromSnapshot<TSnapshot> = TSnapshot extends { error: infer TError }
  ? Exclude<TError, undefined>
  : unknown;

/** @public */
export type ErrorFrom<T> = T extends {
  transition: (snapshot: infer TSnapshot, ...args: any[]) => any;
}
  ? ErrorFromSnapshot<TSnapshot>
  : T extends ActorRef<
        infer TSnapshot,
        infer _TEvent,
        infer _TEmitted,
        infer _TSendEvent
      >
    ? ErrorFromSnapshot<TSnapshot>
    : never;

/** @internal */
export type NoRequiredParams<T extends ParameterizedObject> = T extends any
  ? undefined extends T['params']
    ? T['type']
    : never
  : never;

/** @internal */
export type WithDynamicParams<
  TContext extends MachineContext,
  TExpressionEvent extends EventObject,
  T extends ParameterizedObject
> = T extends any
  ? ConditionalRequired<
      {
        type: T['type'];
        params?:
          | T['params']
          | (({
              context,
              event,
              output
            }: {
              context: TContext;
              event: TExpressionEvent;
            } & OutputArg<TExpressionEvent>) => T['params']);
      },
      undefined extends T['params'] ? false : true
    >
  : never;

/** @public */
export type StateKey = string | AnyMachineSnapshot;

/** @public */
export interface StateValueMap {
  [key: string]: StateValue | undefined;
}

/**
 * The string or object representing the state value relative to the parent
 * state node.
 *
 * @remarks
 * - For a child atomic state node, this is a string, e.g., `"pending"`.
 * - For complex state nodes, this is an object, e.g., `{ success:
 *   "someChildState" }`.
 * @public
 */
export type StateValue = string | StateValueMap;

/** @public */
export type TransitionTarget = SingleOrArray<string>;

/** @public */
export type TransitionContextPatch<TContext extends MachineContext> =
  Partial<TContext> & {
    call?: never;
    apply?: never;
    bind?: never;
  };

/** @public */
export type TransitionContextMapper<
  TContext extends MachineContext,
  TCurrentEvent extends EventObject,
  TEvent extends EventObject,
  TActionMap extends Sources['actions'],
  TActorMap extends Sources['actors'],
  TGuardMap extends Sources['guards'],
  TDelayMap extends Sources['delays'],
  _TCtx extends MachineContext = [TContext] extends [never] ? any : TContext,
  TEmitted extends EventObject = EventObject
> = (
  args: TransitionFunctionArgs<
    _TCtx,
    TCurrentEvent,
    TEvent,
    TActionMap,
    TActorMap,
    TGuardMap,
    TDelayMap,
    Record<string, AnyActor>,
    TEmitted
  >
) => TransitionContextPatch<_TCtx>;

/** @public */
export interface TransitionConfig<
  TContext extends MachineContext,
  TExpressionEvent extends EventObject,
  TEvent extends EventObject,
  TEmitted extends EventObject,
  TMeta extends MetaObject,
  TActionMap extends Sources['actions'],
  TActorMap extends Sources['actors'],
  TGuardMap extends Sources['guards'],
  TDelayMap extends Sources['delays']
> {
  actions?: never;
  /** A shallow partial event pattern that must match before guards run. */
  matches?: EventPayloadPattern<TExpressionEvent>;
  guard?: unknown;
  reenter?: boolean;
  target?: TransitionTarget | undefined;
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
        TContext,
        TEmitted
      >;
  to?: TransitionConfigFunction<
    TContext,
    TExpressionEvent,
    TEvent,
    TEmitted,
    TActionMap,
    TActorMap,
    TGuardMap,
    TDelayMap,
    TMeta
  >;
  meta?: TMeta;
  description?: string;
  /** @internal Overrides transition-domain selection for compiled formats. */
  _transitionDomain?: 'internal' | 'external';
}

/** @public */
export interface InitialTransitionConfig<
  TContext extends MachineContext,
  TEvent extends EventObject,
  TEmitted extends EventObject,
  TMeta extends MetaObject,
  TActionMap extends Sources['actions'],
  TActorMap extends Sources['actors'],
  TGuardMap extends Sources['guards'],
  TDelayMap extends Sources['delays']
> extends TransitionConfig<
  TContext,
  TEvent,
  TEvent,
  TEmitted,
  TMeta,
  TActionMap,
  TActorMap,
  TGuardMap,
  TDelayMap
> {
  target: string;
}

/** @public */
export type AnyTransitionConfig = TransitionConfig<
  any, // TContext
  any, // TExpressionEvent
  any, // TEvent
  any, // TEmitted
  any, // TMeta
  any, // TActionMap
  any, // TActorMap
  any, // TGuardMap
  any // TDelayMap
>;

/** @public */
export interface InvokeDefinition<
  TContext extends MachineContext,
  TEvent extends EventObject,
  TEmitted extends EventObject,
  TMeta extends MetaObject,
  TActionMap extends Sources['actions'],
  TActorMap extends Sources['actors'],
  TGuardMap extends Sources['guards'],
  TDelayMap extends Sources['delays']
> {
  id: string;

  registryKey: string | undefined;

  logic:
    | string
    | AnyActorLogic
    | (({
        actors,
        context,
        event,
        self
      }: {
        actors: TActorMap;
        context: TContext;
        event: TEvent;
        self: AnyActorRef;
      }) => string | AnyActorLogic);
  /**
   * The registered source key of the invoked logic, or `undefined` for inline
   * logic.
   */
  src: string | undefined;

  input?:
    | ((
        args: Parameters<
          Mapper<TContext, TEvent, NonReducibleUnknown, TEvent>
        >[0] & { system: AnyActorSystem }
      ) => NonReducibleUnknown)
    | NonReducibleUnknown;
  /**
   * The transition to take upon the invoked child machine reaching its final
   * top-level state.
   */
  onDone?:
    | string
    | SingleOrArray<
        TransitionConfig<
          TContext,
          DoneActorEvent<unknown>,
          TEvent,
          TEmitted,
          TMeta,
          TActionMap,
          TActorMap,
          TGuardMap,
          TDelayMap
        >
      >;
  /**
   * The transition to take upon the invoked child machine sending an error
   * event.
   */
  onError?:
    | string
    | SingleOrArray<
        TransitionConfig<
          TContext,
          ErrorActorEvent,
          TEvent,
          TEmitted,
          TMeta,
          TActionMap,
          TActorMap,
          TGuardMap,
          TDelayMap
        >
      >;

  onSnapshot?:
    | string
    | SingleOrArray<
        TransitionConfig<
          TContext,
          SnapshotEvent,
          TEvent,
          TEmitted,
          TMeta,
          TActionMap,
          TActorMap,
          TGuardMap,
          TDelayMap
        >
      >;
  /** The transition to take when the invoked actor rejects an event. */
  onRejection?:
    | string
    | SingleOrArray<
        TransitionConfig<
          TContext,
          RejectionActorEvent,
          TEvent,
          TEmitted,
          TMeta,
          TActionMap,
          TActorMap,
          TGuardMap,
          TDelayMap
        >
      >;
  /**
   * The duration (in ms) after which this invocation times out if it has not
   * completed.
   */
  timeout?: number | ((args: { context: TContext; event: TEvent }) => number);
  /** The transition to take when the invoke-level `timeout` expires. */
  onTimeout?:
    | string
    | SingleOrArray<
        TransitionConfig<
          TContext,
          ActorTimeoutEvent,
          TEvent,
          TEmitted,
          TMeta,
          TActionMap,
          TActorMap,
          TGuardMap,
          TDelayMap
        >
      >;
}

/** @public */
export type AnyInvokeDefinition = InvokeDefinition<
  MachineContext,
  EventObject,
  EventObject,
  any, // TMeta
  Sources['actions'],
  Sources['actors'],
  Sources['guards'],
  Sources['delays']
>;

type Delay<TDelay extends string> = TDelay | number;

/** @public */
export type DelayedTransitions<
  TContext extends MachineContext,
  TEvent extends EventObject,
  TEmitted extends EventObject,
  TMeta extends MetaObject,
  TActionMap extends Sources['actions'],
  TActorMap extends Sources['actors'],
  TGuardMap extends Sources['guards'],
  TDelayMap extends Sources['delays']
> = {
  [K in Delay<keyof TDelayMap & string>]?:
    | string
    | SingleOrArray<
        TransitionConfig<
          TContext,
          TEvent,
          TEvent,
          TEmitted,
          TMeta,
          TActionMap,
          TActorMap,
          TGuardMap,
          TDelayMap
        >
      >
    | TransitionConfigFunction<
        TContext,
        TEvent,
        TEvent,
        TEmitted,
        any,
        any,
        any,
        any,
        any
      >;
};

/** @public */
export type StateTypes =
  | 'atomic'
  | 'compound'
  | 'parallel'
  | 'final'
  | 'choice'
  | 'fork'
  | 'join'
  | 'history'
  | ({} & string);

/** @public */
export type StateNodesConfig<
  TContext extends MachineContext,
  TEvent extends EventObject
> = {
  [K in string]: StateNode<TContext, TEvent>;
};

/** @public */
export type TransitionConfigTarget = string | undefined;

export type TransitionConfigOrTarget<
  TContext extends MachineContext,
  TExpressionEvent extends EventObject,
  TEvent extends EventObject,
  TEmitted extends EventObject,
  TMeta extends MetaObject,
  TActionMap extends Sources['actions'],
  TActorMap extends Sources['actors'],
  TGuardMap extends Sources['guards'],
  TDelayMap extends Sources['delays']
> = SingleOrArray<
  | TransitionConfigTarget
  | TransitionConfig<
      TContext,
      TExpressionEvent,
      TEvent,
      TEmitted,
      TMeta,
      TActionMap,
      TActorMap,
      TGuardMap,
      TDelayMap
    >
  | TransitionConfigFunction<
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
>;

/**
 * @public A contextual type containing a literal ('.') keeps a returned
 * literal target from widening to `string`, so `ValidateStateTargets` can
 * check it; `string & {}` still accepts dynamic targets.
 */
export type TransitionTargetString = '.' | (string & {});

/** @public */
export type TransitionConfigFunction<
  TContext extends MachineContext,
  TCurrentEvent extends EventObject,
  TEvent extends EventObject,
  TEmitted extends EventObject,
  TActionMap extends Sources['actions'],
  TActorMap extends Sources['actors'],
  TGuardMap extends Sources['guards'],
  TDelayMap extends Sources['delays'],
  TMeta extends MetaObject,
  TInput = undefined,
  _TCtx extends MachineContext = [TContext] extends [never] ? any : TContext,
  TChildren extends Record<string, AnyActorRef | undefined> = {},
  TRejection extends EventObject = EventObject
> = (
  args: TransitionFunctionArgs<
    _TCtx,
    TCurrentEvent,
    TEvent,
    TActionMap,
    TActorMap,
    TGuardMap,
    TDelayMap,
    TChildren,
    TEmitted
  > & { input: TInput; reject: Reject<TRejection> },
  enq: EnqueueObject<
    TEvent,
    TEmitted,
    SystemRegistry,
    Compute<CallbackActors<TActorMap>>,
    TChildren
  >
) =>
  | {
      reject?: never;
      ensures?: TransitionEnsures<_TCtx, TCurrentEvent>;
      target?: TransitionTargetString | TransitionTargetString[];
      context?: TransitionContextPatch<_TCtx>;
      reenter?: boolean;
      meta?: TMeta;
      input?: Record<string, unknown>;
    }
  | RejectionResult<TRejection>
  | void;

// The compact callback projection must retain a machine's public send protocol.
// A string-literal key (not a `unique symbol`) on purpose: an unexported
// `declare const … : unique symbol` can't be named in an emitted declaration
// file, which made every exported `createStateConfig()` callback with a
// parameter fail declaration emit with TS4023 (see the regression test for
// `createStateConfig`'s declaration emit in test/declarations.test.ts).
type SendableEventCarrier<TEvent extends EventObject> = {
  readonly '~sendableEvent'?: TEvent;
};

/**
 * The actor-logic surface available in inline callbacks. The outer `Compute`
 * at each use site is necessary: otherwise declaration emit repeats the
 * registered machine's structural type in every callback signature.
 *
 * @public
 */
export type CallbackActors<T extends Sources['actors']> = {
  [K in keyof T]: ActorLogic<
    OpaqueMachineSnapshot<SnapshotFrom<T[K]>>,
    EventFromLogic<T[K]>,
    InputFrom<T[K]>,
    AnyActorSystem,
    EmittedFrom<T[K]>
  > &
    SendableEventCarrier<SendableEventFromLogic<T[K]>>;
};

type TransitionFunctionArgs<
  TContext extends MachineContext,
  TCurrentEvent extends EventObject,
  TEvent extends EventObject,
  TActionMap extends Sources['actions'],
  TActorMap extends Sources['actors'],
  TGuardMap extends Sources['guards'],
  TDelayMap extends Sources['delays'],
  TChildren extends Record<string, AnyActorRef | undefined> = Record<
    string,
    AnyActor
  >,
  TEmitted extends EventObject = EventObject
> = {
  context: TContext;
  event: TCurrentEvent;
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
  parent: UnknownActorRef | undefined;
  value: StateValue;
  children: TChildren;
  system: AnyActorSystem;
  actions: TActionMap;
  actors: Compute<CallbackActors<TActorMap>>;
  guards: TGuardMap;
  delays: TDelayMap;
} & OutputArg<TCurrentEvent>;

/** @public */
export type AnyTransitionConfigFunction = TransitionConfigFunction<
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
  any, // _TCtx
  any // TChildren
>;

/** @public */
export type TransitionsConfig<
  TContext extends MachineContext,
  TEvent extends EventObject,
  TEmitted extends EventObject,
  TMeta extends MetaObject,
  TActionMap extends Sources['actions'],
  TActorMap extends Sources['actors'],
  TGuardMap extends Sources['guards'],
  TDelayMap extends Sources['delays']
> = {
  [K in EventDescriptor<TEvent>]?: TransitionConfigOrTarget<
    TContext,
    ExtractEvent<TEvent, K>,
    TEvent,
    TEmitted,
    TMeta,
    TActionMap,
    TActorMap,
    TGuardMap,
    TDelayMap
  >;
};

type PartialEventDescriptor<TEventType extends string> =
  TEventType extends `${infer TLeading}.${infer TTail}`
    ? `${TLeading}.*` | `${TLeading}.${PartialEventDescriptor<TTail>}`
    : never;

/** @public */
export type EventDescriptor<TEvent extends EventObject> =
  | TEvent['type']
  | PartialEventDescriptor<TEvent['type']>
  | '*';

/** @public */
export type NormalizeDescriptor<TDescriptor extends string> =
  TDescriptor extends '*'
    ? string
    : TDescriptor extends `${infer TLeading}.*`
      ? TLeading | `${TLeading}.${string}`
      : TDescriptor;

/** @public */
export type IsLiteralString<T extends string> = string extends T ? false : true;

type ActorsBySrc<TActor extends ProvidedActor> = {
  [A in TActor as A['src']]: A['logic'];
};

type DistributeActors<
  TContext extends MachineContext,
  TEvent extends EventObject,
  TActor extends ProvidedActor,
  _TAction extends ParameterizedObject,
  _TGuard extends ParameterizedObject,
  _TDelay extends string,
  TEmitted extends EventObject,
  TMeta extends MetaObject,
  TSpecificActor extends ProvidedActor
> = TSpecificActor extends { src: infer TSrc }
  ?
      | Compute<
          {
            registryKey?: string;
            /** The source of the machine to be invoked, or the machine itself. */
            src:
              | TSrc
              | (({
                  actors,
                  context,
                  event,
                  self
                }: {
                  actors: ActorsBySrc<TActor>;
                  context: TContext;
                  event: TEvent;
                  self: AnyActorRef;
                }) => TSrc | TSpecificActor['logic']);

            /**
             * The unique identifier for the invoked machine. If not specified,
             * this will be the machine's own `id`, or the URL (from `src`).
             */
            id?: TSpecificActor['id'];

            input?:
              | Mapper<
                  TContext,
                  TEvent,
                  InputFrom<TSpecificActor['logic']>,
                  TEvent
                >
              | InputFrom<TSpecificActor['logic']>;
            /**
             * The transition to take upon the invoked child machine reaching
             * its final top-level state.
             */
            onDone?:
              | string
              | SingleOrArray<
                  TransitionConfigOrTarget<
                    TContext,
                    DoneActorEvent<OutputFrom<TSpecificActor['logic']>>,
                    TEvent,
                    TEmitted,
                    TMeta,
                    any,
                    any,
                    any,
                    any
                  >
                >;
            /**
             * The transition to take upon the invoked child machine sending an
             * error event.
             */
            onError?:
              | string
              | SingleOrArray<
                  TransitionConfigOrTarget<
                    TContext,
                    ErrorActorEvent,
                    TEvent,
                    TEmitted,
                    TMeta,
                    any,
                    any,
                    any,
                    any
                  >
                >;

            onSnapshot?:
              | string
              | SingleOrArray<
                  TransitionConfigOrTarget<
                    TContext,
                    SnapshotEvent<SnapshotFrom<TSpecificActor['logic']>>,
                    TEvent,
                    TEmitted,
                    TMeta,
                    any,
                    any,
                    any,
                    any
                  >
                >;
            timeout?:
              | number
              | ((args: { context: TContext; event: TEvent }) => number);
            onTimeout?:
              | string
              | SingleOrArray<
                  TransitionConfigOrTarget<
                    TContext,
                    ActorTimeoutEvent,
                    TEvent,
                    TEmitted,
                    TMeta,
                    any,
                    any,
                    any,
                    any
                  >
                >;
          } & { [K in RequiredActorOptions<TSpecificActor>]: unknown }
        >
      | {
          id?: never;
          registryKey?: string;
          src:
            | string
            | AnyActorLogic
            | (({
                actors,
                context,
                event,
                self
              }: {
                actors: ActorsBySrc<TActor>;
                context: TContext;
                event: TEvent;
                self: AnyActorRef;
              }) => string | AnyActorLogic);
          input?:
            | Mapper<TContext, TEvent, NonReducibleUnknown, TEvent>
            | NonReducibleUnknown;
          onDone?:
            | string
            | SingleOrArray<
                TransitionConfigOrTarget<
                  TContext,
                  DoneActorEvent<unknown>,
                  TEvent,
                  TEmitted,
                  TMeta,
                  any,
                  any,
                  any,
                  any
                >
              >;
          onError?:
            | string
            | SingleOrArray<
                TransitionConfigOrTarget<
                  TContext,
                  ErrorActorEvent,
                  TEvent,
                  TEmitted,
                  TMeta,
                  any,
                  any,
                  any,
                  any
                >
              >;

          onSnapshot?:
            | string
            | SingleOrArray<
                TransitionConfigOrTarget<
                  TContext,
                  SnapshotEvent,
                  TEvent,
                  TEmitted,
                  TMeta,
                  any,
                  any,
                  any,
                  any
                >
              >;
          timeout?:
            | number
            | ((args: { context: TContext; event: TEvent }) => number);
          onTimeout?:
            | string
            | SingleOrArray<
                TransitionConfigOrTarget<
                  TContext,
                  ActorTimeoutEvent,
                  TEvent,
                  TEmitted,
                  TMeta,
                  any,
                  any,
                  any,
                  any
                >
              >;
        }
  : never;

export type InvokeConfig<
  TContext extends MachineContext,
  TEvent extends EventObject,
  TActor extends ProvidedActor,
  TAction extends ParameterizedObject,
  TGuard extends ParameterizedObject,
  TDelay extends string,
  TEmitted extends EventObject,
  TMeta extends MetaObject
> =
  IsLiteralString<TActor['src']> extends true
    ? DistributeActors<
        TContext,
        TEvent,
        TActor,
        TAction,
        TGuard,
        TDelay,
        TEmitted,
        TMeta,
        TActor
      >
    : {
        /**
         * The unique identifier for the invoked machine. If not specified, this
         * will be the machine's own `id`, or the URL (from `src`).
         */
        id?: string;

        registryKey?: string;
        /** The source of the machine to be invoked, or the machine itself. */
        src:
          | string
          | AnyActorLogic
          | (({
              actors,
              context,
              event,
              self
            }: {
              actors: ActorsBySrc<TActor>;
              context: TContext;
              event: TEvent;
              self: AnyActorRef;
            }) => string | AnyActorLogic);

        input?:
          | Mapper<TContext, TEvent, NonReducibleUnknown, TEvent>
          | NonReducibleUnknown;
        /**
         * The transition to take upon the invoked child machine reaching its
         * final top-level state.
         */
        onDone?:
          | string
          | SingleOrArray<
              TransitionConfigOrTarget<
                TContext,
                DoneActorEvent<unknown>,
                TEvent,
                TEmitted,
                TMeta,
                any,
                any,
                any,
                any
              >
            >;
        /**
         * The transition to take upon the invoked child machine sending an
         * error event.
         */
        onError?:
          | string
          | SingleOrArray<
              TransitionConfigOrTarget<
                TContext,
                ErrorActorEvent,
                TEvent,
                TEmitted,
                TMeta,
                any,
                any,
                any,
                any
              >
            >;

        onSnapshot?:
          | string
          | SingleOrArray<
              TransitionConfigOrTarget<
                TContext,
                SnapshotEvent,
                TEvent,
                TEmitted,
                TMeta,
                any,
                any,
                any,
                any
              >
            >;
        timeout?:
          | number
          | ((args: { context: TContext; event: TEvent }) => number);
        onTimeout?:
          | string
          | SingleOrArray<
              TransitionConfigOrTarget<
                TContext,
                ActorTimeoutEvent,
                TEvent,
                TEmitted,
                TMeta,
                any,
                any,
                any,
                any
              >
            >;
      };

/** @public */
export type AnyInvokeConfig = InvokeConfig<
  any,
  any,
  any,
  any,
  any,
  any,
  any,
  any // TMeta
>;

/** @public */
export type AnyStateNodeConfig = Next_StateNodeConfig<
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
  any, // TInput
  any, // TInputMap
  any, // TSystemRegistry
  any, // TChildOutput
  any // TTransitionMeta
>;

// Accept any StateNode instance regardless of generic parameters
// Using a union type to handle variance issues with machine.resolveState
/** @public */
export type AnyStateNode =
  | StateNode<any, any>
  | StateNode<never, EventObject>
  | StateNode<any, EventObject>
  | StateNode<never, any>;

type LoosenMachineSnapshot<TSnapshot> =
  TSnapshot extends MachineSnapshot<any, any, any, any, any, any, any, any>
    ? Omit<TSnapshot, 'matches' | 'can' | 'check'> & {
        matches(partialStateValue: StateValue): boolean;
        can(event: any): boolean;
        check(event: any): TransitionCheck<EventObject>;
      }
    : never;

/** @public */
export type AnyMachineSnapshot = LoosenMachineSnapshot<
  MachineSnapshot<any, any, any, any, any, any, any, any>
>;

/** @public */
export interface AnyStateMachine extends AnyActorLogic {
  id: string;
  root: AnyStateNode;
  /** @internal */
  _hasEventlessTransitions?: boolean;
  /** @internal */
  _hasJoins?: boolean;
  /**
   * Adapter hooks for actor-local transition evaluation state. Used by
   * `@xstate/scxml`; not part of the stable API.
   *
   * @experimental
   */
  _microstepHooks?:
    | {
        begin(self: AnyActor): void;
        drain(self: AnyActor): AnyEventObject[];
        transitionContent?(
          transitions: readonly AnyTransitionDefinition[],
          activeStates: readonly AnyStateNode[]
        ): AnyStateNode['entry'];
      }
    | undefined;
  /** @internal */
  idMap: Map<string, AnyStateNode>;
  options?: { maxIterations?: number };
  states: StateNodesConfig<any, any>;
  events: Array<EventDescriptor<any>>;
  sources: Sources;
  config: any;
  version?: string | undefined;
  schemas?: import('./types.v6.ts').AnyMachineSchemas | undefined;
  provide(sources: any): AnyStateMachine;
  resolveState(config: any): any;
  /** @internal */
  _getPreInitialState(actorScope: AnyActorScope, initEvent: EventObject): any;
  getTransitionData(
    snapshot: any,
    event: any,
    actorScope: AnyActorScope,
    selectionResults?: Map<AnyTransitionDefinition, unknown>
  ): AnyTransitionDefinition[];
  /** @internal */
  _canTransition(snapshot: AnyMachineSnapshot, event: any): boolean;
  /** @internal */
  _checkTransition(
    snapshot: AnyMachineSnapshot,
    event: any
  ): TransitionCheck<EventObject>;
  getStateNodeById(stateId: string): AnyStateNode;
  getPersistedSnapshot(snapshot: any, options?: unknown): Snapshot<unknown>;
}

/** @public */
export type AnyStateConfig = StateConfig<any, AnyEventObject>;

/** @public */
export type DelayConfig<
  TContext extends MachineContext,
  TExpressionEvent extends EventObject
> = number | DelayExpr<TContext, TExpressionEvent>;

/** @public */
export type InitialContext<
  TContext extends MachineContext,
  TActorMap extends Sources['actors'],
  TInput,
  TEvent extends EventObject,
  TEmitted extends EventObject = AnyEventObject
> = TContext | ContextFactory<TContext, TActorMap, TInput, TEvent, TEmitted>;

/** @public */
export type ContextFactory<
  TContext extends MachineContext,
  TActorMap extends Sources['actors'],
  TInput,
  TEvent extends EventObject = EventObject,
  TEmitted extends EventObject = AnyEventObject
> = ({
  spawn,
  actors,
  input,
  self
}: {
  spawn: Spawner;
  actors: TActorMap;
  input: TInput;
  self: ActorSelf<
    MachineSnapshot<
      [TContext] extends [never] ? any : TContext,
      TEvent,
      Record<string, AnyActorRef | undefined>, // TODO: this should be replaced with `TChildren`
      StateValue,
      string,
      unknown,
      MetaObject, // TMeta
      any // the machine's state schema is not in scope; `any` keeps every state id indexable
    >,
    TEvent,
    string extends TEmitted['type'] ? AnyEventObject : TEmitted
  >;
}) => [TContext] extends [never] ? MachineContext : TContext;

/** @public */
export interface ProvidedActor {
  src: string;
  logic: UnknownActorLogic;
  id?: string | undefined; // `| undefined` is required here for compatibility with `exactOptionalPropertyTypes`, see #4613
}

/** @public */
export interface SetupTypes<
  TContext extends MachineContext,
  TEvent extends EventObject,
  TChildrenMap extends Record<string, string>,
  TTag extends string,
  TInput,
  TOutput,
  TEmitted extends EventObject,
  TMeta extends MetaObject
> {
  context?: TContext;
  events?: TEvent;
  children?: TChildrenMap;
  tags?: TTag;
  input?: TInput;
  output?: TOutput;
  emitted?: TEmitted;
  meta?: TMeta;
}

/** @public */
export interface MachineTypes<
  TContext extends MachineContext,
  TEvent extends EventObject,
  TActor extends ProvidedActor,
  TAction extends ParameterizedObject,
  TGuard extends ParameterizedObject,
  TDelay extends string,
  TTag extends string,
  TInput,
  TOutput,
  TEmitted extends EventObject,
  TMeta extends MetaObject
> extends SetupTypes<
  TContext,
  TEvent,
  // in machine types we currently don't support `TChildren`
  // and IDs can still be configured through `TActor['id']`
  never,
  TTag,
  TInput,
  TOutput,
  TEmitted,
  TMeta
> {
  actors?: TActor;
  actions?: TAction;
  guards?: TGuard;
  delays?: TDelay;
  meta?: TMeta;
}

/** @public */
export interface HistoryStateNode<
  TContext extends MachineContext
> extends StateNode<TContext> {
  history: 'shallow' | 'deep';
  target: string | undefined;
}

/** @public */
export type HistoryValue = Record<string, Array<AnyStateNode>>;

/** @public */
export type PersistedHistoryValue = Record<string, Array<{ id: string }>>;

/** @public */
export type AnyHistoryValue = HistoryValue;

/** @public */
export type StateFrom<
  T extends AnyStateMachine | ((...args: any[]) => AnyStateMachine)
> = T extends AnyStateMachine
  ? StateSnapshotFromMachine<T>
  : T extends (...args: any[]) => AnyStateMachine
    ? StateSnapshotFromMachine<ReturnType<T>>
    : never;

/** @public */
export type StateValueFromStateSchema<T extends StateSchema> =
  StateSchema extends T
    ? StateValue
    : ToStateValue<T> extends infer TStateValue
      ? TStateValue extends StateValue
        ? TStateValue
        : StateValue
      : StateValue;

type MatchingStateValueForStateFrom<
  TStateValue extends StateValue,
  TTestStateValue extends StateValue
> = TStateValue extends unknown
  ? TTestStateValue extends string
    ? TStateValue extends string
      ? TTestStateValue extends TStateValue
        ? TTestStateValue
        : Extract<TStateValue, TTestStateValue>
      : TStateValue extends StateValueMap
        ? TStateValue & Record<TTestStateValue, StateValue | undefined>
        : never
    : TTestStateValue extends StateValueMap
      ? TStateValue extends StateValueMap
        ? MatchingStateValueMapForStateFrom<TStateValue, TTestStateValue>
        : never
      : never
  : never;

type MatchingStateValueMapForStateFrom<
  TStateValue extends StateValueMap,
  TTestStateValue extends StateValueMap
> = false extends {
  [K in keyof TTestStateValue & string]: K extends keyof TStateValue
    ? IsNever<
        MatchingStateValueForStateFrom<
          NonNullable<TStateValue[K]>,
          NonNullable<TTestStateValue[K]>
        >
      > extends true
      ? false
      : true
    : false;
}[keyof TTestStateValue & string]
  ? never
  : {
      [K in keyof TStateValue]: K extends keyof TTestStateValue
        ? MatchingStateValueForStateFrom<
            NonNullable<TStateValue[K]>,
            NonNullable<TTestStateValue[K]>
          >
        : TStateValue[K];
    };

type StateSnapshotFromStateValue<
  TContext extends MachineContext,
  TEvent extends EventObject,
  TChildren extends Record<string, AnyActorRef | undefined>,
  TStateValue extends StateValue,
  TTag extends string,
  TOutput,
  TMeta extends MetaObject,
  TStateSchema extends StateSchema,
  TAllStateValue extends StateValue = TStateValue
> = TStateValue extends unknown
  ? Omit<
      MachineSnapshot<
        StateContextFromStateValue<TStateSchema, TContext, TStateValue>,
        TEvent,
        TChildren,
        TStateValue,
        TTag,
        TOutput,
        TMeta,
        TStateSchema
      >,
      'matches'
    > & {
      matches<
        const TTestStateValue extends Extract<
          ToTestStateValue<TAllStateValue>,
          string
        >
      >(
        partialStateValue: TTestStateValue,
        ...args: string extends TTestStateValue ? [never] : []
      ): this is StateSnapshotFromStateValue<
        StateContextFromStateValue<TStateSchema, TContext, TTestStateValue>,
        TEvent,
        TChildren,
        MatchingStateValueForStateFrom<TAllStateValue, TTestStateValue>,
        TTag,
        TOutput,
        TMeta,
        TStateSchema,
        TAllStateValue
      >;
      matches<
        const TTestStateValue extends Extract<
          ToTestStateValue<TAllStateValue>,
          StateValueMap
        >
      >(
        partialStateValue: TTestStateValue,
        ...args: string extends keyof TTestStateValue ? [never] : []
      ): this is StateSnapshotFromStateValue<
        StateContextFromStateValue<TStateSchema, TContext, TTestStateValue>,
        TEvent,
        TChildren,
        MatchingStateValueForStateFrom<TAllStateValue, TTestStateValue>,
        TTag,
        TOutput,
        TMeta,
        TStateSchema,
        TAllStateValue
      >;
      matches<
        TSnapshot extends { value: StateValue },
        const TTestStateValue extends StateValue
      >(
        this: TSnapshot,
        partialStateValue: TTestStateValue &
          NoInfer<TestStateValueCheck<TSnapshot['value'], TTestStateValue>>
      ): boolean;
    }
  : never;

type StateSnapshotFromMachine<T extends AnyStateMachine> =
  SnapshotFrom<T> extends MachineSnapshot<
    infer TContext,
    infer TEvent,
    infer TChildren,
    infer _TStateValue,
    infer TTag,
    infer TOutput,
    infer TMeta,
    infer TStateSchema
  >
    ? StateSnapshotFromStateValue<
        TContext,
        TEvent,
        TChildren,
        StateValueFromStateSchema<TStateSchema>,
        TTag,
        TOutput,
        TMeta,
        TStateSchema,
        StateValueFromStateSchema<TStateSchema>
      >
    : SnapshotFrom<T>;

/** @public */
export interface DoneActorEvent<
  TOutput = unknown,
  TId extends string = string
> extends EventObject {
  type: 'xstate.done.actor';
  output: TOutput;
  actorId: TId;
  sessionId: string;
}

/** @public */
export interface ErrorActorEvent<
  TErrorData = unknown,
  TId extends string = string
> extends EventObject {
  type: 'xstate.error.actor';
  error: TErrorData;
  actorId: TId;
  sessionId: string;
}

/** @public */
export interface ErrorPlatformEvent<
  TErrorData = unknown,
  TKind extends string = string
> extends EventObject {
  type: `xstate.error.${TKind}`;
  error: TErrorData;
}

/** @public */
export type ErrorEvent = ErrorActorEvent | ErrorPlatformEvent;

/** @public */
export interface SnapshotEvent<
  TSnapshot extends Snapshot<unknown> = Snapshot<unknown>
> extends EventObject {
  type: 'xstate.snapshot.actor';
  actorId: string;
  sessionId: string;
  snapshot: TSnapshot;
}

/**
 * The built-in `xstate.rejection` event a machine emits when it refuses an
 * event with `reject(...)`. Observe it with `actor.on('xstate.rejection', …)`
 * or `enq.listen(child, 'xstate.rejection', …)`.
 *
 * @public
 */
export interface RejectionEmittedEvent<
  TRejection extends EventObject = EventObject,
  TRejectedEvent extends EventObject = EventObject
> extends EventObject {
  type: 'xstate.rejection';
  /**
   * The event the machine refused. This can be one of its own events or a
   * built-in event it received, such as a delayed (`after`) timer event.
   */
  event: TRejectedEvent | ReservedMachineEvent;
  /** The rejection groups, as the actor's `onRejection` option receives them. */
  rejections: readonly [
    TransitionRejection<TRejection>,
    ...TransitionRejection<TRejection>[]
  ];
}

/**
 * Sent to a parent when an invoked child with `onRejection` rejects an event.
 *
 * @public
 */
export interface RejectionActorEvent<
  TRejection extends EventObject = EventObject,
  TRejectedEvent extends EventObject = EventObject
> extends EventObject {
  type: 'xstate.rejection.actor';
  actorId: string;
  sessionId: string;
  /**
   * The event the child rejected. This can be one of the child's own events or
   * a built-in event it received, such as a delayed (`after`) timer event.
   */
  event: TRejectedEvent | ReservedMachineEvent;
  /** The child's rejection groups, as its `onRejection` option receives them. */
  rejections: readonly [
    TransitionRejection<TRejection>,
    ...TransitionRejection<TRejection>[]
  ];
}

/** @public */
export interface DoneStateEvent<
  TOutput = unknown,
  TId extends string = string
> extends EventObject {
  type: 'xstate.done.state';
  stateId: TId;
  output: TOutput;
}

/** @public */
export interface AfterEvent extends EventObject {
  type: 'xstate.after';
  delay: number | string;
  stateId: string;
}

/** @public */
export interface TimeoutEvent extends EventObject {
  type: 'xstate.timeout.state';
  stateId: string;
}

/** @public */
export interface ActorTimeoutEvent extends EventObject {
  type: 'xstate.timeout.actor';
  actorId: string;
  sessionId?: string;
}

/** @public Reserved events generated by machine execution. */
export type ReservedMachineEvent =
  | DoneActorEvent
  | ErrorActorEvent
  | ErrorPlatformEvent<unknown, 'execution'>
  | SnapshotEvent
  | RejectionActorEvent
  | DoneStateEvent
  | AfterEvent
  | TimeoutEvent
  | ActorTimeoutEvent;

/** @public Descriptors for reserved machine events. */
export type ReservedEventDescriptor = EventDescriptor<ReservedMachineEvent>;

/** @public Event payload for a reserved descriptor. */
export type ReservedEventFromDescriptor<K extends ReservedEventDescriptor> =
  ExtractEvent<ReservedMachineEvent, K>;

/** @public */
export type Mapper<
  TContext extends MachineContext,
  TExpressionEvent extends EventObject,
  TResult,
  TEvent extends EventObject,
  _TCtx extends MachineContext = [TContext] extends [never] ? any : TContext,
  TEmitted extends EventObject = AnyEventObject
> = (
  args: {
    context: _TCtx;
    event: TExpressionEvent;
    input?: Record<string, unknown>;
    self: ActorSelf<
      MachineSnapshot<
        _TCtx,
        TEvent,
        Record<string, AnyActorRef>, // TODO: this should be replaced with `TChildren`
        StateValue,
        string,
        unknown,
        MetaObject, // TMeta
        any // the machine's state schema is not in scope; `any` keeps every state id indexable
      >,
      TEvent,
      string extends TEmitted['type'] ? AnyEventObject : TEmitted
    >;
  } & OutputArg<TExpressionEvent>
) => TResult;

/** @public */
export interface TransitionDefinition<
  TContext extends MachineContext,
  TEvent extends EventObject,
  TMeta extends MetaObject = any
> extends Omit<
  TransitionConfig<
    TContext,
    TEvent,
    TEvent,
    EventObject,
    TMeta,
    Sources['actions'],
    Sources['actors'],
    Sources['guards'],
    Sources['delays']
  >,
  'target' | 'to'
> {
  /** Shared definition underlying an execution-specific resolved transition. */
  definition?: TransitionDefinition<TContext, TEvent, TMeta>;
  target: ReadonlyArray<AnyStateNode> | undefined;
  source: AnyStateNode;
  reenter: boolean;
  eventType: EventDescriptor<TEvent>;
  /** @internal Additional runtime matching for generated transitions. */
  _eventMatcher?: (event: EventObject, snapshot: AnyMachineSnapshot) => boolean;
  /** @internal The static target that a generated `to` function returns. */
  _wrappedTarget?: string | readonly string[];
  /** @internal On the transition that leaves a join: that join. */
  _join?: AnyStateNode;
  to?: ((...args: any[]) => any) | undefined;
  input?:
    | Record<string, unknown>
    | ((args: {
        context: any;
        event: any;
        output: any;
      }) => Record<string, unknown>);
}

/** @public */
export type AnyTransitionDefinition = TransitionDefinition<any, any>;

/** @public */
export type InitialTransitionDefinition<TMeta extends MetaObject = any> = {
  source: AnyStateNode;
  target: AnyStateNode[] | undefined;
  reenter?: boolean;
  eventType?: EventDescriptor<any>;
  meta?: TMeta;
  description?: string;
  input?:
    | Record<string, unknown>
    | ((args: {
        context: MachineContext;
        event: EventObject;
      }) => Record<string, unknown>);
  to?: ((...args: any[]) => any) | undefined;
};

/** @public */
export type TransitionDefinitionMap<
  TContext extends MachineContext,
  TEvent extends EventObject,
  TMeta extends MetaObject = any
> = {
  [K in EventDescriptor<TEvent>]: Array<
    TransitionDefinition<TContext, ExtractEvent<TEvent, K>, TMeta>
  >;
};

/** @public */
export type DelayExpr<
  TContext extends MachineContext,
  TEvent extends EventObject
> = (args: {
  context: [TContext] extends [never] ? any : TContext;
  event: TEvent;
  stateNode: AnyStateNode;
}) => number;

/** @public */
export interface DelayedTransitionDefinition<
  TContext extends MachineContext,
  TEvent extends EventObject,
  TMeta extends MetaObject = any
> extends TransitionDefinition<TContext, TEvent, TMeta> {
  delay: number | string | DelayExpr<TContext, TEvent>;
}

/** @public */
export interface StateLike<TContext extends MachineContext> {
  value: StateValue;
  context: TContext;
  event: EventObject;
}

/** @public */
export interface StateConfig<
  TContext extends MachineContext,
  TEvent extends EventObject
> {
  context: TContext;
  historyValue?: HistoryValue;
  /** @internal */
  _nodes: Array<AnyStateNode>;
  /** @internal */
  value?: StateValue;
  children: Record<string, AnyActorRef | undefined>;
  timers?: readonly LogicalTimer[];
  status: SnapshotStatus;
  output?: any;
  error?: unknown;
  /** @internal */
  _stateInputs?: Record<string, Record<string, unknown>>;
  /** @internal */
  _parallelRegionOutputs?: Record<string, { output?: unknown }>;
  /** @internal */
  _nextTimerId?: number;
  _nextTimerOccurrence?: number;
  /**
   * Deterministic generated-child-id counters owned by this snapshot, keyed
   * by src prefix.
   *
   * @internal
   */
  _nextActorIds?: Record<string, number>;
  machine?: StateMachine<
    TContext,
    TEvent,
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
    any
  >;
}

/**
 * Identifies one pending logical timer of an actor:
 *
 * - `{ id }` for a delayed raise or send scheduled with an `id`
 * - `{ seq }` for a delayed raise or send scheduled without one
 * - `{ event }` for a built-in timer: the identity fields of its event
 *   (`type` and `stateId`, plus `delay` for `xstate.after`; `type` and
 *   `actorId` for `xstate.timeout.actor`), matched like `matches: { ... }`
 *
 * Scheduling keys also carry an `occurrence` identifying that scheduling.
 * Preserve it in `{ type: 'xstate.timer', ...key }` so cancelled firings cannot
 * consume a replacement. Cancellation matches the logical key without it.
 *
 * @public
 */
export type TimerKey = (
  | { id: string }
  | { seq: number }
  | { event: EventObject }
) & { occurrence?: number };

/**
 * A deterministic delayed-delivery declaration owned by a logic snapshot.
 *
 * @public
 */
export interface LogicalTimer {
  /** Identity of this scheduling, preserved through persistence. */
  occurrence?: number;
  /** The `id` passed to `enq.raise(...)` or `enq.sendTo(...)`, if any. */
  id?: string;
  /**
   * The actor's sequence number for a delayed raise or send scheduled without
   * an `id`. Built-in timers (`after`, `timeout`) have neither `id` nor `seq`;
   * their event identifies them.
   */
  seq?: number;
  delay: number;
  type: '@xstate.raise' | '@xstate.sendTo';
  event: EventObject;
  /** `self` or the logical actor that will receive `event`. */
  target: 'self' | AnyActor;
  /**
   * The timer's absolute start in milliseconds, persisted from a running
   * wall-clock actor or a successfully scheduled durable timer. Carried
   * through restore so re-persisting keeps the original deadline.
   */
  scheduledAt?: number;
}

/**
 * The logical input delivered to a timer's source when its runtime delay ends.
 *
 * @public
 */
export interface TimerEvent extends EventObject {
  type: 'xstate.timer';
  id: string;
}

declare const persistedSnapshotLogic: unique symbol;

type PersistedSnapshotLogicIdentity<TLogic> = TLogic extends {
  readonly id: infer TId extends string;
}
  ? {
      readonly id: TId;
      readonly version: TLogic extends {
        readonly version: infer TVersion extends string;
      }
        ? TVersion
        : string;
    }
  : never;

/**
 * A persisted snapshot tied to a versioned actor logic identity.
 *
 * @remarks
 * This is a _brand only_: it carries the machine `id`/`version` identity used
 * to constrain which persisted snapshots may be restored into which logic, and
 * says nothing about the snapshot's shape. To annotate a value produced by
 * {@link Actor.getPersistedSnapshot}, use {@link PersistedSnapshotFrom}
 * instead.
 * @public
 */
export type PersistedSnapshotFor<TLogic> = {
  readonly [persistedSnapshotLogic]: PersistedSnapshotLogicIdentity<TLogic>;
};

/**
 * The identity stamp persisted by a machine that declares a `version`.
 *
 * @public
 */
export type PersistedMachineIdentity<
  TMachine extends AnyStateMachine = AnyStateMachine
> = {
  id: TMachine['id'];
  version: NonNullable<TMachine['version']>;
};

/**
 * The persisted snapshot produced by `actor.getPersistedSnapshot()` for a given
 * state machine:
 *
 * ```ts
 * const persisted: PersistedSnapshotFrom<typeof machine> =
 *   actor.getPersistedSnapshot();
 * ```
 *
 * @remarks
 * The `machine` identity field is only present for machines that declare a
 * `version`; unversioned machines persist no identity stamp.
 *
 * Unlike {@link PersistedSnapshotFor}, which is only the restore-time identity
 * brand, this describes the persisted snapshot's actual shape.
 */
/**
 * One entry in a persisted snapshot's `children`.
 *
 * @remarks
 * An embedded child carries its own persisted `snapshot` — the co-locating
 * runtime's whole-tree checkpoint. A child persisted by address
 * (`getPersistedSnapshot({ embedChildren: false })`) and a remote handle carry
 * `remote: true` instead, leaving each child's state with the runtime that
 * owns it.
 * @public
 */
export type PersistedActorRef = {
  /** The child's logical address, stable across incarnations. */
  address?: string;
  /** The registered source key the child is restored from. */
  src: string;
  /** Whether an embedded child was created by an invocation. */
  invoked?: true;
  registryKey?: string;
  syncSnapshot?: boolean;
} & (
  | { snapshot: unknown; remote?: undefined }
  | { snapshot?: undefined; remote: true; incarnation?: string }
);

/** @public */
export type PersistedSnapshotFrom<TMachine extends AnyStateMachine> =
  Snapshot<unknown> &
    PersistedSnapshotFor<TMachine> & {
      context: ContextFrom<TMachine>;
      children: Record<string, PersistedActorRef>;
      [key: string]: unknown;
    } & (undefined extends TMachine['version']
      ? { machine?: PersistedMachineIdentity<TMachine> }
      : { machine: PersistedMachineIdentity<TMachine> });

/**
 * The persisted snapshot produced by `actor.getPersistedSnapshot()`.
 *
 * @public
 */
export type PersistedSnapshotOf<TLogic extends AnyActorLogic> =
  TLogic extends AnyStateMachine
    ? PersistedSnapshotFrom<TLogic>
    : Snapshot<unknown> & PersistedSnapshotFor<TLogic>;

/**
 * A persisted snapshot restorable into the given actor logic: any snapshot
 * created by logic with the same machine `id` is accepted, regardless of
 * version (version mismatches are handled at runtime, e.g. by `migrate`).
 *
 * @public
 */
export type RestorablePersistedSnapshotFor<TLogic> = {
  readonly [persistedSnapshotLogic]: TLogic extends {
    readonly id: infer TId extends string;
  }
    ? { readonly id: TId; readonly version: string }
    : never;
};

/**
 * @internal How `xstate/persist` restores an actor; core never references the
 * restore implementation.
 */
export interface ActorRestoreHook {
  restore: (actorScope: AnyActorScope) => any;
  /** Builds a logic-shaped `'error'` snapshot for a failed restore. */
  error?: (error: unknown) => any;
}

/** @public */
export interface ActorOptions<TLogic extends AnyActorLogic> {
  /**
   * The clock that is responsible for setting and clearing timeouts, such as
   * delayed events and transitions.
   *
   * @remarks
   * You can create your own “clock”. The clock interface supports these
   * methods:
   *
   * - `now` - optional; returns the current time in milliseconds
   * - `setTimeout` - same arguments as `window.setTimeout(fn, timeout)`
   * - `clearTimeout` - same arguments as `window.clearTimeout(id)`
   *
   * By default, `Date.now`, native `setTimeout`, and native `clearTimeout` are
   * used.
   *
   * For testing, XState provides `SimulatedClock`.
   * @see {@link Clock}
   * @see {@link SimulatedClock}
   */
  clock?: Clock;
  /**
   * Specifies the logger to be used for `log(...)` actions. Defaults to the
   * native `console.log(...)` method.
   */
  logger?: (...args: any[]) => void;
  /** @internal */
  syncSnapshot?: boolean;
  /** @internal */
  _systemRef?: {
    current?: AnyActorSystem;
    initialize?: () => void;
  };
  /** @internal */
  _sessionId?: string;
  /** @internal */
  _inert?: boolean;
  /**
   * @internal Set by `restoreActor` (`xstate/persist`): computes the actor's
   * initial snapshot from a persisted one instead of `initialTransition`.
   */
  _restore?: ActorRestoreHook;
  /** The custom `id` for referencing this service. */
  id?: string;

  /** The registry key to register this actor under. */
  registryKey?: string;
  /** The input data to pass to the actor. */
  input?: InputFrom<TLogic>;

  /** Enables simulated completion of invoked children. Invocations start normally. */
  simulate?: boolean;

  /** The source actor logic. */
  src?: string | AnyActorLogic;

  /**
   * A callback function or observer object which can be used to inspect actor
   * system updates.
   *
   * @remarks
   * If a callback function is provided, it can accept an inspection event
   * argument. The inspection protocol has two event types:
   *
   * - `@xstate.actor` - An actor ref was created in the system (announces actor
   *   topology: identity + parent).
   * - `@xstate.transition` - An actor transitioned. Carries every facet of the
   *   transition with flat, always-present fields: `event`, `snapshot`,
   *   `sourceRef`, `microsteps`, executed `actions`, and `sent`/scheduled
   *   events.
   *
   * Undelivered events (dead letters) are not inspection events; observe them
   * with `onRejectedEvent`.
   *
   * @example
   *
   * ```ts
   * import { createMachine } from 'xstate';
   *
   * const machine = createMachine({
   *   // ...
   * });
   *
   * const actor = createActor(machine, {
   *   inspect: (inspectionEvent) => {
   *     if (inspectionEvent.actorRef === actor) {
   *       // This event is for the root actor
   *     }
   *
   *     if (inspectionEvent.type === '@xstate.actor') {
   *       console.log(inspectionEvent.actorRef, inspectionEvent.parentRef);
   *     }
   *
   *     if (inspectionEvent.type === '@xstate.transition') {
   *       console.log(inspectionEvent.sourceRef);
   *       console.log(inspectionEvent.actorRef);
   *       console.log(inspectionEvent.event);
   *       console.log(inspectionEvent.snapshot);
   *       // flat, always-present facets — no narrowing required
   *       console.log(inspectionEvent.actions);
   *       console.log(inspectionEvent.sent);
   *       console.log(inspectionEvent.microsteps);
   *     }
   *   }
   * });
   * ```
   *
   * Alternately, an observer object (`{ next?, error?, complete? }`) can be
   * provided:
   *
   * @example
   *
   * ```ts
   * const actor = createActor(machine, {
   *   inspect: {
   *     next: (inspectionEvent) => {
   *       if (inspectionEvent.actorRef === actor) {
   *         // This event is for the root actor
   *       }
   *
   *       if (inspectionEvent.type === '@xstate.actor') {
   *         console.log(
   *           inspectionEvent.actorRef,
   *           inspectionEvent.parentRef
   *         );
   *       }
   *
   *       if (inspectionEvent.type === '@xstate.transition') {
   *         console.log(inspectionEvent.sourceRef);
   *         console.log(inspectionEvent.actorRef);
   *         console.log(inspectionEvent.event);
   *         console.log(inspectionEvent.snapshot);
   *         console.log(inspectionEvent.actions);
   *         console.log(inspectionEvent.sent);
   *         console.log(inspectionEvent.microsteps);
   *       }
   *     }
   *   }
   * });
   * ```
   */
  inspect?:
    | Observer<InspectionEvent>
    | ((inspectionEvent: InspectionEvent) => void);

  /**
   * A dead-letter hook called whenever an event is rejected at the delivery
   * boundary of this actor system — an invalid external event payload or an
   * internal event type sent from outside its owning actor. Rejected events
   * are never delivered and never error the target actor.
   *
   * Registers the listener with `actor.system.onRejectedEvent(...)`, which
   * also accepts listeners added later. Ignored when this actor has a parent.
   */
  onRejectedEvent?: (rejection: EventRejection) => void;

  /**
   * Called when this state machine actor processes an event that no
   * transition handled: the snapshot is unchanged and no effects ran.
   * Reserved lifecycle and timer events delivered by actors, and actor stop
   * events, are not reported. Other unhandled sends are reported even when
   * their event type starts with `xstate.`.
   * Supplying this callback replaces the default development warning.
   *
   * @param event The unhandled event.
   * @param snapshot The actor's (unchanged) snapshot.
   */
  onUnhandledEvent?: (
    event: EventFromLogic<TLogic>,
    snapshot: SnapshotFrom<TLogic>
  ) => void;

  /**
   * Called when this state machine actor processes an event that a transition
   * rejected with `reject(...)`. Receives the same rejection groups as
   * `snapshot.check(event)`: one `{ source, reasons }` entry per rejecting
   * state. Also called for a partially accepted event, after the accepting
   * transitions are taken.
   *
   * @example
   *
   * ```ts
   * const actor = createActor(checkout, {
   *   onRejection: (event, rejections) => {
   *     for (const { reasons } of rejections) {
   *       for (const reason of reasons) showError(reason.type);
   *     }
   *   }
   * });
   * ```
   *
   * @param event The rejected event. This can also be a reserved machine event,
   *   such as `xstate.done.actor` when an `onDone` handler rejects, or a
   *   delayed event when an `after` handler rejects, so narrow by `type`.
   * @param rejections The rejection groups, in selection order.
   * @param snapshot The actor's snapshot after processing the event.
   */
  onRejection?: (
    event: EventFromLogic<TLogic> | ReservedMachineEvent,
    rejections: readonly [
      TransitionRejection<RejectionFrom<TLogic>>,
      ...TransitionRejection<RejectionFrom<TLogic>>[]
    ],
    snapshot: SnapshotFrom<TLogic>
  ) => void;
}

/** @public */
export type AnyActor = ActorInstance<any, any, any, any>;

// Based on RxJS types
/** @public */
export type Observer<T> = {
  next?: (value: T) => void;
  error?: (err: unknown) => void;
  complete?: () => void;
  /**
   * Marks an observer that only tracks the actor's lifecycle, such as one
   * installed by a runtime integration. A passive observer does not count as
   * an error handler: an unhandled actor error is still reported when every
   * observer with an `error` callback is passive.
   */
  passive?: boolean;
};

/** @public */
export interface Subscription {
  unsubscribe(): void;
}

/** @public */
export interface Readable<T> extends Subscribable<T> {
  get: () => T;
}

/** @public */
export interface InteropObservable<T> {
  [Symbol.observable]: () => InteropSubscribable<T>;
}

/** @public */
export interface InteropSubscribable<T> {
  subscribe(observer: Observer<T>): Subscription;
}

/** @public */
export interface Subscribable<T> extends InteropSubscribable<T> {
  subscribe(observer: Observer<T>): Subscription;
  subscribe(
    next: (value: T) => void,
    error?: (error: any) => void,
    complete?: () => void
  ): Subscription;
}

type EventDescriptorMatches<
  TEventType extends string,
  TNormalizedDescriptor
> = TEventType extends TNormalizedDescriptor
  ? true
  : TNormalizedDescriptor extends TEventType
    ? true
    : false;

type LiteralEventMatching<
  TEvent extends EventObject,
  TDescriptor
> = TEvent extends any
  ? string extends TEvent['type']
    ? never
    : TEvent['type'] extends TDescriptor
      ? TEvent
      : never
  : never;

/**
 * A catch-all event union (`{ type: string }` plus literal members, e.g.
 * declared children's completion events) narrows an exact descriptor to its
 * literal members, falling back to the catch-all members when none match
 * (and for the `string` index key of `on`). Wildcard descriptors keep the
 * whole union.
 */
type ExtractEventFromCatchAll<
  TEvent extends EventObject,
  TDescriptor
> = TDescriptor extends `${string}*`
  ? TEvent
  : string extends TDescriptor
    ? CatchAllEvent<TEvent>
    : LiteralEventMatching<TEvent, TDescriptor> extends infer TLiteral extends
          TEvent
      ? [TLiteral] extends [never]
        ? CatchAllEvent<TEvent>
        : TLiteral
      : never;

type CatchAllEvent<TEvent extends EventObject> = TEvent extends any
  ? string extends TEvent['type']
    ? TEvent
    : never
  : never;

/** @public */
export type ExtractEvent<
  TEvent extends EventObject,
  TDescriptor extends EventDescriptor<TEvent>
> = string extends TEvent['type']
  ? ExtractEventFromCatchAll<TEvent, TDescriptor>
  : NormalizeDescriptor<TDescriptor> extends infer TNormalizedDescriptor
    ? TEvent extends any
      ? // true is the check type here to match both true and boolean
        true extends EventDescriptorMatches<
          TEvent['type'],
          TNormalizedDescriptor
        >
        ? TEvent
        : never
      : never
    : never;

/** @public */
export interface BaseActorRef<TEvent extends EventObject> {
  send: (event: TEvent) => void;
}

/** @public */
export interface ActorLike<
  TCurrent,
  TEvent extends EventObject
> extends Subscribable<TCurrent> {
  send: (event: TEvent) => void;
}

/**
 * An actor reference after it went through JSON — the value `actor.toJSON()`
 * returns, e.g. a `replyTo` ref in an event payload after persistence or a
 * remote hop. It can be used as an `enq.sendTo(...)` target: the event is
 * delivered to the live actor at `address`, or reported as a dead letter
 * when no live actor has that address.
 *
 * @public
 */
export interface SerializedActorRef {
  /** The actor's logical address. */
  '@actor': string;
  /** The incarnation token, when the serializer knows it. */
  incarnation?: string;
}

/**
 * A consumer-facing actor handle.
 *
 * `ActorRef` describes the contract a consumer needs: which events can be sent
 * to the actor, which snapshot it publishes for observation, and which emitted
 * events can be listened to. It intentionally does not expose lifecycle control
 * or runtime internals. A concrete `Actor` satisfies this interface, so APIs
 * should accept `ActorRef` whenever they only need to send events, read
 * snapshots, or listen to emitted events.
 *
 * @public
 */
export interface ActorRef<
  TSnapshot extends Snapshot<unknown>,
  TEvent extends EventObject,
  TEmitted extends EventObject = EventObject,
  TSendEvent extends EventObject = TEvent
>
  extends Subscribable<TSnapshot>, InteropObservable<TSnapshot> {
  send: (event: TSendEvent) => void;
  getSnapshot: () => TSnapshot;
  on: <TType extends TEmitted['type'] | '*'>(
    type: TType,
    handler: (
      emitted: TEmitted & (TType extends '*' ? unknown : { type: TType })
    ) => void
  ) => Subscription;
}

type EventPayload<
  TEvent extends EventObject,
  TType extends TEvent['type']
> = HomomorphicOmit<ExtractEvent<TEvent, TType>, 'type'>;

/** @public */
export type ActorTrigger<TEvent extends EventObject> = {
  [K in TEvent['type']]: {} extends EventPayload<TEvent, K>
    ? () => void
    : (payload: EventPayload<TEvent, K>) => void;
};

/**
 * Runtime-only actor capabilities.
 *
 * These members are needed by the interpreter, scheduler, inspection, and child
 * management code. Public consumer APIs should prefer `ActorRef` unless they
 * genuinely need lifecycle control such as starting, stopping, or accessing
 * system-owned runtime state.
 *
 * @public
 */
export interface ActorRuntime<
  TSnapshot extends Snapshot<unknown>,
  TEvent extends EventObject,
  _TEmitted extends EventObject = EventObject,
  TSendEvent extends EventObject = TEvent
> {
  /** The unique identifier for this actor relative to its parent. */
  id: string;
  /**
   * The deterministic logical address of this actor within its system: the
   * `/`-joined path of actor ids from the root. Stable across persistence and
   * restore, unlike `sessionId`.
   */
  readonly address: string;
  /**
   * The globally unique process ID for this invocation.
   *
   * @remarks
   * This is only defined once the actor is started.
   */
  sessionId: string | undefined;
  /** @internal */
  _send: (event: TEvent) => void;
  start: () => this;
  getPersistedSnapshot: () => Snapshot<unknown>;
  stop: () => void;
  toJSON?: () => any;
  _parent?: any;
  system: any;
  /** @internal Emits the transition inspection event for `snapshot`. */
  _inspectTransition(snapshot: TSnapshot, event: EventObject): void;
  /** @internal */
  _processingStatus: ProcessingStatus;
  /** @internal */
  readonly _isInitializing?: boolean;
  /** @internal */
  _isRunning: () => boolean;
  src: string | AnyActorLogic;
  /** Registry key used by the actor system receptionist. */
  registryKey?: string | undefined;
  trigger: ActorTrigger<TSendEvent>;
  select<TSelected>(
    selector: (snapshot: TSnapshot) => TSelected,
    equalityFn?: (a: TSelected, b: TSelected) => boolean
  ): Readable<TSelected>;
}

/**
 * A concrete actor instance type.
 *
 * `ActorInstance` combines the consumer `ActorRef` contract with runtime
 * lifecycle capabilities. Values returned by `createActor(...)` and
 * `spawn(...)` naturally satisfy narrower `ActorRef` contracts.
 *
 * @public
 */
export interface ActorInstance<
  TSnapshot extends Snapshot<unknown>,
  TEvent extends EventObject,
  TEmitted extends EventObject = EventObject,
  TSendEvent extends EventObject = TEvent
>
  extends
    ActorRuntime<TSnapshot, TEvent, TEmitted, TSendEvent>,
    ActorRef<TSnapshot, TEvent, TEmitted, TSendEvent> {}

/**
 * The actor's own full self handle.
 *
 * Internals and action/guard sources receive this shape because `self` can
 * participate in runtime-owned behavior while still being usable wherever an
 * `ActorRef` is expected.
 *
 * @public
 */
export type ActorSelf<
  TSnapshot extends Snapshot<unknown>,
  TEvent extends EventObject,
  TEmitted extends EventObject = EventObject,
  TSendEvent extends EventObject = TEvent
> = ActorRuntime<TSnapshot, TEvent, TEmitted, TSendEvent> &
  ActorRef<TSnapshot, TEvent, TEmitted, TSendEvent>;

/** @public */
export type SendableEventFromLogic<TLogic extends AnyActorLogic> =
  TLogic extends StateMachine<
    infer _TContext,
    infer TEvent,
    infer _TChildren,
    infer _TStateValue,
    infer _TTag,
    infer _TInput,
    infer _TOutput,
    infer _TEmitted,
    infer _TMeta,
    infer _TConfig,
    infer _TActionMap,
    infer _TActorMap,
    infer _TGuardMap,
    infer _TDelayMap,
    infer TInternalEvent,
    infer _TTransitionMeta
  >
    ? SendableEventFromMachine<TEvent, TInternalEvent>
    : TLogic extends SendableEventCarrier<infer TSendableEvent>
      ? TSendableEvent
      : EventFromLogic<TLogic>;

type OpaqueMachineSnapshot<TSnapshot extends Snapshot<unknown>> =
  TSnapshot extends MachineSnapshot<
    infer TContext,
    infer TEvent,
    infer TChildren,
    infer TStateValue,
    infer TTag,
    infer TOutput,
    infer TMeta,
    infer _TStateSchema
  >
    ? MachineSnapshot<
        TContext,
        TEvent,
        TChildren,
        TStateValue,
        TTag,
        TOutput,
        TMeta,
        any
      >
    : TSnapshot;

/**
 * The actor ref type for the given actor logic.
 *
 * @example
 *
 * ```ts
 * type ChildRef = ActorRefFrom<typeof childMachine>;
 * ```
 *
 * @public
 */
export type ActorRefFrom<T extends AnyActorLogic> = ActorRef<
  SnapshotFrom<T>,
  EventFromLogic<T>,
  EmittedFrom<T>,
  SendableEventFromLogic<T>
>;

/** @public */
export interface AnyActorRef extends Subscribable<any>, InteropObservable<any> {
  send(event: any): void;
  getSnapshot(): any;
  on(type: string, handler: (emitted: any) => void): Subscription;
}

/**
 * The concrete actor instance type produced from actor logic.
 *
 * @public
 */
export type ActorFromLogic<T extends AnyActorLogic> = ActorInstance<
  SnapshotFrom<T>,
  EventFromLogic<T>,
  EmittedFrom<T>,
  SendableEventFromLogic<T>
>;

type SendableEventFromActorRef<
  TActorRef,
  TFallback extends EventObject = AnyEventObject
> = [NonNullable<TActorRef>] extends [never]
  ? TFallback
  : NonNullable<TActorRef> extends infer TNonNullableActorRef
    ? TNonNullableActorRef extends { send: (event: infer TEvent) => void }
      ? [TEvent] extends [never]
        ? TFallback
        : TEvent extends EventObject
          ? TEvent
          : TFallback
      : TNonNullableActorRef extends SerializedActorRef
        ? TFallback
        : never
    : never;

/** @public */
export type ActorRefLike = Pick<AnyActor, 'sessionId' | 'send' | 'getSnapshot'>;

/** @public */
export type UnknownActorRef = ActorRef<Snapshot<unknown>, EventObject>;

/** @public */
export type DevToolsAdapter = (service: AnyActor) => void;

/** @public */
export type MachineSourcesFrom<
  T extends AnyStateMachine | ((...args: any[]) => AnyStateMachine)
> =
  T extends StateMachine<
    infer _TContext,
    infer _TEvent,
    infer _TChildren,
    infer _TStateValue,
    infer _TTag,
    infer _TInput,
    infer _TOutput,
    infer _TEmitted,
    infer _TMeta,
    infer _TConfig,
    infer TActionMap,
    infer TActorMap,
    infer TGuardMap,
    infer TDelayMap,
    infer _TInternalEvent,
    infer _TTransitionMeta
  >
    ? {
        actions: TActionMap;
        actors: TActorMap;
        guards: TGuardMap;
        delays: TDelayMap;
      }
    : never;

/** @public */
export interface ActorScope<
  TSnapshot extends Snapshot<unknown>,
  TEvent extends EventObject,
  TSystem extends AnyActorSystem = AnyActorSystem,
  TEmitted extends EventObject = EventObject,
  TSendEvent extends EventObject = TEvent
> {
  self: ActorSelf<TSnapshot, TEvent, TEmitted, TSendEvent>;
  id: string;
  sessionId: string;
  logger: (...args: any[]) => void;
  defer: (fn: () => void) => void;
  emit: (event: TEmitted) => void | PromiseLike<void>;
  system: TSystem;
  stopChild: (child: AnyActor) => void;
  actionExecutor: ActionExecutor;
}

/** @public */
export type AnyActorScope = ActorScope<
  any, // TSnapshot
  any, // TEvent
  AnyActorSystem,
  any, // TEmitted
  any // TSendEvent
>;

/** @public */
export type SnapshotStatus = 'active' | 'done' | 'error' | 'stopped';

/** @public */
export type Snapshot<TOutput, TError = unknown> =
  | {
      status: 'active';
      output: undefined;
      error: undefined;
    }
  | {
      status: 'done';
      output: TOutput;
      error: undefined;
    }
  | {
      status: 'error';
      output: undefined;
      error: TError;
    }
  | {
      status: 'stopped';
      output: undefined;
      error: undefined;
    };

/** @public */
export type ActorLogicTransitionResult<
  TSnapshot extends Snapshot<unknown>,
  TEffect = ExecutableEffect
> = [nextSnapshot: TSnapshot, effects: TEffect[]];

/**
 * Represents logic which can be used by an actor.
 *
 * @template TSnapshot - The type of the snapshot.
 * @template TEvent - The type of the event object.
 * @template TInput - The type of the input.
 * @template TSystem - The type of the actor system.
 * @public
 */
export interface ActorLogic<
  in out TSnapshot extends Snapshot<unknown>, // it's invariant because it's also part of `ActorScope["self"]["getSnapshot"]`
  in out TEvent extends EventObject, // it's invariant because it's also part of `ActorScope["self"]["send"]`
  in TInput = NonReducibleUnknown,
  TSystem extends AnyActorSystem = AnyActorSystem,
  in out TEmitted extends EventObject = EventObject // it's invariant because it's also aprt of `ActorScope["self"]["on"]`
> {
  /** The initial setup/configuration used to create the actor logic. */
  config?: unknown;
  /** Optional runtime validator for pure calculation boundaries. */
  validator?: import('./validation.types.ts').ActorLogicValidator | undefined;
  /**
   * Transition function that processes the current state and an incoming event
   * to produce a new state and effects.
   *
   * @param snapshot - The current state.
   * @param event - The incoming event.
   * @param actorScope - The actor scope.
   * @returns A tuple of the next state and effects.
   */
  transition: (
    snapshot: TSnapshot,
    event: TEvent,
    actorScope: ActorScope<TSnapshot, TEvent, TSystem, TEmitted>
  ) => ActorLogicTransitionResult<TSnapshot>;
  /**
   * Transition function that produces the initial state and effects.
   *
   * @param actorScope - The actor scope.
   * @param input - The input for the initial state.
   * @returns A tuple of the initial state and effects.
   */
  initialTransition: (
    input: TInput,
    actorScope: ActorScope<TSnapshot, TEvent, TSystem, TEmitted>
  ) => ActorLogicTransitionResult<TSnapshot>;
  /**
   * Called to provide the initial state of the actor.
   *
   * @param actorScope - The actor scope.
   * @param input - The input for the initial state.
   * @returns The initial state.
   */
  getInitialSnapshot: (
    actorScope: ActorScope<TSnapshot, TEvent, TSystem, TEmitted>,
    input: TInput
  ) => TSnapshot;
  /**
   * Called when Actor is created to restore the internal state of the actor
   * given a persisted state. The persisted state can be created by
   * `getPersistedSnapshot`.
   *
   * @param persistedState - The persisted state to restore from.
   * @param actorScope - The actor scope.
   * @returns The restored state.
   */
  restoreSnapshot?: (
    persistedState: Snapshot<unknown>,
    actorScope: ActorScope<TSnapshot, TEvent, AnyActorSystem, TEmitted>
  ) => TSnapshot;
  /**
   * Called when the actor is started.
   *
   * @param snapshot - The starting state.
   * @param actorScope - The actor scope.
   * @param options - Start metadata, including whether the snapshot was
   *   restored.
   */
  start?: (
    snapshot: TSnapshot,
    actorScope: ActorScope<TSnapshot, TEvent, AnyActorSystem, TEmitted>,
    options?: { restored: boolean }
  ) => void;
  /**
   * Obtains the internal state of the actor in a representation which can be be
   * persisted. The persisted state can be restored by `restoreSnapshot`.
   *
   * @param snapshot - The current state.
   * @returns The a representation of the internal state to be persisted.
   */
  getPersistedSnapshot: (
    snapshot: TSnapshot,
    options?: unknown
  ) => Snapshot<unknown>;
  /**
   * Returns an event that the actor should transition with to recover from an
   * execution error, or `undefined` if the given snapshot cannot handle it.
   * Actor logic without error-recovery semantics can omit this.
   */
  getExecutionErrorEvent?: (
    snapshot: TSnapshot,
    error: unknown
  ) => TEvent | undefined;
}

/** @public */
export interface AnyActorLogic {
  config?: unknown;
  validator?: import('./validation.types.ts').ActorLogicValidator | undefined;
  transition(
    snapshot: any,
    event: any,
    actorScope: any
  ): ActorLogicTransitionResult<any>;
  initialTransition(
    input: any,
    actorScope: any
  ): ActorLogicTransitionResult<any>;
  getInitialSnapshot(actorScope: any, input: any): any;
  restoreSnapshot?(persistedState: Snapshot<unknown>, actorScope: any): any;
  start?(snapshot: any, actorScope: any, options?: { restored: boolean }): void;
  getPersistedSnapshot(snapshot: any, options?: unknown): Snapshot<unknown>;
  getExecutionErrorEvent?(snapshot: any, error: unknown): any;
}

/** @public */
export type UnknownActorLogic = ActorLogic<
  any, // snapshot
  any, // event
  any, // input
  AnyActorSystem,
  any // emitted
>;

/** @public */
export type SnapshotFrom<T> =
  ReturnTypeOrValue<T> extends infer R
    ? R extends ActorRef<infer TSnapshot, infer _, infer __, infer ___>
      ? TSnapshot
      : R extends Actor<infer TLogic>
        ? SnapshotFrom<TLogic>
        : R extends ActorLogic<
              infer TSnapshot,
              infer _TEvent,
              infer _TInput,
              infer _TSystem,
              infer _TEmitted
            >
          ? TSnapshot
          : R extends ActorScope<
                infer TSnapshot,
                infer _TEvent,
                infer _TEmitted,
                infer _TSystem
              >
            ? TSnapshot
            : never
    : never;

/** @public */
export type EventFromLogic<TLogic extends AnyActorLogic> =
  TLogic extends ActorLogic<
    infer _TSnapshot,
    infer TEvent,
    infer _TInput,
    infer _TSystem,
    infer _TEmitted
  >
    ? TEvent
    : never;

/** @public */
export type EmittedFrom<TLogic extends AnyActorLogic> =
  TLogic extends StateMachine<
    infer _TContext,
    infer _TEvent,
    infer _TChildren,
    infer _TStateValue,
    infer _TTag,
    infer _TInput,
    infer _TOutput,
    infer TEmitted,
    infer _TMeta,
    infer _TStateSchema,
    infer _TActionMap,
    infer _TActorMap,
    infer _TGuardMap,
    infer _TDelayMap,
    infer _TInternalEvent,
    infer _TTransitionMeta
  >
    ? TEmitted
    : [TLogic] extends [AnyStateMachine]
      ? AnyEventObject
      : TLogic extends ActorLogic<
            infer _TSnapshot,
            infer _TEvent,
            infer _TInput,
            infer _TSystem,
            infer TEmitted
          >
        ? TEmitted
        : AnyEventObject;

type ResolveEventType<T> = T extends infer R
  ? R extends StateMachine<
      infer _TContext,
      infer TEvent,
      infer _TChildren,
      infer _TStateValue,
      infer _TTag,
      infer _TInput,
      infer _TOutput,
      infer _TEmitted,
      infer _TMeta,
      infer _TConfig,
      infer _TActionMap,
      infer _TActorMap,
      infer _TGuardMap,
      infer _TDelayMap,
      infer _TInternalEvent,
      infer _TTransitionMeta
    >
    ? TEvent
    : R extends MachineSnapshot<
          infer _TContext,
          infer TEvent,
          infer _TChildren,
          infer _TStateValue,
          infer _TTag,
          infer _TOutput,
          infer _TMeta,
          infer _TStateSchema
        >
      ? TEvent
      : // An actor matches structurally, and its events can only be inferred
        // from `send`, so try the pattern that ties `TSendEvent` to `TEvent`
        // first. Refs whose sendable events differ, such as `ActorRefFrom` of
        // a machine with internal events, match the second pattern.
        R extends ActorRef<infer _TSnapshot, infer TEvent, infer _TEmitted>
        ? TEvent
        : R extends ActorRef<
              infer _TSnapshot,
              infer TEvent,
              infer _TEmitted,
              infer _TSendEvent
            >
          ? TEvent
          : never
  : never;

/** @public */
export type EventFrom<
  T,
  K extends Prop<TEvent, 'type'> = never,
  TEvent extends EventObject = ResolveEventType<T>
> = IsNever<K> extends true ? TEvent : ExtractEvent<TEvent, K>;

/** @public */
export type ContextFrom<T> = T extends { context: infer TContext }
  ? TContext
  : SnapshotFrom<T> extends { context: infer TContext }
    ? TContext
    : never;

/** @public */
export type InferEvent<E extends EventObject> = {
  [T in E['type']]: { type: T } & Extract<E, { type: T }>;
}[E['type']];

/** @public */
export type StateValueFrom<TMachine extends AnyStateMachine> = Parameters<
  StateFrom<TMachine>['matches']
>[0];

/** @public */
export type TagsFrom<TMachine extends AnyStateMachine> = Parameters<
  StateFrom<TMachine>['hasTag']
>[0];

/** @public */
export interface ActorSystemInfo {
  actors: Record<string, AnyActorRef>;
}

/** @public */
export type SystemRegistry = Record<string, AnyActorLogic>;

/** @public */
export type SystemActorMap<TSystemRegistry extends SystemRegistry> = {
  [K in keyof TSystemRegistry & string]: ActorRefFrom<TSystemRegistry[K]>;
};

/** @public */
export type SystemRuntime<TSystemRegistry extends SystemRegistry> = Omit<
  AnyActorSystem,
  'get' | 'getAll'
> & {
  get<K extends keyof SystemActorMap<TSystemRegistry> & string>(
    key: K
  ): SystemActorMap<TSystemRegistry>[K] | undefined;
  getAll(): Partial<SystemActorMap<TSystemRegistry>>;
};

/** @public */
export type RegistryKeyForLogic<
  TLogic extends AnyActorLogic,
  TSystemRegistry extends SystemRegistry
> = string extends keyof TSystemRegistry
  ? string
  : Values<{
      [K in keyof TSystemRegistry &
        string]: ActorRefFrom<TLogic> extends ActorRefFrom<TSystemRegistry[K]>
        ? K
        : never;
    }>;

/** @public */
export type RequiredActorOptions<TActor extends ProvidedActor> =
  | (undefined extends TActor['id'] ? never : 'id')
  | (undefined extends InputFrom<TActor['logic']> ? never : 'input');

/** @public */
export type RequiredLogicInput<TLogic extends AnyActorLogic> =
  undefined extends InputFrom<TLogic> ? never : 'input';

type ExtractLiteralString<T extends string | undefined> = T extends string
  ? string extends T
    ? never
    : T
  : never;

type ToConcreteChildren<TActor extends ProvidedActor> = {
  [A in TActor as ExtractLiteralString<A['id']>]?: ActorFromLogic<A['logic']>;
};

// Actors that don't have literal string IDs — these are the only ones
// that should appear in the index signature fallback, since actors with
// literal IDs are already covered by ToConcreteChildren.
type NonConcreteActors<TActor extends ProvidedActor> = TActor extends any
  ? ExtractLiteralString<TActor['id']> extends never
    ? TActor
    : never
  : never;

/** @public */
export type ToChildren<TActor extends ProvidedActor> =
  // only proceed further if all configured `src`s are literal strings
  string extends TActor['src']
    ? // TODO: replace `AnyActorRef` with `UnknownActorRef`~
      // or maybe even `TActor["logic"]` since it's possible to configure `{ src: string; logic: SomeConcreteLogic }`
      // TODO: consider adding `| undefined` here
      Record<string, AnyActor>
    : Compute<
        ToConcreteChildren<TActor> &
          {
            include: {
              [id: string]: NonConcreteActors<TActor> extends never
                ? AnyActor | undefined
                : NonConcreteActors<TActor> extends any
                  ?
                      | ActorFromLogic<NonConcreteActors<TActor>['logic']>
                      | undefined
                  : never;
            };
            exclude: unknown;
          }[NonConcreteActors<TActor> extends never ? 'exclude' : 'include']
      >;

/** @public */
export type StateSchema = {
  id?: string | undefined;
  route?: unknown;
  states?: Record<string, StateSchema> | undefined;
  contextSchema?: StandardSchemaV1 | undefined;
  outputSchema?: StandardSchemaV1 | undefined;
  input?: unknown;
  initial?: unknown;

  // Other types
  // Needed because TS treats objects with all optional properties as a "weak" object
  // https://github.com/statelyai/xstate/issues/5031
  type?: unknown;
  schemas?: unknown;
  history?: unknown;
  target?: unknown;
  invoke?: unknown;
  on?: unknown;
  entry?: unknown;
  exit?: unknown;
  onDone?: unknown;
  onError?: unknown;
  timeout?: unknown;
  onTimeout?: unknown;
  after?: unknown;
  always?: unknown;
  choice?: unknown;
  meta?: unknown;
  output?: unknown;
  tags?: unknown;
  description?: unknown;
};

/** @public */
export type StateSchemaFrom<T extends AnyStateMachine> =
  T extends StateMachine<
    infer _TContext,
    infer _TEvent,
    infer _TChildren,
    infer _TStateValue,
    infer _TTag,
    infer _TInput,
    infer _TOutput,
    infer _TEmitted,
    infer _TMeta,
    infer TStateSchema,
    infer _TActionMap,
    infer _TActorMap,
    infer _TGuardMap,
    infer _TDelayMap,
    infer _TInternalEvent,
    infer _TTransitionMeta
  >
    ? TStateSchema
    : never;

// The id prefix a state node gives its children: the path from the root,
// starting with the machine id when it has one. `TPath` is `null` for the
// root, whose own id is the machine id.
type ChildStateIdPath<
  TSchema extends StateSchema,
  TPath extends string | null,
  TKey extends string
> = TPath extends string
  ? `${TPath}.${TKey}`
  : TSchema['id'] extends string
    ? `${TSchema['id']}.${TKey}`
    : TKey;

/**
 * The ids of the state nodes of a state schema: an explicit `id`, otherwise
 * the path from the root joined by `.`, prefixed by the machine id when the
 * machine has one. The root of a machine without an id has the empty id,
 * which `#` references cannot name.
 *
 * @public
 */
export type StateId<
  TSchema extends StateSchema,
  TPath extends string | null = null
> =
  IsAny<TSchema> extends true
    ? string
    :
        | (TSchema extends { id: string }
            ? TSchema['id']
            : TPath extends string
              ? TPath
              : '')
        | (TSchema['states'] extends Record<string, any>
            ? Values<{
                // Unknown state keys: stop before building unbounded paths.
                [K in keyof TSchema['states'] & string]: string extends K
                  ? string
                  : StateId<
                      TSchema['states'][K],
                      ChildStateIdPath<TSchema, TPath, K>
                    >;
              }>
            : never);

/**
 * Maps state IDs to their input types based on the StateSchema.
 *
 * @public
 */
export type StateIdInputs<
  TSchema extends StateSchema,
  TPath extends string | null = null
> = {
  [K in TSchema extends { id: string }
    ? TSchema['id']
    : TPath extends string
      ? TPath
      : '']: TSchema['input'] extends undefined ? undefined : TSchema['input'];
} & (TSchema['states'] extends Record<string, StateSchema>
  ? UnionToIntersection<
      Values<{
        [K in keyof TSchema['states'] & string]: string extends K
          ? Record<string, unknown>
          : StateIdInputs<
              TSchema['states'][K],
              ChildStateIdPath<TSchema, TPath, K>
            >;
      }>
    >
  : {});

type UnionToIntersection<U> = (U extends any ? (k: U) => void : never) extends (
  k: infer I
) => void
  ? I
  : never;

type ContextFromStateSchema<
  TSchema extends StateSchema,
  TFallbackContext extends MachineContext
> = TSchema['contextSchema'] extends StandardSchemaV1
  ? StandardSchemaV1.InferOutput<TSchema['contextSchema']> & TFallbackContext
  : TSchema extends {
        schemas: { context: infer TContextSchema extends StandardSchemaV1 };
      }
    ? StandardSchemaV1.InferOutput<TContextSchema> & TFallbackContext
    : TFallbackContext;

type ContextFromChildStateValue<
  TChildSchema extends StateSchema,
  TFallbackContext extends MachineContext,
  TChildValue
> = ContextFromStateSchema<TChildSchema, TFallbackContext> &
  StateContextFromStateValue<
    TChildSchema,
    ContextFromStateSchema<TChildSchema, TFallbackContext>,
    TChildValue
  >;

/** @public */
export type StateContextFromStateValue<
  TSchema extends StateSchema,
  TFallbackContext extends MachineContext,
  TStateValue
> = (TSchema['states'] extends Record<string, StateSchema>
  ? TStateValue extends keyof TSchema['states'] & string
    ? ContextFromStateSchema<TSchema['states'][TStateValue], TFallbackContext>
    : TStateValue extends Record<string, unknown>
      ? UnionToIntersection<
          Values<{
            [K in keyof TStateValue &
              keyof TSchema['states'] &
              string]: ContextFromChildStateValue<
              TSchema['states'][K],
              TFallbackContext,
              NonNullable<TStateValue[K]>
            >;
          }>
        >
      : TFallbackContext
  : TFallbackContext) &
  TFallbackContext;

/**
 * The `#id` references that `snapshot.matches(...)` accepts: one per state
 * ID when the IDs are statically known, otherwise any `#`-prefixed string.
 *
 * @public
 */
export type StateIdReference<TSchema extends StateSchema> =
  string extends StateId<TSchema>
    ? `#${string}`
    : `#${Exclude<StateId<TSchema>, ''> & string}`;

/** @public An event that navigates to a state with an explicit ID and a route. */
export type RouteEvent<TTarget extends string = `#${string}`> = {
  type: 'xstate.route';
  to: TTarget & `#${string}`;
};

/**
 * @public
 * Use a template literal around this type in inferred machine return types so
 * declaration emit writes the ID union without repeating the state schema.
 */
export type RoutableStateId<TSchema extends StateSchema> =
  | (TSchema extends { route: any; id: string } ? `#${TSchema['id']}` : never)
  | (TSchema['states'] extends Record<string, any>
      ? Values<{
          [K in keyof TSchema['states'] & string]: RoutableStateId<
            TSchema['states'][K]
          >;
        }>
      : never);

/** @public */
export interface StateMachineTypes {
  context: MachineContext;
  events: EventObject;
  actors: ProvidedActor;
  actions: ParameterizedObject;
  guards: ParameterizedObject;
  delays: string;
  tags: string;
  emitted: EventObject;
}

/** @internal */
export type GetConcreteByKey<
  T,
  TKey extends keyof T,
  TValue extends T[TKey]
> = T & Record<TKey, TValue>;

type _GroupStateKeys<
  T extends StateSchema,
  S extends keyof T['states']
> = S extends any
  ? T['states'][S] extends { type: 'history' | 'fork' | 'join' }
    ? [never, never]
    : T extends { type: 'parallel' }
      ? [S, never]
      : T['states'][S] extends { states: Record<string, StateSchema> }
        ? [S, never]
        : [never, S]
  : never;

type GroupStateKeys<T extends StateSchema, S extends keyof T['states']> = {
  nonLeaf: _GroupStateKeys<T, S & string>[0];
  leaf: _GroupStateKeys<T, S & string>[1];
};

/** @public */
export type ToStateValue<T extends StateSchema> = StateValueOf<T, never>;

/** The keys of the joins that are children of `T`. */
type JoinKeys<T extends StateSchema> = {
  [K in keyof T['states'] & string]: T['states'][K] extends { type: 'join' }
    ? K
    : never;
}[keyof T['states'] & string];

/**
 * `TJoins` is the keys of the joins beside a parallel state. Each of its regions
 * can wait at one, which shows as the value of the region.
 */
type StateValueOf<T extends StateSchema, TJoins> = T extends {
  states: Record<infer S, any>;
}
  ? IsNever<S> extends true
    ? {}
    :
        | GroupStateKeys<T, S>['leaf']
        | (IsNever<GroupStateKeys<T, S>['nonLeaf']> extends false
            ? T extends { type: 'parallel' }
              ? {
                  [K in GroupStateKeys<T, S>['nonLeaf']]:
                    | StateValueOf<T['states'][K], JoinKeys<T>>
                    | (T['states'][K] extends { initial: any }
                        ? TJoins
                        : never);
                }
              : Compute<
                  Values<{
                    [K in GroupStateKeys<T, S>['nonLeaf']]: {
                      [StateKey in K]: StateValueOf<
                        T['states'][K],
                        JoinKeys<T>
                      >;
                    };
                  }>
                >
            : never)
  : {};

/** @public */
export interface BaseExecutableEffect {
  params: NonReducibleUnknown;
  args: unknown[];
  exec(
    runtime?: Partial<ActorSystemRuntime>
  ): void | PromiseLike<void> | undefined;
}

/**
 * The terminal result published when an actor completes or errors.
 *
 * @public
 */
export type ActorTermination =
  | { status: 'done'; output: unknown; error: undefined }
  | { status: 'error'; output: undefined; error: unknown };

/** @public */
export interface CustomExecutableEffect<
  TType extends string = string & {}
> extends BaseExecutableEffect {
  kind: 'action';
  type: TType;
  action: ((...args: any[]) => void | PromiseLike<void>) | undefined;
}

/** @public */
export interface EmitExecutableEffect<
  TType extends string = string & {}
> extends BaseExecutableEffect {
  kind: 'emit';
  type: TType;
  source: AnyActor;
  event: EventObject & { type: TType };
}

/** @public */
export interface SpawnExecutableEffect extends BaseExecutableEffect {
  kind: 'builtin';
  type: '@xstate.spawn';
  source: AnyActor | undefined;
  actor: AnyActor;
  id: string;
  logic: AnyActorLogic;
  src: string | AnyActorLogic;
  input: unknown;
  args: Parameters<(typeof builtInActions)['@xstate.spawn']>;
}

/** @public */
export interface StartExecutableEffect extends BaseExecutableEffect {
  kind: 'builtin';
  type: '@xstate.start';
  source: AnyActor | undefined;
  actor: AnyActor;
  id: string;
  args: Parameters<(typeof builtInActions)['@xstate.start']>;
}

/** @public */
export interface RaiseExecutableEffect extends BaseExecutableEffect {
  kind: 'builtin';
  type: '@xstate.raise';
  source: AnyActor;
  event: EventObject;
  id: string | undefined;
  /** Set for a delayed raise scheduled without an `id`. */
  seq?: number;
  /** Identity of this scheduling. */
  occurrence?: number;
  delay: number | undefined;
  args: Parameters<(typeof builtInActions)['@xstate.raise']>;
}

/** @public */
export interface SendToExecutableEffect extends BaseExecutableEffect {
  kind: 'builtin';
  type: '@xstate.sendTo';
  source: AnyActor;
  target: AnyActor;
  event: EventObject;
  id: string | undefined;
  /** Set for a delayed send scheduled without an `id`. */
  seq?: number;
  /** Identity of this scheduling. */
  occurrence?: number;
  delay: number | undefined;
  args: Parameters<(typeof builtInActions)['@xstate.sendTo']>;
}

/** @public */
export interface CancelExecutableEffect extends BaseExecutableEffect {
  kind: 'builtin';
  type: '@xstate.cancel';
  source: AnyActor;
  /** The cancelled timer's {@link TimerKey} fields. */
  id?: string;
  seq?: number;
  event?: EventObject;
  args: Parameters<(typeof builtInActions)['@xstate.cancel']>;
}

/** @public */
export interface StopExecutableEffect extends BaseExecutableEffect {
  kind: 'builtin';
  type: '@xstate.stop';
  source: AnyActor;
  actor: AnyActor;
  id: string;
  args: Parameters<(typeof builtInActions)['@xstate.stop']>;
}

/**
 * An executable effect that publishes an actor's terminal result.
 *
 * @public
 */
export type TerminateExecutableEffect = BaseExecutableEffect & {
  kind: 'builtin';
  type: '@xstate.terminate';
  source: AnyActor;
  actor: AnyActor;
  id: string;
  args: Parameters<(typeof builtInActions)['@xstate.terminate']>;
} & ActorTermination;

/**
 * An executable effect that reports an event rejected at the delivery boundary
 * (a dead letter). The snapshot paired with this effect is unchanged.
 *
 * @public
 */
export interface DeadLetterExecutableEffect extends BaseExecutableEffect {
  kind: 'builtin';
  type: '@xstate.deadLetter';
  /** The actor that sent the event, or `undefined` for an external send. */
  source: AnyActor | undefined;
  /**
   * The actor that rejected the event, or `undefined` when the send target
   * was missing (`reason: 'missingTarget'`).
   */
  target: AnyActor | undefined;
  /** The rejected event. */
  event: AnyEventObject;
  /** Why the event was rejected, such as `'invalidEvent'`. */
  reason: EventRejectionReason;
  detail?: DeadLetterDetail;
  args: [];
}

/** @public */
export type BuiltInExecutableEffect = Values<{
  '@xstate.spawn': SpawnExecutableEffect;
  '@xstate.start': StartExecutableEffect;
  '@xstate.raise': RaiseExecutableEffect;
  '@xstate.sendTo': SendToExecutableEffect;
  '@xstate.cancel': CancelExecutableEffect;
  '@xstate.stop': StopExecutableEffect;
  '@xstate.terminate': TerminateExecutableEffect;
  '@xstate.deadLetter': DeadLetterExecutableEffect;
}>;

/** @public */
export type SpecialExecutableEffect = BuiltInExecutableEffect;

type TransitionExecutableEffect<TType extends string = never> =
  | BuiltInExecutableEffect
  | EmitExecutableEffect
  | CustomExecutableEffect<TType | (string & {})>;

type KnownSourceKeys<TSourceMap> = string extends keyof TSourceMap
  ? never
  : Extract<keyof TSourceMap, string>;

/** @public */
export type ExecutableEffectFrom<T extends AnyActorLogic> =
  T extends StateMachine<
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
    infer TActionMap,
    any,
    any,
    any,
    any,
    any
  >
    ? TransitionExecutableEffect<KnownSourceKeys<TActionMap>>
    : ExecutableEffect;

/** @public */
export type ExecutableEffect<TType extends string = string & {}> =
  | BuiltInExecutableEffect
  | EmitExecutableEffect
  | CustomExecutableEffect<TType>;

/** @public */
export interface ToExecutableEffect<
  T extends ParameterizedObject
> extends CustomExecutableEffect<T['type']> {
  type: T['type'];
  params: T['params'];
  action: undefined;
}

/** @public */
export type ActionExecutor = (actionToExecute: ExecutableEffect) => void;

/**
 * Mappers for subscribeTo - maps lifecycle events to machine events
 *
 * @public
 */
export interface SubscribeToMappers<
  TSnapshot extends Snapshot<unknown>,
  TOutput,
  TMappedEvent extends EventObject
> {
  snapshot?: (snapshot: TSnapshot) => TMappedEvent;
  done?: (output: TOutput) => TMappedEvent;
  error?: (error: unknown) => TMappedEvent;
}

type EnqueueSpawnOptions<
  TLogic extends AnyActorLogic,
  TSystemRegistry extends SystemRegistry
> = {
  input?: InputFrom<TLogic>;
  id?: string;
  syncSnapshot?: boolean;
  registryKey?: RegistryKeyForLogic<TLogic, TSystemRegistry>;
};

type EnqueueSpawnArgs<
  TLogic extends AnyActorLogic,
  TSystemRegistry extends SystemRegistry
> = ConditionalRequired<
  [
    options?: EnqueueSpawnOptions<TLogic, TSystemRegistry> & {
      [K in RequiredLogicInput<TLogic>]: InputFrom<TLogic>;
    }
  ],
  IsNotNever<RequiredLogicInput<TLogic>>
>;

type EnqueueSpawner<
  TActorMap extends Sources['actors'],
  TSystemRegistry extends SystemRegistry
> =
  // One signature (not a key overload plus a logic overload) so a missing
  // required `input` reports "Expected 2 arguments" instead of a `src` mismatch
  // against the key overload.
  <TSource extends (keyof TActorMap & string) | AnyActorLogic>(
    src: TSource,
    ...[options]: EnqueueSpawnArgs<
      EnqueueSpawnLogic<TActorMap, TSource>,
      TSystemRegistry
    >
  ) => ActorFromLogic<EnqueueSpawnLogic<TActorMap, TSource>>;

type EnqueueSpawnLogic<
  TActorMap extends Sources['actors'],
  TSource
> = TSource extends AnyActorLogic
  ? TSource
  : TActorMap[TSource & keyof TActorMap];

/** @public */
export type EnqueueObject<
  TEvent extends EventObject,
  TEmittedEvent extends EventObject,
  TSystemRegistry extends SystemRegistry = SystemRegistry,
  TActorMap extends Sources['actors'] = Sources['actors'],
  TChildren extends Record<string, AnyActorRef | undefined> = {}
> = {
  /**
   * Cancels a pending timer: a delayed raise or send by its `id`, or any
   * timer by its {@link TimerKey} (e.g. an `after` timer by its event).
   */
  cancel: (timer: string | TimerKey) => void;
  raise: (
    ev:
      | TEvent
      | (EventObject extends TEvent
          ? RouteEvent
          : 'xstate.route' extends TEvent['type']
            ? never
            : RouteEvent),
    options?: { id?: string; delay?: number }
  ) => void;
  /**
   * Spawns a child actor from a registered source key or logic. Without an
   * explicit `id`, the child gets a deterministic src-keyed id (`worker:0`,
   * `worker:1`, …) allocated from the parent snapshot's own counters, so ids
   * replay identically and persist with the parent.
   */
  spawn: EnqueueSpawner<TActorMap, TSystemRegistry>;
  emit: (emittedEvent: TEmittedEvent) => void;
  <T extends (...args: any[]) => any>(fn: T, ...args: Parameters<T>): void;
  log: (...args: any[]) => void;
  sendTo: <
    TTarget extends
      | { send: (...args: any[]) => void }
      | SerializedActorRef
      | undefined
      | (keyof TChildren & string)
  >(
    target: TTarget,
    event: SendableEventFromActorRef<
      DoNotInfer<
        TTarget extends keyof TChildren & string ? TChildren[TTarget] : TTarget
      >
    >,
    options?: { id?: string; delay?: number }
  ) => void;
  /**
   * Answers a request made with `actor.ask(...)`. Pass the `replyTo` token from
   * the askable event (directly, or after storing it in `context`) and a value
   * matching the event's `schemas.replies` schema. A reply to an asker that is
   * gone becomes a dead letter. When the token is `undefined` (the event was
   * sent with plain `send`, so nobody is waiting), this does nothing.
   */
  reply: <TReply>(
    token: ReplyToken<TReply> | undefined,
    value: NoInfer<TReply>
  ) => void;
  stop: (actor?: AnyActorRef) => void;
  /**
   * Asks another actor and maps its reply into an event for this machine, like
   * Akka's `context.ask`. The target must declare the event in
   * `schemas.replies`. Returns the helper actor that waits for the reply; stop
   * it with `enq.stop()` to stop waiting. `error` receives an
   * `EventRejectedError`, `ActorStoppedError` or `AskTimeoutError`.
   */
  ask: <
    TTarget extends AnyActorRef | undefined,
    TRequest extends AskableEventFromActorRef<TTarget>
  >(
    actor: TTarget,
    event: TRequest,
    options: {
      reply: (reply: ReplyFromActorRef<TTarget, TRequest['type']>) => TEvent;
      error?: (error: Error) => TEvent;
      timeout?: number;
    }
  ) => AnyActor;
  /**
   * Listen to emitted events from an actor. Returns a listener actor that can
   * be stopped via `enq.stop()`.
   *
   * @param actor - The actor to listen to
   * @param eventType - The emitted event type to listen for (supports
   *   wildcards: 'event._', '_')
   * @param mapper - Function to transform emitted events into machine events
   */
  listen: <TEmitted extends EventObject, TMappedEvent extends TEvent>(
    actor: AnyActorRef,
    eventType: string,
    mapper: (event: TEmitted) => TMappedEvent
  ) => AnyActor;
  /**
   * Subscribe to lifecycle events (done/error/snapshot) from an actor. Returns
   * a subscription actor that can be stopped via `enq.stop()`.
   *
   * @param actor - The actor to subscribe to
   * @param mappers - Object with done/error/snapshot mappers, or a single
   *   snapshot mapper function
   */
  subscribeTo: <TActor extends AnyActorRef, TMappedEvent extends TEvent>(
    actor: TActor,
    mappers:
      | SubscribeToMappers<
          SnapshotFrom<TActor>,
          OutputFrom<TActor>,
          TMappedEvent
        >
      | ((snapshot: SnapshotFrom<TActor>) => TMappedEvent)
  ) => AnyActor;
};

/** @public */
export type Action<
  TContext extends MachineContext,
  TEvent extends EventObject,
  TEmittedEvent extends EventObject,
  TActionMap extends Sources['actions'],
  TActorMap extends Sources['actors'],
  TGuardMap extends Sources['guards'],
  TDelayMap extends Sources['delays'],
  TParams = Record<string, unknown> | undefined,
  _TCtx extends MachineContext = [TContext] extends [never] ? any : TContext
> = (
  _: {
    context: _TCtx;
    event: TEvent;
    parent: AnyActorRef | undefined;
    self: ActorSelf<
      MachineSnapshot<
        _TCtx,
        TEvent,
        Record<string, AnyActorRef | undefined>,
        StateValue,
        string,
        unknown,
        MetaObject,
        any // the machine's state schema is not in scope; `any` keeps every state id indexable
      >,
      TEvent,
      TEmittedEvent
    >;
    children: Record<string, AnyActor | undefined>;
    actions: TActionMap;
    actors: TActorMap;
    guards: TGuardMap;
    delays: TDelayMap;
    system?: AnyActorSystem;
    params: TParams;
  },
  enqueue: EnqueueObject<TEvent, TEmittedEvent, SystemRegistry, TActorMap>
) => {
  context?: Partial<_TCtx>;
  children?: Record<string, AnyActor | undefined>;
} | void;

/** @public */
export type AnyAction =
  | Action<
      MachineContext,
      EventObject,
      EventObject,
      Sources['actions'],
      Sources['actors'],
      Sources['guards'],
      Sources['delays']
    >
  | { action: (...args: any[]) => any; args: any[] }
  | AnyEventObject;
