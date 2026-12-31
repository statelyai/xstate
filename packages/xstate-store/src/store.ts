import isDevelopment from '#is-development';
import { createAtom } from './atom.ts';
import {
  EnqueueObject,
  EventObject,
  EventPayloadMap,
  ExtractEvents,
  InteropSubscribable,
  Observer,
  Store,
  StoreAssigner,
  StoreLogicCreator,
  StoreSelectorsConfig,
  StoreWithSelectors,
  ResolvedStoreSelectors,
  StoreContext,
  StoreConfig,
  StoreEffect,
  StoreEffectEnqueue,
  StoreInspectionEvent,
  StoreProducerAssigner,
  StoreSnapshot,
  Selector,
  Selection,
  StoreLogic,
  StoreTransition,
  AnyStoreLogic,
  SpecificStoreConfig,
  ResolveStoreContext,
  ResolveStoreEventPayloadMap,
  ResolveStoreEmittedPayloadMap,
  StandardSchemaMap,
  StoreTransitionResult
} from './types.ts';
import type { StandardSchemaV1 } from './schema.ts';
import { isStoreValidationError } from './validationError.ts';

const UNSUPPORTED_ASYNC_TRANSITION_ERROR = 'Async transition unsupported here';

function isPromiseLike<T>(value: T | PromiseLike<T>): value is PromiseLike<T> {
  return !!value && typeof (value as any).then === 'function';
}

function ignorePromiseRejection(value: PromiseLike<unknown>) {
  Promise.resolve(value).catch(() => {});
}

export function createTransitionResult<
  TSnapshot extends StoreSnapshot<any>,
  TEmitted extends EventObject
>(
  snapshot: TSnapshot,
  effects: StoreEffect<TEmitted>[],
  allowed?: boolean
): StoreTransitionResult<TSnapshot, TEmitted> {
  const result = [snapshot, effects] as StoreTransitionResult<
    TSnapshot,
    TEmitted
  >;

  if (allowed !== undefined) {
    result._allowed = allowed;
  }

  return result;
}

function toEvent(eventType: string, payload: any) {
  return payload === undefined
    ? { type: eventType }
    : {
        ...payload,
        type: eventType
      };
}

function createEventProxy(fn: (event: any) => any): any {
  return new Proxy(
    {},
    {
      get: (_, eventType: string) => (payload: any) =>
        fn(toEvent(eventType, payload))
    }
  );
}

export function createEnqueueObject<TEmitted extends EventObject>(
  effects: StoreEffect<TEmitted>[],
  trigger?: (event: EventObject) => void
): EnqueueObject<any, TEmitted, any> {
  let emitProxy: any;
  let triggerProxy: any;

  return {
    get emit() {
      return (emitProxy ??= createEventProxy((ev) => {
        effects.push(ev);
      }));
    },
    get trigger() {
      return (triggerProxy ??= createEventProxy((ev) => {
        trigger?.(ev);
      }));
    },
    effect(fn) {
      effects.push(fn as StoreEffect<TEmitted>);
    }
  };
}

// Sent by `persist` to load stored state; `undoRedo` must not record it
export const PERSIST_INTERNALS: unique symbol = Symbol.for(
  'xstate-store-persist'
);
export const PERSIST_REVISION: unique symbol = Symbol(
  'xstate-store-persist-revision'
);
export const PERSIST_REDO = Symbol('xstate-store-persist-redo');
export const PERSIST_REHYDRATE_EVENT_TYPE = '__persist.rehydrate';
export const START_SNAPSHOT: unique symbol = Symbol('xstate-store-undo-start');

function getDistinctEventTypes(eventTypes: readonly string[]): string[] {
  return [...new Set(eventTypes)];
}

export function assertNoInternalEventTypeCollisions(
  existingEventTypes: readonly string[] | undefined,
  internalEventTypes: readonly string[],
  extensionName: string
): void {
  if (!isDevelopment || !existingEventTypes?.length) {
    return;
  }

  const existingEventTypeSet = new Set(existingEventTypes);
  const collisions = getDistinctEventTypes(
    internalEventTypes.filter((eventType) =>
      existingEventTypeSet.has(eventType)
    )
  );

  if (collisions.length === 0) {
    return;
  }

  throw new Error(
    `The "${extensionName}" store extension uses reserved event type(s): ${collisions
      .map((eventType) => `"${eventType}"`)
      .join(
        ', '
      )}. Rename the conflicting store event(s) before applying the extension.`
  );
}

export function appendInternalEventTypes(
  existingEventTypes: readonly string[] | undefined,
  internalEventTypes: readonly string[],
  extensionName: string
): readonly string[] {
  assertNoInternalEventTypeCollisions(
    existingEventTypes,
    internalEventTypes,
    extensionName
  );

  return getDistinctEventTypes([
    ...(existingEventTypes ?? []),
    ...internalEventTypes
  ]);
}

function createEventMethods<T>(
  eventTypes: readonly string[] | undefined,
  fn: (event: any) => any
): T {
  if (eventTypes && eventTypes.length > 0) {
    const methods = {} as any;
    for (let i = 0; i < eventTypes.length; i++) {
      const eventType = eventTypes[i];
      methods[eventType] = (payload?: unknown) =>
        fn(toEvent(eventType, payload));
    }
    return methods;
  }

  return createEventProxy(fn);
}

function attachSelectors<
  TContext extends StoreContext,
  TEventPayloadMap extends EventPayloadMap,
  TEmitted extends EventObject,
  TSelectors extends StoreSelectorsConfig<TContext>
>(
  store: Store<TContext, TEventPayloadMap, TEmitted>,
  selectorsConfig: TSelectors
): StoreWithSelectors<TContext, TEventPayloadMap, TEmitted, TSelectors> {
  const selectors = {} as ResolvedStoreSelectors<TContext, TSelectors>;

  for (const key of Object.keys(selectorsConfig) as (keyof TSelectors)[]) {
    selectors[key] = store.select(
      selectorsConfig[key]
    ) as ResolvedStoreSelectors<TContext, TSelectors>[keyof TSelectors];
  }

  const originalWith = store.with;
  const storeWithSelectors = store as StoreWithSelectors<
    TContext,
    TEventPayloadMap,
    TEmitted,
    TSelectors
  >;
  storeWithSelectors.selectors = selectors;
  storeWithSelectors.with = ((extension: any) =>
    attachSelectors(originalWith(extension), selectorsConfig)) as any;

  return storeWithSelectors;
}

function createStoreCore<
  TContext extends StoreContext,
  TSnapshot extends StoreSnapshot<any>,
  TEventPayloadMap extends EventPayloadMap,
  TEmitted extends EventObject
>(
  logic: StoreLogic<TSnapshot, ExtractEvents<TEventPayloadMap>, TEmitted>
): Store<TContext, TEventPayloadMap, TEmitted> {
  type StoreEvent = ExtractEvents<TEventPayloadMap>;
  let listeners: Map<TEmitted['type'], Set<any>> | undefined;
  let inspectionObservers:
    | Map<Observer<StoreInspectionEvent>, symbol>
    | undefined;
  const initialSnapshot = logic.getInitialSnapshot();
  let currentSnapshot: TSnapshot = initialSnapshot;
  const atom = createAtom<StoreSnapshot<TContext>>(currentSnapshot);
  const eventTypes = logic.eventTypes;
  const schemas = logic.schemas;

  const emit = (ev: TEmitted) => {
    if (!listeners) return;
    const notify = (set: Set<any> | undefined) => {
      if (set) {
        for (const listener of set) {
          listener(ev);
        }
      }
    };
    notify(listeners.get(ev.type));
    notify(listeners.get('*' as TEmitted['type']));
  };

  const transition = logic.transition;

  const send: Store<TContext, TEventPayloadMap, TEmitted>['send'] = (event) => {
    const storeEvent = event as unknown as StoreEvent;
    const [nextSnapshot, effects] = transition(currentSnapshot, storeEvent);
    currentSnapshot = nextSnapshot;
    atom.set(nextSnapshot);

    if (inspectionObservers?.size) {
      for (const observer of inspectionObservers.keys()) {
        observer.next?.({
          type: '@xstate.transition',
          event: storeEvent,
          snapshot: nextSnapshot,
          actorRef: store,
          rootId: store.sessionId
        });
      }
    }

    if (effects.length > 0) {
      let committed = false;
      let effectEnqueue: StoreEffectEnqueue<any, any> | undefined;

      for (let i = 0; i < effects.length; i++) {
        const effect = effects[i];
        if (typeof effect === 'function') {
          effect(
            (effectEnqueue ??= {
              trigger,
              send,
              getSnapshot: () => (committed ? currentSnapshot : nextSnapshot)
            } as StoreEffectEnqueue<any, any>)
          );
        } else {
          emit(effect);
        }
      }

      committed = true;
    }
  };

  const trigger = createEventMethods<
    Store<TContext, TEventPayloadMap, TEmitted>['trigger']
  >(eventTypes, (event) => store.send(event));

  const can = createEventMethods<
    Store<TContext, TEventPayloadMap, TEmitted>['can']
  >(eventTypes, canTransition);

  function canTransition(event: StoreEvent) {
    const snapshot = currentSnapshot;
    try {
      const result = transition(snapshot, event);
      const allowed = result._allowed;
      return allowed ?? (result[0] !== snapshot || result[1].length > 0);
    } catch (error) {
      if (isStoreValidationError(error)) {
        return false;
      }
      throw error;
    }
  }

  const symbolObservable: typeof Symbol.observable = ((typeof Symbol ===
    'function' &&
    Symbol.observable) ||
    '@@observable') as any;

  const store: Store<TContext, TEventPayloadMap, TEmitted> = {
    on(emittedEventType, handler) {
      if (!listeners) {
        listeners = new Map();
      }
      let eventListeners = listeners.get(emittedEventType);
      if (!eventListeners) {
        eventListeners = new Set();
        listeners.set(emittedEventType, eventListeners);
      }
      eventListeners.add(handler);

      return {
        unsubscribe() {
          eventListeners.delete(handler);
        }
      };
    },
    transition(state, event) {
      return transition(state as TSnapshot, event);
    },
    schemas,
    sessionId: uniqueId(),
    send,
    getSnapshot() {
      return currentSnapshot;
    },
    get() {
      return atom.get();
    },
    getInitialSnapshot() {
      return initialSnapshot;
    },
    subscribe: atom.subscribe,
    [symbolObservable](): InteropSubscribable<StoreSnapshot<TContext>> {
      return this;
    },
    inspect: (observerOrFn) => {
      const observer =
        typeof observerOrFn === 'function'
          ? { next: observerOrFn }
          : observerOrFn;
      inspectionObservers ??= new Map();
      const previous = inspectionObservers.get(observer);
      const registration = Symbol();
      inspectionObservers.set(observer, registration);

      try {
        observer.next?.({
          type: '@xstate.transition',
          event: { type: 'xstate.init' },
          snapshot: currentSnapshot,
          actorRef: store,
          rootId: store.sessionId
        });
      } catch (error) {
        // A nested inspect() may have successfully registered the same observer.
        if (inspectionObservers.get(observer) === registration) {
          if (previous) {
            inspectionObservers.set(observer, previous);
          } else {
            inspectionObservers.delete(observer);
          }
        }
        throw error;
      }

      return {
        unsubscribe() {
          return inspectionObservers?.delete(observer);
        }
      };
    },
    trigger,
    can,
    select<TSelected>(
      selector: Selector<TContext, TSelected>,
      equalityFn: (a: TSelected, b: TSelected) => boolean = Object.is
    ): Selection<TSelected> {
      return createAtom(() => selector(atom.get().context), {
        compare: equalityFn
      });
    },
    with(extension) {
      const extendedLogic = extension(logic as any);
      return createStoreCore(extendedLogic) as any;
    }
  };

  return store;
}

export type TransitionsFromEventPayloadMap<
  TEventPayloadMap extends EventPayloadMap,
  TContext extends StoreContext,
  TEmitted extends EventObject
> = {
  [K in keyof TEventPayloadMap & string]?: StoreAssigner<
    TContext,
    {
      type: K;
    } & TEventPayloadMap[K],
    TEmitted,
    TEventPayloadMap
  >;
};

/**
 * Creates a **store** that has its own internal state and can be sent events
 * that update its internal state based on transitions.
 *
 * @example
 *
 * ```ts
 * const store = createStore({
 *   context: { count: 0, name: 'Ada' },
 *   on: {
 *     inc: (context, event: { by: number }) => ({
 *       ...context,
 *       count: context.count + event.by
 *     })
 *   }
 * });
 *
 * store.subscribe((snapshot) => {
 *   console.log(snapshot);
 * });
 *
 * store.send({ type: 'inc', by: 5 });
 * // Logs { context: { count: 5, name: 'Ada' }, status: 'active', ... }
 * ```
 *
 * @param config - The store configuration object
 * @param config.context - The initial state of the store
 * @param config.schemas - Optional standard-schema definitions used as type
 *   sources for context, events, and emitted events
 * @param config.on - An object mapping event types to transition functions
 * @returns A store instance with methods to send events and subscribe to state
 *   changes
 */
export function createStore<
  TContext extends StoreContext,
  const TEventPayloadMap extends EventPayloadMap,
  TEmittedPayloadMap extends EventPayloadMap = {},
  TContextSchema extends StandardSchemaV1 | undefined = undefined,
  TEventSchemaMap extends StandardSchemaMap | undefined = undefined,
  TEmittedSchemaMap extends StandardSchemaMap | undefined = undefined
>(
  definition: StoreConfig<
    TContext,
    TEventPayloadMap,
    TEmittedPayloadMap,
    TContextSchema,
    TEventSchemaMap,
    TEmittedSchemaMap
  >
): Store<
  ResolveStoreContext<TContext, TContextSchema>,
  ResolveStoreEventPayloadMap<TEventPayloadMap, TEventSchemaMap>,
  ExtractEvents<
    ResolveStoreEmittedPayloadMap<TEmittedPayloadMap, TEmittedSchemaMap>
  >
>;
export function createStore<
  TContext extends StoreContext,
  TEvent extends EventObject,
  TEmitted extends EventObject,
  TContextSchema extends StandardSchemaV1 | undefined = undefined,
  TEventSchemaMap extends StandardSchemaMap | undefined = undefined,
  TEmittedSchemaMap extends StandardSchemaMap | undefined = undefined
>(
  definition:
    | SpecificStoreConfig<
        TContext,
        TEvent,
        TEmitted,
        TContextSchema,
        TEventSchemaMap,
        TEmittedSchemaMap
      >
    | StoreLogic<
        StoreSnapshot<ResolveStoreContext<TContext, TContextSchema>>,
        TEvent,
        TEmitted
      >
): Store<
  ResolveStoreContext<TContext, TContextSchema>,
  {
    [E in TEvent as E['type']]: E;
  },
  TEmitted
>;
export function createStore(definitionOrLogic: any): any {
  if ('transition' in definitionOrLogic) {
    return createStoreCore(definitionOrLogic);
  }

  const transition = createStoreTransition(definitionOrLogic.on);
  const eventTypes = definitionOrLogic.schemas?.events
    ? Object.keys(definitionOrLogic.schemas.events)
    : Object.keys(definitionOrLogic.on);
  const logic: AnyStoreLogic = {
    eventTypes,
    schemas: definitionOrLogic.schemas,
    getInitialSnapshot: () => ({
      status: 'active' as const,
      context: definitionOrLogic.context,
      output: undefined,
      error: undefined
    }),
    transition
  } satisfies AnyStoreLogic;
  return createStoreCore(logic);
}

function _createStoreConfig<
  TContext extends StoreContext,
  TEventPayloadMap extends EventPayloadMap,
  TEmitted extends EventPayloadMap = {},
  TContextSchema extends StandardSchemaV1 | undefined = undefined,
  TEventSchemaMap extends StandardSchemaMap | undefined = undefined,
  TEmittedSchemaMap extends StandardSchemaMap | undefined = undefined
>(
  definition: StoreConfig<
    TContext,
    TEventPayloadMap,
    TEmitted,
    TContextSchema,
    TEventSchemaMap,
    TEmittedSchemaMap
  >
): StoreConfig<
  TContext,
  TEventPayloadMap,
  TEmitted,
  TContextSchema,
  TEventSchemaMap,
  TEmittedSchemaMap
> {
  return definition;
}

export const createStoreConfig: {
  <
    TContext extends StoreContext,
    TEventPayloadMap extends EventPayloadMap,
    TEmitted extends EventPayloadMap = {},
    TContextSchema extends StandardSchemaV1 | undefined = undefined,
    TEventSchemaMap extends StandardSchemaMap | undefined = undefined,
    TEmittedSchemaMap extends StandardSchemaMap | undefined = undefined
  >(
    definition: StoreConfig<
      TContext,
      TEventPayloadMap,
      TEmitted,
      TContextSchema,
      TEventSchemaMap,
      TEmittedSchemaMap
    >
  ): StoreConfig<
    TContext,
    TEventPayloadMap,
    TEmitted,
    TContextSchema,
    TEventSchemaMap,
    TEmittedSchemaMap
  >;
} = _createStoreConfig;

export function createStoreLogic<
  TContext extends StoreContext,
  const TEventPayloadMap extends EventPayloadMap,
  TEmittedPayloadMap extends EventPayloadMap = {},
  TInput = undefined,
  TContextSchema extends StandardSchemaV1 | undefined = undefined,
  TEventSchemaMap extends StandardSchemaMap | undefined = undefined,
  TEmittedSchemaMap extends StandardSchemaMap | undefined = undefined,
  TSelectors extends StoreSelectorsConfig<
    ResolveStoreContext<TContext, TContextSchema>
  > = StoreSelectorsConfig<ResolveStoreContext<TContext, TContextSchema>>
>(
  config: Omit<
    StoreConfig<
      TContext,
      TEventPayloadMap,
      TEmittedPayloadMap,
      TContextSchema,
      TEventSchemaMap,
      TEmittedSchemaMap
    >,
    'context'
  > & {
    context: (input: TInput) => ResolveStoreContext<TContext, TContextSchema>;
    selectors: TSelectors;
  }
): StoreLogicCreator<
  ResolveStoreContext<TContext, TContextSchema>,
  ResolveStoreEventPayloadMap<TEventPayloadMap, TEventSchemaMap>,
  ExtractEvents<
    ResolveStoreEmittedPayloadMap<TEmittedPayloadMap, TEmittedSchemaMap>
  >,
  TInput,
  TSelectors
>;
export function createStoreLogic<
  TContext extends StoreContext,
  const TEventPayloadMap extends EventPayloadMap,
  TEmittedPayloadMap extends EventPayloadMap = {},
  TInput = undefined,
  TContextSchema extends StandardSchemaV1 | undefined = undefined,
  TEventSchemaMap extends StandardSchemaMap | undefined = undefined,
  TEmittedSchemaMap extends StandardSchemaMap | undefined = undefined
>(
  config: Omit<
    StoreConfig<
      TContext,
      TEventPayloadMap,
      TEmittedPayloadMap,
      TContextSchema,
      TEventSchemaMap,
      TEmittedSchemaMap
    >,
    'context'
  > & {
    context: (input: TInput) => ResolveStoreContext<TContext, TContextSchema>;
  }
): StoreLogicCreator<
  ResolveStoreContext<TContext, TContextSchema>,
  ResolveStoreEventPayloadMap<TEventPayloadMap, TEventSchemaMap>,
  ExtractEvents<
    ResolveStoreEmittedPayloadMap<TEmittedPayloadMap, TEmittedSchemaMap>
  >,
  TInput,
  {}
>;
export function createStoreLogic<
  TContext extends StoreContext,
  const TEventPayloadMap extends EventPayloadMap,
  TEmittedPayloadMap extends EventPayloadMap = {},
  TContextSchema extends StandardSchemaV1 | undefined = undefined,
  TEventSchemaMap extends StandardSchemaMap | undefined = undefined,
  TEmittedSchemaMap extends StandardSchemaMap | undefined = undefined,
  TSelectors extends StoreSelectorsConfig<
    ResolveStoreContext<TContext, TContextSchema>
  > = {}
>(
  config: StoreConfig<
    TContext,
    TEventPayloadMap,
    TEmittedPayloadMap,
    TContextSchema,
    TEventSchemaMap,
    TEmittedSchemaMap
  > & {
    selectors: TSelectors;
  }
): StoreLogicCreator<
  ResolveStoreContext<TContext, TContextSchema>,
  ResolveStoreEventPayloadMap<TEventPayloadMap, TEventSchemaMap>,
  ExtractEvents<
    ResolveStoreEmittedPayloadMap<TEmittedPayloadMap, TEmittedSchemaMap>
  >,
  void,
  TSelectors
>;
export function createStoreLogic<
  TContext extends StoreContext,
  const TEventPayloadMap extends EventPayloadMap,
  TEmittedPayloadMap extends EventPayloadMap = {},
  TContextSchema extends StandardSchemaV1 | undefined = undefined,
  TEventSchemaMap extends StandardSchemaMap | undefined = undefined,
  TEmittedSchemaMap extends StandardSchemaMap | undefined = undefined
>(
  config: StoreConfig<
    TContext,
    TEventPayloadMap,
    TEmittedPayloadMap,
    TContextSchema,
    TEventSchemaMap,
    TEmittedSchemaMap
  >
): StoreLogicCreator<
  ResolveStoreContext<TContext, TContextSchema>,
  ResolveStoreEventPayloadMap<TEventPayloadMap, TEventSchemaMap>,
  ExtractEvents<
    ResolveStoreEmittedPayloadMap<TEmittedPayloadMap, TEmittedSchemaMap>
  >,
  void,
  {}
>;
export function createStoreLogic(
  config: StoreConfig<any, any, any, any, any, any> & {
    context: StoreContext | ((input: unknown) => StoreContext);
    selectors?: StoreSelectorsConfig<any>;
  }
): any {
  return {
    createStore(input?: unknown) {
      const context =
        typeof config.context === 'function'
          ? config.context(input)
          : config.context;

      const store = createStore({
        ...config,
        context
      });

      return config.selectors
        ? attachSelectors(store, config.selectors)
        : store;
    }
  };
}
/**
 * Creates a store transition function that handles state updates based on
 * events.
 *
 * @param transitions - An object mapping event types to transition functions
 * @param producer - Optional producer function (e.g., Immer's produce) for
 *   immutable updates
 * @returns A transition function that takes a snapshot and event and returns a
 *   new snapshot with effects
 */
export function createStoreTransition<
  TContext extends StoreContext,
  TEventPayloadMap extends EventPayloadMap,
  TEmitted extends EventObject
>(
  transitions: {
    [K in keyof TEventPayloadMap & string]?: StoreAssigner<
      TContext,
      { type: K } & TEventPayloadMap[K],
      TEmitted,
      TEventPayloadMap
    >;
  },
  producer?: (
    context: TContext,
    recipe: (context: TContext) => void
  ) => TContext
): StoreTransition<TContext, ExtractEvents<TEventPayloadMap>, TEmitted> {
  type StoreEvent = ExtractEvents<TEventPayloadMap>;
  const storeTransition: StoreTransition<TContext, StoreEvent, TEmitted> = (
    snapshot: StoreSnapshot<TContext>,
    event: StoreEvent
  ): StoreTransitionResult<StoreSnapshot<TContext>, TEmitted> => {
    let currentSnapshot = snapshot;
    const effects: StoreEffect<TEmitted>[] = [];
    let currentEvent: StoreEvent | undefined = event;
    let pendingEvents: StoreEvent[] | undefined;
    let index = 0;
    let allowed = false;

    const onTrigger = (triggeredEvent: EventObject) => {
      allowed = true;
      (pendingEvents ??= []).push(triggeredEvent as StoreEvent);
    };
    const enqueue = createEnqueueObject<TEmitted>(effects, onTrigger);

    while (currentEvent !== undefined) {
      const currentContext = currentSnapshot.context;
      const assigner =
        transitions &&
        Object.prototype.hasOwnProperty.call(transitions, currentEvent.type)
          ? transitions[currentEvent.type as StoreEvent['type']]
          : undefined;

      if (assigner) {
        let producerAssignerResult: unknown;
        let assignerResult: TContext | void = undefined;
        const effectsLength = effects.length;

        const nextContext = producer
          ? producer(
              currentContext,
              (draftContext) =>
                (producerAssignerResult = (
                  assigner as StoreProducerAssigner<
                    TContext,
                    StoreEvent,
                    TEmitted,
                    TEventPayloadMap
                  >
                )(draftContext, currentEvent!, enqueue))
            )
          : (assignerResult = assigner(
                currentContext,
                currentEvent as any,
                enqueue
              )) === undefined
            ? currentContext
            : assignerResult;

        if (isPromiseLike(producer ? producerAssignerResult : nextContext)) {
          ignorePromiseRejection(
            (producer
              ? producerAssignerResult
              : nextContext) as PromiseLike<unknown>
          );
          throw new Error(UNSUPPORTED_ASYNC_TRANSITION_ERROR);
        }

        allowed ||= producer
          ? nextContext !== currentContext || effects.length > effectsLength
          : assignerResult !== undefined || effects.length > effectsLength;

        if (nextContext !== currentContext) {
          currentSnapshot = { ...currentSnapshot, context: nextContext };
        }
      }

      currentEvent = pendingEvents?.[index++];
    }

    return createTransitionResult(currentSnapshot, effects, allowed);
  };

  return storeTransition;
}

/**
 * Generates a unique 6-character identifier.
 *
 * @returns A random string identifier
 */
function uniqueId() {
  return Math.random().toString(36).slice(6);
}
