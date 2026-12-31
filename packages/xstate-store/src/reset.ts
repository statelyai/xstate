import {
  AnyStoreLogic,
  EventObject,
  EventPayloadMap,
  StoreContext,
  StoreExtension,
  StoreLogic,
  StoreSnapshot
} from './types.ts';
import { appendInternalEventTypes, START_SNAPSHOT } from './store.ts';

interface ResetOptions<TContext extends StoreContext> {
  /**
   * Custom reset function. Receives the initial context and the current
   * context, returns the context to reset to.
   *
   * Defaults to returning the initial context (full reset).
   */
  to?: (initialContext: TContext, currentContext: TContext) => TContext;
}

function resetFromLogic<
  TContext extends StoreContext,
  TEvent extends EventObject,
  TEmitted extends EventObject
>(
  logic: StoreLogic<StoreSnapshot<TContext>, TEvent, TEmitted>,
  options?: ResetOptions<TContext>
): StoreLogic<StoreSnapshot<TContext>, TEvent | { type: 'reset' }, TEmitted> {
  const enhancedLogic: AnyStoreLogic = {
    ...logic,
    eventTypes: appendInternalEventTypes(logic.eventTypes, ['reset'], 'reset'),
    getInitialSnapshot: () => logic.getInitialSnapshot(),
    transition: (snapshot, event) => {
      if (event.type === 'reset') {
        const initialSnapshot: any = logic.getInitialSnapshot();
        // `persist` loads stored data into `context` and keeps the default apart
        const initialContext: TContext =
          initialSnapshot[Symbol.for('xstate-store-default-context')] ??
          initialSnapshot.context;
        const resetContext = options?.to
          ? options.to(initialContext, snapshot.context)
          : initialContext;

        const next = { ...snapshot, context: resetContext };
        if ('_persistEvents' in snapshot) {
          next._persistEvents = [];
          next._persistCheckpoint = options?.to ? resetContext : null;
        }
        if (!(Symbol.for('xstate-store-default-context') in initialSnapshot)) {
          return [next, []];
        }
        if (START_SNAPSHOT in snapshot) {
          next.events = [];
          next.undoStack = [];
          next[START_SNAPSHOT] = { ...next, [START_SNAPSHOT]: undefined };
        } else if ('past' in snapshot && 'future' in snapshot) {
          next.past = [];
          next.future = [];
        }
        return [next, []];
      }

      return logic.transition(snapshot, event);
    }
  };

  return enhancedLogic;
}

/**
 * Creates a store extension that adds a `reset` trigger to reset the store
 * context to its initial state.
 *
 * @example
 *
 * ```ts
 * import { reset } from '@xstate/store/reset';
 *
 * const store = createStore({
 *   context: { count: 0 },
 *   on: { inc: (ctx) => ({ count: ctx.count + 1 }) }
 * }).with(reset());
 *
 * store.trigger.inc();
 * store.trigger.reset(); // count = 0
 * ```
 *
 * @example
 *
 * ```ts
 * // Partial reset: keep some fields
 * const store = createStore({
 *   context: { count: 0, user: null as string | null },
 *   on: {
 *     inc: (ctx) => ({ ...ctx, count: ctx.count + 1 }),
 *     login: (ctx, e: { user: string }) => ({ ...ctx, user: e.user })
 *   }
 * }).with(
 *   reset({
 *     to: (initial, current) => ({ ...initial, user: current.user })
 *   })
 * );
 *
 * store.trigger.reset(); // resets count, keeps user
 * ```
 */
export function reset<
  TContext extends StoreContext,
  TEventPayloadMap extends EventPayloadMap,
  TEmitted extends EventObject
>(
  options?: ResetOptions<TContext>
): StoreExtension<TContext, TEventPayloadMap, { reset: null }, TEmitted> {
  return (logic: any) => resetFromLogic(logic, options);
}
