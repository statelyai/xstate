import {
  AnyActorLogic,
  EventFromLogic,
  InputFrom,
  SnapshotFrom
} from '../index.ts';
import {
  AdjacencyMap,
  SerializedEvent,
  SerializedSnapshot,
  StatePath,
  Steps,
  EventCaseOptionsArgs,
  EventFromTraversal,
  EventListOptions,
  TraversalEvent,
  TraversalOptions,
  VisitedContext
} from './types.ts';
import { resolveTraversalOptions } from './graph.ts';
import { getAdjacencyMap } from './adjacency.ts';
import { alterPath } from './alterPath.ts';
import { createMockActorScope } from './actorScope.ts';

/** @public */
// Event lists come first: a case map with only optional keys accepts them too.
export function getSimplePaths<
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
export function getSimplePaths<TLogic extends AnyActorLogic>(
  logic: TLogic,
  ...[options]: EventCaseOptionsArgs<NoInfer<TLogic>>
): Array<StatePath<SnapshotFrom<TLogic>, EventFromLogic<TLogic>>>;
// Repeated last so that TypeScript reports event errors against this overload.
export function getSimplePaths<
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
export function getSimplePaths<TLogic extends AnyActorLogic>(
  logic: TLogic,
  options?: TraversalOptions<
    SnapshotFrom<TLogic>,
    EventFromLogic<TLogic>,
    InputFrom<TLogic>
  >
): Array<StatePath<SnapshotFrom<TLogic>, EventFromLogic<TLogic>>> {
  type TState = SnapshotFrom<TLogic>;
  type TEvent = EventFromLogic<TLogic>;

  const resolvedOptions = resolveTraversalOptions(logic, options);
  const actorScope = createMockActorScope();
  const fromState =
    resolvedOptions.fromState ??
    logic.getInitialSnapshot(actorScope, options?.input);
  const serializeState = resolvedOptions.serializeState as (
    ...args: Parameters<typeof resolvedOptions.serializeState>
  ) => SerializedSnapshot;
  const adjacency = getAdjacencyMap(logic, {
    ...resolvedOptions,
    fromState
  }) as AdjacencyMap<TState, TEvent>;
  const stateMap = new Map<SerializedSnapshot, TState>();
  const visitCtx: VisitedContext<TState, TEvent> = {
    vertices: new Set(),
    edges: new Set()
  };
  const steps: Steps<TState, TEvent> = [];
  const pathMap: Record<
    SerializedSnapshot,
    { state: TState; paths: Array<StatePath<TState, TEvent>> }
  > = Object.create(null);

  function util(
    fromStateSerial: SerializedSnapshot,
    toStateSerial: SerializedSnapshot
  ) {
    const fromState = stateMap.get(fromStateSerial)!;
    visitCtx.vertices.add(fromStateSerial);

    if (fromStateSerial === toStateSerial) {
      if (!pathMap[toStateSerial]) {
        pathMap[toStateSerial] = {
          state: stateMap.get(toStateSerial)!,
          paths: []
        };
      }

      const toStatePlan = pathMap[toStateSerial];

      const path2: StatePath<TState, TEvent> = {
        state: fromState,
        weight: steps.length,
        steps: [...steps]
      };

      toStatePlan.paths.push(path2);
    } else {
      if (!adjacency[fromStateSerial]) {
        return;
      }
      for (const serializedEvent of Object.keys(
        adjacency[fromStateSerial].transitions
      ) as SerializedEvent[]) {
        const { state: nextState, event: subEvent } =
          adjacency[fromStateSerial].transitions[serializedEvent];

        if (!(serializedEvent in adjacency[fromStateSerial].transitions)) {
          continue;
        }
        const prevState = stateMap.get(fromStateSerial);

        const nextStateSerial = serializeState(nextState, subEvent, prevState);
        stateMap.set(nextStateSerial, nextState);

        if (!visitCtx.vertices.has(nextStateSerial)) {
          visitCtx.edges.add(serializedEvent);
          steps.push({
            state: stateMap.get(fromStateSerial)!,
            event: subEvent
          });
          util(nextStateSerial, toStateSerial);
        }
      }
    }

    steps.pop();
    visitCtx.vertices.delete(fromStateSerial);
  }

  const fromStateSerial = serializeState(fromState, undefined);
  stateMap.set(fromStateSerial, fromState);

  for (const nextStateSerial of Object.keys(
    adjacency
  ) as SerializedSnapshot[]) {
    util(fromStateSerial, nextStateSerial);
  }

  const simplePaths = Object.values(pathMap).flatMap((p) => p.paths);

  if (resolvedOptions.toState) {
    return simplePaths
      .filter((path) => resolvedOptions.toState!(path.state))
      .map(alterPath);
  }

  return simplePaths.map(alterPath);
}
