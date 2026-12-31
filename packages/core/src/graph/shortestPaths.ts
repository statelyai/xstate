import {
  AnyActorLogic,
  EventFromLogic,
  InputFrom,
  SnapshotFrom
} from '../index.ts';
import { getAdjacencyMap } from './adjacency.ts';
import { alterPath } from './alterPath.ts';
import { resolveTraversalOptions } from './graph.ts';
import {
  AdjacencyMap,
  SerializedEvent,
  SerializedSnapshot,
  StatePath,
  StatePlanMap,
  EventCaseOptionsArgs,
  EventFromTraversal,
  EventListOptions,
  TraversalEvent,
  TraversalOptions
} from './types.ts';
import { createMockActorScope } from './actorScope.ts';

/** @public */
// Event lists come first: a case map with only optional keys accepts them too.
export function getShortestPaths<
  TLogic extends AnyActorLogic,
  const TEvents extends readonly TraversalEvent<
    SnapshotFrom<NoInfer<TLogic>>,
    EventFromLogic<NoInfer<TLogic>>
  >[]
>(
  logic: TLogic,
  options: EventListOptions<NoInfer<TLogic>, TEvents>
): Array<
  StatePath<
    SnapshotFrom<TLogic>,
    EventFromTraversal<SnapshotFrom<TLogic>, EventFromLogic<TLogic>, TEvents>
  >
>;
export function getShortestPaths<TLogic extends AnyActorLogic>(
  logic: TLogic,
  ...[options]: EventCaseOptionsArgs<NoInfer<TLogic>>
): Array<StatePath<SnapshotFrom<TLogic>, EventFromLogic<TLogic>>>;
// Repeated last so that TypeScript reports event errors against this overload.
export function getShortestPaths<
  TLogic extends AnyActorLogic,
  const TEvents extends readonly TraversalEvent<
    SnapshotFrom<NoInfer<TLogic>>,
    EventFromLogic<NoInfer<TLogic>>
  >[]
>(
  logic: TLogic,
  options: EventListOptions<NoInfer<TLogic>, TEvents>
): Array<
  StatePath<
    SnapshotFrom<TLogic>,
    EventFromTraversal<SnapshotFrom<TLogic>, EventFromLogic<TLogic>, TEvents>
  >
>;
export function getShortestPaths<TLogic extends AnyActorLogic>(
  logic: TLogic,
  options?: TraversalOptions<
    SnapshotFrom<TLogic>,
    EventFromLogic<TLogic>,
    InputFrom<TLogic>
  >
): Array<StatePath<SnapshotFrom<TLogic>, EventFromLogic<TLogic>>> {
  type TInternalState = SnapshotFrom<TLogic>;
  type TEvent = EventFromLogic<TLogic>;

  const resolvedOptions = resolveTraversalOptions(logic, options);
  const serializeState = resolvedOptions.serializeState as (
    ...args: Parameters<typeof resolvedOptions.serializeState>
  ) => SerializedSnapshot;
  const fromState =
    resolvedOptions.fromState ??
    logic.getInitialSnapshot(createMockActorScope(), options?.input);
  const adjacency = getAdjacencyMap(logic, {
    ...resolvedOptions,
    fromState
  }) as AdjacencyMap<TInternalState, TEvent>;

  // weight, state, event
  const weightMap = new Map<
    SerializedSnapshot,
    {
      weight: number;
      state: SerializedSnapshot | undefined;
      event: TEvent | undefined;
    }
  >();
  const stateMap = new Map<SerializedSnapshot, TInternalState>();
  const serializedFromState = serializeState(fromState, undefined, undefined);
  stateMap.set(serializedFromState, fromState);

  weightMap.set(serializedFromState, {
    weight: 0,
    state: undefined,
    event: undefined
  });
  const unvisited = new Set<SerializedSnapshot>();
  const visited = new Set<SerializedSnapshot>();

  unvisited.add(serializedFromState);
  for (const serializedState of unvisited) {
    const prevState = stateMap.get(serializedState);
    const { weight } = weightMap.get(serializedState)!;
    for (const event of Object.keys(
      adjacency[serializedState].transitions
    ) as SerializedEvent[]) {
      const { state: nextState, event: eventObject } =
        adjacency[serializedState].transitions[event];
      const nextSerializedState = serializeState(
        nextState,
        eventObject,
        prevState
      );
      stateMap.set(nextSerializedState, nextState);
      if (!weightMap.has(nextSerializedState)) {
        weightMap.set(nextSerializedState, {
          weight: weight + 1,
          state: serializedState,
          event: eventObject
        });
      } else {
        const { weight: nextWeight } = weightMap.get(nextSerializedState)!;
        if (nextWeight > weight + 1) {
          weightMap.set(nextSerializedState, {
            weight: weight + 1,
            state: serializedState,
            event: eventObject
          });
        }
      }
      if (!visited.has(nextSerializedState)) {
        unvisited.add(nextSerializedState);
      }
    }
    visited.add(serializedState);
    unvisited.delete(serializedState);
  }

  const statePlanMap: StatePlanMap<TInternalState, TEvent> =
    Object.create(null);
  const paths: Array<StatePath<TInternalState, TEvent>> = [];

  weightMap.forEach(
    ({ weight, state: fromState, event: fromEvent }, stateSerial) => {
      const state = stateMap.get(stateSerial)!;
      const steps =
        fromState === undefined
          ? []
          : statePlanMap[fromState].paths[0].steps.concat({
              state: stateMap.get(fromState)!,
              event: fromEvent!
            });

      paths.push({
        state,
        steps,
        weight
      });
      statePlanMap[stateSerial] = {
        state,
        paths: [
          {
            state,
            steps,
            weight
          }
        ]
      };
    }
  );

  if (resolvedOptions.toState) {
    return paths
      .filter((path) => resolvedOptions.toState!(path.state))
      .map(alterPath);
  }

  return paths.map(alterPath);
}
