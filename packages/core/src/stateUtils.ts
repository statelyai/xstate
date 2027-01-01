import {
  assertMachineInvariants,
  assertTransitionEnsures,
  type TransitionEnsures
} from './contracts.ts';
import { reject, isRejection, assertRejectionResult } from './rejections.ts';
import type { TransitionRejection } from './rejections.ts';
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
  XSTATE_REJECTION,
  XSTATE_SPAWN,
  XSTATE_STOP,
  XSTATE_TIMER
} from './constants.ts';
import {
  defineOwnProperty,
  describeMachine,
  fail,
  getEventOutput,
  isErrorEvent,
  isFn,
  isPromise,
  isStr,
  matchesEvent,
  matchesEventDescriptor,
  noop,
  normalizeTarget,
  resolveOutput,
  toArray,
  toStatePath,
  toTransitionConfigArray
} from './utils.ts';
import {
  AnyEventObject,
  AnyMachineSnapshot,
  AnyStateMachine,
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
  LogicalTimer,
  AnyAction,
  AnyTransitionConfig,
  AnyActor,
  AnyActorScope,
  DoneStateEvent,
  EnqueueObject
} from './types.ts';
import {
  assertChildIdFree,
  discardSpawnedActors,
  createChildActorRef,
  completeSpawnAllocation
} from './spawn.ts';
import {
  assertRaiseEvent,
  createEnqueueObject,
  createSpawnEffect,
  lateEnqueueCall,
  createTerminationEffect,
  closeTransitionEnqueue,
  createTransitionEnqueue,
  createEmitEffect,
  createSendToEffect,
  deriveDeferredStarts,
  getInvokeTimeout,
  getTimeoutChild,
  retireInvokeTimeouts,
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
  withActorSelfAndParent,
  withActorScope
} from './actorScope.ts';

// A retained child can belong to different states in different machine versions.
const ownersByMachine = new WeakMap<
  AnyStateMachine,
  WeakMap<AnyActor, readonly string[] | null>
>();

/** @internal A null owner marks a spawn. Restored refs can lack ownership information. */
export function getInvokeOwners(machine: AnyStateMachine) {
  let owners = ownersByMachine.get(machine);
  if (!owners) {
    owners = new WeakMap();
    ownersByMachine.set(machine, owners);
  }
  return owners;
}

/** @internal The emitted events that an invoke's `onEmit` handles. */
export interface EmissionRelay {
  /** The state that invoked the child. */
  stateId: string;
  types: string[];
}

/** @internal What a child invoked by this state relays to its `onEmit`. */
export function getEmissionRelay(
  node: AnyStateNode | undefined,
  childId: string
): EmissionRelay | undefined {
  const onEmit = node?.invoke.find(({ id }) => id === childId)?.onEmit;
  const types = Object.keys(onEmit ?? {}).filter((type) => onEmit![type]);
  return types.length ? { stateId: node!.id, types } : undefined;
}

function getExitingInvocation(
  snapshot: AnyMachineSnapshot,
  exiting: AnyStateNode,
  id: string
) {
  const child = snapshot.children[id];
  if (!child) return;
  const owner = getInvokeOwners(snapshot.machine).get(child);
  return owner === undefined || owner === exiting.path ? child : undefined;
}

type AnyStateNodeIterable = Iterable<AnyStateNode>;

const EMPTY_RESULT = {
  targets: undefined,
  context: undefined,
  actions: undefined,
  internalEvents: undefined,
  input: undefined
};

function makeBaseArgs(
  context: MachineContext,
  event: EventObject,
  children: AnyMachineSnapshot['children'],
  sources: AnyMachineSnapshot['machine']['sources'],
  extra?: Record<string, unknown>
) {
  return {
    context,
    event,
    output: getEventOutput(event),
    children,
    actions: sources.actions,
    actors: sources.actors,
    guards: sources.guards,
    delays: sources.delays,
    ...extra
  };
}

function assertValidRejection(
  res: any,
  schemas: any,
  hasEffects: boolean
): void {
  assertRejectionResult(res, schemas);
  if (hasEffects) {
    fail(
      'A rejecting transition cannot enqueue effects. Check rejection conditions before calling enq.'
    );
  }
}

function findDoneEvent(
  queue: AnyEventObject[],
  stateId: string
): DoneStateEvent | undefined {
  return queue.find(
    (e) =>
      e.type === 'xstate.done.state' &&
      (e as DoneStateEvent).stateId === stateId
  ) as DoneStateEvent | undefined;
}

function clonePatch(
  snapshot: AnyMachineSnapshot,
  context: MachineContext | undefined,
  children: AnyMachineSnapshot['children'] | undefined
): AnyMachineSnapshot {
  return context !== undefined || children
    ? cloneMachineSnapshot(snapshot, {
        ...(context !== undefined && { context }),
        ...(children && { children })
      })
    : snapshot;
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
  let resolved: any = delay;
  if (isStr(delay)) {
    resolved = delaySource[delay] ?? parseDurationToMilliseconds(delay);
    if (resolved === undefined) {
      fail(
        isDevelopment
          ? `Invalid delay "${delay}": not a configured delay name or a valid duration string (e.g. "500ms", "1.5s", "PT1M30S").`
          : xstateError(9, delay)
      );
    }
  }
  return isFn(resolved) ? resolved(args) : resolved;
}

function getStateInput(snapshot: AnyMachineSnapshot, stateNodeId: string) {
  return snapshot._stateInputs?.[stateNodeId];
}

export function isAtomicStateNode(stateNode: AnyStateNode) {
  return (
    stateNode.type === 'atomic' ||
    stateNode.type === 'final' ||
    stateNode.type === 'choice' ||
    stateNode.type === 'fork'
  );
}

function getChildren(stateNode: AnyStateNode): Array<AnyStateNode> {
  return Object.values(stateNode.states).filter(
    (sn) => sn.type !== 'history' && sn.type !== 'join'
  );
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

function getActiveParents(nodes: AnyStateNodeIterable) {
  const parents = new Set<AnyStateNode>();
  for (const node of nodes) {
    if (node.parent) parents.add(node.parent);
  }
  return parents;
}

export function getAllStateNodes(
  stateNodes: Iterable<AnyStateNode>
): Set<AnyStateNode> {
  const nodeSet = new Set(stateNodes);
  const activeParentSet = getActiveParents(nodeSet);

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
      defineOwnProperty(
        stateValue,
        childStateNode.key,
        getValueFromAdj(childStateNode)
      );
    }

    return stateValue;
  };

  return getValueFromAdj(rootNode);
}

export function isInFinalState(
  stateNodeSet: Set<AnyStateNode>,
  stateNode: AnyStateNode
): boolean {
  if (!stateNodeSet.has(stateNode)) {
    return false;
  }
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

  return stateNode.type === 'final' && stateNodeSet.has(stateNode);
}

export const isStateId = (str: string) => str[0] === STATE_IDENTIFIER;

export function isStaleInvokeTimeout(
  timer: LogicalTimer,
  children: AnyMachineSnapshot['children'],
  restoredNodes?: AnyStateNode[]
): boolean {
  const timeout = getInvokeTimeout(timer);
  if (!timeout) return false;
  const child = getTimeoutChild(children, timeout.actorId);
  if (!child || child.sessionId !== timeout.sessionId) return true;
  if (!restoredNodes) return false;
  return !restoredNodes.some((node) =>
    node.invoke.some(({ id, timeout: delay, logic }) => {
      if (id !== timeout.actorId || delay === undefined) return false;
      if (isFn(logic) || child.src === logic) return true;
      const actors = node.machine.sources.actors;
      if (isStr(child.src)) {
        return (
          Object.hasOwn(actors, child.src) &&
          (isStr(logic)
            ? Object.hasOwn(actors, logic) &&
              actors[child.src] === actors[logic]
            : actors[child.src] === logic)
        );
      }
      return (
        isStr(logic) &&
        '_invoked' in child &&
        child._invoked === true &&
        Object.hasOwn(actors, logic) &&
        child.src === actors[logic]
      );
    })
  );
}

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
    const result = isFn(oldEntry) ? oldEntry(x, enq) : undefined;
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
  if (timerEvent.type === 'xstate.timeout.actor') return;
  const oldExit = stateNode.exit;
  stateNode.exit = (args: any, enq: any) => {
    enq.cancel({ event: getBuiltInTimerIdentity(timerEvent)! });
    return isFn(oldExit) ? oldExit(args, enq) : undefined;
  };
}

function cancelInvokeTimeouts(
  snapshot: AnyMachineSnapshot,
  node: AnyStateNode,
  enqueue: EnqueueObject<any, any>
) {
  for (let i = node.invoke.length - 1; i >= 0; i--) {
    const { id, timeout } = node.invoke[i];
    if (timeout === undefined) continue;
    const key = {
      event: getBuiltInTimerIdentity(createInvokeTimeoutEvent(id))!
    };
    const child = snapshot.children[id];
    const owner = child && getInvokeOwners(snapshot.machine).get(child);
    if (owner && owner !== node.path) {
      const timer = snapshot.timers.find((t) => matchesTimerKey(t, key));
      // A restored timer can lack a session if its child stopped before persistence.
      // Only a positive match identifies the other invocation's deadline.
      if (
        timer &&
        'sessionId' in timer.event &&
        timer.event.sessionId === child.sessionId &&
        child.sessionId !== undefined
      )
        continue;
    }
    enqueue.cancel(key);
  }
}

/** All delayed transitions from the config. */
export function getDelayedTransitions(
  stateNode: AnyStateNode
): Array<DelayedTransitionDefinition<MachineContext, EventObject>> {
  const afterConfig = stateNode.config.after;
  const timeoutConfig = (stateNode.config as any).timeout;
  const onTimeoutConfig = (stateNode.config as any).onTimeout;
  const invokeDefs = stateNode.invoke.filter((d) => d.timeout !== undefined);

  if (!afterConfig && timeoutConfig === undefined && !invokeDefs.length) {
    return [];
  }

  if (isDevelopment && timeoutConfig !== undefined && !onTimeoutConfig) {
    fail(
      `State "${stateNode.id}" has \`timeout\` but no \`onTimeout\` transition.`
    );
  }

  if (isDevelopment) {
    for (const invokeDef of invokeDefs) {
      if (!invokeDef.onTimeout) {
        fail(
          `Invoke on state "${stateNode.id}" has \`timeout\` but no \`onTimeout\` transition.`
        );
      }
    }
  }

  const result: Array<
    DelayedTransitionDefinition<MachineContext, EventObject>
  > = [];
  const addDelayed = (
    event: AnyEventObject,
    delay: any,
    transitions: unknown,
    name: string,
    fromDelaysMap: boolean,
    resolveEvent?: (args: any) => AnyEventObject,
    eventMatcher?: (event: EventObject, snapshot: AnyMachineSnapshot) => boolean
  ) => {
    scheduleDelayedEvent(stateNode, event, resolveEvent ?? (() => event), (x) =>
      resolveDelay(delay, fromDelaysMap ? x.delays : {}, {
        context: x.context,
        event: x.event,
        stateNode,
        input: x.input
      })
    );
    const { type: eventType, ...eventPattern } = event;
    const definedPattern: Record<string, unknown> = {};
    for (const k in eventPattern) {
      if (eventPattern[k] !== undefined) definedPattern[k] = eventPattern[k];
    }
    for (const transition of toTransitionConfigArray(
      transitions as any,
      name,
      stateNode.id
    )) {
      result.push({
        ...formatTransition(stateNode, eventType, {
          ...transition,
          event: eventType,
          matches: { ...transition.matches, ...definedPattern },
          _eventMatcher: eventMatcher
        } as AnyTransitionConfig),
        delay
      });
    }
  };

  if (afterConfig) {
    for (const key of Object.keys(afterConfig)) {
      const delay = Number.isNaN(+key) ? key : +key;
      addDelayed(
        createAfterEvent(delay, stateNode.id),
        delay,
        afterConfig[key],
        `after.${key}`,
        true
      );
    }
  }

  if (timeoutConfig !== undefined && onTimeoutConfig) {
    addDelayed(
      createTimeoutEvent(stateNode.id),
      timeoutConfig,
      onTimeoutConfig,
      'onTimeout',
      true
    );
  }

  for (const invokeDef of invokeDefs) {
    addDelayed(
      createInvokeTimeoutEvent(invokeDef.id),
      invokeDef.timeout!,
      invokeDef.onTimeout,
      'invoke.onTimeout',
      false,
      ({ children }: any) =>
        createInvokeTimeoutEvent(
          invokeDef.id,
          children[invokeDef.id]?.sessionId
        ),
      (event, snapshot) => matchesActorSession(event, snapshot, invokeDef.id)
    );
  }

  return result;
}

export function formatTransition(
  stateNode: AnyStateNode,
  descriptor: string,
  transitionConfig: AnyTransitionConfig
): AnyTransitionDefinition {
  const { cond, actions, guard } = transitionConfig as any;
  const removedKey =
    cond !== undefined
      ? '"cond"'
      : actions !== undefined
        ? '"actions"'
        : guard !== undefined && !isFn(guard)
          ? 'an object-form "guard"'
          : undefined;
  if (removedKey) {
    fail(
      isDevelopment
        ? `Transition "${descriptor || 'always'}" in state "${stateNode.id}" uses ${removedKey}, which was removed in v6. Use a transition function.`
        : xstateError(10, descriptor || 'always', stateNode.id, removedKey)
    );
  }
  const target = resolveTarget(
    stateNode,
    normalizeTarget(transitionConfig.target)
  );
  assertLegalTargetSet(stateNode, target);

  const transition = {
    ...transitionConfig,
    target,
    source: stateNode,
    reenter: transitionConfig.reenter ?? false,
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

function getLeastCommonStateNodeAncestor(
  left: AnyStateNode,
  right: AnyStateNode
): AnyStateNode | undefined {
  const leftAncestors = new Set<AnyStateNode>();
  for (let cur: AnyStateNode | undefined = left; cur; cur = cur.parent) {
    leftAncestors.add(cur);
  }
  for (let cur: AnyStateNode | undefined = right; cur; cur = cur.parent) {
    if (leftAncestors.has(cur)) return cur;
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
  for (let i = 0; i < targets.length; i++) {
    for (let j = i + 1; j < targets.length; j++) {
      const left = targets[i];
      const right = targets[j];
      if (
        left === right ||
        isDescendant(left, right) ||
        isDescendant(right, left) ||
        getLeastCommonStateNodeAncestor(left, right)?.type !== 'parallel'
      ) {
        fail(
          isDevelopment
            ? `Invalid transition definition for state node '${source.id}': target set is not a legal SCXML configuration.`
            : xstateError(11, source.id)
        );
      }
    }
  }
}

/** The id map already lists descendants in document order. */
export function formatRouteTransitions(root: AnyStateNode): void {
  const routeTransitions: AnyTransitionDefinition[] = [];
  for (const node of root.machine.idMap.values()) {
    const { route, id } = node.config;
    if (node === root || !route || !id) continue;

    const target = `#${id}`;
    const guard = ({ event }: { event: any }) => event.to === target;
    const config: AnyTransitionConfig = isFn(route)
      ? ({
          guard,
          to: (args: any) => {
            const result = route(args);
            return result
              ? { ...(result === true ? {} : result), target }
              : undefined;
          }
        } as AnyTransitionConfig)
      : { ...(route as any), guard, target };
    routeTransitions.push(formatTransition(root, 'xstate.route', config));
  }
  if (routeTransitions.length) {
    root.transitions.set('xstate.route', routeTransitions as any);
  }
}

export function resolveTarget(
  stateNode: AnyStateNode,
  targets: ReadonlyArray<string | AnyStateNode> | undefined
): ReadonlyArray<AnyStateNode> | undefined {
  if (targets === undefined) {
    return undefined;
  }
  return targets.map((target) => {
    if (!isStr(target)) {
      return target;
    }
    if (isStateId(target)) {
      return stateNode.machine.getStateNodeById(target);
    }

    const isInternalTarget = target[0] === STATE_DELIMITER;
    if (isInternalTarget && !stateNode.parent) {
      return getStateNodeByPath(stateNode, target.slice(1));
    }
    if (!stateNode.parent) {
      fail(
        isDevelopment
          ? `Invalid target: "${target}" is not a valid target from the root node. Did you mean ".${target}"?`
          : xstateError(13, target)
      );
    }
    try {
      return getStateNodeByPath(
        stateNode.parent,
        isInternalTarget ? stateNode.key + target : target
      );
    } catch (err: any) {
      fail(
        isDevelopment
          ? `Invalid transition definition for state node '${stateNode.id}':\n${err.message}`
          : xstateError(12, stateNode.id, err.message)
      );
    }
  });
}

export function invalidJoin(join: AnyStateNode, reason: string): never {
  return fail(
    isDevelopment
      ? `Invalid join "${join.id}": ${reason}`
      : xstateError(82, join.id)
  );
}

/** The ancestor of `source` that is a region of a parallel state beside `join`. */
export function getJoinRegion(
  source: AnyStateNode,
  join: AnyStateNode
): AnyStateNode | undefined {
  return [source, ...getProperAncestors(source, undefined)].find(
    (node) =>
      node.parent?.type === 'parallel' && node.parent.parent === join.parent
  );
}

/** Replaces a join target with the waiting state of the source's region. */
export function resolveJoinTargets(
  source: AnyStateNode,
  targets: readonly AnyStateNode[],
  // Spelled out, because declarations are published without internal fields.
  dynamicTransition?: Pick<AnyTransitionDefinition, 'target'> & {
    _wrappedTarget?: string | readonly string[];
  }
): readonly AnyStateNode[] {
  const join = targets.find((target) => target.type === 'join');
  if (!join) return targets;
  if (
    dynamicTransition &&
    !dynamicTransition._wrappedTarget &&
    dynamicTransition.target?.[0]?._waitingFor !== join
  ) {
    invalidJoin(
      join,
      `a function in "${source.id}" returned it as a target. Use a transition object, such as \`{ target: '#${join.id}' }\`, or return a state that has one.`
    );
  }
  if (targets.length > 1) {
    invalidJoin(join, 'a transition to a join cannot have other targets.');
  }
  const region = getJoinRegion(source, join);
  return [join._joinRegions!.get(region!)!];
}

function resolveHistoryDefaultTransition(
  stateNode: AnyStateNode & { type: 'history' }
): AnyTransitionDefinition {
  const normalizedTarget = normalizeTarget(stateNode.config.target);
  if (!normalizedTarget) {
    return stateNode.parent!.type === 'parallel'
      ? {
          target: [stateNode.parent!],
          source: stateNode,
          reenter: false,
          eventType: '' as any
        }
      : (stateNode.parent!.initial as AnyTransitionDefinition);
  }
  const target = normalizedTarget.map((t) =>
    isStr(t) ? getStateNodeByPath(stateNode.parent!, t) : t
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
  return collectInitialNodes(stateNode);
}

function collectInitialNodes(
  stateNode: AnyStateNode,
  defaults?: AnyStateNode[]
) {
  const set = new Set<AnyStateNode>();

  function iter(descStateNode: AnyStateNode): void {
    if (set.has(descStateNode)) {
      return;
    }
    set.add(descStateNode);
    if (descStateNode.type === 'compound') {
      defaults?.push(descStateNode);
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
  const states = stateNode.states;
  const result =
    states && Object.hasOwn(states, stateKey) ? states[stateKey] : undefined;
  if (!result) {
    fail(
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
  if (isStr(statePath) && isStateId(statePath)) {
    return stateNode.machine.getStateNodeById(statePath);
  }
  let cur: AnyStateNode = stateNode;
  for (const key of toStatePath(statePath)) {
    if (!key.length) break;
    cur = getStateNode(cur, key);
  }
  return cur;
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
  if (isStr(stateValue)) {
    const childStateNode = Object.hasOwn(stateNode.states, stateValue)
      ? stateNode.states[stateValue]
      : undefined;
    if (!childStateNode) {
      fail(
        isDevelopment
          ? `State '${stateValue}' does not exist on '${stateNode.id}'`
          : xstateError(14, stateValue, stateNode.id)
      );
    }
    return [stateNode, childStateNode];
  }

  const allStateNodes: Array<AnyStateNode> = [
    stateNode.machine.root,
    stateNode
  ];
  const childEntries = Object.keys(stateValue).map((key) => {
    const child = getStateNode(stateNode, key);
    allStateNodes.push(child);
    return [child, stateValue[key]!] as const;
  });
  for (const [child, subValue] of childEntries) {
    allStateNodes.push(...getStateNodes(child, subValue));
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

export function isDescendant(
  childStateNode: AnyStateNode,
  parentStateNode: AnyStateNode
): boolean {
  return (
    childStateNode.order > parentStateNode.order &&
    childStateNode.order <= parentStateNode._lastOrder
  );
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
  const conflictSets = new Map<AnyTransitionDefinition, Array<AnyStateNode>>();
  let activeChildren: Map<AnyStateNode, AnyStateNode[]> | undefined;

  const getConflictSet = (transition: AnyTransitionDefinition) => {
    let conflictSet = conflictSets.get(transition);
    if (!conflictSet) {
      activeChildren ??= indexActiveChildren(stateNodeSet);
      conflictSet = computeExitSet(
        [transition],
        stateNodeSet,
        activeChildren,
        snapshot,
        resolveTransition
      );
      if (!conflictSet.length) {
        const { targets } = resolveTransition(transition);
        if (targets?.length) {
          // A non-reentering transition whose domain narrows from an ancestor
          // to an active leaf (e.g. a parallel state targeting one of its
          // atomic regions) exits no descendants, but would enter that leaf
          // if another transition exited it. A plain non-reentering self-target
          // on an atomic leaf has `domain === transition.source` and neither
          // exits nor enters any state, so it must not conflict with sibling
          // transitions.
          const domain = getTransitionDomain(
            transition,
            snapshot.historyValue,
            resolveTransition
          );
          if (domain && domain !== transition.source) {
            conflictSet.push(domain);
          }
        }
      }
      conflictSets.set(transition, conflictSet);
    }

    return conflictSet;
  };

  // The conflict sets of the kept transitions are pairwise disjoint, so each
  // state node is owned by at most one of them and a conflict is a single lookup.
  const owners = new Map<AnyStateNode, AnyTransitionDefinition>();
  // The first kept transition has nothing to conflict with, so its conflict set
  // (which can evaluate a `to` function) is only computed once another
  // transition needs to be compared with it.
  let unclaimed: AnyTransitionDefinition | undefined;

  for (const t1 of enabledTransitions) {
    if (!filteredTransitions.size) {
      filteredTransitions.add(t1);
      unclaimed = t1;
      continue;
    }
    const conflictSet1 = getConflictSet(t1);
    if (unclaimed) {
      for (const stateNode of getConflictSet(unclaimed)) {
        owners.set(stateNode, unclaimed);
      }
      unclaimed = undefined;
    }
    let t1Preempted = false;
    const transitionsToRemove = new Set<AnyTransitionDefinition>();
    for (const stateNode of conflictSet1) {
      const t2 = owners.get(stateNode);
      if (!t2 || transitionsToRemove.has(t2)) {
        continue;
      }
      if (isDescendant(t1.source, t2.source)) {
        transitionsToRemove.add(t2);
      } else {
        t1Preempted = true;
        break;
      }
    }
    if (!t1Preempted) {
      for (const t3 of transitionsToRemove) {
        filteredTransitions.delete(t3);
        for (const stateNode of getConflictSet(t3)) {
          owners.delete(stateNode);
        }
      }
      filteredTransitions.add(t1);
      for (const stateNode of conflictSet1) {
        owners.set(stateNode, t1);
      }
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
      return resolveStaticTransition(transition);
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

/**
 * Maps each state node to its active children, so that walking the active part
 * of a subtree never enumerates inactive siblings. Costs O(active nodes).
 */
function indexActiveChildren(
  stateNodeSet: Set<AnyStateNode>
): Map<AnyStateNode, AnyStateNode[]> {
  const activeChildren = new Map<AnyStateNode, AnyStateNode[]>();
  for (const stateNode of stateNodeSet) {
    const parent = stateNode.parent;
    if (!parent) continue;
    const siblings = activeChildren.get(parent);
    if (siblings) {
      siblings.push(stateNode);
    } else {
      activeChildren.set(parent, [stateNode]);
    }
  }
  return activeChildren;
}

function addActiveDescendants(
  stateNode: AnyStateNode,
  activeChildren: Map<AnyStateNode, AnyStateNode[]>,
  result: Set<AnyStateNode>
): void {
  for (const child of activeChildren.get(stateNode) ?? []) {
    result.add(child);
    addActiveDescendants(child, activeChildren, result);
  }
}

function computeExitSet(
  transitions: Array<AnyTransitionDefinition>,
  stateNodeSet: Set<AnyStateNode>,
  activeChildren: Map<AnyStateNode, AnyStateNode[]>,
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

      if (domain) {
        addActiveDescendants(domain, activeChildren, statesToExit);
      } else {
        // A root transition with no domain exits the whole configuration
        for (const stateNode of stateNodeSet) {
          statesToExit.add(stateNode);
        }
      }
    }
  }

  return [...statesToExit];
}

export type Microstep = readonly [
  AnyMachineSnapshot,
  ExecutableEffect[],
  // The transitions taken in this microstep, when recorded by `macrostep()`
  transitions?: AnyTransitionDefinition[]
];

/** @internal */
export function getContextSpawnEffects(snapshot: AnyMachineSnapshot) {
  return Object.values(snapshot.children)
    .filter((actor): actor is AnyActor => !!actor)
    .map((actor) => {
      getInvokeOwners(snapshot.machine).set(actor, null);
      return createSpawnEffect(actor);
    });
}

/** @internal */
export function initialMacrostep(
  preInitialState: AnyMachineSnapshot,
  actorScope: AnyActorScope,
  initEvent: AnyEventObject,
  contextEffects = getContextSpawnEffects(preInitialState)
) {
  const root = preInitialState.machine.root;
  const internalQueue: AnyEventObject[] = [];
  root.machine._microstepHooks?.begin(actorScope.self);
  const defaults: AnyStateNode[] = [];
  const nodes = collectInitialNodes(root, defaults);
  // Ancestors of deep targets are active but skip their default entry.
  const parents = getActiveParents(nodes);
  const [snapshot, effects] = microstep(
    [
      {
        target: [...nodes].filter((node) => !parents.has(node)),
        source: root,
        reenter: true,
        eventType: null as any,
        toJSON: null as any,
        _statesForDefaultEntry: defaults
      } as AnyTransitionDefinition
    ],
    preInitialState,
    actorScope,
    initEvent,
    true,
    internalQueue
  );
  return macrostep(snapshot, initEvent, actorScope, internalQueue, [
    [snapshot, [...contextEffects, ...effects], []]
  ]);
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
  const retainedTargets = new Set<AnyStateNode>();
  let domain: AnyStateNode | undefined;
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

  const addTargetsToEnter = (
    nodes: readonly AnyStateNode[],
    ancestorStop: AnyStateNode | undefined,
    defaultEntryNode?: AnyStateNode
  ) => {
    for (const s of nodes) {
      if (s === domain) {
        retainedTargets.add(s);
      } else if (!isHistoryNode(s)) {
        statesToEnter.add(s);
      }
    }
    if (defaultEntryNode) {
      statesForDefaultEntry.add(defaultEntryNode);
    }
    for (const s of nodes) {
      addDescendantStatesToEnter(s);
    }
    for (const s of nodes) {
      // A history default can be another history state outside `ancestorStop`.
      // Only the states it resolves to are entered, not its own ancestors.
      if (isHistoryNode(s) && ancestorStop && !isDescendant(s, ancestorStop)) {
        continue;
      }
      addAncestorStatesToEnter(getProperAncestors(s, ancestorStop), undefined);
    }
  };

  const addDescendantStatesToEnter = (stateNode: AnyStateNode) => {
    if (stateNode.type === 'join') {
      invalidJoin(stateNode, 'it cannot be an initial or history target.');
    }
    if (isHistoryNode(stateNode)) {
      // The domain can be inside the history state's parent, for example when it
      // is a parallel region. Its ancestors were not exited, so stop there.
      const ancestorStop =
        domain && isDescendant(domain, stateNode.parent!)
          ? domain
          : stateNode.parent;
      if (historyValue[stateNode.id]) {
        addTargetsToEnter(historyValue[stateNode.id], ancestorStop);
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
        addTargetsToEnter(
          resolveTransition(historyDefaultTransition).targets ?? [],
          ancestorStop
        );
      }
      return;
    }

    if (stateNode.type === 'compound') {
      addTargetsToEnter(
        // As on startup, follow the declared initial target. Run initial
        // content at entry, after the transition has updated context.
        stateNode.initial.target ?? [],
        stateNode,
        stateNode
      );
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
    domain = getTransitionDomain(
      transition,
      domainHistoryValue,
      resolveTransition
    );

    const { targets, reenter } = resolveTransition(transition);
    const enteredTargets = new Set<AnyStateNode>();
    enteredTargetsByTransition.set(transition, enteredTargets);

    if (domain === transition.source && !reenter && !isActive(domain)) {
      // A leaf that targets itself enters nothing, even if another transition
      // exited it.
      continue;
    }

    for (const targetNode of targets ?? []) {
      if (targetNode === domain && isActive(targetNode)) {
        // The domain is not exited, so an active target that is the domain
        // (the source itself, the machine root or a parallel region) stays
        // active. Only its descendants are reset.
        retainedTargets.add(targetNode);
      } else if (
        !isHistoryNode(targetNode) &&
        (transition.source !== targetNode ||
          transition.source !== domain ||
          reenter)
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
    enteredTargetsByTransition,
    retainedTargets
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
    const sources = currentSnapshot.machine.sources;
    const runStateFn = (
      transitionFn: any,
      stateNode: AnyStateNode,
      input: Record<string, unknown> | undefined,
      kind: 'entry' | 'exit' | 'transition'
    ): AnyAction[] => {
      const actions: AnyAction[] = [];
      const raised: EventObject[] = [];
      const enqueue = createTransitionEnqueue(actorScope, actions, raised, {
        registeredActors: sources.actors,
        actorSubscriptions: true
      });
      try {
        const res = transitionFn(
          withActorScope(
            makeBaseArgs(
              nextState.context,
              event,
              nextState.children,
              sources,
              {
                input,
                stateNode
              }
            ),
            actorScope
          ),
          enqueue
        );
        assertSyncTransitionResult(res, event, stateNode.id, kind);
        if (raised.length) internalQueue.push(...raised);
        nextState = clonePatch(
          nextState,
          res?.context !== undefined
            ? mergeContextPatch(nextState.context, res.context)
            : undefined,
          res?.children
        );
        return actions;
      } catch (error) {
        discardSpawnedActors(actorScope);
        throw error;
      } finally {
        closeTransitionEnqueue(enqueue);
      }
    };

    let nextState = currentSnapshot;
    const resolveEffects = (actions: AnyAction[]) => {
      if (!actions.length) return;
      const [resolvedState, resolvedActions] = resolveActionsWithContext(
        nextState,
        actorScope,
        actions
      );
      if (resolvedState.children !== nextState.children) {
        const owners = getInvokeOwners(nextState.machine);
        for (const effect of resolvedActions) {
          if (
            effect.kind === 'builtin' &&
            effect.type === XSTATE_SPAWN &&
            !owners.has(effect.actor)
          ) {
            owners.set(effect.actor, null);
          }
        }
      }
      nextState = resolvedState;
      executableActions.push(...resolvedActions);
    };
    const runExit = (node: AnyStateNode, snapshot: AnyMachineSnapshot) => {
      const actions: AnyAction[] = [];
      if (node.invoke.some((invoke) => invoke.timeout !== undefined)) {
        const enqueue = createTransitionEnqueue(actorScope, actions, []);
        cancelInvokeTimeouts(nextState, node, enqueue);
      }
      if (node.exit) {
        actions.push(
          ...runStateFn(
            node.exit,
            node,
            getStateInput(snapshot, node.id),
            'exit'
          )
        );
      }
      return actions;
    };
    const exitStates = () => {
      const statesToExit = computeExitSet(
        filteredTransitions,
        mutStateNodeSet,
        indexActiveChildren(mutStateNodeSet),
        currentSnapshot,
        getCurrentTransitionResult
      );

      statesToExit.sort((a, b) => b.order - a.order);

      let changedHistory: HistoryValue | undefined;
      const takenJoins = new Map(
        filteredTransitions
          .filter((transition) => transition._join)
          .map((transition) => [transition.source, transition._join])
      );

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
          // A region that waited at the join being taken is recorded as the region
          // itself. Its waiting state would take the join again when restored.
          changedHistory[historyNode.id] = currentSnapshot.nodes
            .filter(predicate)
            .map((node) =>
              node._waitingFor &&
              node._waitingFor === takenJoins.get(node.parent!.parent!)
                ? node.parent!
                : node
            );
        }
      }

      for (const exitStateNode of statesToExit) {
        resolveEffects(runExit(exitStateNode, currentSnapshot));

        if (exitStateNode.invoke.length) {
          const stopActions: AnyAction[] = [];
          const enqueue = createTransitionEnqueue(actorScope, stopActions, []);
          for (const invokeDef of exitStateNode.invoke) {
            const child = getExitingInvocation(
              nextState,
              exitStateNode,
              invokeDef.id
            );
            if (child) enqueue.stop(child);
          }
          resolveEffects(stopActions);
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
    let postconditions:
      | Array<{
          sourceId: string;
          ensures: TransitionEnsures<MachineContext, EventObject>;
        }>
      | undefined;
    for (const t of filteredTransitions) {
      const res = getCurrentTransitionResult(t, true);
      if (res.ensures) {
        (postconditions ??= []).push({
          sourceId: t.source.id,
          ensures: res.ensures
        });
      }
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
      const resolveNodeOutput = (node: AnyStateNode) =>
        node.output !== undefined
          ? resolveOutput(
              node.output,
              nextState.context,
              event,
              actorScope.self,
              stateInputMap[node.id]
            )
          : undefined;
      const getMachineOutput = (rootCompletionNode: AnyStateNode) => {
        const rootNode = nextState.machine.root;

        let completionOutput: unknown;
        if (
          rootCompletionNode.output !== undefined &&
          rootCompletionNode.parent
        ) {
          const rootDoneEvent = findDoneEvent(internalQueue, rootNode.id);
          completionOutput =
            rootDoneEvent && rootCompletionNode.parent === rootNode
              ? rootDoneEvent.output
              : resolveNodeOutput(rootCompletionNode);
        } else if (rootCompletionNode.type === 'parallel') {
          completionOutput = findDoneEvent(
            internalQueue,
            rootCompletionNode.id
          )?.output;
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
        enteredTargetsByTransition,
        retainedTargets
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

      const previousRegionOutputs = currentSnapshot._parallelRegionOutputs;
      let changedRegionOutputs:
        | NonNullable<typeof previousRegionOutputs>
        | undefined;
      const mutableRegionOutputs = (): NonNullable<
        typeof previousRegionOutputs
      > =>
        (changedRegionOutputs ??= Object.assign(
          Object.create(null),
          previousRegionOutputs
        ));
      if (previousRegionOutputs) {
        for (const node of currentSnapshot.nodes) {
          if (
            Object.hasOwn(previousRegionOutputs, node.id) &&
            !isInFinalState(mutStateNodeSet, node)
          ) {
            delete mutableRegionOutputs()[node.id];
          }
        }
      }

      // Keep only the inputs of states still active after exiting, so exited
      // (and re-entered) states never see a stale input.
      const stateInputMap: Record<string, Record<string, unknown>> = {};
      let stateInputsChanged = false;

      const inputs = Object.entries(currentSnapshot._stateInputs ?? {});
      if (inputs.length) {
        const activeIds = new Set([...mutStateNodeSet].map((node) => node.id));
        for (const [id, input] of inputs) {
          if (activeIds.has(id)) stateInputMap[id] = input;
          else stateInputsChanged = true;
        }
      }
      for (const transition of filteredTransitions) {
        const { targets, input } = getCurrentTransitionResult(transition, true);
        if (input && targets) {
          for (const targetNode of targets) {
            if (enteredTargetsByTransition.get(transition)?.has(targetNode)) {
              stateInputMap[targetNode.id] = input;
              stateInputsChanged = true;
            }
          }
        }
      }

      const completedNodes = new Set<AnyStateNode>();
      const root = currentSnapshot.machine.root;
      // Retained targets and the root are visited without being entered, so
      // their initial and history default transitions still run.
      if (
        statesForDefaultEntry.has(root) ||
        historyDefaultsByParent.has(root)
      ) {
        retainedTargets.add(root);
      }
      const entryOrder = [...statesToEnter];
      for (const target of retainedTargets) {
        if (!statesToEnter.has(target)) entryOrder.push(target);
      }
      entryOrder.sort((a, b) => a.order - b.order);
      for (const stateNodeToEnter of entryOrder) {
        const entering = statesToEnter.has(stateNodeToEnter);
        mutStateNodeSet.add(stateNodeToEnter);
        const actions: AnyAction[] = [];
        let children = nextState.children;

        // Final states are inert, so (as in SCXML) their invocations never start.
        const pendingInvokes: Array<{
          actor: AnyActor;
          input: (typeof stateNodeToEnter.invoke)[number]['input'];
          effect: any;
        }> = [];
        const stateInput = stateInputMap[stateNodeToEnter.id];
        try {
          for (const invokeDef of !entering || stateNodeToEnter.type === 'final'
            ? []
            : stateNodeToEnter.invoke) {
            let src = invokeDef.logic;
            if (isFn(src)) {
              src = src({
                actors: sources.actors,
                context: nextState.context,
                event,
                self: actorScope.self
              });
            }

            const logic = isStr(src) ? sources.actors[src] : src;
            if (!logic) {
              fail(
                isDevelopment
                  ? `Actor logic '${isStr(src) ? src : 'inline'}' not implemented in ${describeMachine(currentSnapshot.machine.id)}`
                  : xstateError(15, isStr(src) ? src : 'inline')
              );
            }

            assertChildIdFree(actorScope, invokeDef.id);
            const actor = createChildActorRef(actorScope, logic, {
              ...invokeDef,
              src: isStr(src) ? src : undefined,
              input: undefined,
              _deferInitialization: true,
              parent: actorScope.self,
              syncSnapshot: !!invokeDef.onSnapshot,
              // The invoke's `onRejection` is a parent transition, not the
              // child's own callback option.
              onRejection: undefined,
              _relayEmissions: getEmissionRelay(stateNodeToEnter, invokeDef.id),
              _relayRejections: !!invokeDef.onRejection
            });
            getInvokeOwners(nextState.machine).set(
              actor,
              stateNodeToEnter.path
            );
            (actor as { _invoked?: boolean })._invoked = true;

            const spawnEffect = createSpawnEffect(actor);
            pendingInvokes.push({
              actor,
              input: invokeDef.input,
              effect: spawnEffect
            });

            actions.push(spawnEffect);

            if (invokeDef.id) {
              children = { ...children, [invokeDef.id]: actor };
            }
          }

          if (pendingInvokes.length) {
            nextState = cloneMachineSnapshot(nextState, { children });
          }

          if (entering && stateNodeToEnter.entry) {
            actions.push(
              ...runStateFn(
                stateNodeToEnter.entry,
                stateNodeToEnter,
                stateInput,
                'entry'
              )
            );
          }

          // Entry can address reserved refs. Initialize them only after its
          // context patch, before resolving the queued sends and listeners.
          for (const { actor, input, effect } of pendingInvokes) {
            const resolvedInput = isFn(input)
              ? input({
                  self: actorScope.self,
                  context: nextState.context,
                  event,
                  input: stateInput,
                  output: getEventOutput(event)
                })
              : input;
            effect.input = resolvedInput;
            actorScope.system.initializeActorRef(actor, resolvedInput);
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
            if (initialActions) actions.push(...initialActions);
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

        resolveEffects(actions);

        if (!entering || stateNodeToEnter.type !== 'final') {
          continue;
        }

        const parent = stateNodeToEnter.parent;
        let ancestorMarker =
          parent?.type === 'parallel' ? parent : parent?.parent;
        let rootCompletionNode = ancestorMarker || stateNodeToEnter;

        if (parent?.type === 'compound') {
          const output = resolveNodeOutput(stateNodeToEnter);
          if (parent.parent?.type === 'parallel') {
            mutableRegionOutputs()[parent.id] =
              output === undefined ? {} : { output };
          }
          internalQueue.push(createDoneStateEvent(parent.id, output));
        }

        while (
          ancestorMarker?.type === 'parallel' &&
          !completedNodes.has(ancestorMarker) &&
          isInFinalState(mutStateNodeSet, ancestorMarker)
        ) {
          completedNodes.add(ancestorMarker);
          const regionOutput: Record<string, unknown> = {};
          const cachedOutputs = changedRegionOutputs ?? previousRegionOutputs;
          for (const region of getChildren(ancestorMarker)) {
            if (cachedOutputs && Object.hasOwn(cachedOutputs, region.id)) {
              regionOutput[region.key] = cachedOutputs[region.id].output;
              continue;
            }

            if (region.type === 'final') {
              regionOutput[region.key] = resolveNodeOutput(region);
            } else if (region.type === 'parallel') {
              regionOutput[region.key] = findDoneEvent(
                internalQueue,
                region.id
              )?.output;
            } else {
              const finalChild = getChildren(region).find(
                (s) => s.type === 'final' && mutStateNodeSet.has(s)
              );
              regionOutput[region.key] = finalChild
                ? resolveNodeOutput(finalChild)
                : undefined;
            }
          }
          internalQueue.push(
            createDoneStateEvent(ancestorMarker.id, regionOutput)
          );
          if (ancestorMarker.parent?.type === 'parallel') {
            mutableRegionOutputs()[ancestorMarker.id] = {
              output: regionOutput
            };
          }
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

      if (stateInputsChanged || changedRegionOutputs) {
        const regionOutputs = changedRegionOutputs ?? previousRegionOutputs;
        nextState = cloneMachineSnapshot(nextState, {
          _stateInputs: stateInputMap,
          _parallelRegionOutputs:
            regionOutputs && Object.keys(regionOutputs).length
              ? regionOutputs
              : undefined
        });
      }
    };

    // Execute transition content
    resolveEffects(transitionActions);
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
      resolveEffects(
        runStateFn(
          transitionContent,
          source,
          getStateInput(nextState, source.id),
          'transition'
        )
      );
    }

    // Enter states
    if (isInitial || changesState) {
      enterStates();
    }

    const nextStateNodes = [...mutStateNodeSet];

    if (nextState.status === 'done') {
      const allExitActions: AnyAction[] = [];
      for (const stateNode of nextStateNodes.sort(
        (a, b) => b.order - a.order
      )) {
        allExitActions.push(...runExit(stateNode, nextState));
      }
      resolveEffects(allExitActions);

      const [cleanedState, cleanupEffects] = cleanupResources(
        nextState,
        actorScope
      );
      nextState = cleanedState;
      executableActions.push(...cleanupEffects);
    }

    if (
      historyValue !== currentSnapshot.historyValue ||
      currentSnapshot.nodes.length !== mutStateNodeSet.size ||
      !currentSnapshot.nodes.every((node) =>
        mutStateNodeSet.has(node as StateNode)
      )
    ) {
      nextState = cloneMachineSnapshot(nextState, {
        _nodes: nextStateNodes,
        historyValue
      });
    } else if (
      nextState.context !== originalContext &&
      nextState === currentSnapshot
    ) {
      // Preserve reference inequality for eventless transition re-evaluation.
      nextState = cloneMachineSnapshot(nextState);
    }

    if (postconditions) {
      try {
        for (const { ensures, sourceId } of postconditions) {
          assertTransitionEnsures(
            ensures,
            currentSnapshot,
            nextState,
            event,
            sourceId,
            actorScope
          );
        }
      } catch (error) {
        discardSpawnedActors(actorScope, true);
        throw error;
      }
    }

    return [nextState, executableActions, resolvedTransitions];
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
  ensures?: TransitionEnsures<MachineContext, EventObject>;
  internalEvents: EventObject[] | undefined;
  input: Record<string, unknown> | undefined;
} {
  let transitionArgs: any;
  const getTransitionArgs = () =>
    (transitionArgs ??= withActorScope(
      makeBaseArgs(
        snapshot.context,
        event,
        snapshot.children,
        snapshot.machine.sources,
        {
          value: snapshot.value,
          reject,
          input: getStateInput(snapshot, transition.source.id)
        }
      ),
      actorScope
    ));
  const resolveTransitionInput = () =>
    isFn(transition.input)
      ? transition.input({
          context: snapshot.context,
          event,
          output: getEventOutput(event)
        })
      : transition.input;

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
      assertValidRejection(
        res,
        snapshot.machine.schemas?.rejections,
        !!(
          actions.length ||
          internalEvents.length ||
          attemptedRefProducingEffect
        )
      );
      return EMPTY_RESULT;
    }

    return {
      targets: res?.target
        ? resolveJoinTargets(
            transition.source,
            resolveTarget(transition.source, toArray(res.target) as string[])!,
            transition
          )
        : undefined,
      context: res?.context,
      reenter: res?.reenter,
      ensures: res?.ensures,
      actions,
      internalEvents,
      input: res?.input ?? resolveTransitionInput()
    };
  }

  return {
    targets: transition.target as AnyStateNode[] | undefined,
    context: isFn(transition.context)
      ? transition.context(getTransitionArgs())
      : transition.context,
    reenter: transition.reenter,
    actions: undefined,
    internalEvents: undefined,
    input: resolveTransitionInput()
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

/**
 * The rejection groups of the selected transitions that refused the event.
 * They are reported as a built-in `xstate.rejection` emitted effect.
 */
function collectRejections(
  selectionResults: TransitionSelectionResults
): TransitionRejection<EventObject>[] {
  const rejections: TransitionRejection<EventObject>[] = [];
  for (const [transition, selection] of selectionResults) {
    if (!isRejection(selection.result)) continue;
    rejections.push({
      source: transition.source.id,
      reasons: selection.result.reject
    });
  }
  return rejections;
}

function createRejectionEffect(
  actorScope: AnyActorScope,
  event: EventObject,
  rejections: TransitionRejection<EventObject>[]
): ExecutableEffect {
  return createEmitEffect(actorScope, {
    type: XSTATE_REJECTION,
    event,
    rejections
  } as EventObject);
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

  const patchLastMicrostep = (
    snap: AnyMachineSnapshot,
    extraEffects?: ExecutableEffect[]
  ) => {
    if (microsteps.length) {
      const [lastSnapshot, lastEffects, lastTransitions] = microsteps.at(-1)!;
      microsteps[microsteps.length - 1] = [
        extraEffects ? lastSnapshot : snap,
        extraEffects ? [...lastEffects, ...extraEffects] : lastEffects,
        lastTransitions
      ];
    } else {
      microsteps.push([snap, extraEffects ?? [], []]);
    }
  };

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
    const child = actorId ? nextSnapshot.children[actorId] : undefined;
    if (
      !child ||
      (child.sessionId !== undefined && child.sessionId !== sessionId)
    ) {
      return;
    }

    const children = { ...nextSnapshot.children };
    delete children[actorId!];
    actorScope.system._unregister(child);
    const effects: ExecutableEffect[] = [];
    nextSnapshot = retireInvokeTimeouts(
      nextSnapshot,
      cloneMachineSnapshot(nextSnapshot, { children }),
      actorScope,
      effects
    );
    patchLastMicrostep(nextSnapshot);
    if (effects.length) patchLastMicrostep(nextSnapshot, effects);
  }

  function completeMacrostep(checkInvariants = true) {
    if (handled && nextSnapshot === snapshot) {
      nextSnapshot = cloneMachineSnapshot(snapshot, {});
      if (microsteps.at(-1)?.[0] === snapshot) {
        patchLastMicrostep(nextSnapshot);
      }
    }
    if (checkInvariants) {
      try {
        assertMachineInvariants(nextSnapshot, actorScope, event);
      } catch (error) {
        discardSpawnedActors(actorScope, true);
        throw error;
      }
    }
    const starts = deriveDeferredStarts(microsteps);
    const shouldTerminate =
      (snapshot.status === 'active' || initialMicrosteps.length > 0) &&
      (nextSnapshot.status === 'done' || nextSnapshot.status === 'error');

    if (starts.length || shouldTerminate) {
      patchLastMicrostep(
        nextSnapshot,
        shouldTerminate
          ? [...starts, createTerminationEffect(actorScope, nextSnapshot)]
          : starts
      );
    }

    completeSpawnAllocation(actorScope);
    return { snapshot: nextSnapshot, microsteps };
  }

  function addMicrostep(
    step: Microstep,
    transitions: AnyTransitionDefinition[]
  ) {
    transitions = step[2] ?? transitions;
    if (
      !isInertActorScope(actorScope) &&
      (event.type === XSTATE_INIT ||
        (actorScope.system._hasInspectionObservers?.() ?? true))
    ) {
      ((actorScope.self as any)._collectedMicrosteps ??= []).push(
        ...transitions
      );
    }
    microsteps.push([step[0], step[1], transitions]);
  }

  // Handle stop event
  if (event.type === XSTATE_STOP) {
    const [cleaned, cleanupEffects] = cleanupResources(
      nextSnapshot,
      actorScope
    );
    nextSnapshot = cloneMachineSnapshot(cleaned, { status: 'stopped' });
    addMicrostep([nextSnapshot, cleanupEffects], []);
    return completeMacrostep(false);
  }

  let nextEvent = event;
  // A delayed raise delivered by this timer. Its rejections are reported
  // against the delayed event; ordinary raised events are not reported.
  let delayedEvent: EventObject | undefined;
  let delayedRejections: TransitionRejection<EventObject>[] | undefined;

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
    if (isStaleInvokeTimeout(timer, nextSnapshot.children)) {
      addMicrostep([nextSnapshot, []], []);
      return completeMacrostep();
    }
    if (timer.type === '@xstate.raise') {
      delayedEvent = timer.event;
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

    const rejections = collectRejections(selectionResults);
    const rejected = rejections.length > 0;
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
    if (rejected) {
      patchLastMicrostep(nextSnapshot, [
        createRejectionEffect(actorScope, currentEvent, rejections)
      ]);
    }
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
      if (nextEvent === delayedEvent) {
        delayedEvent = undefined;
        delayedRejections = collectRejections(selectionResults);
      }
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
    if (delayedRejections?.length) {
      patchLastMicrostep(nextSnapshot, [
        createRejectionEffect(actorScope, nextEvent, delayedRejections)
      ]);
    }
    delayedRejections = undefined;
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
  if (isPromise(res)) {
    void Promise.resolve(res).catch(noop);
    fail(
      !isDevelopment
        ? xstateError(17, kind ?? 'transition', sourceId, event.type)
        : kind && kind !== 'transition'
          ? `${kind === 'entry' ? 'Entry' : 'Exit'} functions must be synchronous. The ${kind} function of state "${sourceId}" returned a promise (event "${event.type}"). Move async work into an invoked or spawned actor, or enq.effect.`
          : `Transition functions must be synchronous. Transition for event "${event.type}" in state "${sourceId}" returned a promise. Move async work into an invoked or spawned actor, or enq.effect.`
    );
  }
}

type RecordedEnqueue = (enqueue: EnqueueObject<any, any>) => void;

const RECORDED_ENQUEUE_METHODS = 'cancel emit log reply sendTo stop'.split(' ');

function createTransitionSelection(parent: AnyActor | undefined) {
  const selection = beginTransitionSelection(parent);
  const { frame } = selection;
  const operations: RecordedEnqueue[] = [];
  let closed = false;
  const record = (operation: RecordedEnqueue) => {
    if (closed) return lateEnqueueCall();
    operations.push(operation);
  };
  const abortRefProducingCall = (): any => {
    if (closed) return lateEnqueueCall();
    frame.requiresReevaluation = true;
    throw transitionEffectSignal;
  };
  const methods: Record<string, any> = {
    raise: (event: any, options: any) => {
      if (closed) return lateEnqueueCall();
      assertRaiseEvent(event);
      record((enq) => enq.raise(event, options));
    },
    spawn: abortRefProducingCall,
    listen: abortRefProducingCall,
    ask: abortRefProducingCall,
    subscribeTo: abortRefProducingCall
  };
  for (const name of RECORDED_ENQUEUE_METHODS) {
    methods[name] = (...args: any[]) =>
      record((enq: any) => enq[name](...args));
  }
  const enqueue = createEnqueueObject(methods, (...args) =>
    record((enq) => enq(...args))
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
        makeBaseArgs(context, event, snapshot.children, sources, {
          value: snapshot.value,
          reject,
          input: getStateInput(snapshot, sourceId)
        }),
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
    assertValidRejection(
      res,
      snapshot.machine.schemas?.rejections,
      !!(selection.operations.length || selection.frame.requiresReevaluation)
    );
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

function cleanupResources(
  snapshot: AnyMachineSnapshot,
  actorScope: AnyActorScope
): [AnyMachineSnapshot, ExecutableEffect[]] {
  const children = snapshot.children
    ? (Object.values(snapshot.children).filter(Boolean) as AnyActor[])
    : [];
  if (!children.length && !snapshot.timers.length) {
    return [snapshot, []];
  }
  const actions: AnyAction[] = [];
  const enqueue = createTransitionEnqueue(actorScope, actions, []);
  for (const child of children) {
    enqueue.stop(child);
  }
  for (const timer of snapshot.timers) {
    (enqueue.cancel as unknown as (key: TimerKey) => void)(getTimerKey(timer));
  }
  return resolveActionsWithContext(snapshot, actorScope, actions);
}

/** The join that an eventless transition leads to. Its source waits in place. */
function getAwaitedJoin(
  transition: AnyTransitionDefinition
): AnyStateNode | undefined {
  return transition._join ? undefined : transition.target?.[0]?._waitingFor;
}

/**
 * The joins whose eventless incoming transitions can be taken now, because every
 * participating region is waiting or has such a transition. At most one join is
 * returned per parallel state, so that its regions never leave for different
 * joins.
 */
function getReadyJoins(
  atomicStates: AnyStateNode[],
  snapshot: AnyMachineSnapshot,
  event: AnyEventObject,
  actorScope: AnyActorScope,
  selectionResults: TransitionSelectionResults,
  blockedJoins: Set<AnyStateNode>
): Set<AnyStateNode> {
  const arrivals = new Map<AnyStateNode, Set<AnyStateNode>>();
  const arrive = (join: AnyStateNode, node: AnyStateNode) => {
    for (const [region, waiting] of join._joinRegions!) {
      if (node === waiting || node === region || isDescendant(node, region)) {
        if (!arrivals.has(join)) arrivals.set(join, new Set());
        arrivals.get(join)!.add(region);
      }
    }
  };
  for (const atomicStateNode of atomicStates) {
    if (atomicStateNode._waitingFor) {
      arrive(atomicStateNode._waitingFor, atomicStateNode);
      continue;
    }
    loop: for (
      let stateNode: AnyStateNode | undefined = atomicStateNode;
      stateNode;
      stateNode = stateNode.parent
    ) {
      for (const transition of stateNode.always ?? []) {
        if (
          !evaluateCandidate(
            transition,
            event,
            snapshot,
            stateNode,
            actorScope,
            selectionResults
          )
        ) {
          continue;
        }
        const join = getAwaitedJoin(transition);
        if (!join) break loop;
        arrive(join, stateNode);
      }
    }
  }

  const ready = new Set<AnyStateNode>();
  const owners = new Set<AnyStateNode>();
  for (const join of [...arrivals.keys()].sort((a, b) => a.order - b.order)) {
    const owner = join._joinRegions!.keys().next().value!.parent!;
    if (
      !blockedJoins.has(join) &&
      arrivals.get(join)!.size === join._joinRegions!.size &&
      !owners.has(owner)
    ) {
      ready.add(join);
      owners.add(owner);
    }
  }
  return ready;
}

/**
 * The outermost parallel state around a state node with a join whose regions are
 * all waiting.
 */
function getCompletedJoinOwner(
  stateNode: AnyStateNode,
  snapshot: AnyMachineSnapshot
): AnyStateNode | undefined {
  return getProperAncestors(stateNode, undefined)
    .reverse()
    .find((ancestor) =>
      ancestor.always?.some(
        (transition) =>
          transition._join &&
          [...transition._join._joinRegions!.values()].every((waiting) =>
            snapshot.nodes.includes(waiting)
          )
      )
    );
}

function selectEventlessTransitions(
  snapshot: AnyMachineSnapshot,
  event: AnyEventObject,
  actorScope: AnyActorScope,
  selectionResults?: TransitionSelectionResults
) {
  snapshot.machine._microstepHooks?.begin(actorScope.self);
  selectionResults ??= new Map();
  const results = selectionResults;
  const atomicStates = snapshot.nodes
    .filter(isAtomicStateNode)
    .sort((a, b) => a.order - b.order);
  const resolveTransition = createTransitionResultResolver(
    snapshot,
    event,
    actorScope,
    false,
    results
  );

  const select = (readyJoins?: Set<AnyStateNode>) => {
    const enabledTransitionSet: Set<AnyTransitionDefinition> = new Set();
    for (const atomicStateNode of atomicStates) {
      loop: for (
        // Once every region of a join is waiting, nothing inside the parallel
        // state can pre-empt it, since the effects of the arrivals already ran.
        let stateNode: AnyStateNode | undefined =
          (readyJoins && getCompletedJoinOwner(atomicStateNode, snapshot)) ??
          atomicStateNode;
        stateNode;
        stateNode = stateNode.parent
      ) {
        if (!stateNode.always) continue;
        for (const transition of stateNode.always) {
          if (
            evaluateCandidate(
              transition,
              event,
              snapshot,
              stateNode,
              actorScope,
              results
            )
          ) {
            if (readyJoins) {
              const join = getAwaitedJoin(transition);
              // Until the join can be taken, the source stays active and its
              // other eventless transitions remain candidates.
              if (
                join &&
                (atomicStateNode._waitingFor || !readyJoins.has(join))
              ) {
                continue;
              }
            }
            if (!isRejection(results.get(transition)?.result)) {
              enabledTransitionSet.add(transition);
            }
            break loop;
          }
        }
      }
    }
    return selectNonConflictingTransitions(
      [...enabledTransitionSet],
      snapshot,
      event,
      actorScope,
      results
    );
  };

  if (!snapshot.machine._hasJoins) return select();

  // A selected transition can remove an arrival that a join needs, by conflicting
  // with it or by leaving the waiting state. That join is then blocked for this
  // microstep, so that its other regions stay in place.
  const blockedJoins = new Set<AnyStateNode>();
  while (true) {
    const readyJoins = getReadyJoins(
      atomicStates,
      snapshot,
      event,
      actorScope,
      results,
      blockedJoins
    );
    const transitions = select(readyJoins);
    const nodeSet = new Set(snapshot.nodes);
    const activeChildren = indexActiveChildren(nodeSet);
    const incomplete = [...readyJoins].find((join) => {
      const arrivedRegions = new Set(
        transitions
          .filter((transition) => getAwaitedJoin(transition) === join)
          .map((transition) => getJoinRegion(transition.source, join))
      );
      return (
        arrivedRegions.size > 0 &&
        [...join._joinRegions!].some(([region, waiting]) =>
          nodeSet.has(waiting)
            ? transitions.some((transition) =>
                computeExitSet(
                  [transition],
                  nodeSet,
                  activeChildren,
                  snapshot,
                  resolveTransition
                ).includes(waiting)
              )
            : !arrivedRegions.has(region)
        )
      );
    });
    if (!incomplete) return transitions;
    blockedJoins.add(incomplete);
  }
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
      makeBaseArgs(
        snapshot.context,
        event,
        snapshot.children,
        stateNode.machine.sources,
        { _snapshot: snapshot }
      ),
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
