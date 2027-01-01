import { ProcessingStatus } from './createActor.ts';
import { createMachineSnapshot } from './State.ts';
import {
  getAllStateNodes,
  getStateNodes,
  getEmissionRelay,
  getInvokeOwners,
  type EmissionRelay
} from './stateUtils.ts';
import type {
  AnyActor,
  AnyActorLogic,
  AnyActorRef,
  AnyMachineSnapshot,
  AnyStateMachine,
  AnyStateNode,
  HistoryValue
} from './types.ts';
import { isActorRefLike, resolveInvokedActorLogic } from './utils.ts';

function resolveInvokeOwner(
  nodes: AnyStateNode[],
  owner: readonly string[],
  childId: string
) {
  const candidates = nodes.filter(
    (node) =>
      owner.every((key, index) => node.path[index] === key) &&
      node.invoke.some((definition) => definition.id === childId)
  );
  return candidates.length === 1
    ? candidates[0]
    : candidates.find((node) => node.path.length === owner.length);
}

/**
 * Switches a running machine actor to another version of its machine, for
 * development hot reloading. The live snapshot is carried over in memory and
 * never serialized, so context may hold values that `getPersistedSnapshot()`
 * cannot represent (DOM nodes, cycles).
 *
 * Children whose logic is unchanged by identity keep running; other children
 * are stopped and restarted from the new machine's logic. Returns `false`,
 * leaving the actor unchanged, when the actor is not a running machine actor
 * with the same machine id, a state or history id does not exist on the new
 * machine, a live invocation has no unambiguous owner at or below its old
 * path, retaining a child would change its owner in an earlier snapshot of
 * the target machine, a child's logic cannot be resolved statically, context or a
 * pending timer references a child that would restart, the new machine handles
 * emissions of a restored child whose invoking state is unknown, or the new
 * machine's validator rejects the snapshot.
 *
 * @experimental Used by framework integrations; not part of the stable API.
 */
export function hotSwapActorLogic(
  actorRef: AnyActorRef,
  machine: AnyStateMachine
): boolean {
  const actor = actorRef as AnyActor & {
    _processingStatus: ProcessingStatus;
    _stopChild(child: AnyActor): void;
    _setSnapshot(snapshot: unknown): void;
    _next(snapshot: unknown): void;
    logic: AnyActorLogic;
  };
  const snapshot = actor.getSnapshot() as AnyMachineSnapshot;
  if (
    actor._processingStatus !== ProcessingStatus.Running ||
    snapshot.status !== 'active' ||
    snapshot.machine?.id !== machine.id
  ) {
    return false;
  }

  let nodes: AnyStateNode[];
  const historyValue: HistoryValue = {};
  try {
    // Throws when a state in the value no longer exists.
    nodes = [...getAllStateNodes(getStateNodes(machine.root, snapshot.value))];
    for (const [key, items] of Object.entries(snapshot.historyValue ?? {})) {
      if (machine.getStateNodeById(key).type !== 'history') {
        return false;
      }
      historyValue[key] = items.map((item) =>
        machine.getStateNodeById(item.id)
      );
    }
  } catch {
    return false;
  }
  const children: Record<string, AnyActor | undefined> = {};
  const restarts: Array<[string, AnyActor, AnyActorLogic]> = [];
  const owners = new Map<string, readonly string[] | null>();
  const relayRejections = new Map<string, boolean>();
  const relayEmissions = new Map<string, EmissionRelay | undefined>();
  for (const [childId, child] of Object.entries(
    snapshot.children as Record<string, AnyActor | undefined>
  )) {
    if (!child) {
      continue;
    }
    const owner = getInvokeOwners(snapshot.machine).get(child);
    const updated = resolveInvokeOwner(nodes, owner ?? [], childId);
    if (owner === null) {
      owners.set(childId, null);
    } else if (owner !== undefined) {
      if (!updated) return false;
      owners.set(childId, updated.path);
    }
    const invoked =
      typeof child.src !== 'string' &&
      (child as { _invoked?: boolean })._invoked === true &&
      snapshot.nodes.some((node) =>
        node.invoke.some((definition) => definition.id === childId)
      );
    if (typeof child.src !== 'string' && !invoked) {
      // Inline spawned logic and remote handles: nothing to resolve against.
      children[childId] = child;
      continue;
    }
    let logic: unknown;
    try {
      logic =
        typeof child.src === 'string'
          ? machine.sources.actors[child.src]
          : resolveInvokedActorLogic(machine, nodes, childId);
    } catch {
      // The invoking state or its invoke entry no longer exists.
    }
    // Missing, or a dynamic `src` function: start a fresh actor instead.
    if (!logic || typeof logic === 'function') {
      return false;
    }
    // An invoked child relays rejections when the replacement invoke declares
    // `onRejection`.
    // A restored registered invoke may lack `_invoked`, but keeps its relay
    // flag; a spawned child with the same id has neither.
    const knownInvoke =
      (child as { _invoked?: boolean })._invoked === true ||
      (child as { options?: { _relayRejections?: boolean } }).options
        ?._relayRejections === true;
    const relays =
      knownInvoke &&
      nodes.some((node) =>
        node.invoke.some(
          (definition) => definition.id === childId && !!definition.onRejection
        )
      );
    relayRejections.set(childId, relays);
    // Without a known invoking state, `onEmit` handlers cannot be connected.
    if (
      owner === undefined &&
      !(knownInvoke && updated) &&
      nodes.some((node) => getEmissionRelay(node, childId))
    ) {
      return false;
    }
    relayEmissions.set(
      childId,
      knownInvoke ? getEmissionRelay(updated, childId) : undefined
    );
    if (logic === (child as { logic?: unknown }).logic) {
      children[childId] = child;
    } else {
      restarts.push([childId, child, logic as AnyActorLogic]);
    }
  }

  // Earlier snapshots of this machine still use the same child as their key.
  const targetOwners = getInvokeOwners(machine);
  for (const [childId, owner] of owners) {
    const retained = children[childId];
    if (!retained) continue;
    const previous = targetOwners.get(retained);
    if (previous !== undefined && previous !== owner) return false;
  }

  // Context is user-owned and timers were scheduled against the old refs, so
  // neither can be rebound to a restarted child.
  const restarting = new Set<unknown>(restarts.map(([, child]) => child));
  if (
    restarting.size &&
    ((snapshot.timers ?? []).some((timer) => {
      if (restarting.has(timer.target)) return true;
      if (timer.event.type !== 'xstate.timeout.actor') return false;
      const { actorId, sessionId } = timer.event as {
        actorId?: string;
        sessionId?: string;
      };
      return restarts.some(
        ([id, child]) => id === actorId && child.sessionId === sessionId
      );
    }) ||
      holdsActorRef(snapshot.context, restarting))
  ) {
    return false;
  }

  // `value` is left for `createMachineSnapshot` to derive from the nodes: an
  // active atomic state may have gained substates whose initial states are
  // now active too.
  const buildSnapshot = () =>
    createMachineSnapshot(
      {
        ...snapshot,
        _nodes: nodes,
        value: undefined,
        children,
        historyValue
      } as any,
      machine
    ) as AnyMachineSnapshot;

  if (
    machine.validator?.check({
      kind: 'result',
      logic: machine,
      snapshot: buildSnapshot(),
      effects: []
    })
  ) {
    return false;
  }

  // Install replacements in the committed snapshot before starting them: a
  // child that emits while starting is matched against the parent's current
  // children, and the old refs would reject it as stale.
  for (const [childId, child, logic] of restarts) {
    actor._stopChild(child);
    const replacement = actor.system.createActorRef(logic, {
      id: childId,
      parent: actor,
      syncSnapshot: (child as { _syncSnapshot?: boolean })._syncSnapshot,
      src: typeof child.src === 'string' ? child.src : undefined,
      registryKey: child.registryKey,
      input: (child as { options?: { input?: unknown } }).options?.input,
      _relayEmissions: relayEmissions.get(childId),
      _relayRejections: relayRejections.get(childId)
    });
    children[childId] = replacement;
    (replacement as { _invoked?: boolean })._invoked = (
      child as { _invoked?: boolean }
    )._invoked;
  }

  if (actor.src === actor.logic) {
    actor.src = machine;
  }
  actor.logic = machine;
  const restarted = new Set(restarts.map(([childId]) => childId));
  for (const [childId, relays] of relayRejections) {
    const child = children[childId] as { options?: object } | undefined;
    if (child && !restarted.has(childId)) {
      child.options = {
        ...child.options,
        _relayEmissions: relayEmissions.get(childId),
        _relayRejections: relays
      };
    }
  }
  const next = buildSnapshot();
  for (const [childId, owner] of owners) {
    targetOwners.set(children[childId]!, owner);
  }
  actor._setSnapshot(next);
  actor._next(next);
  for (const [childId] of restarts) {
    children[childId]!.start();
  }
  return true;
}

/**
 * Whether `value` holds any of `refs`, searching plain objects, arrays, maps
 * and sets. Actor refs, class instances and host objects (DOM nodes) are not
 * searched into.
 */
function holdsActorRef(
  value: unknown,
  refs: Set<unknown>,
  visited = new Set<object>()
): boolean {
  if (!value || typeof value !== 'object' || visited.has(value)) {
    return false;
  }
  visited.add(value);
  if (isActorRefLike(value)) {
    return refs.has(value);
  }
  const proto = Object.getPrototypeOf(value);
  const items =
    value instanceof Map || value instanceof Set
      ? [...value.values()]
      : Array.isArray(value) || proto === Object.prototype || proto === null
        ? Object.values(value)
        : [];
  return items.some((item) => holdsActorRef(item, refs, visited));
}
