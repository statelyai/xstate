import { reject, isRejection, assertRejectionResult } from './rejections.ts';
import isDevelopment from '#is-development';
import { xstateError } from './xstateError.ts';
import { cloneMachineSnapshot } from './State.ts';
import type { StateNode } from './StateNode.ts';
import {
  createAfterEvent,
  createDoneStateEvent,
  createInvokeTimeoutEvent,
  createTimeoutEvent
} from './eventUtils.ts';
import {
  getBuiltInTimerIdentity,
  getTimerKey,
  matchesTimerKey,
  readTimerKey
} from './timerKey.ts';
import {
  XSTATE_INIT,
  STATE_DELIMITER,
  STATE_IDENTIFIER,
  XSTATE_STOP,
  XSTATE_TIMER
} from './constants.ts';
import {
  describeMachine,
  getEventOutput,
  isErrorEvent,
  matchesEvent,
  matchesEventDescriptor
} from './utils.ts';
import {
  AnyEventObject,
  AnyMachineSnapshot,
  AnyStateNode,
  AnyTransitionDefinition,
  DelayedTransitionDefinition,
  EventObject,
  ExecutableEffect,
  HistoryValue,
  MachineContext,
  StateValue,
  TransitionDefinition,
  TimerKey,
  AnyAction,
  AnyTransitionConfig,
  AnyActor,
  AnyActorScope,
  DoneStateEvent,
  EnqueueObject
} from './types.ts';
import {
  resolveOutput,
  normalizeTarget,
  toArray,
  toStatePath,
  toTransitionConfigArray
} from './utils.ts';
import { builtInActions } from './actions.ts';
import {
  assertChildIdFree,
  assertRaiseEvent,
  createEnqueueObject,
  lateEnqueueCall,
  createTerminationEffect,
  closeTransitionEnqueue,
  createTransitionEnqueue,
  createSendToEffect,
  deriveDeferredStarts,
  discardSpawnedActors,
  createChildActorRef,
  completeSpawnAllocation,
  mergeContextPatch,
  resolveActionsWithContext
} from './transitionActions.ts';
import { parseDurationToMilliseconds } from './delay.ts';
import {
  beginTransitionSelection,
  transitionEffectSignal
} from './transitionSelection.ts';
import { isInertActorScope } from './inertActorScope.ts';
import {
  getActorScopeParent,
  isLazyActorScope,
  withActorSelfAndParent,
  withActorScope
} from './actorScope.ts';

type AnyStateNodeIterable = Iterable<AnyStateNode>;

function getConfiguredDelayValue(
  delay: number | string,
  delaySource: Record<string, any>
) {
  if (typeof delay !== 'string') {
    return delay;
  }

  const referencedDelay = delaySource[delay];
  if (referencedDelay !== undefined) {
    return referencedDelay;
  }

  const parsedDelay = parseDurationToMilliseconds(delay);
  if (parsedDelay === undefined) {
    throw new Error(
      isDevelopment
        ? `Invalid delay "${delay}": not a configured delay name or a valid duration string (e.g. "500ms", "1.5s", "PT1M30S").`
        : xstateError(9, delay)
    );
  }
  return parsedDelay;
}

function resolveDelay(
  delay: number | string | ((args: any) => number),
  delaySource: Record<string, any>,
  args: {
    context: MachineContext;
    event: EventObject;
    stateNode: AnyStateNode;
    input?: Record<string, unknown>;
  }
) {
  if (typeof delay === 'function') {
    return delay(args);
  }

  const configuredDelay = getConfiguredDelayValue(delay, delaySource);
  if (typeof configuredDelay === 'function') {
    return configuredDelay(args);
  }

  return configuredDelay;
}

function getStateInput(snapshot: AnyMachineSnapshot, stateNodeId: string) {
  return snapshot._stateInputs?.[stateNodeId];
}

export function isAtomicStateNode(stateNode: AnyStateNode) {
  return (
    stateNode.type === 'atomic' ||
    stateNode.type === 'final' ||
    stateNode.type === 'choice'
  );
}

function getChildren(stateNode: AnyStateNode): Array<AnyStateNode> {
  return Object.values(stateNode.states).filter((sn) => sn.type !== 'history');
}

export function getProperAncestors(
  stateNode: AnyStateNode,
  toStateNode: AnyStateNode | undefined
): Array<typeof stateNode> {
  const ancestors: Array<typeof stateNode> = [];

  if (toStateNode === stateNode) {
    return ancestors;
  }

  // add all ancestors
  let m = stateNode.parent;
  while (m && m !== toStateNode) {
    ancestors.push(m);
    m = m.parent;
  }

  return ancestors;
}

export function getAllStateNodes(
  stateNodes: Iterable<AnyStateNode>
): Set<AnyStateNode> {
  const nodeSet = new Set(stateNodes);
  const activeParentSet = new Set<AnyStateNode>();
  for (const stateNode of nodeSet) {
    if (stateNode.parent) {
      activeParentSet.add(stateNode.parent);
    }
  }

  // add descendants
  for (const s of nodeSet) {
    // if previously active, add existing child nodes
    if (s.type === 'compound' && !activeParentSet.has(s)) {
      for (const sn of getInitialStateNodes(s)) {
        nodeSet.add(sn);
      }
      continue;
    }

    if (s.type === 'parallel') {
      for (const child of getChildren(s)) {
        if (!nodeSet.has(child)) {
          const initialStates = getInitialStateNodes(child);
          for (const initialStateNode of initialStates) {
            nodeSet.add(initialStateNode);
          }
        }
      }
    }
  }

  // add all ancestors
  // Stop walking up as soon as we hit a node already in the set: its own
  // ancestor chain is guaranteed to be added when it is visited by this loop
  // (Set iteration visits elements added during iteration), so shared ancestor
  // chains are never re-walked once per descendant.
  for (const s of nodeSet) {
    let m = s.parent;

    while (m && !nodeSet.has(m)) {
      nodeSet.add(m);
      m = m.parent;
    }
  }

  return nodeSet;
}

export function getStateValue(
  rootNode: AnyStateNode,
  stateNodes: AnyStateNodeIterable
): StateValue {
  const config = getAllStateNodes(stateNodes);
  const adjList = new Map<AnyStateNode, Array<AnyStateNode>>();

  for (const s of config) {
    if (!adjList.has(s)) {
      adjList.set(s, []);
    }

    if (!s.parent) {
      continue;
    }

    if (!adjList.has(s.parent)) {
      adjList.set(s.parent, []);
    }

    adjList.get(s.parent)!.push(s);
  }

  const getValueFromAdj = (baseNode: AnyStateNode): StateValue => {
    const childStateNodes = adjList.get(baseNode);

    if (!childStateNodes) {
      return {}; // todo: fix?
    }

    if (baseNode.type === 'compound') {
      const childStateNode = childStateNodes[0];
      if (!childStateNode) {
        return {};
      }
      if (isAtomicStateNode(childStateNode)) {
        return childStateNode.key;
      }
    }

    const stateValue: StateValue = {};
    for (const childStateNode of childStateNodes) {
      stateValue[childStateNode.key] = getValueFromAdj(childStateNode);
    }

    return stateValue;
  };

  return getValueFromAdj(rootNode);
}

export function isInFinalState(
  stateNodeSet: Set<AnyStateNode>,
  stateNode: AnyStateNode
): boolean {
  if (stateNode.type === 'compound') {
    return getChildren(stateNode).some(
      (s) => s.type === 'final' && stateNodeSet.has(s)
    );
  }
  if (stateNode.type === 'parallel') {
    return getChildren(stateNode).every((sn) =>
      isInFinalState(stateNodeSet, sn)
    );
  }

  return stateNode.type === 'final';
}

export const isStateId = (str: string) => str[0] === STATE_IDENTIFIER;

export function matchesActorSession(
  event: EventObject,
  snapshot: AnyMachineSnapshot,
  actorId: string
): boolean {
  const child = snapshot.children[actorId];
  if (!child || !('sessionId' in event)) {
    return true;
  }
  // One rule: a ref that knows its incarnation compares it; a remote handle
  // without a host-supplied token (sessionId undefined) defers to the
  // runtime that owns the child.
  return (
    child.sessionId === undefined ||
    child.sessionId === (event as { sessionId?: string }).sessionId
  );
}

export function getCandidates<TEvent extends EventObject>(
  stateNode: StateNode<any, TEvent>,
  event: TEvent
): Array<TransitionDefinition<any, TEvent>> {
  const exactMatches = stateNode.transitions.get(event.type) ?? [];
  const wildcardCandidates = [...stateNode.transitions.keys()]
    .filter(
      (eventDescriptor) =>
        eventDescriptor !== event.type &&
        matchesEventDescriptor(event.type, eventDescriptor)
    )
    .sort((a, b) => b.length - a.length)
    .flatMap((key) => stateNode.transitions.get(key)!);

  return exactMatches.length
    ? [...exactMatches, ...wildcardCandidates]
    : wildcardCandidates;
}

function scheduleDelayedEvent(
  stateNode: AnyStateNode,
  timerEvent: AnyEventObject,
  resolveEvent: (args: any) => AnyEventObject,
  resolveScheduledDelay: (x: {
    context: MachineContext;
    event: EventObject;
    delays: Record<string, any>;
    input?: Record<string, unknown>;
  }) => any
) {
  const oldEntry = stateNode.entry;
  stateNode.entry = (x: any, enq: any) => {
    const result =
      typeof oldEntry === 'function' ? oldEntry(x, enq) : undefined;
    // The entry context patch is applied by the caller after this wrapper returns.
    const context =
      result?.context !== undefined
        ? mergeContextPatch(x.context, result.context)
        : x.context;
    // Built-in timers have no id: the event identifies them.
    enq.raise(resolveEvent(x) as any, {
      delay: resolveScheduledDelay({
        context,
        event: x.event,
        delays: x.delays,
        input: x.input
      })
    });
    return result;
  };
  const oldExit = stateNode.exit;
  stateNode.exit = (_: any, enq: any) => {
    enq.cancel({ event: getBuiltInTimerIdentity(timerEvent)! });
    return typeof oldExit === 'function' ? oldExit(_, enq) : undefined;
  };
}

/** All delayed transitions from the config. */
export function getDelayedTransitions(
  stateNode: AnyStateNode
): Array<DelayedTransitionDefinition<MachineContext, EventObject>> {
  const afterConfig = stateNode.config.after;
  const timeoutConfig = (stateNode.config as any).timeout;
  const onTimeoutConfig = (stateNode.config as any).onTimeout;
  const invokeDefs = stateNode.invoke.filter(
    (invokeDef) => invokeDef.timeout !== undefined
  );

  if (!afterConfig && timeoutConfig === undefined && invokeDefs.length === 0) {
    return [];
  }

  if (isDevelopment && timeoutConfig !== undefined && !onTimeoutConfig) {
    throw new Error(
      `State "${stateNode.id}" has \`timeout\` but no \`onTimeout\` transition.`
    );
  }

  if (isDevelopment) {
    for (const invokeDef of invokeDefs) {
      if (!invokeDef.onTimeout) {
        throw new Error(
          `Invoke on state "${stateNode.id}" has \`timeout\` but no \`onTimeout\` transition.`
        );
      }
    }
  }

  // Every delayed transition — `after`, state-level `timeout`/`onTimeout`, and
  // invoke-level `timeout`/`onTimeout` — has the same shape: an event raised on
  // entry (and cancelled on exit) plus a transition that catches it. They
  // differ only in the event raised, the transition(s) caught, and whether the
  // delay resolves against the machine's `delays` map (invoke timeouts do not).
  //
  // `xstate.timeout.state` is a dedicated event category so a state-level `timeout`
  // cannot collide with an explicit `after` entry on the same state. Invoke
  // timeouts are scheduled on the enclosing state; completion transitions
  // cancel the timer separately, so it clears even when the parent stays active.
  const sources: Array<{
    event: AnyEventObject;
    resolveEvent?: (args: any) => AnyEventObject;
    eventMatcher?: (
      event: EventObject,
      snapshot: AnyMachineSnapshot
    ) => boolean;
    delay: any;
    transitions: unknown;
    fromDelaysMap: boolean;
    /** Where the transitions are authored, for error messages. */
    name: string;
  }> = [];

  if (afterConfig) {
    for (const key of Object.keys(afterConfig)) {
      const delay = Number.isNaN(+key) ? key : +key;
      sources.push({
        event: createAfterEvent(delay, stateNode.id),
        delay,
        transitions: afterConfig[key],
        fromDelaysMap: true,
        name: `after.${key}`
      });
    }
  }

  if (timeoutConfig !== undefined && onTimeoutConfig) {
    sources.push({
      event: createTimeoutEvent(stateNode.id),
      delay: timeoutConfig,
      transitions: onTimeoutConfig,
      fromDelaysMap: true,
      name: 'onTimeout'
    });
  }

  for (const invokeDef of invokeDefs) {
    sources.push({
      event: createInvokeTimeoutEvent(invokeDef.id),
      resolveEvent: ({ children }: any) =>
        createInvokeTimeoutEvent(
          invokeDef.id,
          children[invokeDef.id]?.sessionId
        ),
      eventMatcher: (event, snapshot) =>
        matchesActorSession(event, snapshot, invokeDef.id),
      delay: invokeDef.timeout!,
      transitions: invokeDef.onTimeout,
      fromDelaysMap: false,
      name: 'invoke.onTimeout'
    });
  }

  // `delay` here is the raw config value, retained only as metadata on the
  // transition definition — the live delay is resolved at runtime in the
  // scheduled entry action, so no eager resolution is needed.
  const delayedTransitions: Array<
    AnyTransitionConfig & {
      event: string;
      delay: any;
      _eventMatcher?: (
        event: EventObject,
        snapshot: AnyMachineSnapshot
      ) => boolean;
    }
  > = [];

  for (const {
    event,
    resolveEvent,
    eventMatcher,
    delay,
    transitions,
    fromDelaysMap,
    name
  } of sources) {
    scheduleDelayedEvent(stateNode, event, resolveEvent ?? (() => event), (x) =>
      resolveDelay(delay, fromDelaysMap ? x.delays : {}, {
        context: x.context,
        event: x.event,
        stateNode,
        input: x.input
      })
    );
    const { type: eventType, ...eventPattern } = event;
    for (const transition of toTransitionConfigArray(
      transitions as any,
      name,
      stateNode.id
    )) {
      delayedTransitions.push({
        ...transition,
        matches: {
          ...transition.matches,
          ...Object.fromEntries(
            Object.entries(eventPattern).filter(
              ([, value]) => value !== undefined
            )
          )
        },
        event: eventType,
        delay,
        _eventMatcher: eventMatcher
      });
    }
  }

  return delayedTransitions.map((delayedTransition) => ({
    ...formatTransition(
      stateNode,
      delayedTransition.event,
      delayedTransition as AnyTransitionConfig
    ),
    delay: delayedTransition.delay
  }));
}

export function formatTransition(
  stateNode: AnyStateNode,
  descriptor: string,
  transitionConfig: AnyTransitionConfig
): AnyTransitionDefinition {
  const removedKey = getRemovedTransitionKey(transitionConfig);
  if (removedKey) {
    throw new Error(
      isDevelopment
        ? `Transition "${descriptor || 'always'}" in state "${stateNode.id}" uses ${removedKey}, which was removed in v6. Use a transition function.`
        : xstateError(10, descriptor || 'always', stateNode.id, removedKey)
    );
  }
  const normalizedTarget = normalizeTarget(transitionConfig.target);
  const reenter = transitionConfig.reenter ?? false;
  const target = resolveTarget(stateNode, normalizedTarget);
  assertLegalTargetSet(stateNode, target);

  const transition = {
    ...transitionConfig,
    target,
    source: stateNode,
    reenter,
    eventType: descriptor,
    toJSON: () => transitionDefinitionToJSON(transition)
  };

  return transition;
}

function transitionDefinitionToJSON(
  transition: AnyTransitionDefinition
): Record<string, unknown> {
  const { definition: _, ...serializableTransition } = transition;
  return {
    ...serializableTransition,
    source: `#${transition.source.id}`,
    target: transition.target?.map((target) => `#${target.id}`)
  };
}

/**
 * Returns the v5 key of a transition object that v6 would misread, in every
 * build: `cond` is never read, so the transition would always be taken,
 * transition `actions` would not run as written, and only a function `guard`
 * can be called. Development builds explain each key earlier, in
 * `diagnoseAuthorConfig`. Compiled configs (JSON, SCXML) never set them.
 */
function getRemovedTransitionKey(
  transitionConfig: AnyTransitionConfig
): string | undefined {
  const { cond, actions, guard } = transitionConfig as {
    cond?: unknown;
    actions?: unknown;
    guard?: unknown;
  };
  if (cond !== undefined) {
    return '"cond"';
  }
  if (actions !== undefined) {
    return '"actions"';
  }
  if (guard !== undefined && typeof guard !== 'function') {
    return 'an object-form "guard"';
  }
  return undefined;
}

function isStateNodeDescendantOf(
  stateNode: AnyStateNode,
  ancestor: AnyStateNode
): boolean {
  for (let current = stateNode.parent; current; current = current.parent) {
    if (current === ancestor) {
      return true;
    }
  }
  return false;
}

function getLeastCommonStateNodeAncestor(
  left: AnyStateNode,
  right: AnyStateNode
): AnyStateNode | undefined {
  const leftAncestors = new Set<AnyStateNode>();
  for (
    let current: AnyStateNode | undefined = left;
    current;
    current = current.parent
  ) {
    leftAncestors.add(current);
  }
  for (
    let current: AnyStateNode | undefined = right;
    current;
    current = current.parent
  ) {
    if (leftAncestors.has(current)) {
      return current;
    }
  }
  return undefined;
}

function assertLegalTargetSet(
  source: AnyStateNode,
  targets: readonly AnyStateNode[] | undefined
): void {
  if (!targets || targets.length < 2) {
    return;
  }
  for (let leftIndex = 0; leftIndex < targets.length; leftIndex++) {
    for (
      let rightIndex = leftIndex + 1;
      rightIndex < targets.length;
      rightIndex++
    ) {
      const left = targets[leftIndex];
      const right = targets[rightIndex];
      const commonAncestor = getLeastCommonStateNodeAncestor(left, right);
      if (
        left === right ||
        isStateNodeDescendantOf(left, right) ||
        isStateNodeDescendantOf(right, left) ||
        commonAncestor?.type !== 'parallel'
      ) {
        throw new Error(
          isDevelopment
            ? `Invalid transition definition for state node '${source.id}': target set is not a legal SCXML configuration.`
            : xstateError(11, source.id)
        );
      }
    }
  }
}

/**
 * Collects route transitions from all descendants with explicit IDs. Called
 * once on the root node to avoid O(N²) repeated traversals.
 */
export function formatRouteTransitions(rootStateNode: AnyStateNode): void {
  const routeTransitions: AnyTransitionDefinition[] = [];
  const collectRoutes = (states: Record<string, AnyStateNode>) => {
    Object.values(states).forEach((sn) => {
      if (sn.config.route && sn.config.id) {
        const routeId = sn.config.id;
        const routeConfig = sn.config.route;
        const routeMatches = ({ event }: { event: any }) =>
          event.to === `#${routeId}`;

        if (typeof routeConfig === 'function') {
          // Transition-style route: the function is the guard and resolver.
          // Returning undefined/false blocks the route; returning true or a
          // config object allows it.
          routeTransitions.push(
            formatTransition(rootStateNode, 'xstate.route', {
              guard: routeMatches,
              to: (args: any) => {
                const result = routeConfig(args);
                if (!result) {
                  return undefined;
                }
                return {
                  ...(result === true ? {} : result),
                  target: `#${routeId}`
                };
              }
            } as AnyTransitionConfig)
          );
          if (sn.states) {
            collectRoutes(sn.states);
          }
          return;
        }

        const { guard: _guard, ...routeOptions } = routeConfig as any;
        const transition: AnyTransitionConfig = {
          ...routeOptions,
          guard: routeMatches,
          target: `#${routeId}`
        };

        routeTransitions.push(
          formatTransition(rootStateNode, 'xstate.route', transition)
        );
      }
      if (sn.states) {
        collectRoutes(sn.states);
      }
    });
  };
  collectRoutes(rootStateNode.states);
  if (routeTransitions.length > 0) {
    rootStateNode.transitions.set('xstate.route', routeTransitions as any);
  }
}

function resolveTarget(
  stateNode: AnyStateNode,
  targets: ReadonlyArray<string | AnyStateNode> | undefined
): ReadonlyArray<AnyStateNode> | undefined {
  if (targets === undefined) {
    // an undefined target signals that the state node should not transition from that state when receiving that event
    return undefined;
  }
  return targets.map((target) => {
    if (typeof target !== 'string') {
      return target;
    }
    if (isStateId(target)) {
      return stateNode.machine.getStateNodeById(target);
    }

    const isInternalTarget = target[0] === STATE_DELIMITER;
    // If internal target is defined on machine,
    // do not include machine key on target
    if (isInternalTarget && !stateNode.parent) {
      return getStateNodeByPath(stateNode, target.slice(1));
    }
    const resolvedTarget = isInternalTarget ? stateNode.key + target : target;
    if (stateNode.parent) {
      try {
        const targetStateNode = getStateNodeByPath(
          stateNode.parent,
          resolvedTarget
        );
        return targetStateNode;
      } catch (err: any) {
        throw new Error(
          isDevelopment
            ? `Invalid transition definition for state node '${stateNode.id}':\n${err.message}`
            : xstateError(12, stateNode.id, err.message)
        );
      }
    } else {
      throw new Error(
        isDevelopment
          ? `Invalid target: "${target}" is not a valid target from the root node. Did you mean ".${target}"?`
          : xstateError(13, target)
      );
    }
  });
}

function resolveHistoryDefaultTransition(
  stateNode: AnyStateNode & { type: 'history' }
): AnyTransitionDefinition {
  const normalizedTarget = normalizeTarget(stateNode.config.target);
  if (!normalizedTarget) {
    if (stateNode.parent!.type === 'parallel') {
      return {
        target: [stateNode.parent!],
        source: stateNode,
        reenter: false,
        eventType: '' as any
      };
    }
    return stateNode.parent!.initial as AnyTransitionDefinition;
  }
  const target = normalizedTarget.map((t) =>
    typeof t === 'string' ? getStateNodeByPath(stateNode.parent!, t) : t
  );
  assertLegalTargetSet(stateNode, target);
  return {
    target,
    source: stateNode,
    reenter: false,
    eventType: '' as any,
    to: (stateNode.config as any)._historyDefaultTransition
  };
}

function isHistoryNode(
  stateNode: AnyStateNode
): stateNode is AnyStateNode & { type: 'history' } {
  return stateNode.type === 'history';
}

/**
 * Returns the state nodes active when `stateNode` is entered by default: the
 * node, its initial descendants, and their ancestors below it.
 *
 * @experimental
 */
export function getInitialStateNodes(stateNode: AnyStateNode) {
  const set = new Set<AnyStateNode>();

  function iter(descStateNode: AnyStateNode): void {
    if (set.has(descStateNode)) {
      return;
    }
    set.add(descStateNode);
    if (descStateNode.type === 'compound') {
      for (const target of descStateNode.initial.target ?? []) {
        iter(target);
      }
    } else if (descStateNode.type === 'parallel') {
      for (const child of getChildren(descStateNode)) {
        iter(child);
      }
    }
  }

  iter(stateNode);
  for (const initialState of set) {
    for (const ancestor of getProperAncestors(initialState, stateNode)) {
      set.add(ancestor);
    }
  }

  return set;
}

/** Returns the child state node from its relative `stateKey`, or throws. */
function getStateNode(stateNode: AnyStateNode, stateKey: string): AnyStateNode {
  const result = stateNode.states?.[stateKey];
  if (!result) {
    throw new Error(
      isDevelopment
        ? stateNode.states
          ? `Child state '${stateKey}' does not exist on '${stateNode.id}'`
          : `Unable to retrieve child state '${stateKey}' from '${stateNode.id}'; no child states exist.`
        : xstateError(14, stateKey, stateNode.id)
    );
  }
  return result;
}

/**
 * Returns the relative state node from the given `statePath`, or throws.
 *
 * @param statePath The string or string array relative path to the state node.
 */
function getStateNodeByPath(
  stateNode: AnyStateNode,
  statePath: string | string[]
): AnyStateNode {
  // `#id` is an exact id lookup, never an id followed by a path.
  if (typeof statePath === 'string' && isStateId(statePath)) {
    return stateNode.machine.getStateNodeById(statePath);
  }
  const arrayStatePath = toStatePath(statePath).slice();
  let currentStateNode: AnyStateNode = stateNode;
  while (arrayStatePath.length) {
    const key = arrayStatePath.shift()!;
    if (!key.length) {
      break;
    }
    currentStateNode = getStateNode(currentStateNode, key);
  }
  return currentStateNode;
}

/**
 * Returns the state nodes represented by the current state value.
 *
 * @param stateValue The state value or State instance
 * @public
 */
export function getStateNodes(
  stateNode: AnyStateNode,
  stateValue: StateValue
): Array<AnyStateNode> {
  if (typeof stateValue === 'string') {
    const childStateNode = stateNode.states[stateValue];
    if (!childStateNode) {
      throw new Error(
        isDevelopment
          ? `State '${stateValue}' does not exist on '${stateNode.id}'`
          : xstateError(14, stateValue, stateNode.id)
      );
    }
    return [stateNode, childStateNode];
  }

  const childStateKeys = Object.keys(stateValue);
  const childStateNodes = new Array<AnyStateNode>(childStateKeys.length);
  const allStateNodes: Array<AnyStateNode> = [
    stateNode.machine.root,
    stateNode
  ];

  for (let i = 0; i < childStateKeys.length; i++) {
    const subStateNode = getStateNode(stateNode, childStateKeys[i]);
    childStateNodes[i] = subStateNode;
    allStateNodes.push(subStateNode);
  }

  for (let i = 0; i < childStateKeys.length; i++) {
    allStateNodes.push(
      ...getStateNodes(childStateNodes[i], stateValue[childStateKeys[i]]!)
    );
  }

  return allStateNodes;
}

export type TransitionSelectionResult =
  | {
      enabled: boolean;
      result: unknown;
      reusable: true;
      operations: ReturnType<typeof createTransitionSelection>['operations'];
    }
  | { enabled: true; result: undefined; reusable: false };

export type TransitionSelectionResults = Map<
  AnyTransitionDefinition,
  TransitionSelectionResult
>;

export function selectEventTransitions(
  root: AnyStateNode,
  snapshot: AnyMachineSnapshot,
  event: AnyEventObject,
  actorScope: AnyActorScope,
  selectionResults?: TransitionSelectionResults
): AnyTransitionDefinition[] {
  const transitions: AnyTransitionDefinition[] = [];
  let checked: Set<AnyStateNode> | undefined;

  function selectFromLeaf(leaf: AnyStateNode) {
    // A previous leaf already selected at a shared ancestor or searched
    // above it. In either case, there is no need to evaluate it again.
    for (
      let node: AnyStateNode | undefined = leaf;
      node && !checked?.has(node);
      node = node.parent
    ) {
      checked?.add(node);
      const selected = node.next(snapshot, event, actorScope, selectionResults);
      if (selected?.length) {
        transitions.push(...selected);
        break;
      }
    }
  }

  function visit(node: AnyStateNode, value: StateValue) {
    if (typeof value === 'string') {
      selectFromLeaf(getStateNode(node, value));
      return;
    }

    const keys = Object.keys(value);
    if (keys.length === 0) {
      selectFromLeaf(node);
      return;
    }
    if (keys.length > 1) {
      checked ??= new Set();
      keys.sort(
        (a, b) => getStateNode(node, a).order - getStateNode(node, b).order
      );
    }
    for (const key of keys) {
      visit(getStateNode(node, key), value[key]!);
    }
  }

  visit(root, snapshot.value);
  return transitions;
}

function isDescendant(
  childStateNode: AnyStateNode,
  parentStateNode: AnyStateNode
): boolean {
  let marker = childStateNode;
  while (marker.parent && marker.parent !== parentStateNode) {
    marker = marker.parent;
  }

  return marker.parent === parentStateNode;
}

function hasDescendantState(
  stateNodes: Set<AnyStateNode>,
  parentStateNode: AnyStateNode
): boolean {
  for (const stateNode of stateNodes) {
    if (isDescendant(stateNode, parentStateNode)) {
      return true;
    }
  }

  return false;
}

function hasIntersection<T>(s1: Iterable<T>, s2: Iterable<T>): boolean {
  const s1Size =
    s1 instanceof Set ? s1.size : Array.isArray(s1) ? s1.length : undefined;
  const s2Size =
    s2 instanceof Set ? s2.size : Array.isArray(s2) ? s2.length : undefined;

  if (s1Size !== undefined && s2Size !== undefined && s2Size < s1Size) {
    [s1, s2] = [s2, s1];
  }

  const set1 = s1 instanceof Set ? s1 : new Set(s1);
  for (const item of s2) {
    if (set1.has(item)) {
      return true;
    }
  }
  return false;
}

export function selectNonConflictingTransitions(
  transitions: AnyTransitionDefinition[],
  snapshot: AnyMachineSnapshot,
  event: EventObject,
  actorScope: AnyActorScope,
  selectionResults: TransitionSelectionResults
): AnyTransitionDefinition[] {
  return removeConflictingTransitions(
    transitions,
    new Set(snapshot.nodes),
    snapshot,
    createTransitionResultResolver(
      snapshot,
      event,
      actorScope,
      false,
      selectionResults
    )
  );
}

function removeConflictingTransitions(
  enabledTransitions: Array<AnyTransitionDefinition>,
  stateNodeSet: Set<AnyStateNode>,
  snapshot: AnyMachineSnapshot,
  resolveTransition: TransitionResultResolver
): Array<AnyTransitionDefinition> {
  const filteredTransitions = new Set<AnyTransitionDefinition>();
  const exitSets = new Map<AnyTransitionDefinition, Array<AnyStateNode>>();

  const getExitSet = (transition: AnyTransitionDefinition) => {
    let exitSet = exitSets.get(transition);
    if (!exitSet) {
      exitSet = computeExitSet(
        [transition],
        stateNodeSet,
        snapshot,
        resolveTransition
      );
      exitSets.set(transition, exitSet);
    }

    return exitSet;
  };

  for (const t1 of enabledTransitions) {
    let t1Preempted = false;
    const transitionsToRemove = new Set<AnyTransitionDefinition>();
    for (const t2 of filteredTransitions) {
      if (hasIntersection(getExitSet(t1), getExitSet(t2))) {
        if (isDescendant(t1.source, t2.source)) {
          transitionsToRemove.add(t2);
        } else {
          t1Preempted = true;
          break;
        }
      }
    }
    if (!t1Preempted) {
      for (const t3 of transitionsToRemove) {
        filteredTransitions.delete(t3);
      }
      filteredTransitions.add(t1);
    }
  }

  return Array.from(filteredTransitions);
}

type ResolvableTransition = Parameters<typeof getTransitionResult>[0];
type TransitionResultResolver = (
  transition: ResolvableTransition,
  // Whether the caller applies the result's `context` and `input`, rather
  // than only reading its targets
  applied?: boolean
) => ReturnType<typeof getTransitionResult>;

function createTransitionResultResolver(
  snapshot: AnyMachineSnapshot,
  event: AnyEventObject,
  actorScope: AnyActorScope,
  resolveActions: boolean,
  selectionResults?: TransitionSelectionResults
): TransitionResultResolver {
  let cache:
    | Map<ResolvableTransition, ReturnType<typeof getTransitionResult>>
    | undefined;
  return (transition, applied) => {
    if (!transition.to && !applied) {
      // An object transition's targets are static, so reading them must not
      // run its `context` and `input` mappers
      return {
        targets: transition.target as AnyStateNode[] | undefined,
        context: undefined,
        reenter: transition.reenter,
        actions: undefined,
        internalEvents: undefined,
        input: undefined
      };
    }
    let result = cache?.get(transition);
    if (!result) {
      result = getTransitionResult(transition, snapshot, event, actorScope, {
        resolveActions,
        selectionResult: selectionResults?.get(
          transition as AnyTransitionDefinition
        )
      });
      (cache ??= new Map()).set(transition, result);
    }
    return result;
  };
}

function getEffectiveTargetStates(
  transition: Pick<AnyTransitionDefinition, 'target' | 'source'>,
  historyValue: HistoryValue,
  resolveTransition: TransitionResultResolver
): Array<AnyStateNode> {
  const { targets } = resolveTransition(transition);
  if (!targets) {
    return [];
  }

  const targetSet = new Set<AnyStateNode>();

  for (const targetNode of targets) {
    if (isHistoryNode(targetNode)) {
      if (historyValue[targetNode.id]) {
        for (const node of historyValue[targetNode.id]) {
          targetSet.add(node);
        }
      } else {
        for (const node of getEffectiveTargetStates(
          resolveHistoryDefaultTransition(targetNode),
          historyValue,
          resolveTransition
        )) {
          targetSet.add(node);
        }
      }
    } else {
      targetSet.add(targetNode);
    }
  }

  return [...targetSet];
}

/**
 * Narrows a parallel domain to the single child region that contains every
 * effective target, so that a transition confined to one region does not exit
 * (and reset) its sibling regions.
 */
function narrowParallelDomain(
  domain: AnyStateNode,
  targetStates: Array<AnyStateNode>
): AnyStateNode {
  let narrowed = domain;
  while (narrowed.type === 'parallel') {
    const region = getChildren(narrowed).find((child) =>
      targetStates.every(
        (target) => target === child || isDescendant(target, child)
      )
    );
    if (!region) {
      break;
    }
    narrowed = region;
  }
  return narrowed;
}

function getTransitionDomain(
  transition: AnyTransitionDefinition,
  historyValue: HistoryValue,
  resolveTransition: TransitionResultResolver
): AnyStateNode | undefined {
  const targetStates = getEffectiveTargetStates(
    transition,
    historyValue,
    resolveTransition
  );

  const { targets, reenter } = resolveTransition(transition);

  if (transition._transitionDomain) {
    if (
      transition._transitionDomain === 'internal' &&
      transition.source.type === 'compound' &&
      targetStates.every((target) => isDescendant(target, transition.source))
    ) {
      return transition.source;
    }

    const [head, ...tail] = targetStates.concat(transition.source);
    for (const ancestor of getProperAncestors(head, undefined)) {
      if (
        ancestor.type === 'compound' &&
        tail.every((stateNode) => isDescendant(stateNode, ancestor))
      ) {
        return ancestor;
      }
    }

    return;
  }

  // A history target that restores the source itself must exit and reenter
  // the source (SCXML domain = the source's ancestor), unlike a plain
  // non-reentering self-target: the enter set restores the stored
  // configuration from outside the source, so the exit set must match or the
  // source's invoked actors are re-created without being stopped.
  const restoresSourceViaHistory =
    targets?.some(isHistoryNode) &&
    targetStates.some((target) => target === transition.source);

  if (
    !restoresSourceViaHistory &&
    targetStates.every(
      (target) =>
        target === transition.source || isDescendant(target, transition.source)
    )
  ) {
    // Targets are contained within the source. A reentering transition
    // exits and reenters the source itself; otherwise the domain narrows
    // past parallel nodes so sibling regions are left untouched.
    return reenter
      ? transition.source
      : narrowParallelDomain(transition.source, targetStates);
  }

  const sourceAndTargets = targetStates.concat(transition.source);
  const [head, ...tail] = sourceAndTargets;
  // Find the least common ancestor (LCA) of the source and effective targets.
  for (const ancestor of getProperAncestors(head, undefined)) {
    if (tail.every((sn) => isDescendant(sn, ancestor))) {
      if (
        ancestor.type === 'parallel' &&
        narrowParallelDomain(ancestor, sourceAndTargets) === ancestor
      ) {
        // SCXML includes the parallel state in the exit set when a transition
        // crosses its regions.
        return getProperAncestors(ancestor, undefined).find(
          (parent) => parent.type === 'compound'
        );
      }
      return reenter ? ancestor : narrowParallelDomain(ancestor, targetStates);
    }
  }

  // at this point we know that it's a root transition since LCA couldn't be found
  if (reenter) {
    return;
  }

  return narrowParallelDomain(transition.source.machine.root, targetStates);
}

function computeExitSet(
  transitions: Array<AnyTransitionDefinition>,
  stateNodeSet: Set<AnyStateNode>,
  snapshot: AnyMachineSnapshot,
  resolveTransition: TransitionResultResolver
): Array<AnyStateNode> {
  const statesToExit = new Set<AnyStateNode>();
  for (const transition of transitions) {
    const { targets, reenter } = resolveTransition(transition);

    if (targets?.length) {
      const domain = getTransitionDomain(
        transition,
        snapshot.historyValue,
        resolveTransition
      );

      if (reenter && transition.source === domain) {
        statesToExit.add(domain);
      }

      for (const stateNode of stateNodeSet) {
        if (isDescendant(stateNode, domain!)) {
          statesToExit.add(stateNode);
        }
      }
    }
  }

  return [...statesToExit];
}

type Microstep = readonly [
  AnyMachineSnapshot,
  ExecutableEffect[],
  // The transitions taken in this microstep, when recorded by `macrostep()`
  transitions?: AnyTransitionDefinition[]
];

export function initialMicrostep(
  root: AnyStateNode,
  preInitialState: AnyMachineSnapshot,
  actorScope: AnyActorScope,
  initEvent: AnyEventObject,
  internalQueue: AnyEventObject[]
): Microstep {
  root.machine._microstepHooks?.begin(actorScope.self);
  const initialStateNodes = [...getInitialStateNodes(root)];
  const statesForDefaultEntry = new Set<AnyStateNode>();
  const collectDefaultEntryStates = (stateNode: AnyStateNode): void => {
    if (stateNode.type === 'compound') {
      statesForDefaultEntry.add(stateNode);
      for (const target of stateNode.initial.target ?? []) {
        collectDefaultEntryStates(target);
      }
    } else if (stateNode.type === 'parallel') {
      for (const child of getChildren(stateNode)) {
        collectDefaultEntryStates(child);
      }
    }
  };
  collectDefaultEntryStates(root);
  return microstep(
    [
      {
        target: initialStateNodes.filter(
          (stateNode) =>
            !initialStateNodes.some(
              (other) => other !== stateNode && isDescendant(other, stateNode)
            )
        ),
        source: root,
        reenter: true,
        eventType: null as any,
        toJSON: null as any,
        _statesForDefaultEntry: [...statesForDefaultEntry]
      } as AnyTransitionDefinition
    ],
    preInitialState,
    actorScope,
    initEvent,
    true,
    internalQueue
  );
}

/**
 * Computes the states that `transitions` enter (SCXML `computeEntrySet`).
 * `domainHistoryValue` resolves transition domains; `historyValue` resolves
 * the history targets that are entered.
 */
function computeEntrySet(
  transitions: Array<AnyTransitionDefinition>,
  domainHistoryValue: HistoryValue,
  historyValue: HistoryValue,
  resolveTransition: TransitionResultResolver,
  isActive: (stateNode: AnyStateNode) => boolean
) {
  const statesToEnter = new Set<AnyStateNode>();
  // those are states that were directly targeted or indirectly targeted by the explicit target
  // in other words, those are states for which initial actions should be executed
  // when we target `#deep_child` initial actions of its ancestors shouldn't be executed
  const statesForDefaultEntry = new Set<AnyStateNode>();
  const historyDefaultsByParent = new Map<
    AnyStateNode,
    AnyTransitionDefinition[]
  >();
  const addAncestorStatesToEnter = (
    ancestors: AnyStateNode[],
    reentrancyDomain: AnyStateNode | undefined
  ) => {
    for (const anc of ancestors) {
      if (!reentrancyDomain || isDescendant(anc, reentrancyDomain)) {
        statesToEnter.add(anc);
      }
      if (anc.type === 'parallel') {
        for (const child of getChildren(anc)) {
          if (!hasDescendantState(statesToEnter, child)) {
            statesToEnter.add(child);
            addDescendantStatesToEnter(child);
          }
        }
      }
    }
  };

  const addDescendantStatesToEnter = (stateNode: AnyStateNode) => {
    if (isHistoryNode(stateNode)) {
      if (historyValue[stateNode.id]) {
        const historyStateNodes = historyValue[stateNode.id];
        for (const s of historyStateNodes) {
          statesToEnter.add(s);
          addDescendantStatesToEnter(s);
        }
        for (const s of historyStateNodes) {
          addAncestorStatesToEnter(
            getProperAncestors(s, stateNode.parent),
            undefined
          );
        }
      } else {
        const historyDefaultTransition =
          resolveHistoryDefaultTransition(stateNode);
        const historyParent = stateNode.parent!;
        if (historyDefaultTransition === historyParent.initial) {
          statesForDefaultEntry.add(historyParent);
        } else {
          const defaults = historyDefaultsByParent.get(historyParent) ?? [];
          defaults.push(historyDefaultTransition);
          historyDefaultsByParent.set(historyParent, defaults);
        }
        const { targets } = resolveTransition(historyDefaultTransition);
        for (const s of targets ?? []) {
          statesToEnter.add(s);
          addDescendantStatesToEnter(s);
        }

        for (const s of targets ?? []) {
          addAncestorStatesToEnter(
            getProperAncestors(s, stateNode.parent),
            undefined
          );
        }
      }
      return;
    }

    if (stateNode.type === 'compound') {
      const initialStates = resolveTransition(stateNode.initial).targets ?? [];

      for (const initialState of initialStates) {
        if (!isHistoryNode(initialState)) {
          statesToEnter.add(initialState);
        }
      }
      statesForDefaultEntry.add(stateNode);
      for (const initialState of initialStates) {
        addDescendantStatesToEnter(initialState);
      }
      for (const initialState of initialStates) {
        addAncestorStatesToEnter(
          getProperAncestors(initialState, stateNode),
          undefined
        );
      }
      return;
    }

    if (stateNode.type === 'parallel') {
      for (const child of getChildren(stateNode)) {
        if (!hasDescendantState(statesToEnter, child)) {
          statesToEnter.add(child);
          statesForDefaultEntry.add(child);
          addDescendantStatesToEnter(child);
        }
      }
    }
  };

  const enteredTargetsByTransition = new Map<
    AnyTransitionDefinition,
    Set<AnyStateNode>
  >();
  for (const transition of transitions) {
    const domain = getTransitionDomain(
      transition,
      domainHistoryValue,
      resolveTransition
    );

    const { targets, reenter } = resolveTransition(transition);
    const enteredTargets = new Set<AnyStateNode>();
    enteredTargetsByTransition.set(transition, enteredTargets);

    for (const targetNode of targets ?? []) {
      if (
        !isHistoryNode(targetNode) &&
        (transition.source !== targetNode ||
          transition.source !== domain ||
          reenter) &&
        !(targetNode === domain && !targetNode.parent && isActive(targetNode))
      ) {
        enteredTargets.add(targetNode);
        statesToEnter.add(targetNode);
        statesForDefaultEntry.add(targetNode);
      }
      addDescendantStatesToEnter(targetNode);
    }
    const targetStates = getEffectiveTargetStates(
      transition,
      historyValue,
      resolveTransition
    );
    for (const s of targetStates) {
      const ancestors = getProperAncestors(s, domain);
      if (domain?.type === 'parallel') {
        ancestors.push(domain);
      }
      addAncestorStatesToEnter(
        ancestors,
        !transition.source.parent && reenter ? undefined : domain
      );
    }
    if (targets?.length && reenter && domain === transition.source) {
      // A reentering transition whose domain is its own source exits and
      // reenters the source, so the source must be entered explicitly —
      // it has no ancestor inside the domain to add it.
      statesToEnter.add(transition.source);
    }
  }

  return {
    statesToEnter,
    statesForDefaultEntry,
    historyDefaultsByParent,
    enteredTargetsByTransition
  };
}

const resolveStaticTransition: TransitionResultResolver = (transition) => ({
  targets: transition.target as AnyStateNode[] | undefined,
  context: undefined,
  reenter: transition.reenter,
  actions: undefined,
  internalEvents: undefined,
  input: undefined
});

/**
 * Returns the state nodes that `transition` enters, including the default
 * descendants and the ancestors it enters, without running it. The
 * transition's `target` and `reenter` are used as given, so pass a resolved
 * transition, such as one returned by `getMicrosteps()`, for a function
 * transition. History targets resolve from `historyValue`, which defaults to
 * no recorded history.
 *
 * @experimental
 */
export function getTransitionEntrySet(
  transition: AnyTransitionDefinition,
  historyValue: HistoryValue = {}
): AnyStateNode[] {
  return [
    ...computeEntrySet(
      [transition],
      historyValue,
      historyValue,
      resolveStaticTransition,
      // A transition runs while the machine, and so its root, is active.
      () => true
    ).statesToEnter
  ];
}

/** https://www.w3.org/TR/scxml/#microstepProcedure */
function microstep(
  transitions: Array<AnyTransitionDefinition>,
  currentSnapshot: AnyMachineSnapshot,
  actorScope: AnyActorScope,
  event: AnyEventObject,
  isInitial: boolean,
  internalQueue: Array<AnyEventObject>,
  selectionResults?: TransitionSelectionResults
): Microstep {
  const executableActions: ExecutableEffect[] = [];
  const internalEvents = currentSnapshot.machine._microstepHooks?.drain(
    actorScope.self
  );
  if (internalEvents?.length) {
    internalQueue.push(...internalEvents);
  }

  if (!transitions.length) {
    return [currentSnapshot, executableActions];
  }

  {
    const mutStateNodeSet = new Set(currentSnapshot.nodes as StateNode[]);
    let historyValue = currentSnapshot.historyValue;
    const originalContext = currentSnapshot.context;

    const filteredTransitions =
      transitions.length === 1
        ? transitions
        : removeConflictingTransitions(
            transitions,
            mutStateNodeSet,
            currentSnapshot,
            createTransitionResultResolver(
              currentSnapshot,
              event,
              actorScope,
              false,
              selectionResults
            )
          );
    const getCurrentTransitionResult = createTransitionResultResolver(
      currentSnapshot,
      event,
      actorScope,
      true,
      selectionResults
    );
    const changesState = filteredTransitions.some((transition) => {
      const { targets, reenter } = getCurrentTransitionResult(transition);
      return !!targets?.length || !!reenter;
    });
    const getStateActionsAndContext = (
      transitionFn: any,
      context: MachineContext,
      children: AnyMachineSnapshot['children'],
      input: Record<string, unknown> | undefined,
      kind: 'entry' | 'exit' | 'transition',
      stateNode: AnyStateNode
    ): [
      actions: any[],
      context: MachineContext | undefined,
      internalEvents: EventObject[] | undefined,
      children: AnyMachineSnapshot['children'] | undefined
    ] => {
      const actions: any[] = [];
      const internalEvents: EventObject[] = [];
      let updatedContext: MachineContext | undefined;

      const enqueue = createTransitionEnqueue(
        actorScope,
        actions,
        internalEvents,
        {
          registeredActors: currentSnapshot.machine.sources.actors,
          actorSubscriptions: true
        }
      );

      const args = isLazyActorScope(actorScope)
        ? withActorScope(
            {
              context,
              event,
              output: getEventOutput(event),
              children,
              actions: currentSnapshot.machine.sources.actions,
              actors: currentSnapshot.machine.sources.actors,
              guards: currentSnapshot.machine.sources.guards,
              delays: currentSnapshot.machine.sources.delays,
              input,
              stateNode
            },
            actorScope
          )
        : {
            context,
            event,
            output: getEventOutput(event),
            parent: actorScope.self._parent,
            self: actorScope.self,
            children,
            system: actorScope.system,
            actions: currentSnapshot.machine.sources.actions,
            actors: currentSnapshot.machine.sources.actors,
            guards: currentSnapshot.machine.sources.guards,
            delays: currentSnapshot.machine.sources.delays,
            input,
            stateNode
          };
      try {
        const res = transitionFn(args, enqueue);
        assertSyncTransitionResult(res, event, stateNode.id, kind);

        if (res?.context !== undefined) {
          updatedContext = mergeContextPatch(context, res.context);
        }

        return [actions, updatedContext, internalEvents, res?.children];
      } catch (error) {
        discardSpawnedActors(actorScope);
        throw error;
      } finally {
        closeTransitionEnqueue(enqueue);
      }
    };

    let nextState = currentSnapshot;
    const getInvokeStopActions = (
      stateNode: AnyStateNode,
      children: AnyMachineSnapshot['children']
    ): AnyAction[] => {
      const actions: AnyAction[] = [];
      const enqueue = createTransitionEnqueue(actorScope, actions, []);
      for (const invokeDef of stateNode.invoke) {
        const child = children[invokeDef.id];
        if (child) {
          enqueue.stop(child);
        }
      }
      return actions;
    };
    const exitStates = () => {
      const statesToExit = computeExitSet(
        filteredTransitions,
        mutStateNodeSet,
        currentSnapshot,
        getCurrentTransitionResult
      );

      statesToExit.sort((a, b) => b.order - a.order);

      let changedHistory: HistoryValue | undefined;
      const currentStateNodes = [...mutStateNodeSet];

      // From SCXML algorithm: https://www.w3.org/TR/scxml/#exitStates
      for (const exitStateNode of statesToExit) {
        for (const historyNode of Object.values(exitStateNode.states)) {
          if (historyNode.type !== 'history') {
            continue;
          }

          const predicate =
            historyNode.history === 'deep'
              ? (sn: AnyStateNode) =>
                  isAtomicStateNode(sn) && isDescendant(sn, exitStateNode)
              : (sn: AnyStateNode) => sn.parent === exitStateNode;

          changedHistory ??= { ...historyValue };
          changedHistory[historyNode.id] = currentStateNodes.filter(predicate);
        }
      }

      for (const exitStateNode of statesToExit) {
        const stateInput = getStateInput(currentSnapshot, exitStateNode.id);

        const [exitActions, nextContext, internalEvents, nextChildren] =
          exitStateNode.exit
            ? getStateActionsAndContext(
                exitStateNode.exit,
                nextState.context,
                nextState.children,
                stateInput,
                'exit',
                exitStateNode
              )
            : [[], undefined, undefined, undefined];
        if (internalEvents?.length) {
          internalQueue.push(...internalEvents);
        }
        if (nextContext || nextChildren) {
          nextState = cloneMachineSnapshot(nextState, {
            ...(nextContext ? { context: nextContext } : {}),
            ...(nextChildren ? { children: nextChildren } : {})
          });
        }
        const [resolvedState, resolvedActions] = resolveActionsWithContext(
          nextState,
          event,
          actorScope,
          exitActions
        );
        nextState = resolvedState;
        executableActions.push(...resolvedActions);

        const invokeStopActions = getInvokeStopActions(
          exitStateNode,
          nextState.children
        );
        if (invokeStopActions.length) {
          const [stoppedState, stopEffects] = resolveActionsWithContext(
            nextState,
            event,
            actorScope,
            invokeStopActions
          );
          nextState = stoppedState;
          executableActions.push(...stopEffects);
        }

        mutStateNodeSet.delete(exitStateNode);
      }

      historyValue = changedHistory || historyValue;
    };

    // Exit states
    if (!isInitial && changesState) {
      exitStates();
    }

    let context = nextState.context;
    const transitionActions: AnyAction[] = [];
    const internalEvents: EventObject[] = [];

    const resolvedTransitions: AnyTransitionDefinition[] = [];
    for (const t of filteredTransitions) {
      const res = getCurrentTransitionResult(t, true);
      if (t.to) {
        const resolvedTransition = {
          ...t,
          target: res.targets,
          reenter: res.reenter ?? t.reenter,
          definition: t
        } as AnyTransitionDefinition & {
          toJSON: () => Record<string, unknown>;
        };
        resolvedTransition.toJSON = () =>
          transitionDefinitionToJSON(resolvedTransition);
        resolvedTransitions.push(resolvedTransition);
      } else {
        resolvedTransitions.push(t);
      }
      if (res.context !== undefined) {
        context = mergeContextPatch(context, res.context);
      }
      if (res.actions) {
        transitionActions.push(...res.actions);
      }
      if (res.internalEvents) {
        internalEvents.push(...res.internalEvents);
      }
    }

    if (internalEvents.length) {
      internalQueue.push(...internalEvents);
    }

    const enterStates = () => {
      const getMachineOutput = (rootCompletionNode: AnyStateNode) => {
        const rootNode = nextState.machine.root;

        let completionOutput: unknown;
        if (
          rootCompletionNode.output !== undefined &&
          rootCompletionNode.parent
        ) {
          const rootDoneEvent = internalQueue.find(
            (e) =>
              e.type === 'xstate.done.state' &&
              (e as DoneStateEvent).stateId === rootNode.id
          ) as DoneStateEvent | undefined;
          completionOutput =
            rootDoneEvent && rootCompletionNode.parent === rootNode
              ? rootDoneEvent.output
              : resolveOutput(
                  rootCompletionNode.output,
                  nextState.context,
                  event,
                  actorScope.self,
                  stateInputMap[rootCompletionNode.id]
                );
        } else if (rootCompletionNode.type === 'parallel') {
          const parallelDoneEvent = internalQueue.find(
            (e) =>
              e.type === 'xstate.done.state' &&
              (e as DoneStateEvent).stateId === rootCompletionNode.id
          ) as DoneStateEvent | undefined;
          completionOutput = parallelDoneEvent?.output;
        }

        if (rootNode.output === undefined) {
          return rootCompletionNode.parent === rootNode
            ? completionOutput
            : undefined;
        }

        return resolveOutput(
          rootNode.output,
          nextState.context,
          createDoneStateEvent(rootCompletionNode.id, completionOutput),
          actorScope.self
        );
      };

      const {
        statesToEnter,
        statesForDefaultEntry,
        historyDefaultsByParent,
        enteredTargetsByTransition
      } = computeEntrySet(
        filteredTransitions,
        currentSnapshot.historyValue,
        historyValue,
        getCurrentTransitionResult,
        (stateNode) => mutStateNodeSet.has(stateNode)
      );

      if (isInitial) {
        for (const stateNode of (filteredTransitions[0] as any)
          ._statesForDefaultEntry ?? [currentSnapshot.machine.root]) {
          statesForDefaultEntry.add(stateNode);
        }
      }

      // Keep only the inputs of states still active after exiting, so exited
      // (and re-entered) states never see a stale input.
      const stateInputMap: Record<string, Record<string, unknown>> = {};
      let stateInputsChanged = false;
      const activeIds = new Set([...mutStateNodeSet].map((sn) => sn.id));
      for (const [id, input] of Object.entries(
        currentSnapshot._stateInputs ?? {}
      )) {
        if (activeIds.has(id)) {
          stateInputMap[id] = input;
        } else {
          stateInputsChanged = true;
        }
      }
      for (const transition of filteredTransitions) {
        const { targets, input } = getCurrentTransitionResult(transition, true);
        if (input && targets) {
          for (const targetNode of targets.filter((targetNode) =>
            enteredTargetsByTransition.get(transition)?.has(targetNode)
          )) {
            stateInputMap[targetNode.id] = input;
            stateInputsChanged = true;
          }
        }
      }

      const completedNodes = new Set<AnyStateNode>();
      const root = currentSnapshot.machine.root;
      const defaultOnlyRoot =
        (statesForDefaultEntry.has(root) ||
          historyDefaultsByParent.has(root)) &&
        !statesToEnter.has(root);
      for (const stateNodeToEnter of [
        ...statesToEnter,
        ...(defaultOnlyRoot ? [root] : [])
      ].sort((a, b) => a.order - b.order)) {
        const entering = statesToEnter.has(stateNodeToEnter);
        mutStateNodeSet.add(stateNodeToEnter);
        const actions: AnyAction[] = [];
        // Read the children for each state: the entry actions of the states
        // entered before this one may have spawned or stopped children.
        let children = nextState.children;

        // Final states are inert, so (as in SCXML) their invocations never
        // start.
        const pendingInvokes: Array<{
          actor: AnyActor;
          input: (typeof stateNodeToEnter.invoke)[number]['input'];
        }> = [];
        const stateInput = stateInputMap[stateNodeToEnter.id];
        try {
          for (const invokeDef of !entering || stateNodeToEnter.type === 'final'
            ? []
            : stateNodeToEnter.invoke) {
            let src = invokeDef.logic;
            if (typeof src === 'function') {
              src = src({
                actors: currentSnapshot.machine.sources.actors,
                context: nextState.context,
                event,
                self: actorScope.self
              });
            }

            const logic =
              typeof src === 'string'
                ? currentSnapshot.machine.sources.actors[src]
                : src;

            if (!logic) {
              throw new Error(
                isDevelopment
                  ? `Actor logic '${typeof src === 'string' ? src : 'inline'}' not implemented in ${describeMachine(currentSnapshot.machine.id)}`
                  : xstateError(15, typeof src === 'string' ? src : 'inline')
              );
            }

            assertChildIdFree(actorScope, invokeDef.id);
            const actor = createChildActorRef(actorScope, logic, {
              ...invokeDef,
              // A `src` function may return a registered key, which persists.
              src: typeof src === 'string' ? src : undefined,
              input: undefined,
              _deferInitialization: true,
              parent: actorScope.self,
              syncSnapshot: !!invokeDef.onSnapshot
            });
            // Persistence restores a source-less child through its invoke
            // definition only when the invoke created it.
            (actor as { _invoked?: boolean })._invoked = true;

            pendingInvokes.push({ actor, input: invokeDef.input });

            actions.push({
              action: builtInActions['@xstate.spawn'],
              args: [actor]
            });

            if (invokeDef.id) {
              children = { ...children, [invokeDef.id]: actor };
            }
          }

          if (pendingInvokes.length) {
            nextState = cloneMachineSnapshot(nextState, { children });
          }
          let context = nextState.context;
          let contextChangedByEntry = false;

          if (entering && stateNodeToEnter.entry) {
            const [
              resultActions,
              nextContext,
              nextInternalEvents,
              nextChildren
            ] = getStateActionsAndContext(
              stateNodeToEnter.entry,
              context,
              children,
              stateInput,
              'entry',
              stateNodeToEnter
            );
            actions.push(...resultActions);
            if (nextInternalEvents?.length) {
              internalQueue.push(...nextInternalEvents);
            }
            if (nextContext) {
              context = nextContext;
              contextChangedByEntry = true;
            }
            if (nextChildren) {
              nextState = cloneMachineSnapshot(nextState, {
                children: nextChildren
              });
            }
          }

          if (contextChangedByEntry) {
            nextState = cloneMachineSnapshot(nextState, { context });
          }

          // Entry can address reserved refs. Initialize them only after its
          // context patch, before resolving the queued sends and listeners.
          for (const { actor, input } of pendingInvokes) {
            actorScope.system.initializeActorRef(
              actor,
              typeof input === 'function'
                ? input({
                    self: actorScope.self,
                    context: nextState.context,
                    event,
                    input: stateInput,
                    output: getEventOutput(event)
                  })
                : input
            );
          }
        } catch (error) {
          discardSpawnedActors(actorScope);
          throw error;
        }

        const historyDefaults = historyDefaultsByParent.get(stateNodeToEnter);
        const defaultTransitions = statesForDefaultEntry.has(stateNodeToEnter)
          ? [stateNodeToEnter.initial, ...(historyDefaults ?? [])]
          : historyDefaults;
        if (defaultTransitions) {
          for (const defaultTransition of defaultTransitions) {
            const {
              actions: initialActions,
              context: initialContext,
              input: initialInput,
              internalEvents: initialInternalEvents
            } = getTransitionResult(
              defaultTransition,
              nextState,
              event,
              actorScope
            );
            if (initialActions) {
              actions.push(...initialActions);
            }
            if (initialInternalEvents?.length) {
              internalQueue.push(...initialInternalEvents);
            }
            if (initialContext !== undefined) {
              nextState = cloneMachineSnapshot(nextState, {
                context: mergeContextPatch(nextState.context, initialContext)
              });
            }
            if (initialInput && defaultTransition.target) {
              for (const targetNode of defaultTransition.target) {
                stateInputMap[targetNode.id] = initialInput;
                stateInputsChanged = true;
              }
            }
          }
        }

        const [resolvedState, resolvedActions] = resolveActionsWithContext(
          nextState,
          event,
          actorScope,
          actions
        );
        nextState = resolvedState;
        actions.length = 0;
        executableActions.push(...resolvedActions);

        if (stateNodeToEnter.type !== 'final') {
          continue;
        }

        const parent = stateNodeToEnter.parent;
        let ancestorMarker =
          parent?.type === 'parallel' ? parent : parent?.parent;
        let rootCompletionNode = ancestorMarker || stateNodeToEnter;

        if (parent?.type === 'compound') {
          internalQueue.push(
            createDoneStateEvent(
              parent.id,
              stateNodeToEnter.output !== undefined
                ? resolveOutput(
                    stateNodeToEnter.output,
                    nextState.context,
                    event,
                    actorScope.self,
                    stateInput
                  )
                : undefined
            )
          );
        }

        while (
          ancestorMarker?.type === 'parallel' &&
          !completedNodes.has(ancestorMarker) &&
          isInFinalState(mutStateNodeSet, ancestorMarker)
        ) {
          completedNodes.add(ancestorMarker);
          const regionOutput: Record<string, unknown> = {};
          for (const region of getChildren(ancestorMarker)) {
            if (region.type === 'final') {
              regionOutput[region.key] =
                region.output !== undefined
                  ? resolveOutput(
                      region.output,
                      nextState.context,
                      event,
                      actorScope.self,
                      stateInputMap[region.id]
                    )
                  : undefined;
              continue;
            }

            if (region.type === 'parallel') {
              const regionDoneEvent = internalQueue.find(
                (e) =>
                  e.type === 'xstate.done.state' &&
                  (e as DoneStateEvent).stateId === region.id
              ) as DoneStateEvent | undefined;
              regionOutput[region.key] = regionDoneEvent?.output;
              continue;
            }

            const finalChild = getChildren(region).find(
              (s) => s.type === 'final' && mutStateNodeSet.has(s)
            );
            regionOutput[region.key] =
              finalChild?.output !== undefined
                ? resolveOutput(
                    finalChild.output,
                    nextState.context,
                    event,
                    actorScope.self,
                    stateInputMap[finalChild.id]
                  )
                : undefined;
          }
          internalQueue.push(
            createDoneStateEvent(ancestorMarker.id, regionOutput)
          );
          rootCompletionNode = ancestorMarker;
          ancestorMarker = ancestorMarker.parent;
        }
        if (ancestorMarker) {
          continue;
        }

        nextState = cloneMachineSnapshot(nextState, {
          status: 'done',
          output: getMachineOutput(rootCompletionNode)
        });
      }

      if (stateInputsChanged) {
        nextState = cloneMachineSnapshot(nextState, {
          _stateInputs: stateInputMap
        });
      }
    };

    // Execute transition content
    const [resolvedTransitionState, transitionExecutableEffects] =
      resolveActionsWithContext(
        nextState,
        event,
        actorScope,
        transitionActions
      );
    nextState = resolvedTransitionState;
    executableActions.push(...transitionExecutableEffects);
    if (context && context !== currentSnapshot.context) {
      nextState = cloneMachineSnapshot(nextState, { context });
    }

    const transitionContent =
      nextState.machine._microstepHooks?.transitionContent?.(
        filteredTransitions,
        [...mutStateNodeSet]
      );
    if (transitionContent) {
      const source = filteredTransitions[0].source;
      const [actions, nextContext, raisedEvents, nextChildren] =
        getStateActionsAndContext(
          transitionContent,
          nextState.context,
          nextState.children,
          getStateInput(nextState, source.id),
          'transition',
          source
        );
      if (raisedEvents?.length) {
        internalQueue.push(...raisedEvents);
      }
      if (nextContext || nextChildren) {
        nextState = cloneMachineSnapshot(nextState, {
          ...(nextContext ? { context: nextContext } : {}),
          ...(nextChildren ? { children: nextChildren } : {})
        });
      }
      const [resolvedState, effects] = resolveActionsWithContext(
        nextState,
        event,
        actorScope,
        actions
      );
      nextState = resolvedState;
      executableActions.push(...effects);
    }

    // Enter states
    if (isInitial || changesState) {
      enterStates();
    }

    const nextStateNodes = [...mutStateNodeSet];

    if (nextState.status === 'done') {
      const allExitActions: AnyAction[] = [];
      const nextStateNodesToExit = nextStateNodes.sort(
        (a, b) => b.order - a.order
      );

      nextStateNodesToExit.forEach((stateNode) => {
        if (stateNode.exit) {
          const stateInput = getStateInput(nextState, stateNode.id);
          const [exitActions, nextContext, nextInternalEvents, nextChildren] =
            getStateActionsAndContext(
              stateNode.exit,
              nextState.context,
              nextState.children,
              stateInput,
              'exit',
              stateNode
            );
          if (nextContext || nextChildren) {
            nextState = cloneMachineSnapshot(nextState, {
              ...(nextContext ? { context: nextContext } : {}),
              ...(nextChildren ? { children: nextChildren } : {})
            });
          }
          allExitActions.push(...exitActions);
          if (nextInternalEvents?.length) {
            internalQueue.push(...nextInternalEvents);
          }
        }
      });

      const [resolvedState, resolvedActions] = resolveActionsWithContext(
        nextState,
        event,
        actorScope,
        allExitActions
      );
      nextState = resolvedState;
      executableActions.push(...resolvedActions);

      const [stoppedState, stopEffects] = stopChildren(
        nextState,
        event,
        actorScope
      );
      nextState = stoppedState;
      executableActions.push(...stopEffects);

      const [withoutTimers, cancelEffects] = cancelTimers(
        nextState,
        event,
        actorScope
      );
      nextState = withoutTimers;
      executableActions.push(...cancelEffects);
    }

    if (
      historyValue === currentSnapshot.historyValue &&
      currentSnapshot.nodes.length === mutStateNodeSet.size &&
      currentSnapshot.nodes.every((node) =>
        mutStateNodeSet.has(node as StateNode)
      )
    ) {
      // If context was changed (e.g. by entry actions during self-transition),
      // clone to ensure reference inequality for eventless transition re-evaluation
      if (nextState.context !== originalContext) {
        return [
          nextState === currentSnapshot
            ? cloneMachineSnapshot(nextState)
            : nextState,
          executableActions,
          resolvedTransitions
        ];
      }
      return [nextState, executableActions, resolvedTransitions];
    }

    return [
      cloneMachineSnapshot(nextState, {
        _nodes: nextStateNodes,
        historyValue
      }),
      executableActions,
      resolvedTransitions
    ];
  }
}

/**
 * Gets the transition result for a given transition without executing the
 * transition.
 */
export function getTransitionResult(
  transition: Pick<AnyTransitionDefinition, 'target' | 'to' | 'source'> & {
    reenter?: AnyTransitionDefinition['reenter'];
    input?: AnyTransitionDefinition['input'];
    context?: AnyTransitionDefinition['context'];
  },
  snapshot: AnyMachineSnapshot,
  event: AnyEventObject,
  actorScope: AnyActorScope,
  options?: {
    resolveActions?: boolean;
    selectionResult?: TransitionSelectionResult;
  }
): {
  targets: Readonly<AnyStateNode[]> | undefined;
  context: MachineContext | undefined;
  actions: AnyAction[] | undefined;
  reenter?: boolean;
  internalEvents: EventObject[] | undefined;
  input: Record<string, unknown> | undefined;
} {
  let transitionArgs: any;
  const getTransitionArgs = () =>
    (transitionArgs ??= isLazyActorScope(actorScope)
      ? withActorScope(
          {
            context: snapshot.context,
            event,
            output: getEventOutput(event),
            value: snapshot.value,
            children: snapshot.children,
            actions: snapshot.machine.sources.actions,
            actors: snapshot.machine.sources.actors,
            guards: snapshot.machine.sources.guards,
            delays: snapshot.machine.sources.delays,
            reject,
            input: getStateInput(snapshot, transition.source.id)
          },
          actorScope
        )
      : {
          context: snapshot.context,
          event,
          output: getEventOutput(event),
          value: snapshot.value,
          children: snapshot.children,
          system: actorScope.system,
          parent: actorScope.self._parent,
          self: actorScope.self,
          actions: snapshot.machine.sources.actions,
          actors: snapshot.machine.sources.actors,
          guards: snapshot.machine.sources.guards,
          delays: snapshot.machine.sources.delays,
          reject,
          input: getStateInput(snapshot, transition.source.id)
        });

  if (transition.to) {
    const actions: AnyAction[] = [];
    const internalEvents: EventObject[] = [];
    let attemptedRefProducingEffect = false;
    let res;
    if (
      options?.selectionResult?.reusable &&
      (options.resolveActions === false ||
        options.selectionResult.operations.length === 0)
    ) {
      res = options.selectionResult.result;
    } else {
      const enqueue = createTransitionEnqueue(
        actorScope,
        actions,
        internalEvents,
        {
          registeredActors: snapshot.machine.sources.actors,
          actorSubscriptions: true,
          createActors: options?.resolveActions ?? true,
          onRefProducingCall: () => {
            attemptedRefProducingEffect = true;
          }
        }
      );
      const speculativeSelection =
        options?.resolveActions === false
          ? beginTransitionSelection(
              getActorScopeParent(actorScope),
              'suppress'
            )
          : undefined;
      try {
        if (options?.selectionResult?.reusable) {
          res = options.selectionResult.result;
          for (const operation of options.selectionResult.operations) {
            operation(enqueue);
          }
        } else {
          res = transition.to(getTransitionArgs(), enqueue);
          assertSyncTransitionResult(res, event, transition.source.id);
        }
      } finally {
        speculativeSelection?.close();
        closeTransitionEnqueue(enqueue);
      }
    }

    if (isRejection(res)) {
      assertRejectionResult(res, snapshot.machine.schemas?.rejections);
      if (
        actions.length ||
        internalEvents.length ||
        attemptedRefProducingEffect
      ) {
        throw new Error(
          'A rejecting transition cannot enqueue effects. Check rejection conditions before calling enq.'
        );
      }
      return {
        targets: undefined,
        context: undefined,
        actions: undefined,
        internalEvents: undefined,
        input: undefined
      };
    }

    const targets = res?.target
      ? resolveTarget(transition.source, toArray(res.target) as string[])
      : undefined;

    const resolvedInput =
      res?.input ??
      (typeof transition.input === 'function'
        ? transition.input({
            context: snapshot.context,
            event,
            output: getEventOutput(event)
          })
        : transition.input);

    return {
      targets: targets,
      context: res?.context,
      reenter: res?.reenter,
      actions,
      internalEvents,
      input: resolvedInput
    };
  }

  // Resolve input for regular transitions
  const resolvedInput =
    typeof transition.input === 'function'
      ? transition.input({
          context: snapshot.context,
          event,
          output: getEventOutput(event)
        })
      : transition.input;
  const resolvedContext =
    typeof transition.context === 'function'
      ? transition.context(getTransitionArgs())
      : transition.context;

  return {
    targets: transition.target as AnyStateNode[] | undefined,
    context: resolvedContext,
    reenter: transition.reenter,
    actions: undefined,
    internalEvents: undefined,
    input: resolvedInput
  };
}

/**
 * Microsteps one macrostep may take before development builds warn, when the
 * machine sets no `maxIterations` bound.
 */
const LONG_MACROSTEP_WARNING = 1000;

/** Machines that already logged the long-macrostep warning. */
const warnedLongMacrostep = new WeakSet<object>();

/**
 * Thrown when one macrostep takes more microsteps than the machine's
 * `options.maxIterations` (unbounded by default) without reaching a stable state,
 * usually because eventless transitions or raised events form a cycle.
 *
 * @public
 */
export class InfiniteTransitionError extends Error {
  /** The id of the actor that was transitioning, if any. */
  public readonly actorId: string | undefined;
  /** The event being processed. */
  public readonly event: EventObject;
  /** The microstep bound that was exceeded. */
  public readonly maxIterations: number;
  /** The last (up to 5) state values visited, oldest first. */
  public readonly states: StateValue[];

  constructor(
    actorId: string | undefined,
    event: EventObject,
    maxIterations: number,
    states: StateValue[]
  ) {
    super(
      isDevelopment
        ? `Infinite loop detected in actor "${actorId}" processing event "${
            event.type
          }": more than ${maxIterations} microsteps without reaching a stable state. Last states: ${states
            .map((value) => JSON.stringify(value))
            .join(
              ' -> '
            )}. Check for a cycle of eventless transitions or raised events, or raise the bound with createMachine({ options: { maxIterations } }).`
        : xstateError(16, actorId, event.type, maxIterations)
    );
    this.name = 'InfiniteTransitionError';
    this.actorId = actorId;
    this.event = event;
    this.maxIterations = maxIterations;
    this.states = states.slice();
  }
}

export function macrostep(
  snapshot: AnyMachineSnapshot,
  event: EventObject,
  actorScope: AnyActorScope,
  internalQueue: AnyEventObject[],
  initialMicrosteps: Microstep[] = []
): {
  snapshot: typeof snapshot;
  microsteps: Microstep[];
} {
  // A done, error or stopped snapshot processes no events, as in an actor:
  // every event is unhandled. The initial macrostep passes `initialMicrosteps`
  // and may start from a snapshot that is already done.
  if (snapshot.status !== 'active' && !initialMicrosteps.length) {
    return { snapshot, microsteps: [[snapshot, [], []]] };
  }
  let nextSnapshot = snapshot;
  const microsteps: Microstep[] = initialMicrosteps.slice();
  // Whether a transition handled the external event. A handled event always
  // yields a new snapshot object, so `result[0] === snapshot` (with no
  // effects) identifies an unhandled event.
  let handled = false;

  function removeTerminatedChild(terminalEvent: EventObject) {
    if (
      terminalEvent.type !== 'xstate.done.actor' &&
      terminalEvent.type !== 'xstate.error.actor'
    ) {
      return;
    }

    const { actorId, sessionId } = terminalEvent as AnyEventObject & {
      actorId?: string;
      sessionId?: string;
    };
    if (!actorId) {
      return;
    }
    const child = nextSnapshot.children[actorId];
    if (!child) {
      return;
    }
    // The same staleness rule matchesActorSession applies to transition
    // selection: a completion from a different incarnation must not remove
    // the still-running child either.
    if (child.sessionId !== undefined && child.sessionId !== sessionId) {
      return;
    }

    const children = { ...nextSnapshot.children };
    delete children[actorId];
    actorScope.system._unregister(child);
    nextSnapshot = cloneMachineSnapshot(nextSnapshot, { children });

    if (microsteps.length) {
      const [, lastEffects, lastTransitions] = microsteps.at(-1)!;
      microsteps[microsteps.length - 1] = [
        nextSnapshot,
        lastEffects,
        lastTransitions
      ];
    } else {
      microsteps.push([nextSnapshot, [], []]);
    }
  }

  function completeMacrostep() {
    if (handled && nextSnapshot === snapshot) {
      nextSnapshot = cloneMachineSnapshot(snapshot, {});
      if (microsteps.at(-1)?.[0] === snapshot) {
        const [, lastEffects, lastTransitions] = microsteps.at(-1)!;
        microsteps[microsteps.length - 1] = [
          nextSnapshot,
          lastEffects,
          lastTransitions
        ];
      }
    }
    const effects = microsteps.flatMap(([, actions]) => actions);
    const starts = deriveDeferredStarts(effects);
    const shouldTerminate =
      (snapshot.status === 'active' || initialMicrosteps.length > 0) &&
      (nextSnapshot.status === 'done' || nextSnapshot.status === 'error');

    if (starts.length || shouldTerminate) {
      const terminalEffects = shouldTerminate
        ? [...starts, createTerminationEffect(actorScope, nextSnapshot)]
        : starts;
      if (microsteps.length) {
        const [lastSnapshot, lastEffects, lastTransitions] = microsteps.at(-1)!;
        microsteps[microsteps.length - 1] = [
          lastSnapshot,
          [...lastEffects, ...terminalEffects],
          lastTransitions
        ];
      } else {
        microsteps.push([nextSnapshot, terminalEffects, []]);
      }
    }

    completeSpawnAllocation(actorScope);
    return { snapshot: nextSnapshot, microsteps };
  }

  function addMicrostep(
    step: Microstep,
    transitions: AnyTransitionDefinition[]
  ) {
    transitions = step[2] ?? transitions;
    // collect microsteps; their transitions are surfaced on the enclosing
    // '@xstate.transition' event via its `microsteps[]` facet (there is no
    // standalone microstep event) and returned by `getMicrosteps()`
    if (
      !isInertActorScope(actorScope) &&
      (event.type === XSTATE_INIT ||
        (actorScope.system._hasInspectionObservers?.() ?? true))
    ) {
      const collectedMicrosteps =
        ((actorScope.self as any)._collectedMicrosteps as any[]) || [];
      collectedMicrosteps.push(...transitions);
      (actorScope.self as any)._collectedMicrosteps = collectedMicrosteps;
    }
    microsteps.push([step[0], step[1], transitions]);
  }

  // Handle stop event
  if (event.type === XSTATE_STOP) {
    const [stoppedChildrenSnapshot, stopEffects] = stopChildren(
      nextSnapshot,
      event,
      actorScope
    );
    const [withoutTimers, cancelEffects] = cancelTimers(
      stoppedChildrenSnapshot,
      event,
      actorScope
    );
    nextSnapshot = cloneMachineSnapshot(withoutTimers, {
      status: 'stopped'
    });
    addMicrostep([nextSnapshot, [...stopEffects, ...cancelEffects]], []);
    return completeMacrostep();
  }

  let nextEvent = event;

  if (event.type === XSTATE_TIMER) {
    const key = readTimerKey(event);
    const index = key
      ? nextSnapshot.timers.findIndex(
          (timer) =>
            matchesTimerKey(timer, key) &&
            (!('occurrence' in event) || timer.occurrence === event.occurrence)
        )
      : -1;
    if (index === -1) {
      return completeMacrostep();
    }

    const timer = nextSnapshot.timers[index];
    const timers = nextSnapshot.timers.filter((_, i) => i !== index);
    nextSnapshot = cloneMachineSnapshot(nextSnapshot, { timers });
    if (timer.type === '@xstate.raise') {
      internalQueue.push(timer.event);
      addMicrostep([nextSnapshot, []], []);
    } else {
      const target = timer.target === 'self' ? actorScope.self : timer.target;
      addMicrostep(
        [nextSnapshot, [createSendToEffect(actorScope, target, timer.event)]],
        []
      );
    }
  }

  // Assume the state is at rest (no raised events)
  // Determine the next state based on the next microstep
  if (nextEvent.type !== XSTATE_INIT && nextEvent.type !== XSTATE_TIMER) {
    const currentEvent = nextEvent;
    const isErr = isErrorEvent(currentEvent);
    const selectionResults: TransitionSelectionResults = new Map();

    const transitions = nextSnapshot.machine.getTransitionData(
      nextSnapshot as any,
      currentEvent,
      actorScope,
      selectionResults
    );

    const rejected = [...selectionResults.values()].some((result) =>
      isRejection(result.result)
    );
    if (isErr && !transitions.length && !rejected) {
      if (
        currentEvent.type === 'xstate.error.actor' &&
        !matchesActorSession(
          currentEvent,
          nextSnapshot,
          (currentEvent as AnyEventObject).actorId
        )
      ) {
        return completeMacrostep();
      }
      // TODO: we should likely only allow transitions selected by very explicit descriptors
      // `*` shouldn't be matched, likely `xstate.error.*` shouldn't be either
      nextSnapshot = cloneMachineSnapshot<typeof snapshot>(snapshot, {
        status: 'error',
        error: currentEvent.error
      });
      addMicrostep([nextSnapshot, []], []);
      removeTerminatedChild(currentEvent);
      return completeMacrostep();
    }
    handled = transitions.length > 0 || rejected;
    const step = microstep(
      transitions,
      snapshot,
      actorScope,
      nextEvent,
      false, // isInitial
      internalQueue,
      selectionResults
    );
    nextSnapshot = step[0];
    addMicrostep(step, transitions);
    removeTerminatedChild(currentEvent);
  }

  if (
    !internalQueue.length &&
    snapshot.machine._hasEventlessTransitions === false
  ) {
    return completeMacrostep();
  }

  // A timer notification must not run eventless transitions before delivery.
  let shouldSelectEventlessTransitions = event.type !== XSTATE_TIMER;
  const maxIterations = snapshot.machine.options?.maxIterations ?? Infinity;
  let iterationCount = 0;
  // The last few state values visited, for the infinite-loop error.
  const recentStates: StateValue[] = [];

  while (nextSnapshot.status === 'active') {
    iterationCount++;
    if (iterationCount > maxIterations) {
      throw new InfiniteTransitionError(
        actorScope.self?.id,
        event,
        maxIterations,
        recentStates
      );
    }
    if (
      isDevelopment &&
      iterationCount === LONG_MACROSTEP_WARNING + 1 &&
      maxIterations === Infinity &&
      !warnedLongMacrostep.has(snapshot.machine)
    ) {
      warnedLongMacrostep.add(snapshot.machine);
      console.warn(
        `Actor "${actorScope.self?.id}" took more than ${LONG_MACROSTEP_WARNING} microsteps processing event "${event.type}" without reaching a stable state. Last states: ${recentStates
          .map((value) => JSON.stringify(value))
          .join(
            ' -> '
          )}. Check for a cycle of eventless transitions or raised events. To stop a runaway macrostep with an InfiniteTransitionError, set createMachine({ options: { maxIterations } }).`
      );
    }
    recentStates.push(nextSnapshot.value);
    if (recentStates.length > 5) {
      recentStates.shift();
    }

    let selectionResults: TransitionSelectionResults | undefined;
    let enabledTransitions: AnyTransitionDefinition[] = [];
    if (shouldSelectEventlessTransitions) {
      // Share the selection evaluations with `microstep`, as the event
      // transition branch does, so a taken eventless transition function is
      // not evaluated again when its result is applied.
      selectionResults = new Map();
      enabledTransitions = selectEventlessTransitions(
        nextSnapshot,
        nextEvent,
        actorScope,
        selectionResults
      );
    }

    // eventless transitions should always be selected after selecting *regular* transitions
    // by assigning `undefined` to `previousState` we ensure that `shouldSelectEventlessTransitions` gets always computed to true in such a case
    const previousState = enabledTransitions.length ? nextSnapshot : undefined;
    // Failed eventless guards can raise events even when no transition wins.
    const raisedEvents = nextSnapshot.machine._microstepHooks?.drain(
      actorScope.self
    );
    if (raisedEvents?.length) {
      internalQueue.push(...raisedEvents);
    }

    if (!enabledTransitions.length) {
      if (!internalQueue.length) {
        break;
      }
      nextEvent = internalQueue.shift()!;
      selectionResults = new Map();
      enabledTransitions = nextSnapshot.machine.getTransitionData(
        nextSnapshot as any,
        nextEvent,
        actorScope,
        selectionResults
      );
    }

    const step = microstep(
      enabledTransitions,
      nextSnapshot,
      actorScope,
      nextEvent,
      false,
      internalQueue,
      selectionResults
    );
    nextSnapshot = step[0];
    shouldSelectEventlessTransitions = nextSnapshot !== previousState;
    addMicrostep(step, enabledTransitions);
    removeTerminatedChild(nextEvent);
  }

  return completeMacrostep();
}

/**
 * Resolves a partial state value with its full representation in the state
 * node's machine.
 *
 * @param stateValue The partial state value to resolve.
 */
export function resolveStateValue(
  rootNode: AnyStateNode,
  stateValue: StateValue
): StateValue {
  const allStateNodes = getAllStateNodes(getStateNodes(rootNode, stateValue));
  return getStateValue(rootNode, allStateNodes);
}

export function hasEffect(
  transition: AnyTransitionDefinition,
  context: MachineContext,
  event: EventObject,
  snapshot: AnyMachineSnapshot,
  actorScope: AnyActorScope
): boolean {
  if (transition.to) {
    return evaluateTransitionFunction(
      transition.to,
      context,
      event,
      snapshot,
      actorScope,
      snapshot.machine.sources,
      transition.source.id
    ).enabled;
  }

  return false;
}

/**
 * Throws when a transition, entry, or exit function returned a promise. The promise's
 * rejection is observed so it is never reported as unhandled.
 */
function assertSyncTransitionResult(
  res: unknown,
  event: EventObject,
  sourceId: string,
  kind?: 'entry' | 'exit' | 'transition'
): void {
  if (res && typeof (res as PromiseLike<unknown>).then === 'function') {
    void Promise.resolve(res as PromiseLike<unknown>).catch(() => {});
    throw new Error(
      !isDevelopment
        ? xstateError(17, kind ?? 'transition', sourceId, event.type)
        : kind && kind !== 'transition'
          ? `${kind === 'entry' ? 'Entry' : 'Exit'} functions must be synchronous. The ${kind} function of state "${sourceId}" returned a promise (event "${event.type}"). Move async work into an invoked or spawned actor, or enq.effect.`
          : `Transition functions must be synchronous. Transition for event "${event.type}" in state "${sourceId}" returned a promise. Move async work into an invoked or spawned actor, or enq.effect.`
    );
  }
}

type RecordedEnqueue = (enqueue: EnqueueObject<any, any>) => void;

function createTransitionSelection(parent: AnyActor | undefined) {
  const selection = beginTransitionSelection(parent);
  const { frame } = selection;
  const operations: RecordedEnqueue[] = [];
  let closed = false;
  const record = (operation: RecordedEnqueue) => {
    if (closed) {
      return lateEnqueueCall();
    }
    operations.push(operation);
  };
  const abortRefProducingCall = (): any => {
    if (closed) {
      return lateEnqueueCall();
    }
    frame.requiresReevaluation = true;
    throw transitionEffectSignal;
  };
  const enqueue = createEnqueueObject(
    {
      cancel: (...args) => record((enq) => enq.cancel(...args)),
      emit: (...args) => record((enq) => enq.emit(...args)),
      log: (...args) => record((enq) => enq.log(...args)),
      raise: (event, options) => {
        if (closed) {
          return lateEnqueueCall();
        }
        assertRaiseEvent(event);
        record((enq) => enq.raise(event, options));
      },
      sendTo: (...args) => record((enq) => enq.sendTo(...args)),
      stop: (...args) => record((enq) => enq.stop(...args)),
      spawn: abortRefProducingCall,
      listen: abortRefProducingCall,
      subscribeTo: abortRefProducingCall
    },
    (...args) => record((enq) => enq(...args))
  );
  return {
    frame,
    enqueue,
    operations,
    close() {
      closed = true;
      selection.close();
    }
  };
}

function evaluateTransitionFunction(
  transitionTo: NonNullable<AnyTransitionDefinition['to']>,
  context: MachineContext,
  event: EventObject,
  snapshot: AnyMachineSnapshot,
  actorScope: AnyActorScope,
  sources: AnyMachineSnapshot['machine']['sources'],
  sourceId: string
): TransitionSelectionResult {
  let res;
  const selection = createTransitionSelection(getActorScopeParent(actorScope));
  try {
    res = transitionTo(
      withActorScope(
        {
          context,
          event,
          output: getEventOutput(event),
          value: snapshot.value,
          children: snapshot.children,
          actions: sources.actions,
          actors: sources.actors,
          guards: sources.guards,
          delays: sources.delays,
          reject,
          input: getStateInput(snapshot, sourceId)
        },
        actorScope
      ),
      selection.enqueue
    );
  } catch (err) {
    if (err === transitionEffectSignal) {
      return { enabled: true, result: undefined, reusable: false };
    }
    throw err;
  } finally {
    selection.close();
  }
  assertSyncTransitionResult(res, event, sourceId);

  if (isRejection(res)) {
    assertRejectionResult(res, snapshot.machine.schemas?.rejections);
    if (selection.operations.length || selection.frame.requiresReevaluation) {
      throw new Error(
        'A rejecting transition cannot enqueue effects. Check rejection conditions before calling enq.'
      );
    }
  }

  if (selection.frame.requiresReevaluation) {
    return { enabled: true, result: undefined, reusable: false };
  }
  return {
    enabled: res !== undefined || selection.operations.length > 0,
    result: res,
    reusable: true,
    operations: selection.operations
  };
}

function stopChildren(
  snapshot: AnyMachineSnapshot,
  event: AnyEventObject,
  actorScope: AnyActorScope
): [AnyMachineSnapshot, ExecutableEffect[]] {
  let children: AnyActor[];
  if (
    !snapshot.children ||
    (children = Object.values(snapshot.children).filter(Boolean) as AnyActor[])
      .length === 0
  ) {
    return [snapshot, []];
  }
  const actions: AnyAction[] = [];
  const enqueue = createTransitionEnqueue(actorScope, actions, []);
  for (const child of children) {
    enqueue.stop(child);
  }
  return resolveActionsWithContext(snapshot, event, actorScope, actions);
}

function cancelTimers(
  snapshot: AnyMachineSnapshot,
  event: AnyEventObject,
  actorScope: AnyActorScope
): [AnyMachineSnapshot, ExecutableEffect[]] {
  if (!snapshot.timers.length) {
    return [snapshot, []];
  }
  const actions: AnyAction[] = [];
  const enqueue = createTransitionEnqueue(actorScope, actions, []);
  for (const timer of snapshot.timers) {
    (enqueue.cancel as unknown as (key: TimerKey) => void)(getTimerKey(timer));
  }
  return resolveActionsWithContext(snapshot, event, actorScope, actions);
}

function selectEventlessTransitions(
  snapshot: AnyMachineSnapshot,
  event: AnyEventObject,
  actorScope: AnyActorScope,
  selectionResults?: TransitionSelectionResults
) {
  snapshot.machine._microstepHooks?.begin(actorScope.self);
  selectionResults ??= new Map();
  const enabledTransitionSet: Set<AnyTransitionDefinition> = new Set();
  const atomicStates = snapshot.nodes
    .filter(isAtomicStateNode)
    .sort((a, b) => a.order - b.order);

  for (const atomicStateNode of atomicStates) {
    loop: for (
      let stateNode: AnyStateNode | undefined = atomicStateNode;
      stateNode;
      stateNode = stateNode.parent
    ) {
      if (!stateNode.always) {
        continue;
      }
      for (const transition of stateNode.always) {
        if (
          evaluateCandidate(
            transition,
            event,
            snapshot,
            stateNode,
            actorScope,
            selectionResults
          )
        ) {
          const result = selectionResults?.get(transition);
          if (!isRejection(result?.result))
            enabledTransitionSet.add(transition);
          break loop;
        }
      }
    }
  }

  return removeConflictingTransitions(
    Array.from(enabledTransitionSet),
    new Set(snapshot.nodes),
    snapshot,
    createTransitionResultResolver(
      snapshot,
      event,
      actorScope,
      false,
      selectionResults
    )
  );
}

export function evaluateCandidate(
  candidate: AnyTransitionDefinition,
  event: EventObject,
  snapshot: AnyMachineSnapshot,
  stateNode: AnyStateNode,
  actorScope: AnyActorScope,
  selectionResults?: TransitionSelectionResults
): boolean {
  if (candidate.matches && !matchesEvent(event, candidate.matches)) {
    return false;
  }

  if (candidate._eventMatcher && !candidate._eventMatcher(event, snapshot)) {
    return false;
  }

  if (candidate.guard) {
    const guardArgs = withActorSelfAndParent(
      {
        context: snapshot.context,
        event,
        output: getEventOutput(event),
        children: snapshot.children,
        actions: stateNode.machine.sources.actions,
        actors: stateNode.machine.sources.actors,
        guards: stateNode.machine.sources.guards,
        delays: stateNode.machine.sources.delays,
        _snapshot: snapshot
      },
      actorScope
    );
    if (!(candidate.guard as (args: typeof guardArgs) => boolean)(guardArgs)) {
      return false;
    }
  }

  if (candidate.to) {
    const cachedEvaluation = selectionResults?.get(candidate);
    if (cachedEvaluation) {
      // A shared ancestor is visited once per parallel leaf; reuse the first
      // evaluation so a later one can't overwrite it in `selectionResults`.
      return cachedEvaluation.enabled;
    }
    const evaluation = evaluateTransitionFunction(
      candidate.to,
      snapshot.context,
      event,
      snapshot,
      actorScope,
      stateNode.machine.sources,
      candidate.source.id
    );
    selectionResults?.set(candidate, evaluation);
    return evaluation.enabled;
  }

  return true;
}
