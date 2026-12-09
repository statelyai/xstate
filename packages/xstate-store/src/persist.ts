import {
  AnyStoreLogic,
  EventObject,
  EventPayloadMap,
  StoreContext,
  StoreExtension,
  StoreLogic,
  StoreSnapshot
} from './types.ts';
import { assertNoInternalEventTypeCollisions } from './store.ts';

/**
 * Storage interface compatible with `localStorage`, `sessionStorage`, and async
 * storage adapters (React Native AsyncStorage, IndexedDB, etc.).
 */
export interface StateStorage {
  getItem: (name: string) => string | null | Promise<string | null>;
  setItem: (name: string, value: string) => void | Promise<void>;
  removeItem: (name: string) => void | Promise<void>;
}

/** The envelope persisted to storage for snapshot strategy. @public */
export interface PersistStorageValue<TContext> {
  context: Partial<TContext>;
  version: string | number;
}

/** The envelope persisted to storage for event strategy. @public */
export interface PersistEventStorageValue<
  TEvent extends EventObject = EventObject
> {
  events: TEvent[];
  /**
   * Snapshot checkpoint from which to replay events. When events are truncated
   * by `maxEvents`, this stores the context at the truncation point so replay
   * produces the correct state.
   */
  checkpoint?: unknown;
  version: string | number;
}

/** Base options shared by both persist strategies. @public */
export interface PersistBaseOptions {
  /** Storage key (required). */
  name: string;
  /** Storage adapter. Defaults to `localStorage`. */
  storage?: StateStorage;
  /** Schema version. Defaults to 0. */
  version?: string | number;
  /** Minimum milliseconds between storage writes. Defaults to 0 (immediate). */
  throttle?: number;
  /** Called after a successful storage write. */
  onDone?: (data: any) => void;
  /** Called when a storage read or write fails. */
  onError?: (error: unknown) => void;
  /** Skip automatic hydration on store creation. Defaults to `false`. */
  skipHydration?: boolean;
}

/** Options for the snapshot persist strategy (default). @public */
export interface PersistSnapshotOptions<
  TContext = StoreContext,
  TEvent extends EventObject = EventObject
> extends PersistBaseOptions {
  /** Persist strategy. Defaults to `'snapshot'`. */
  strategy?: 'snapshot';
  /**
   * Controls whether an event should trigger a storage write. Return `false` to
   * skip persisting for that event.
   */
  filter?: (event: TEvent) => boolean;
  /** Select which parts of context to persist. Defaults to full context. */
  pick?: (context: TContext) => Partial<TContext>;
  /** Migration function for version upgrades. */
  migrate?: (persistedContext: any, version: string | number) => TContext;
  /**
   * Custom merge strategy when rehydrating. Defaults to shallow merge (`{
   * ...currentContext, ...persistedContext }`).
   */
  merge?: (
    persistedContext: Partial<TContext>,
    currentContext: TContext
  ) => TContext;
  /** Custom serializer. Defaults to `JSON.stringify`. */
  serialize?: (value: PersistStorageValue<TContext>) => string;
  /** Custom deserializer. Defaults to `JSON.parse`. */
  deserialize?: (str: string) => PersistStorageValue<TContext>;
}

/** Options for the event persist strategy. @public */
export interface PersistEventOptions<
  _TContext = StoreContext,
  TEvent extends EventObject = EventObject
> extends PersistBaseOptions {
  /** Persist strategy. */
  strategy: 'event';
  /**
   * Maximum number of events to keep. When exceeded, a snapshot checkpoint is
   * saved and oldest events are dropped. Replay starts from the checkpoint.
   * Defaults to Infinity.
   */
  maxEvents?: number;
  /** Migration function for version upgrades. Receives the stored events array. */
  migrate?: (persistedEvents: any[], version: string | number) => any[];
  /** Custom serializer. Defaults to `JSON.stringify`. */
  serialize?: (value: PersistEventStorageValue<TEvent>) => string;
  /** Custom deserializer. Defaults to `JSON.parse`. */
  deserialize?: (str: string) => PersistEventStorageValue<TEvent>;
}

/** Options for the `persist` store extension. @public */
export type PersistOptions<
  TContext = StoreContext,
  TEvent extends EventObject = EventObject
> =
  | PersistSnapshotOptions<TContext, TEvent>
  | PersistEventOptions<TContext, TEvent>;

// Internal helpers
const PERSIST_INTERNALS: unique symbol = Symbol.for('xstate-store-persist');
const PERSIST_REVISION: unique symbol = Symbol('xstate-store-persist-revision');
const PERSIST_HISTORY_VERSION: unique symbol = Symbol(
  'xstate-store-persist-history-version'
);

interface PersistInternals<TContext, TEvent extends EventObject = EventObject> {
  options: PersistOptions<TContext, TEvent>;
  storage: StateStorage;
  pendingContext: Partial<TContext> | null;
  pendingEvents: TEvent[] | null;
  pendingCheckpoint: unknown;
  flushTimeoutId: ReturnType<typeof setTimeout> | null;
  pendingWrite: Promise<void> | null;
  lastScheduledRevision: number;
  /** Incremented by `clearStorage`; committed snapshots track their history. */
  historyVersion: number;
  flush: () => void | Promise<void>;
}

const PERSIST_REHYDRATE_EVENT_TYPE = '__persist.rehydrate';
const noopStorage: StateStorage = {
  getItem: () => null,
  setItem: () => {},
  removeItem: () => {}
};

function getStorage(options: PersistOptions<any, any>): StateStorage {
  return options.storage ?? createJSONStorage(() => localStorage);
}

function isEventStrategy(
  options: PersistOptions<any, any>
): options is PersistEventOptions<any, any> {
  return options.strategy === 'event';
}

function serializeValue<T>(
  options: { serialize?: (value: T) => string },
  value: T
): string {
  return options.serialize ? options.serialize(value) : JSON.stringify(value);
}

function deserializeValue<T>(
  options: { deserialize?: (str: string) => T },
  str: string
): T {
  return options.deserialize ? options.deserialize(str) : JSON.parse(str);
}

function mergeContext<TContext>(
  options: PersistSnapshotOptions<TContext, any>,
  persistedContext: Partial<TContext>,
  currentContext: TContext
): TContext {
  return options.merge
    ? options.merge(persistedContext, currentContext)
    : { ...currentContext, ...persistedContext };
}

function migrateIfNeeded<T>(
  options: {
    version?: string | number;
    migrate?: (persisted: any, version: string | number) => any;
  },
  data: T,
  storedVersion: string | number
): T {
  const currentVersion = options.version ?? 0;
  if (storedVersion !== currentVersion && options.migrate) {
    return options.migrate(data, storedVersion) as T;
  }
  return data;
}

function enqueueWrite(
  internals: PersistInternals<any, any>,
  write: () => void | Promise<void>
): void | Promise<void> {
  const result = internals.pendingWrite
    ? internals.pendingWrite.then(write, write)
    : write();
  if (result instanceof Promise) {
    const pending = result.finally(() => {
      if (internals.pendingWrite === pending) {
        internals.pendingWrite = null;
      }
    });
    internals.pendingWrite = pending;
    return pending;
  }
}

function writeToStorage<T>(
  internals: PersistInternals<any, any>,
  value: T,
  donePayload: unknown
): void | Promise<void> {
  const { options, storage } = internals;

  return enqueueWrite(internals, () => {
    try {
      const serialized = serializeValue(options as any, value);
      const result = storage.setItem(options.name, serialized);
      if (result instanceof Promise) {
        return result
          .then(() => options.onDone?.(donePayload))
          .catch((err) => options.onError?.(err));
      }

      options.onDone?.(donePayload);
    } catch (err) {
      options.onError?.(err);
    }
  });
}

function writeSnapshotToStorage<TContext>(
  internals: PersistInternals<TContext>,
  context: TContext
): void | Promise<void> {
  const options = internals.options as PersistSnapshotOptions<TContext, any>;
  const contextToPersist = options.pick ? options.pick(context) : context;

  return writeToStorage(
    internals,
    {
      context: contextToPersist,
      version: options.version ?? 0
    },
    contextToPersist
  );
}

function writeEventsToStorage<TEvent extends EventObject>(
  internals: PersistInternals<any, TEvent>,
  events: TEvent[],
  checkpoint?: unknown
): void | Promise<void> {
  const value: PersistEventStorageValue<TEvent> = {
    events,
    version: internals.options.version ?? 0
  };
  if (checkpoint !== undefined) {
    value.checkpoint = checkpoint;
  }

  return writeToStorage(internals, value, events);
}

function createInternals<TContext, TEvent extends EventObject>(
  options: PersistOptions<TContext, TEvent>
): PersistInternals<TContext, TEvent> {
  const storage = getStorage(options);

  const internals: PersistInternals<TContext, TEvent> = {
    options,
    storage,
    pendingContext: null,
    pendingEvents: null,
    pendingCheckpoint: null,
    flushTimeoutId: null,
    pendingWrite: null,
    lastScheduledRevision: 0,
    historyVersion: 0,
    flush: () => {
      if (internals.flushTimeoutId !== null) {
        clearTimeout(internals.flushTimeoutId);
        internals.flushTimeoutId = null;
      }
      if (isEventStrategy(options)) {
        if (internals.pendingEvents !== null) {
          const events = internals.pendingEvents;
          const checkpoint = internals.pendingCheckpoint;
          internals.pendingEvents = null;
          internals.pendingCheckpoint = null;
          return writeEventsToStorage(internals, events, checkpoint);
        }
      } else {
        if (internals.pendingContext !== null) {
          const context = internals.pendingContext;
          internals.pendingContext = null;
          return writeSnapshotToStorage(internals as any, context as TContext);
        }
      }
      return internals.pendingWrite ?? undefined;
    }
  };

  return internals;
}

// Core logic wrapper — snapshot strategy

function persistSnapshotFromLogic<
  TContext extends StoreContext,
  TEvent extends EventObject,
  TEmitted extends EventObject
>(
  logic: StoreLogic<StoreSnapshot<TContext>, TEvent, TEmitted>,
  options: PersistSnapshotOptions<TContext, TEvent>
): StoreLogic<StoreSnapshot<TContext>, TEvent, TEmitted> {
  assertNoInternalEventTypeCollisions(
    logic.eventTypes,
    [PERSIST_REHYDRATE_EVENT_TYPE],
    'persist'
  );

  const internals = createInternals(options);
  const { storage } = internals;
  const throttleMs = options.throttle ?? 0;

  const enhancedLogic: AnyStoreLogic = {
    ...logic,
    eventTypes: logic.eventTypes,
    getInitialSnapshot: () => {
      const baseSnapshot = logic.getInitialSnapshot();

      if (options.skipHydration) {
        return {
          ...baseSnapshot,
          _persist: { hydrated: false },
          [PERSIST_INTERNALS]: internals
        };
      }

      // Attempt sync read
      try {
        const storedValue = storage.getItem(options.name);

        // Async storage — can't hydrate synchronously
        if (storedValue instanceof Promise) {
          void storedValue.catch((error) => options.onError?.(error));
          return {
            ...baseSnapshot,
            _persist: { hydrated: false },
            [PERSIST_INTERNALS]: internals
          };
        }

        if (storedValue === null) {
          return {
            ...baseSnapshot,
            _persist: { hydrated: true },
            [PERSIST_INTERNALS]: internals
          };
        }

        const parsed = deserializeValue(options, storedValue);
        const persistedContext = migrateIfNeeded(
          options,
          parsed.context,
          parsed.version
        );
        const mergedContext = mergeContext(
          options,
          persistedContext,
          baseSnapshot.context
        );

        return {
          ...baseSnapshot,
          context: mergedContext,
          _persist: { hydrated: true },
          [PERSIST_INTERNALS]: internals
        };
      } catch (err) {
        options.onError?.(err);
        return {
          ...baseSnapshot,
          _persist: { hydrated: true },
          [PERSIST_INTERNALS]: internals
        };
      }
    },

    transition: (snapshot, event) => {
      // Internal rehydrate event (not exposed in trigger types)
      if (event.type === PERSIST_REHYDRATE_EVENT_TYPE) {
        const rawState = event.state as string | null | undefined;

        if (!rawState) {
          return [
            { ...snapshot, _persist: { ...snapshot._persist, hydrated: true } },
            []
          ];
        }

        try {
          const parsed = deserializeValue(options, rawState);
          const persistedContext = migrateIfNeeded(
            options,
            parsed.context,
            parsed.version
          );
          const mergedContext = mergeContext(
            options,
            persistedContext,
            snapshot.context
          );

          return [
            {
              ...snapshot,
              context: mergedContext,
              _persist: { ...snapshot._persist, hydrated: true }
            },
            []
          ];
        } catch (err) {
          options.onError?.(err);
          return [
            {
              ...snapshot,
              _persist: { ...snapshot._persist, hydrated: true }
            },
            []
          ];
        }
      }

      // Delegate to wrapped logic
      const [nextSnapshot, effects] = logic.transition(snapshot, event);

      const revision = (snapshot[PERSIST_REVISION] ?? 0) + 1;

      // Preserve _persist metadata
      const snapshotWithMeta = {
        ...nextSnapshot,
        [PERSIST_REVISION]: revision,
        _persist: snapshot._persist ?? { hydrated: false },
        [PERSIST_INTERNALS]: internals
      };

      // Don't write to storage until hydrated
      if (!snapshotWithMeta._persist?.hydrated) {
        return [snapshotWithMeta, effects];
      }

      // Check filter
      if (options.filter && !options.filter(event as TEvent)) {
        return [snapshotWithMeta, effects];
      }

      // Commit before wrapped effects can trigger another event. Subscribers can
      // already have committed a newer eligible event before effects begin.
      const persistEffect = () => {
        if (revision <= internals.lastScheduledRevision) return;
        internals.lastScheduledRevision = revision;
        if (throttleMs > 0) {
          internals.pendingContext = nextSnapshot.context;
          if (internals.flushTimeoutId === null) {
            internals.flushTimeoutId = setTimeout(() => {
              void internals.flush();
            }, throttleMs);
          }
        } else {
          void writeSnapshotToStorage(internals as any, nextSnapshot.context);
        }
      };
      return [snapshotWithMeta, [persistEffect, ...effects]];
    }
  };

  return enhancedLogic;
}

// Core logic wrapper — event strategy

function persistEventFromLogic<
  TContext extends StoreContext,
  TEvent extends EventObject,
  TEmitted extends EventObject
>(
  logic: StoreLogic<StoreSnapshot<TContext>, TEvent, TEmitted>,
  options: PersistEventOptions<TContext, TEvent>
): StoreLogic<StoreSnapshot<TContext>, TEvent, TEmitted> {
  assertNoInternalEventTypeCollisions(
    logic.eventTypes,
    [PERSIST_REHYDRATE_EVENT_TYPE],
    'persist'
  );

  const internals = createInternals(options);
  const { storage } = internals;
  const throttleMs = options.throttle ?? 0;
  const maxEvents = options.maxEvents ?? Infinity;

  function replayEvents(baseSnapshot: any, events: TEvent[]): any {
    let current = baseSnapshot;
    for (const ev of events) {
      const [next] = logic.transition(current, ev);
      current = next;
    }
    return current;
  }

  const enhancedLogic: AnyStoreLogic = {
    ...logic,
    eventTypes: logic.eventTypes,
    getInitialSnapshot: () => {
      const baseSnapshot = logic.getInitialSnapshot();

      if (options.skipHydration) {
        return {
          ...baseSnapshot,
          _persistEvents: [],
          _persistCheckpoint: null,
          _persist: { hydrated: false },
          [PERSIST_INTERNALS]: internals
        };
      }

      // Attempt sync read
      try {
        const storedValue = storage.getItem(options.name);

        if (storedValue instanceof Promise) {
          void storedValue.catch((error) => options.onError?.(error));
          return {
            ...baseSnapshot,
            _persistEvents: [],
            _persistCheckpoint: null,
            _persist: { hydrated: false },
            [PERSIST_INTERNALS]: internals
          };
        }

        if (storedValue === null) {
          return {
            ...baseSnapshot,
            _persistEvents: [],
            _persistCheckpoint: null,
            _persist: { hydrated: true },
            [PERSIST_INTERNALS]: internals
          };
        }

        const parsed = deserializeValue(options, storedValue);
        const events = migrateIfNeeded(options, parsed.events, parsed.version);
        const checkpointSnapshot = parsed.checkpoint
          ? { ...baseSnapshot, context: parsed.checkpoint }
          : baseSnapshot;
        const replayedSnapshot = replayEvents(checkpointSnapshot, events);

        return {
          ...replayedSnapshot,
          _persistEvents: events,
          _persistCheckpoint: parsed.checkpoint ?? null,
          _persist: { hydrated: true },
          [PERSIST_INTERNALS]: internals
        };
      } catch (err) {
        options.onError?.(err);
        return {
          ...baseSnapshot,
          _persistEvents: [],
          _persistCheckpoint: null,
          _persist: { hydrated: true },
          [PERSIST_INTERNALS]: internals
        };
      }
    },

    transition: (snapshot, event) => {
      // Internal rehydrate event
      if (event.type === PERSIST_REHYDRATE_EVENT_TYPE) {
        const rawState = event.state as string | null | undefined;

        if (!rawState) {
          return [
            {
              ...snapshot,
              _persistEvents: snapshot._persistEvents ?? [],
              _persistCheckpoint: snapshot._persistCheckpoint ?? null,
              _persist: { ...snapshot._persist, hydrated: true }
            },
            []
          ];
        }

        try {
          const parsed = deserializeValue(options, rawState);
          const events = migrateIfNeeded(
            options,
            parsed.events,
            parsed.version
          );
          const baseSnapshot = logic.getInitialSnapshot();
          const checkpointSnapshot = parsed.checkpoint
            ? { ...baseSnapshot, context: parsed.checkpoint }
            : baseSnapshot;
          const replayedSnapshot = replayEvents(checkpointSnapshot, events);

          return [
            {
              ...replayedSnapshot,
              [PERSIST_REVISION]: snapshot[PERSIST_REVISION],
              [PERSIST_HISTORY_VERSION]: snapshot[PERSIST_HISTORY_VERSION],
              _persistEvents: events,
              _persistCheckpoint: parsed.checkpoint ?? null,
              _persist: { ...snapshot._persist, hydrated: true },
              [PERSIST_INTERNALS]: internals
            },
            []
          ];
        } catch (err) {
          options.onError?.(err);
          return [
            {
              ...snapshot,
              _persistEvents: snapshot._persistEvents ?? [],
              _persistCheckpoint: snapshot._persistCheckpoint ?? null,
              _persist: { ...snapshot._persist, hydrated: true }
            },
            []
          ];
        }
      }

      // Delegate to wrapped logic
      const [nextSnapshot, effects] = logic.transition(snapshot, event);
      let prevEvents: TEvent[] = snapshot._persistEvents ?? [];
      let prevCheckpoint: unknown = snapshot._persistCheckpoint ?? null;
      const historyVersion = internals.historyVersion;
      const snapshotHistoryVersion = snapshot[PERSIST_HISTORY_VERSION] ?? 0;
      const hydrated = snapshot._persist?.hydrated;
      if (hydrated && historyVersion !== snapshotHistoryVersion) {
        // Only a committed, hydrated snapshot adopts the new history. Pure
        // evaluations leave the live snapshot unchanged; pre-hydration events
        // become part of the checkpoint when hydration finishes.
        prevEvents = [];
        prevCheckpoint = snapshot.context;
      }

      const revision = (snapshot[PERSIST_REVISION] ?? 0) + 1;
      const persistMeta = snapshot._persist ?? { hydrated: false };

      // Don't write to storage until hydrated
      if (!persistMeta.hydrated) {
        return [
          {
            ...nextSnapshot,
            [PERSIST_REVISION]: revision,
            [PERSIST_HISTORY_VERSION]: snapshotHistoryVersion,
            _persistEvents: prevEvents,
            _persistCheckpoint: prevCheckpoint,
            _persist: persistMeta,
            [PERSIST_INTERNALS]: internals
          },
          effects
        ];
      }

      // Append event to persisted list
      let nextEvents = [...prevEvents, event as TEvent];
      let nextCheckpoint = prevCheckpoint;

      if (nextEvents.length > maxEvents) {
        // Compute checkpoint by replaying dropped events from previous checkpoint
        const droppedEvents = nextEvents.slice(0, -maxEvents);
        const baseSnapshot = logic.getInitialSnapshot();
        const checkpointBase = prevCheckpoint
          ? { ...baseSnapshot, context: prevCheckpoint }
          : baseSnapshot;
        const checkpointSnapshot = replayEvents(checkpointBase, droppedEvents);
        nextCheckpoint = checkpointSnapshot.context;
        nextEvents = nextEvents.slice(-maxEvents);
      }

      const snapshotWithEvents = {
        ...nextSnapshot,
        [PERSIST_REVISION]: revision,
        [PERSIST_HISTORY_VERSION]: historyVersion,
        _persistEvents: nextEvents,
        _persistCheckpoint: nextCheckpoint,
        _persist: persistMeta,
        [PERSIST_INTERNALS]: internals
      };

      const persistEffect = () => {
        if (
          revision <= internals.lastScheduledRevision ||
          historyVersion !== internals.historyVersion
        )
          return;
        internals.lastScheduledRevision = revision;
        if (throttleMs > 0) {
          internals.pendingEvents = nextEvents;
          internals.pendingCheckpoint = nextCheckpoint;
          if (internals.flushTimeoutId === null) {
            internals.flushTimeoutId = setTimeout(() => {
              void internals.flush();
            }, throttleMs);
          }
        } else {
          void writeEventsToStorage(internals, nextEvents, nextCheckpoint);
        }
      };
      return [snapshotWithEvents, [persistEffect, ...effects]];
    }
  };

  return enhancedLogic;
}

// Dispatch to the right strategy
function persistFromLogic<
  TContext extends StoreContext,
  TEvent extends EventObject,
  TEmitted extends EventObject
>(
  logic: StoreLogic<StoreSnapshot<TContext>, TEvent, TEmitted>,
  options: PersistOptions<TContext, TEvent>
): StoreLogic<StoreSnapshot<TContext>, TEvent, TEmitted> {
  if (isEventStrategy(options)) {
    return persistEventFromLogic(
      logic,
      options as PersistEventOptions<TContext, TEvent>
    );
  }
  return persistSnapshotFromLogic(
    logic,
    options as PersistSnapshotOptions<TContext, TEvent>
  );
}

// Public API

/**
 * Creates a store extension that persists context to storage.
 *
 * @example
 *
 * ```ts
 * import { persist } from '@xstate/store/persist';
 *
 * const store = createStore({
 *   context: { count: 0 },
 *   on: { inc: (ctx) => ({ count: ctx.count + 1 }) }
 * }).with(persist({ name: 'my-store' }));
 * ```
 *
 * @example
 *
 * ```ts
 * // Throttled writes with callbacks
 * const store = createStore({
 *   context: { count: 0 },
 *   on: { inc: (ctx) => ({ count: ctx.count + 1 }) }
 * }).with(
 *   persist({
 *     name: 'my-store',
 *     throttle: 1000,
 *     onDone: (ctx) => console.log('Persisted:', ctx),
 *     onError: (err) => console.error('Persist failed:', err)
 *   })
 * );
 * ```
 *
 * @example
 *
 * ```ts
 * // Async storage with manual rehydration
 * import {
 *   persist,
 *   rehydrateStore,
 *   createJSONStorage
 * } from '@xstate/store/persist';
 *
 * const store = createStore({
 *   context: { count: 0 },
 *   on: { inc: (ctx) => ({ count: ctx.count + 1 }) }
 * }).with(
 *   persist({
 *     name: 'my-store',
 *     storage: createJSONStorage(() => AsyncStorage),
 *     skipHydration: true
 *   })
 * );
 *
 * await rehydrateStore(store);
 * ```
 */
export function persist<
  TContext extends StoreContext,
  TEventPayloadMap extends EventPayloadMap,
  TEmitted extends EventObject
>(
  options: PersistOptions<NoInfer<TContext>>
): StoreExtension<TContext, TEventPayloadMap, {}, TEmitted> {
  return (logic: any) => persistFromLogic(logic, options);
}

/**
 * Creates a storage adapter with error handling and SSR safety.
 *
 * @example
 *
 * ```ts
 * import { createJSONStorage } from '@xstate/store/persist';
 *
 * // Safe for SSR — returns noop storage if localStorage is unavailable
 * const storage = createJSONStorage(() => localStorage);
 *
 * // Async storage (React Native)
 * const asyncStorage = createJSONStorage(() => AsyncStorage);
 * ```
 */
export function createJSONStorage(
  getStorage: () => StateStorage
): StateStorage {
  let storage: StateStorage | undefined;
  try {
    storage = getStorage();
  } catch {
    return noopStorage;
  }

  return {
    getItem: (name) => {
      try {
        const result = storage?.getItem(name);

        if (result instanceof Promise) {
          return result.catch(() => null);
        }

        return result ?? null;
      } catch {
        return null;
      }
    },
    setItem: (name, value) => {
      try {
        const result = storage?.setItem(name, value);

        if (result instanceof Promise) {
          return result.catch(() => {});
        }

        return result;
      } catch {
        // Swallow write errors (quota exceeded, etc.)
      }
    },
    removeItem: (name) => {
      try {
        const result = storage?.removeItem(name);

        if (result instanceof Promise) {
          return result.catch(() => {});
        }

        return result;
      } catch {
        // Swallow errors
      }
    }
  };
}

/**
 * Removes persisted data from storage for a store that uses the `persist`
 * extension, without resetting its live context. With the event strategy,
 * the next hydrated event starts a new history from the current context.
 *
 * @example
 *
 * ```ts
 * import { clearStorage } from '@xstate/store/persist';
 *
 * clearStorage(store);
 * ```
 */
function getPersistInternals(
  store: { getSnapshot: () => any },
  fnName: string
): PersistInternals<any> {
  const internals = store.getSnapshot()?.[PERSIST_INTERNALS] as
    | PersistInternals<any>
    | undefined;
  if (!internals) {
    throw new Error(`${fnName}: store does not have a persist extension`);
  }
  return internals;
}

export function clearStorage(store: {
  getSnapshot: () => any;
}): void | Promise<void> {
  const internals = getPersistInternals(store, 'clearStorage');
  if (internals.flushTimeoutId !== null) {
    clearTimeout(internals.flushTimeoutId);
    internals.flushTimeoutId = null;
  }
  internals.pendingContext = null;
  internals.pendingEvents = null;
  internals.pendingCheckpoint = null;
  if (isEventStrategy(internals.options)) {
    internals.historyVersion++;
  }
  return enqueueWrite(internals, () =>
    internals.storage.removeItem(internals.options.name)
  );
}

/**
 * Flushes pending throttled updates and waits for already queued async writes.
 * Also waits for writes queued by events sent from `onDone` callbacks.
 * Synchronous storage writes complete before this function returns.
 *
 * @example
 *
 * ```ts
 * import { flushStorage } from '@xstate/store/persist';
 *
 * // Force write before page unload
 * window.addEventListener('beforeunload', () => {
 *   flushStorage(store);
 * });
 * ```
 */
export function flushStorage(store: {
  getSnapshot: () => any;
}): void | Promise<void> {
  return drain(getPersistInternals(store, 'flushStorage'));
}

// Callbacks such as `onDone` may send events that queue more writes; wait
// until the queue stays empty.
function drain(internals: PersistInternals<any>): void | Promise<void> {
  const result = internals.flush();
  if (result instanceof Promise) {
    return result.then(() => drain(internals));
  }
}

/**
 * Returns whether the store has been hydrated from storage.
 *
 * @example
 *
 * ```ts
 * import { isHydrated } from '@xstate/store/persist';
 *
 * if (isHydrated(store)) {
 *   // Safe to read persisted state
 * }
 * ```
 */
export function isHydrated(store: { getSnapshot: () => any }): boolean {
  return store.getSnapshot()?._persist?.hydrated === true;
}

/**
 * Reads persisted state from (potentially async) storage and rehydrates the
 * store. Use this for async storage adapters or when `skipHydration` is
 * `true`.
 *
 * @example
 *
 * ```ts
 * import { rehydrateStore } from '@xstate/store/persist';
 *
 * const store = createStore({ ... }).with(persist({
 *   name: 'my-store',
 *   storage: createJSONStorage(() => AsyncStorage),
 *   skipHydration: true
 * }));
 *
 * await rehydrateStore(store);
 * ```
 */
export async function rehydrateStore(store: {
  getSnapshot: () => any;
  send: (event: any) => void;
}): Promise<void> {
  const internals = getPersistInternals(store, 'rehydrateStore');
  const data = await internals.storage.getItem(internals.options.name);
  store.send({ type: PERSIST_REHYDRATE_EVENT_TYPE, state: data });
}

/** Options for `createBroadcastStorage(...)`. */
interface BroadcastStorageOptions {
  /** BroadcastChannel name. Defaults to `"xstate-store"`. */
  channel?: string;
}

/** Storage adapter returned by `createBroadcastStorage(...)`. */
type BroadcastStorage = StateStorage & {
  /** Channel used to announce writes to other same-origin contexts. */
  readonly channel: InstanceType<typeof BroadcastChannel>;
};

function assertBroadcastChannelAvailable(): void {
  if (typeof BroadcastChannel === 'undefined') {
    throw new Error(
      'createBroadcastStorage: BroadcastChannel is not available in this environment'
    );
  }
}

/**
 * Wraps a storage adapter so writes are announced across same-origin tabs.
 *
 * Pair with `subscribeToBroadcastStorage(...)` on persisted stores that should
 * rehydrate when another tab writes to the same storage key.
 */
export function createBroadcastStorage(
  baseStorage: StateStorage,
  options?: BroadcastStorageOptions
): BroadcastStorage {
  assertBroadcastChannelAvailable();

  const channel = new BroadcastChannel(options?.channel ?? 'xstate-store');

  return {
    channel,
    getItem: (name) => baseStorage.getItem(name),
    setItem: (name, value) => {
      const result = baseStorage.setItem(name, value);
      const broadcast = () => {
        channel.postMessage({ type: 'xstate-store-update', name });
      };

      if (result instanceof Promise) {
        return result.then(broadcast);
      }

      broadcast();
      return result;
    },
    removeItem: (name) => baseStorage.removeItem(name)
  };
}

/**
 * Subscribes a persisted store to broadcast storage updates.
 *
 * Returns an unsubscribe function that closes the broadcast listener.
 */
export function subscribeToBroadcastStorage(store: {
  getSnapshot: () => any;
  send: (event: any) => void;
}): () => void {
  const internals = getPersistInternals(store, 'subscribeToBroadcastStorage');

  const channel = (internals.storage as Partial<BroadcastStorage>).channel;

  if (
    typeof BroadcastChannel === 'undefined' ||
    !(channel instanceof BroadcastChannel)
  ) {
    throw new Error(
      'subscribeToBroadcastStorage: store storage must be wrapped with createBroadcastStorage()'
    );
  }

  const storeName = internals.options.name;
  const handler = (event: MessageEvent) => {
    const data = event.data;

    if (
      data &&
      data.type === 'xstate-store-update' &&
      data.name === storeName
    ) {
      rehydrateStore(store).catch((error) => {
        internals.options.onError?.(error);
      });
    }
  };

  channel.addEventListener('message', handler);

  return () => {
    channel.removeEventListener('message', handler);
  };
}
