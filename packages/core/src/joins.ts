import isDevelopment from '#is-development';
import { NULL_EVENT } from './constants.ts';
import { StateNode } from './StateNode.ts';
import {
  formatTransition,
  getJoinRegion,
  invalidJoin,
  isDescendant,
  resolveJoinTargets,
  resolveTarget
} from './stateUtils.ts';
import type {
  AnyMachineSnapshot,
  AnyStateNode,
  AnyTransitionDefinition
} from './types.ts';
import { defineOwnProperty, fail, normalizeTarget, toArray } from './utils.ts';
import { xstateError } from './xstateError.ts';

/**
 * Resolves the join states of a machine. Each participating region gets a
 * waiting child, keyed by the join, that edges into the join enter. The parallel
 * state gets an eventless transition to the join's target that is enabled once
 * every participating region is waiting.
 */
export function formatJoins(root: AnyStateNode): void {
  const nodes = [...root.machine.idMap.values()];
  const joins = nodes.filter((node) => node.type === 'join');
  if (!joins.length) return;
  root.machine._hasJoins = true;

  const incoming = new Map(
    joins.map((join) => [join, new Set<AnyStateNode>()])
  );
  const edges: AnyTransitionDefinition[] = [];
  const outgoing = new Map(
    joins.map((join) => [
      join,
      resolveTarget(join, normalizeTarget(join.config.target as string))![0]
    ])
  );

  const addSource = (join: AnyStateNode, source: AnyStateNode) => {
    if (source.type === 'final') {
      invalidJoin(
        join,
        `final state "${source.id}" cannot take a transition. Target the join from the \`onDone\` of its parent.`
      );
    }
    const region = getJoinRegion(source, join);
    if (!region) {
      invalidJoin(
        join,
        `"${source.id}" is not in a region of a parallel state beside the join.`
      );
    }
    incoming.get(join)!.add(region);
  };

  for (const node of nodes) {
    const isInitialOrHistoryTarget =
      node.type === 'compound'
        ? node.initial.target?.some((target) => target.type === 'join')
        : node.type === 'history' &&
          resolveTarget(
            node,
            normalizeTarget(node.config.target as string)
          )?.some((target) => target.type === 'join');
    if (isInitialOrHistoryTarget) {
      fail(
        isDevelopment
          ? `State "${node.id}" cannot use a join as its ${node.type === 'history' ? 'default' : 'initial'} target.`
          : xstateError(83, node.id)
      );
    }
    for (const transition of [
      ...[...node.transitions.values()].flat(),
      ...(node.always ?? [])
    ]) {
      const targets =
        transition.target ??
        resolveTarget(node, normalizeTarget(transition._wrappedTarget));
      const join = targets?.find((target) => target.type === 'join');
      if (!join) continue;
      if (targets!.length > 1) {
        invalidJoin(join, 'a transition to a join cannot have other targets.');
      }
      addSource(join, node);
      if (transition.target) edges.push(transition);
    }
  }
  for (const [join, target] of outgoing) {
    if (target.type === 'join') addSource(target, join);
  }

  for (const join of joins) {
    const regions = incoming.get(join)!;
    const siblings = Object.values(join.parent!.states);
    const declared = toArray((join.config as { regions?: string[] }).regions);
    for (const key of declared) {
      const owners = regions.size
        ? [[...regions][0].parent!]
        : siblings.filter(
            (node) =>
              node.type === 'parallel' &&
              declared.every((region) => Object.hasOwn(node.states, region))
          );
      if (owners.length !== 1 || !Object.hasOwn(owners[0].states, key)) {
        invalidJoin(
          join,
          `region "${key}" was not found in one parallel state beside the join.`
        );
      }
      regions.add(owners[0].states[key]);
    }

    const owner = [...regions][0]?.parent;
    if (!owner || regions.size < 2) {
      invalidJoin(
        join,
        'at least two regions must lead to it. If a transition function returns the join as its target, list the keys of the participating regions in `regions`.'
      );
    }
    join._joinRegions = new Map();
    for (const region of regions) {
      if (region.parent !== owner) {
        invalidJoin(
          join,
          'its regions must belong to the same parallel state.'
        );
      }
      if (region.type !== 'compound') {
        invalidJoin(
          join,
          `region "${region.id}" must have an \`initial\` state and child \`states\`, so that it can wait at the join.`
        );
      }
      if (Object.hasOwn(region.states, join.key)) {
        invalidJoin(
          join,
          `region "${region.id}" already has a child state "${join.key}". Rename the join or the child state.`
        );
      }
      const waiting: AnyStateNode = new StateNode(
        { description: join.description },
        { _key: join.key, _parent: region, _machine: root.machine }
      );
      // Sort after the region and before its first child, inside its subtree.
      waiting.order = waiting._lastOrder =
        region.order + (Object.keys(region.states).length + 1) / 1e6;
      waiting._waitingFor = join;
      defineOwnProperty(region.states, join.key, waiting);
      waiting._initialize();
      join._joinRegions.set(region, waiting);
    }
  }

  for (const transition of edges) {
    transition.target = resolveJoinTargets(
      transition.source,
      transition.target!
    );
  }

  // In reverse, since each is placed first: a taken join comes before the parallel
  // state's own eventless transitions, and joins keep their document order.
  for (const join of [...joins].reverse()) {
    const waiting = [...join._joinRegions!.values()];
    const owner = waiting[0].parent!.parent!;
    const target = outgoing.get(join)!;
    const transition = formatTransition(owner, NULL_EVENT, {
      target: [...resolveJoinTargets(owner, [target])] as any,
      description: join.description,
      meta: join.meta,
      // Without `reenter`, a target inside the parallel state would not leave it.
      reenter: target === owner || isDescendant(target, owner),
      _eventMatcher: (_: unknown, snapshot: AnyMachineSnapshot) =>
        waiting.every((node) => snapshot.nodes.includes(node))
    } as any);
    transition._join = join;
    owner.always = [transition, ...(owner.always ?? [])];
  }
}
