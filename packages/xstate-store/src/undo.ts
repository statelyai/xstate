import {
  AnyStoreLogic,
  EnqueueObject,
  EventObject,
  EventPayloadMap,
  ExtractEvents,
  StoreEffect,
  StoreContext,
  StoreExtension,
  StoreLogic,
  StoreSnapshot
} from './types.ts';
import {
  appendInternalEventTypes,
  createEnqueueObject,
  createTransitionResult,
  START_SNAPSHOT,
  PERSIST_INTERNALS,
  PERSIST_REVISION,
  PERSIST_REDO,
  PERSIST_REHYDRATE_EVENT_TYPE
} from './store.ts';

interface UndoRedoEventOptions<
  TContext extends StoreContext,
  TEvent extends EventObject
> {
  /** A function that returns the transaction ID of an event. */
  getTransactionId?: (
    event: TEvent,
    snapshot: StoreSnapshot<TContext>
  ) => string | null | undefined;
  /**
   * A function that returns whether an event should be skipped during
   * undo/redo. Skipped events are not stored in history and are not replayed
   * during undo/redo.
   */
  skipEvent?: (event: TEvent, snapshot: StoreSnapshot<TContext>) => boolean;
}

interface UndoRedoSnapshotOptions<
  TContext extends StoreContext,
  TEvent extends EventObject,
  TEmitted extends EventObject,
  TEventPayloadMap extends EventPayloadMap
> {
  /** A function that returns the transaction ID of an event. */
  getTransactionId?: (
    event: TEvent,
    snapshot: StoreSnapshot<TContext>
  ) => string | null | undefined;
  /**
   * A function that returns whether a snapshot should be skipped during
   * undo/redo. Skipped events don't save snapshots to history.
   */
  skipEvent?: (event: TEvent, snapshot: StoreSnapshot<TContext>) => boolean;
  /** Maximum number of snapshots to keep in history. Defaults to Infinity. */
  historyLimit?: number;
  /**
   * A function to compare snapshots for equality. When true, the new snapshot
   * will not be added to history. Useful for avoiding duplicate snapshots.
   */
  compare?: (
    pastSnapshot: StoreSnapshot<TContext>,
    currentSnapshot: StoreSnapshot<TContext>
  ) => boolean;
  /** Customizes the context restored by snapshot-based undo/redo. */
  restore?: (
    args: {
      current: TContext;
      next: TContext;
      direction: 'undo' | 'redo';
    },
    enqueue: EnqueueObject<TContext, TEmitted, TEventPayloadMap>
  ) => TContext;
}

type UndoRedoStrategyOptions<
  TContext extends StoreContext,
  TEvent extends EventObject,
  TEmitted extends EventObject,
  TEventPayloadMap extends EventPayloadMap
> =
  | ({
      strategy?: 'event';
    } & UndoRedoEventOptions<TContext, TEvent>)
  | ({
      strategy: 'snapshot';
    } & UndoRedoSnapshotOptions<TContext, TEvent, TEmitted, TEventPayloadMap>);

// Rehydration recreates plain data. Compare object keys by name and array
// entries by index. A JSON round trip drops object properties that are
// `undefined`, so those count as missing. Cycles and non-JSON objects require
// the same reference.
function isSameData(a: unknown, b: unknown): boolean {
  try {
    return equalData(a, b, new Set(), new Map());
  } catch {
    // A custom storage adapter may return an object that cannot be inspected.
    return false;
  }
}

function definedKeys(value: object): string[] {
  const keys = Object.keys(value);
  return Array.isArray(value)
    ? keys
    : keys.filter((key) => Reflect.get(value, key) !== undefined);
}

function equalData(
  a: unknown,
  b: unknown,
  ancestors: Set<object>,
  // Pairs already found equal, so shared objects are compared once
  equalPairs: Map<object, Set<object>>
): boolean {
  if (Object.is(a, b)) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
  } else if (
    Object.getPrototypeOf(a) !== Object.prototype ||
    Object.getPrototypeOf(b) !== Object.prototype
  ) {
    return false;
  }

  if (ancestors.has(a)) return false;
  const equalToA = equalPairs.get(a);
  if (equalToA?.has(b)) return true;
  const keys = definedKeys(a);
  if (keys.length !== definedKeys(b).length) return false;
  ancestors.add(a);
  const same = keys.every(
    (key) =>
      Object.hasOwn(b, key) &&
      equalData(Reflect.get(a, key), Reflect.get(b, key), ancestors, equalPairs)
  );
  ancestors.delete(a);
  if (same) {
    if (equalToA) equalToA.add(b);
    else equalPairs.set(a, new Set([b]));
  }
  return same;
}

function pickSnapshot(snapshot: any): any {
  return {
    status: snapshot.status,
    context: snapshot.context,
    output: snapshot.output,
    error: snapshot.error
  };
}

// Internal: create undo/redo logic from existing logic (for .with() pattern)
function undoRedoFromLogic<
  TContext extends StoreContext,
  TEvent extends EventObject,
  TEmitted extends EventObject,
  TEventPayloadMap extends EventPayloadMap
>(
  logic: StoreLogic<StoreSnapshot<TContext>, TEvent, TEmitted>,
  options?: UndoRedoStrategyOptions<
    TContext,
    TEvent,
    TEmitted,
    TEventPayloadMap
  >
): StoreLogic<
  StoreSnapshot<TContext>,
  TEvent | { type: 'undo' } | { type: 'redo' },
  TEmitted
> {
  const eventTypes = appendInternalEventTypes(
    logic.eventTypes,
    ['undo', 'redo'],
    'undoRedo'
  );

  if (options?.strategy === 'snapshot') {
    const historyLimit = options.historyLimit ?? Infinity;
    function trimHistory(past: unknown[]) {
      const excess = past.length - historyLimit;
      if (excess > 0) past.splice(0, excess);
    }

    const restore = (
      snapshot: any,
      historicalSnapshot: StoreSnapshot<TContext>,
      direction: 'undo' | 'redo',
      past: any[],
      future: any[]
    ): [any, StoreEffect<TEmitted>[]] => {
      if (!options.restore) {
        return [{ ...snapshot, ...historicalSnapshot, past, future }, []];
      }

      const effects: StoreEffect<TEmitted>[] = [];
      const triggeredEvents: EventObject[] = [];
      const enqueue = createEnqueueObject<TEmitted>(effects, (event) => {
        triggeredEvents.push(event);
      }) as EnqueueObject<TContext, TEmitted, TEventPayloadMap>;
      let triggeredSnapshot = {
        ...snapshot,
        ...historicalSnapshot,
        context: options.restore(
          {
            current: snapshot.context,
            next: historicalSnapshot.context,
            direction
          },
          enqueue
        )
      };

      for (const triggeredEvent of triggeredEvents) {
        const [nextTriggeredSnapshot, triggeredEffects] = logic.transition(
          triggeredSnapshot,
          triggeredEvent as TEvent
        );
        triggeredSnapshot = nextTriggeredSnapshot;
        effects.push(...triggeredEffects);
      }

      return [
        {
          ...triggeredSnapshot,
          past,
          future
        },
        effects
      ];
    };

    // Snapshot strategy
    const enhancedLogic: AnyStoreLogic = {
      ...logic,
      eventTypes,
      getInitialSnapshot: () => ({
        ...logic.getInitialSnapshot(),
        past: [],
        future: []
      }),
      transition: (snapshot, event) => {
        if (event.type === 'undo' || event.type === 'redo') {
          const undo = event.type === 'undo';
          const source = undo ? snapshot.past : snapshot.future;
          if (!source.length) {
            return createTransitionResult(snapshot, [], false);
          }

          // Restore the far end of the transaction and save the current
          // snapshot on the opposite stack. Only undefined means ungrouped.
          let index = undo ? source.length - 1 : 0;
          const { transactionId } = source[index];
          const step = undo ? -1 : 1;
          while (
            transactionId !== undefined &&
            source[index + step]?.transactionId === transactionId
          ) {
            index += step;
          }
          const past = snapshot.past.slice(0, undo ? index : undefined);
          const future = snapshot.future.slice(undo ? 0 : index + 1);
          const current = { snapshot: pickSnapshot(snapshot), transactionId };
          if (undo) {
            future.unshift(current);
          } else {
            past.push(current);
            trimHistory(past);
          }
          return restore(
            snapshot,
            source[index].snapshot,
            event.type,
            past,
            future
          );
        }

        const result = logic.transition(snapshot, event);
        const [state, effects] = result;

        if (
          event.type === PERSIST_REHYDRATE_EVENT_TYPE &&
          snapshot[PERSIST_INTERNALS]
        ) {
          // Keep the history unless storage held different data
          const loaded = !isSameData(state.context, snapshot.context);
          return [
            {
              ...state,
              past: loaded ? [] : snapshot.past,
              future: loaded ? [] : snapshot.future
            },
            effects
          ];
        }

        const isEventSkipped = options?.skipEvent?.(event as TEvent, snapshot);

        if (isEventSkipped) {
          return createTransitionResult(
            { ...state, past: snapshot.past, future: snapshot.future },
            effects,
            result._allowed
          );
        }

        const currentSnapshot = pickSnapshot(snapshot);

        const lastPastSnapshot =
          snapshot.past[snapshot.past.length - 1]?.snapshot;
        const isEqual =
          lastPastSnapshot &&
          options?.compare?.(lastPastSnapshot, currentSnapshot);

        if (isEqual) {
          return createTransitionResult(
            { ...state, past: snapshot.past, future: [] },
            effects,
            result._allowed
          );
        }

        const past = snapshot.past.slice();
        past.push({
          snapshot: currentSnapshot,
          transactionId:
            options?.getTransactionId?.(event as TEvent, snapshot) ?? undefined
        });

        trimHistory(past);
        return createTransitionResult(
          { ...state, past, future: [] },
          effects,
          result._allowed
        );
      }
    };
    return enhancedLogic;
  }

  // Event strategy (default)
  type UndoEventItem = { event: TEvent; transactionId?: string | null };
  const enhancedLogic: AnyStoreLogic = {
    ...logic,
    eventTypes,
    getInitialSnapshot: () => {
      const startSnapshot = logic.getInitialSnapshot();
      return {
        ...startSnapshot,
        events: [] as UndoEventItem[],
        undoStack: [] as UndoEventItem[],
        [START_SNAPSHOT]: startSnapshot
      };
    },
    transition: (snapshot, event) => {
      const startSnapshot = snapshot[START_SNAPSHOT];
      if (event.type === 'undo') {
        if (!snapshot.events.length) {
          return createTransitionResult(snapshot, [], false);
        }

        const events = snapshot.events.slice();
        const undoStack = snapshot.undoStack.slice();

        const transactionId = events[events.length - 1].transactionId;
        do {
          undoStack.push(events.pop()!);
        } while (
          transactionId !== undefined &&
          events[events.length - 1]?.transactionId === transactionId
        );

        let state = startSnapshot ?? logic.getInitialSnapshot();
        for (let i = 0; i < events.length; i++) {
          state = logic.transition(state, events[i].event)[0];
          const synced = events[i].synced;
          if (synced && isSameData(state.context, synced.expected))
            state = { ...state, ...synced.history };
        }

        // Replay reconstructs the data. The next write follows the live revision.
        if (snapshot[PERSIST_INTERNALS]) {
          state = { ...state, [PERSIST_REVISION]: snapshot[PERSIST_REVISION] };
        }
        return [
          { ...state, events, undoStack, [START_SNAPSHOT]: startSnapshot },
          []
        ];
      }

      if (event.type === 'redo') {
        if (!snapshot.undoStack.length) {
          return createTransitionResult(snapshot, [], false);
        }

        const events = snapshot.events.slice();
        const undoStack = snapshot.undoStack.slice();

        const transactionId = undoStack[undoStack.length - 1].transactionId;
        let state = snapshot;
        const allEffects: StoreEffect<TEmitted>[] = [];
        do {
          const item = undoStack.pop()!;
          events.push(item);
          // Persist must choose the synced history before it creates the write effect.
          const [next, effects] = logic.transition(
            item.synced
              ? {
                  ...state,
                  [PERSIST_REDO]: { ...item.synced, compare: isSameData }
                }
              : state,
            item.event
          );
          state = next;
          allEffects.push(...effects);
        } while (
          transactionId !== undefined &&
          undoStack[undoStack.length - 1]?.transactionId === transactionId
        );

        return [
          { ...state, events, undoStack, [START_SNAPSHOT]: startSnapshot },
          allEffects
        ];
      }

      const result = logic.transition(snapshot, event);
      const [state, effects] = result;

      if (
        event.type === PERSIST_REHYDRATE_EVENT_TYPE &&
        snapshot[PERSIST_INTERNALS]
      ) {
        // Keep the history unless storage held different data
        if (isSameData(state.context, snapshot.context)) {
          let events = snapshot.events;
          let baseline = startSnapshot;
          // The same context can result from a different event sequence.
          // Preserve that sequence when replay reaches this undo position.
          if (
            '_persistEvents' in state &&
            '_persistCheckpoint' in state &&
            (!isSameData(state._persistEvents, snapshot._persistEvents) ||
              !isSameData(
                state._persistCheckpoint,
                snapshot._persistCheckpoint
              ))
          ) {
            const synced = {
              _persistEvents: state._persistEvents,
              _persistCheckpoint: state._persistCheckpoint
            };
            if (events.length) {
              events = events.slice();
              events[events.length - 1] = {
                ...events[events.length - 1],
                synced: { history: synced, expected: state.context }
              };
            } else if (isSameData(startSnapshot?.context, state.context)) {
              baseline = { ...startSnapshot, ...synced };
            }
          }
          return [
            {
              ...state,
              events,
              undoStack: snapshot.undoStack,
              [START_SNAPSHOT]: baseline && {
                ...baseline,
                _persist: (state as any)._persist
              }
            },
            effects
          ];
        }

        const loadedSnapshot = {
          ...state,
          events: [],
          undoStack: [],
          // Don't keep earlier start snapshots alive
          [START_SNAPSHOT]: undefined
        };
        return [
          { ...loadedSnapshot, [START_SNAPSHOT]: loadedSnapshot },
          effects
        ];
      }

      const isEventSkipped = options?.skipEvent?.(event as TEvent, snapshot);
      const events = isEventSkipped
        ? snapshot.events
        : snapshot.events.concat({
            event: event as TEvent,
            transactionId:
              options?.getTransactionId?.(event as TEvent, snapshot) ??
              undefined
          });

      const undoStack = isEventSkipped ? snapshot.undoStack : [];
      return createTransitionResult(
        { ...state, events, undoStack, [START_SNAPSHOT]: startSnapshot },
        effects,
        result._allowed
      );
    }
  };
  return enhancedLogic;
}

/**
 * Creates store logic with undo/redo functionality.
 *
 * Supports two strategies:
 *
 * - 'event' (default): Maintains event history and replays events
 * - 'snapshot': Maintains snapshot history for faster undo/redo
 *
 * @example
 *
 * ```ts
 * const store = createStore({
 *   context: { count: 0 },
 *   on: {
 *     inc: (ctx) => ({ count: ctx.count + 1 })
 *   }
 * }).with(undoRedo());
 *
 * store.trigger.inc();
 * store.trigger.undo(); // count = 0
 * ```
 *
 * @example
 *
 * ```ts
 * // Snapshot strategy
 * const store = createStore({
 *   context: { count: 0 },
 *   on: { inc: (ctx) => ({ count: ctx.count + 1 }) }
 * }).with(undoRedo({ strategy: 'snapshot', historyLimit: 10 }));
 * ```
 *
 * @returns Store extension with additional `undo` and `redo` event handlers
 */
// Overload: extension pattern (no config, just options)
export function undoRedo<
  TContext extends StoreContext,
  TEventPayloadMap extends EventPayloadMap,
  TEmitted extends EventObject
>(
  options?: UndoRedoStrategyOptions<
    TContext,
    ExtractEvents<TEventPayloadMap>,
    TEmitted,
    TEventPayloadMap
  >
): StoreExtension<
  TContext,
  TEventPayloadMap,
  {
    undo: null;
    redo: null;
  },
  TEmitted
>;
// Implementation
export function undoRedo(options?: any): any {
  return (logic: AnyStoreLogic) => undoRedoFromLogic(logic, options);
}
