import {
  AnyStoreLogic,
  EventObject,
  EventPayloadMap,
  StoreContext,
  StoreExtension,
  StoreLogic,
  StoreSnapshot
} from './types.ts';
import {
  assertNoInternalEventTypeCollisions,
  createTransitionResult,
  PERSIST_INTERNALS,
  PERSIST_REVISION,
  PERSIST_REDO,
  PERSIST_REHYDRATE_EVENT_TYPE
} from './store.ts';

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
  /**
   * Context keys whose value is `undefined`. JSON omits these keys from
   * `context`, so they are listed here to be restored on hydration.
   */
  undefinedKeys?: string[];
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
const PERSIST_HISTORY_VERSION: unique symbol = Symbol(
  'xstate-store-persist-history-version'
);
const PERSIST_UPDATE_PENDING_WRITE: unique symbol = Symbol(
  'xstate-store-persist-update-pending-write'
);

interface PersistInternals<TContext, TEvent extends EventObject = EventObject> {
  options: PersistOptions<TContext, TEvent>;
  storage: StateStorage;
  pendingContext: Partial<TContext> | null;
  /**
   * The value this store last read from or wrote to storage. Undefined while
   * storage was empty, null after `clearStorage`.
   */
  lastStored?: string | null;
  latestRead?: object;
  /** Whether a read value has the same data as `lastStored` (snapshots only). */
  isUnchanged?: (raw: string) => boolean;
  pendingEvents: TEvent[] | null;
  pendingCheckpoint: unknown;
  flushTimeoutId: ReturnType<typeof setTimeout> | null;
  pendingWrite: Promise<void> | null;
  lastScheduledRevision: number;
  /** Incremented by `clearStorage`; committed snapshots track their history. */
  historyVersion: number;
  flush: () => void | Promise<void>;
}

// Context before stored data is applied, read by `reset`
const PERSIST_DEFAULT_CONTEXT = Symbol.for('xstate-store-default-context');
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

// A custom codec may restore cyclic structures.
function isEqual(
  a: any,
  b: any,
  seen = new WeakMap<object, WeakSet<object>>()
): boolean {
  if (Object.is(a, b)) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  const prototype = Object.getPrototypeOf(a);
  if (prototype !== Object.getPrototypeOf(b)) return false;
  if (a instanceof Date) return a.getTime() === b.getTime();
  const matches = seen.get(a);
  if (matches?.has(b)) return true;
  if (matches) matches.add(b);
  else seen.set(a, new WeakSet([b]));
  if (a instanceof Map || a instanceof Set)
    return isEqual([...a], [...b], seen);
  if (Array.isArray(a) ? a.length !== b.length : prototype !== Object.prototype)
    return false;
  try {
    return (
      Object.keys(a).length === Object.keys(b).length &&
      Object.keys(a).every(
        (key) => Object.hasOwn(b, key) && isEqual(a[key], b[key], seen)
      )
    );
  } catch {
    return false;
  }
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
          .then(() => {
            internals.lastStored = serialized;
            return options.onDone?.(donePayload);
          })
          .catch((err) => options.onError?.(err));
      }

      internals.lastStored = serialized;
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
  const value: PersistStorageValue<TContext> = {
    context: contextToPersist,
    version: options.version ?? 0
  };
  // A key that only `pick` sets to `undefined` is not listed.
  const undefinedKeys = Object.keys(contextToPersist as object).filter(
    (key) =>
      contextToPersist[key as keyof TContext] === undefined &&
      Object.hasOwn(context as object, key) &&
      context[key as keyof TContext] === undefined
  );
  if (undefinedKeys.length) {
    value.undefinedKeys = undefinedKeys;
  }

  return writeToStorage(internals, value, contextToPersist);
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

// Undefined means hydration is deferred. Null means the read completed
// without a value, so subsequent changes can be persisted.
function readInitialState(internals: PersistInternals<any, any>) {
  const { options, storage } = internals;
  if (options.skipHydration) return undefined;
  try {
    const value = storage.getItem(options.name);
    if (!(value instanceof Promise)) {
      internals.lastStored ??= value ?? undefined;
      return value;
    }
    void value.catch((error) => options.onError?.(error));
  } catch (error) {
    options.onError?.(error);
    return null;
  }
}

function scheduleFlush(
  internals: PersistInternals<any, any>,
  throttleMs: number
) {
  if (internals.flushTimeoutId === null) {
    internals.flushTimeoutId = setTimeout(() => {
      void internals.flush();
    }, throttleMs);
  }
}

function persistSnapshotFromLogic<
  TContext extends StoreContext,
  TEvent extends EventObject,
  TEmitted extends EventObject
>(
  logic: StoreLogic<StoreSnapshot<TContext>, TEvent, TEmitted>,
  options: PersistSnapshotOptions<TContext, TEvent>
): StoreLogic<StoreSnapshot<TContext>, TEvent, TEmitted> {
  const internals = createInternals(options);
  const throttleMs = options.throttle ?? 0;

  function restoreContext(raw: string, snapshot: StoreSnapshot<TContext>) {
    try {
      const parsed = deserializeValue(options, raw);
      let persistedContext = parsed.context;
      if (parsed.undefinedKeys?.length) {
        // A custom serializer can store these keys itself, so `context` wins.
        persistedContext = {
          ...Object.fromEntries(
            parsed.undefinedKeys.map((key) => [key, undefined])
          ),
          ...persistedContext
        };
      }
      const persisted = migrateIfNeeded(
        options,
        persistedContext,
        parsed.version
      );
      return mergeContext(options, persisted, snapshot.context);
    } catch (error) {
      options.onError?.(error);
      return undefined;
    }
  }

  // The context as it would be read back after writing it
  function comparisonContext(context: Partial<TContext>, keys?: string[]) {
    if (!keys?.length) return context;
    return {
      ...Object.fromEntries(keys.map((key) => [key, undefined])),
      ...context
    };
  }

  function readBack(context: TContext) {
    const { pick, version = 0 } = options;
    const selected = pick ? pick(context) : context;
    const cleared = Object.keys(selected).filter(
      (key) =>
        selected[key] === undefined &&
        Object.hasOwn(context, key) &&
        context[key] === undefined
    );
    const decoded = deserializeValue(
      options,
      serializeValue(options, { context: selected, version })
    );
    return comparisonContext(decoded.context, cleared);
  }

  // The stored context in the shape of the current version
  function readStored(raw: string) {
    const { migrate, version = 0 } = options;
    const stored = deserializeValue(options, raw);
    const context = comparisonContext(
      stored.context,
      (stored as { undefinedKeys?: string[] }).undefinedKeys
    );
    return migrate && stored.version !== version
      ? readBack(migrate(context, stored.version))
      : context;
  }

  // Whether writing the context would leave the stored data as it is
  function isStored(context: TContext, raw: string) {
    try {
      // Read again, because `merge` may have changed the first copy
      return isEqual(readBack(context), readStored(raw));
    } catch {
      return false;
    }
  }

  internals.isUnchanged = (raw) => {
    const { lastStored } = internals;
    if (lastStored === raw) return true;
    if (lastStored === null) return false;
    if (lastStored === undefined) {
      return isStored(logic.getInitialSnapshot().context, raw);
    }
    try {
      return isEqual(readStored(lastStored), readStored(raw));
    } catch {
      return false;
    }
  };

  const enhancedLogic: AnyStoreLogic = {
    ...logic,
    eventTypes: logic.eventTypes,
    getInitialSnapshot: () => {
      const base = logic.getInitialSnapshot();
      const raw = readInitialState(internals);
      const restored = raw == null ? undefined : restoreContext(raw, base);
      return {
        [PERSIST_DEFAULT_CONTEXT]: base.context,
        ...base,
        context: restored ?? base.context,
        _persist: { hydrated: raw !== undefined },
        [PERSIST_INTERNALS]: internals
      };
    },

    transition: (snapshot, event) => {
      if (event.type === PERSIST_REHYDRATE_EVENT_TYPE) {
        const restored = event.state
          ? restoreContext(event.state, snapshot)
          : undefined;
        const revision = internals.lastScheduledRevision;
        // A throttled write from before this read would overwrite newer data.
        // Write only what the merge kept from this store: writing the stored
        // data back would make other tabs reload it over their own changes.
        const updatePendingWrite = () => {
          if (
            restored &&
            internals.pendingContext &&
            internals.lastScheduledRevision === revision
          ) {
            internals.pendingContext = isStored(restored, event.state)
              ? null
              : restored;
          }
        };
        return [
          {
            ...snapshot,
            context: restored ?? snapshot.context,
            _persist: { ...snapshot._persist, hydrated: true },
            [PERSIST_UPDATE_PENDING_WRITE]: updatePendingWrite
          },
          [updatePendingWrite]
        ];
      }

      // Delegate to wrapped logic
      const result = logic.transition(snapshot, event);
      const [nextSnapshot, effects] = result;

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
        return createTransitionResult(
          snapshotWithMeta,
          effects,
          result._allowed
        );
      }

      // Check filter
      if (options.filter && !options.filter(event as TEvent)) {
        return createTransitionResult(
          snapshotWithMeta,
          effects,
          result._allowed
        );
      }

      // Commit before wrapped effects can trigger another event. Subscribers can
      // already have committed a newer eligible event before effects begin.
      const persistEffect = () => {
        if (revision <= internals.lastScheduledRevision) return;
        internals.lastScheduledRevision = revision;
        if (throttleMs > 0) {
          internals.pendingContext = nextSnapshot.context;
          scheduleFlush(internals, throttleMs);
        } else {
          void writeSnapshotToStorage(internals as any, nextSnapshot.context);
        }
      };
      return createTransitionResult(
        snapshotWithMeta,
        [persistEffect, ...effects],
        result._allowed
      );
    }
  };

  return enhancedLogic;
}

function persistEventFromLogic<
  TContext extends StoreContext,
  TEvent extends EventObject,
  TEmitted extends EventObject
>(
  logic: StoreLogic<StoreSnapshot<TContext>, TEvent, TEmitted>,
  options: PersistEventOptions<TContext, TEvent>
): StoreLogic<StoreSnapshot<TContext>, TEvent, TEmitted> {
  const internals = createInternals(options);
  const throttleMs = options.throttle ?? 0;
  const maxEvents = options.maxEvents ?? Infinity;

  function replayEvents(
    base: StoreSnapshot<TContext>,
    checkpoint: unknown,
    events: TEvent[]
  ) {
    let current = checkpoint
      ? { ...base, context: checkpoint as TContext }
      : base;
    for (const event of events) {
      current = logic.transition(current, event)[0];
    }
    return current;
  }

  function restoreEvents(raw: string, base?: StoreSnapshot<TContext>) {
    try {
      const parsed = deserializeValue(options, raw);
      const events = migrateIfNeeded(options, parsed.events, parsed.version);
      return {
        ...replayEvents(
          base ?? logic.getInitialSnapshot(),
          parsed.checkpoint,
          events
        ),
        _persistEvents: events,
        _persistCheckpoint: parsed.checkpoint ?? null
      };
    } catch (error) {
      options.onError?.(error);
      return undefined;
    }
  }

  const enhancedLogic: AnyStoreLogic = {
    ...logic,
    eventTypes: logic.eventTypes,
    getInitialSnapshot: () => {
      const base = logic.getInitialSnapshot();
      const raw = readInitialState(internals);
      const restored = raw == null ? undefined : restoreEvents(raw, base);
      return {
        [PERSIST_DEFAULT_CONTEXT]: base.context,
        ...(restored ?? base),
        _persistEvents: restored?._persistEvents ?? [],
        _persistCheckpoint: restored?._persistCheckpoint ?? null,
        _persist: { hydrated: raw !== undefined },
        [PERSIST_INTERNALS]: internals
      };
    },

    transition: (snapshot, event) => {
      if (event.type === PERSIST_REHYDRATE_EVENT_TYPE) {
        const restored = event.state ? restoreEvents(event.state) : undefined;
        const _persist = { ...snapshot._persist, hydrated: true };
        if (!restored) {
          return [
            {
              ...snapshot,
              _persistEvents: snapshot._persistEvents ?? [],
              _persistCheckpoint: snapshot._persistCheckpoint ?? null,
              _persist
            },
            []
          ];
        }
        const revision = internals.lastScheduledRevision;
        // A throttled write from before this read would overwrite newer data
        const dropPendingWrite = () => {
          if (internals.lastScheduledRevision === revision) {
            internals.pendingEvents = null;
            internals.pendingCheckpoint = null;
          }
        };
        return [
          {
            ...restored,
            [PERSIST_REVISION]: snapshot[PERSIST_REVISION],
            [PERSIST_HISTORY_VERSION]: snapshot[PERSIST_HISTORY_VERSION],
            _persist,
            [PERSIST_INTERNALS]: internals,
            [PERSIST_UPDATE_PENDING_WRITE]: dropPendingWrite
          },
          [dropPendingWrite]
        ];
      }

      const redo = snapshot[PERSIST_REDO];
      if (redo) {
        snapshot = { ...snapshot };
        delete snapshot[PERSIST_REDO];
      }
      // Delegate to wrapped logic
      const result = logic.transition(snapshot, event);
      const [nextSnapshot, effects] = result;
      if (
        result._allowed === false &&
        nextSnapshot === snapshot &&
        (event.type === 'undo' || event.type === 'redo')
      ) {
        return result;
      }
      // Skipped edits can change the result without clearing the redo stack.
      let synced = redo?.compare(nextSnapshot.context, redo.expected)
        ? redo.history
        : undefined;
      let prevEvents: TEvent[] = snapshot._persistEvents ?? [];
      let prevCheckpoint: unknown = snapshot._persistCheckpoint ?? null;
      const historyVersion = internals.historyVersion;
      const snapshotHistoryVersion = snapshot[PERSIST_HISTORY_VERSION] ?? 0;
      const hydrated = snapshot._persist?.hydrated;
      if (hydrated && historyVersion !== snapshotHistoryVersion) {
        // Only a committed, hydrated snapshot adopts the new history. Pure
        // evaluations leave the live snapshot unchanged; pre-hydration events
        // become part of the checkpoint when hydration finishes.
        synced = undefined;
        prevEvents = [];
        prevCheckpoint = snapshot.context;
      }

      const revision = (snapshot[PERSIST_REVISION] ?? 0) + 1;
      const persistMeta = snapshot._persist ?? { hydrated: false };

      // Append event to persisted list
      let nextEvents = synced
        ? synced._persistEvents
        : [...prevEvents, event as TEvent];
      let nextCheckpoint = synced ? synced._persistCheckpoint : prevCheckpoint;

      // Context checkpoints cannot recreate the undo stack. Fold a history
      // operation into the checkpoint when replay would cross that boundary.
      const hasUndoStack =
        'undoStack' in snapshot || ('past' in snapshot && 'future' in snapshot);
      const isHistoryEvent = ({ type }: EventObject) =>
        hasUndoStack && (type === 'undo' || type === 'redo');
      if (
        (nextEvents.length > maxEvents || nextCheckpoint != null) &&
        isHistoryEvent(event) &&
        nextSnapshot !== snapshot
      ) {
        nextCheckpoint = nextSnapshot.context;
        nextEvents = [];
      } else if (nextEvents.length > maxEvents) {
        // Compute checkpoint by replaying dropped events from previous
        // checkpoint. Undo and redo may need a dropped event, so drop them too.
        let droppedCount = nextEvents.length - maxEvents;
        if (hasUndoStack) {
          for (let i = nextEvents.length - 1; i >= droppedCount; i--) {
            if (isHistoryEvent(nextEvents[i])) {
              droppedCount = i + 1;
              break;
            }
          }
        }
        nextCheckpoint = replayEvents(
          logic.getInitialSnapshot(),
          nextCheckpoint,
          nextEvents.slice(0, droppedCount)
        ).context;
        nextEvents = nextEvents.slice(droppedCount);
      }

      // Don't write to storage until hydrated. These events are saved with the
      // next one, unless hydration restores a stored history.
      if (!persistMeta.hydrated) {
        return createTransitionResult(
          {
            ...nextSnapshot,
            [PERSIST_REVISION]: revision,
            [PERSIST_HISTORY_VERSION]: snapshotHistoryVersion,
            _persistEvents: nextEvents,
            _persistCheckpoint: nextCheckpoint,
            _persist: persistMeta,
            [PERSIST_INTERNALS]: internals
          },
          effects,
          result._allowed
        );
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
          scheduleFlush(internals, throttleMs);
        } else {
          void writeEventsToStorage(internals, nextEvents, nextCheckpoint);
        }
      };
      return createTransitionResult(
        snapshotWithEvents,
        [persistEffect, ...effects],
        result._allowed
      );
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
  assertNoInternalEventTypeCollisions(
    logic.eventTypes,
    [PERSIST_REHYDRATE_EVENT_TYPE],
    'persist'
  );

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
  internals.lastStored = null;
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
  const internals = getPersistInternals(store, 'flushStorage');
  // Subscribers run before effects, so a rehydration may not have updated the
  // pending write yet
  store.getSnapshot()[PERSIST_UPDATE_PENDING_WRITE]?.();
  return drain(internals);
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
export function rehydrateStore(store: {
  getSnapshot: () => any;
  send: (event: any) => void;
}): Promise<void> {
  return readAndRehydrate(store);
}

async function readAndRehydrate(
  store: { getSnapshot: () => any; send: (event: any) => void },
  fromBroadcast?: boolean
): Promise<void> {
  const internals = getPersistInternals(store, 'rehydrateStore');
  const { options, storage } = internals;
  const { merge, pick = (context: any) => context } =
    options as PersistSnapshotOptions;
  const { lastStored, lastScheduledRevision: revision } = internals;
  const { context } = store.getSnapshot();
  const read = (internals.latestRead = {});
  const data = await storage.getItem(options.name);
  if (read !== internals.latestRead) return;
  // Another tab may save without changing the data. Keep a pending change then.
  const keepPending =
    fromBroadcast &&
    data &&
    internals.pendingContext &&
    internals.isUnchanged?.(data);
  // A write that finished during the read is newer
  if (internals.lastStored === lastStored) {
    internals.lastStored = data ?? undefined;
  }
  if (keepPending) return;
  if (
    !merge &&
    internals.lastScheduledRevision !== revision &&
    !isEqual(pick(context), pick(store.getSnapshot().context))
  ) {
    // A change saved during the read is newer than the data that was read
    return;
  }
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
  const rehydrateStore = (source: typeof store) =>
    readAndRehydrate(source, true);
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
