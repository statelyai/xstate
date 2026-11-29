import type {
  AnyActorLogic,
  AnyStateMachine,
  AnyStateNode,
  AnyTransitionDefinition,
  EventObject,
  Snapshot
} from 'xstate';
import {
  getInitialMicrosteps,
  getMicrosteps,
  initialTransition,
  transition,
  type AnyMachineSnapshot
} from 'xstate';
import { getDescendantStateNodes } from 'xstate/graph';

/**
 * One coverage dimension, with its ids grouped by status.
 *
 * @experimental
 */
export interface TestCoverageDimension {
  /** Hits per id. */
  readonly counts: Readonly<Record<string, number>>;
  /** Ids hit at least once. */
  readonly covered: readonly string[];
  /** Reachable ids that were never hit. */
  readonly uncovered: readonly string[];
  /** Ids that cannot be reached from the start state. */
  readonly unreachable: readonly string[];
  /** Ids whose reachability cannot be decided statically. */
  readonly unknown: readonly string[];
}

interface TestTransitionPairCoverageDimension extends TestCoverageDimension {
  /**
   * `true` when the statically enumerable pair universe exceeded
   * `TRANSITION_PAIR_UNIVERSE_LIMIT` and was cut short. Pairs observed at
   * runtime are still reported as covered.
   */
  readonly truncated: boolean;
}

interface TestRequirementCoverageDimension extends TestCoverageDimension {
  /** Requirement id to the state nodes and transitions that declare it. */
  readonly sources: Readonly<Record<string, readonly string[]>>;
}

export type TestEventCaseStage =
  | 'generated'
  | 'applicable'
  | 'executed'
  | 'ignored';

/** @experimental */
export interface TestEventCaseCounts {
  /** Effective relative generation weight for this case. Defaults to `1`. */
  readonly weight: number;
  readonly generated: number;
  readonly applicable: number;
  readonly executed: number;
  readonly ignored: number;
}

/** @experimental */
export interface TestExplorationFrontier {
  readonly id: string;
  readonly prefixLength: number;
  readonly runBudget: number | null;
  readonly configuredRuns: number | null;
  readonly completedRuns: number;
  /** Runner creations, including shrink attempts. */
  readonly attemptedRuns: number;
}

/** @experimental */
export interface TestExplorationSeed {
  readonly frontierId: string;
  readonly engine?: string;
  readonly seed?: number;
  readonly path?: string;
}

/**
 * Swarm testing statistics. Only present when `swarm` was enabled.
 *
 * @experimental
 */
export interface TestExplorationSwarm {
  /** Runs that were given a swarm subset of the event cases. */
  readonly runs: number;
  /** Mean number of event cases enabled per swarm run. */
  readonly averageEnabled: number;
}

/**
 * Targeted-search statistics. Only present when `target` was used.
 *
 * @experimental
 */
export interface TestExplorationTarget {
  /** The best (highest) observed target value, `-Infinity` when none. */
  readonly best: number;
  /** The label recorded alongside the best value, when one was given. */
  readonly label?: string;
  /** How many times the best value improved during the campaign. */
  readonly improvements: number;
}

/**
 * Why a property campaign stopped running batches.
 *
 * @experimental
 */
export type TestStoppedBecause =
  | 'until'
  | 'budget'
  | 'failure'
  | 'paths'
  | 'replay';

/** @experimental */
export interface TestExplorationBounds {
  /**
   * `'property'` when the campaign generated command sequences,
   * `'paths'` when it executed paths produced by graph traversal.
   */
  readonly strategy: 'property' | 'paths';
  /** Paths executed. Only present for `strategy: 'paths'`. */
  readonly pathCount?: number;
  /** How the paths were produced. Only present for `strategy: 'paths'`. */
  readonly pathGenerator?:
    | 'shortest'
    | 'simple'
    | 'edges'
    | 'events'
    | 'custom'
    | 'cover';
  /**
   * `'pure'` when the campaign stepped the machine through `transition()`,
   * `'executed'` when it drove a real actor on a simulated clock.
   */
  readonly mode: 'pure' | 'executed';
  readonly configuredRuns: number | null;
  readonly completedRuns: number;
  /** Runner creations, including shrink attempts. */
  readonly attemptedRuns: number;
  /**
   * Runs started after the first failing run, while the adapter shrank the
   * counterexample. Included in `attemptedRuns`; excluded from `labels` and
   * `eventCases`.
   */
  readonly shrinkRuns: number;
  readonly maximumSequenceLength: number | null;
  readonly maximumObservedSequenceLength: number;
  readonly frontiers: readonly TestExplorationFrontier[];
  readonly seeds: readonly TestExplorationSeed[];
  /** Swarm testing statistics, or `null` when `swarm` was not enabled. */
  readonly swarm: TestExplorationSwarm | null;
  /** Targeted-search statistics. `best` is `-Infinity` when unused. */
  readonly target: TestExplorationTarget;
  readonly truncated: boolean;
  readonly truncationReasons: readonly string[];
  /**
   * `'until'` when a stop condition was met, `'failure'` when a
   * counterexample ended the campaign, `'budget'` when the configured runs
   * were exhausted, `'paths'` when `testPaths()` executed every path, and
   * `'replay'` when `failures.replay` was `'only'` and no campaign ran.
   */
  readonly stoppedBecause: TestStoppedBecause;
  /**
   * Executed-mode steps that settled while an invoked or spawned actor's
   * asynchronous work was still in flight. Each such timeline entry lists the
   * actors in `pendingActors`. Non-zero means some results may have landed
   * in a later step than the one that started them.
   */
  readonly pendingActorSteps: number;
}

/**
 * Aggregated occurrences of a label recorded with `label()`/`classify()`.
 *
 * @experimental
 */
interface TestLabelCoverage {
  /** Total number of times the label was recorded across all runs. */
  readonly count: number;
  /** Occurrences per recorded value. Labels without a value are not listed. */
  readonly values: Readonly<Record<string, number>>;
  /**
   * Runs in which the label was recorded at least once, over attempted runs
   * that were not shrink attempts. Always between `0` and `1`.
   */
  readonly share: number;
}

/**
 * Per-run outcomes of one temporal property.
 *
 * @experimental
 */
interface TestTemporalCounts {
  /** Runs in which the property held. */
  readonly satisfied: number;
  /** Runs the property failed. */
  readonly failed: number;
  /** Runs that ended before the property was decided. */
  readonly inconclusive: number;
}

/**
 * Temporal-property outcomes across a campaign.
 *
 * @experimental
 */
interface TestTemporalCoverage {
  /** Temporal definitions satisfied in at least one run. */
  readonly satisfied: readonly string[];
  /**
   * Temporal definitions that caused a run to fail, and `sometimes` or
   * `reachable` definitions that held in no run of the campaign.
   */
  readonly failed: readonly string[];
  /**
   * Definitions that were inconclusive in every run that checked them, and
   * satisfied in none.
   */
  readonly inconclusive: readonly string[];
  /** Per-id run counts. */
  readonly counts: Readonly<Record<string, TestTemporalCounts>>;
  /**
   * Bounded definitions that can never fail with the configured bounds, such
   * as an `eventually` whose `within` exceeds the longest sequence.
   */
  readonly warnings: readonly string[];
}

/**
 * What a campaign exercised, resolved by `propertyTest()` and `testPaths()`.
 * Relative to the supplied event cases and bounds; not a claim of complete
 * behavioral coverage.
 * @experimental
 */
export interface TestCoverage {
  /** Runs attempted, including shrink attempts. */
  readonly runs: number;
  readonly steps: number;
  readonly skipped: number;
  readonly prefixSteps: number;
  readonly generatedSteps: number;
  readonly invariantChecks: number;
  readonly temporalChecks: number;
  readonly clockAdvances: number;
  readonly checkpoints: number;
  readonly stops: number;
  readonly sutComparisons: number;
  readonly oracleComparisons: number;
  /** Serialized snapshots observed during the campaign. */
  readonly states: TestCoverageDimension;
  /** State node ids. */
  readonly stateNodes: TestCoverageDimension;
  /** Sets of simultaneously active state nodes. */
  readonly configurations: TestCoverageDimension;
  /** Snapshot statuses, such as `active` and `done`. */
  readonly statuses: TestCoverageDimension;
  /** Delivered event types. This does not describe payload-domain coverage. */
  readonly eventTypes: TestCoverageDimension;
  /** Lifecycle counts for the event cases supplied to `propertyTest()`. */
  readonly eventCases: Readonly<Record<string, TestEventCaseCounts>>;
  /** Transition definitions, attributed from the microsteps XState took. */
  readonly transitions: TestCoverageDimension;
  /**
   * Transition definitions paired with the target state nodes they resolved
   * to, as `["transitionTarget", source, eventType, index, [...targetIds]]`.
   * Each branch of a function transition gets its own id. Static transitions
   * are declared up front with their config targets; function transition
   * branches are added when a run takes them, so `total` grows with runs and
   * an untaken branch is never listed as uncovered.
   */
  readonly transitionTargets: TestCoverageDimension;
  /** Pairs of consecutive executed transitions, as `${t1} -> ${t2}`. */
  readonly transitionPairs: TestTransitionPairCoverageDimension;
  /** Requirement ids declared via `meta.requirements`. */
  readonly requirements: TestRequirementCoverageDimension;
  /** Frontier ids from the `frontiers` option. */
  readonly frontiers: TestCoverageDimension;
  /** Labels recorded with `label()`/`classify()`, keyed by label name. */
  readonly labels: Readonly<Record<string, TestLabelCoverage>>;
  /** Temporal property ids by outcome. */
  readonly temporal: TestTemporalCoverage;
  /** The bounds, budgets, and seeds the campaign ran with. */
  readonly exploration: TestExplorationBounds;
}

interface Declaration {
  unreachable: boolean;
  unknown: boolean;
}

interface MutableDimension {
  counts: Record<string, number>;
  declarations: Map<string, Declaration>;
}

export interface MutableTestCoverage {
  runs: number;
  steps: number;
  skipped: number;
  prefixSteps: number;
  generatedSteps: number;
  invariantChecks: number;
  temporalChecks: number;
  clockAdvances: number;
  checkpoints: number;
  stops: number;
  sutComparisons: number;
  oracleComparisons: number;
  states: MutableDimension;
  stateNodes: MutableDimension;
  configurations: MutableDimension;
  statuses: MutableDimension;
  eventTypes: MutableDimension;
  eventCases: Record<string, TestEventCaseCounts>;
  transitions: MutableDimension;
  transitionTargets: MutableDimension;
  transitionPairs: MutableDimension;
  transitionPairsTruncated: boolean;
  /** The static graph, used to refine reachability with visited state nodes. */
  graph: StaticGraph | null;
  /**
   * State nodes that executed transitions left from or entered, including
   * transient ones a settled snapshot never shows.
   */
  transitionSources: Set<string>;
  /** Target sets of executed transitions, keyed by `getTargetSetKey()`. */
  transitionEntered: Map<string, TargetSet>;
  requirements: MutableDimension;
  requirementSources: Record<string, string[]>;
  requirementsByStateNode: Map<string, readonly string[]>;
  requirementsByTransition: Map<string, readonly string[]>;
  previousTransitionIds: readonly string[] | null;
  frontiers: MutableDimension;
  labels: Record<
    string,
    { count: number; values: Record<string, number>; runs: number }
  >;
  temporal: {
    counts: Record<
      string,
      { satisfied: number; failed: number; inconclusive: number }
    >;
    /** Campaign-level failures of `sometimes` and `reachable`. */
    campaignFailed: Set<string>;
    warnings: string[];
  };
  /** Runs started after the first failing run. */
  shrinkRuns: number;
  transitionIds: WeakMap<AnyTransitionDefinition, string>;
  maximumObservedSequenceLength: number;
  pendingActorSteps: number;
}

interface StaticGraph {
  readonly nodes: ReadonlyMap<string, AnyStateNode>;
  /** State node ids reachable from the root through config targets. */
  readonly reachability: Reachability;
  /** Transition id to its source state node id and event type. */
  readonly transitions: Map<string, { source: string; eventType: string }>;
  /** Transition target id to its transition id. */
  readonly transitionTargets: Map<string, string>;
  /** Transition pair id to its two transition ids. */
  readonly transitionPairs: Map<string, readonly [string, string]>;
}

function dimension(): MutableDimension {
  return { counts: {}, declarations: new Map() };
}

function declare(
  target: MutableDimension,
  id: string,
  declaration: Partial<Declaration> = {}
): void {
  const previous = target.declarations.get(id);
  target.declarations.set(id, {
    unreachable:
      (previous?.unreachable ?? false) || (declaration.unreachable ?? false),
    unknown: (previous?.unknown ?? false) || (declaration.unknown ?? false)
  });
}

function declareAggregate(
  target: MutableDimension,
  id: string,
  declaration: Declaration
): void {
  const previous = target.declarations.get(id);
  target.declarations.set(id, {
    unreachable: previous
      ? previous.unreachable && declaration.unreachable
      : declaration.unreachable,
    unknown: previous
      ? previous.unknown && declaration.unknown
      : declaration.unknown
  });
}

export function incrementCoverage(target: MutableDimension, id: string): void {
  target.counts[id] = (target.counts[id] ?? 0) + 1;
}

export function getPropertyConfigurationId(
  snapshot: Snapshot<unknown>
): string {
  const nodes =
    (
      snapshot as {
        nodes?: readonly { id: string }[];
        _nodes?: readonly { id: string }[];
      }
    ).nodes ?? (snapshot as { _nodes?: readonly { id: string }[] })._nodes;
  return JSON.stringify((nodes?.map((node) => node.id) ?? []).sort());
}

function stableSerialize(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(stableSerialize).join(',')}]`;
  }
  if (value && typeof value === 'object') {
    return `{${Object.keys(value)
      .sort()
      .map(
        (key) =>
          `${JSON.stringify(key)}:${stableSerialize(
            (value as Record<string, unknown>)[key]
          )}`
      )
      .join(',')}}`;
  }
  return JSON.stringify(value) ?? String(value);
}

function getPropertyStateId(snapshot: Snapshot<unknown>): string {
  return stableSerialize((snapshot as { value?: unknown }).value ?? null);
}

function getPropertyTransitionId(
  coverage: MutableTestCoverage,
  transition: AnyTransitionDefinition
): string {
  return (
    coverage.transitionIds.get(transition.definition ?? transition) ??
    JSON.stringify([
      'transition',
      transition.source.id,
      transition.eventType || '@eventless',
      'dynamic'
    ])
  );
}

/**
 * Resolves the default target(s) of a history state node. History nodes are
 * never part of an active configuration themselves; entering one enters these
 * nodes instead, so anything reachable only through a history default target
 * would otherwise be misreported as unreachable.
 */
function getHistoryDefaultTargets(node: AnyStateNode): AnyStateNode[] {
  const parent = node.parent;
  if (!parent) {
    return [];
  }
  const configTarget = (node.config as { target?: string | string[] }).target;
  const normalized =
    configTarget === undefined || configTarget === ''
      ? undefined
      : Array.isArray(configTarget)
        ? configTarget
        : [configTarget];
  if (!normalized) {
    return parent.type === 'parallel'
      ? [parent]
      : (parent.initial?.target ?? []);
  }
  const targets: AnyStateNode[] = [];
  for (const target of normalized) {
    if (typeof target !== 'string') {
      targets.push(target as AnyStateNode);
      continue;
    }
    try {
      targets.push(resolveStateNodePath(parent, target));
    } catch {
      // An unresolvable target contributes no reachability information.
    }
  }
  return targets;
}

/** Resolves an exact `'#id'` or (escaped) dot-separated path relative to `node`. */
function resolveStateNodePath(node: AnyStateNode, path: string): AnyStateNode {
  if (path.startsWith('#')) {
    return node.machine.getStateNodeById(path);
  }
  const segments: string[] = [];
  let segment = '';
  for (let index = 0; index < path.length; index++) {
    const char = path[index];
    if (char === '\\') {
      segment += path[++index] ?? '';
    } else if (char === '.') {
      segments.push(segment);
      segment = '';
    } else {
      segment += char;
    }
  }
  segments.push(segment);
  let current = node;
  for (const key of segments) {
    if (!key.length) {
      break;
    }
    const child = current.states[key];
    if (!child) {
      throw new Error(`Child state '${key}' does not exist on '${current.id}'`);
    }
    current = child;
  }
  return current;
}

interface Reachability {
  /** State node ids that can be active. */
  readonly reachable: Set<string>;
  /** State node ids that can be entered by default, entering their initial states. */
  readonly entered: Set<string>;
  /** Keys of the transition target sets already followed. */
  readonly transitions: Set<string>;
}

/** A transition's targets, with the source used to bound the nodes it enters. */
interface TargetSet {
  readonly targets: readonly AnyStateNode[];
  readonly source?: AnyStateNode;
  readonly reenter?: boolean;
}

function isDescendantOrSelf(node: AnyStateNode, ancestor: AnyStateNode) {
  for (let current: AnyStateNode | undefined = node; current;) {
    if (current === ancestor) {
      return true;
    }
    current = current.parent;
  }
  return false;
}

function getRegions(node: AnyStateNode): AnyStateNode[] {
  return Object.values(node.states).filter((child) => child.type !== 'history');
}

function isProperDescendant(node: AnyStateNode, ancestor: AnyStateNode) {
  return node !== ancestor && isDescendantOrSelf(node, ancestor);
}

/** Resolves history targets to their default targets. */
function getEffectiveTargets(targets: readonly AnyStateNode[]): AnyStateNode[] {
  return targets.flatMap((target) =>
    target.type === 'history' ? getHistoryDefaultTargets(target) : [target]
  );
}

function narrowParallelDomain(
  domain: AnyStateNode,
  targets: readonly AnyStateNode[]
): AnyStateNode {
  let narrowed = domain;
  while (narrowed.type === 'parallel') {
    const region = getRegions(narrowed).find((child) =>
      targets.every((target) => isDescendantOrSelf(target, child))
    );
    if (!region) {
      break;
    }
    narrowed = region;
  }
  return narrowed;
}

/**
 * Mirrors core's transition domain: the node whose descendants on the path to
 * the targets are entered. Ancestors at or above it stay active and are not
 * entered again. `undefined` means every ancestor is entered.
 */
function getEntryBoundary({
  targets,
  source,
  reenter
}: TargetSet): AnyStateNode | undefined {
  if (!source) {
    return undefined;
  }
  const effective = getEffectiveTargets(targets);
  if (effective.every((target) => isDescendantOrSelf(target, source))) {
    // A reentering transition exits and reenters its source.
    return reenter ? source.parent : narrowParallelDomain(source, effective);
  }
  const sourceAndTargets = [...effective, source];
  for (let ancestor = source.parent; ancestor; ancestor = ancestor.parent) {
    if (sourceAndTargets.every((node) => isProperDescendant(node, ancestor!))) {
      if (
        ancestor.type === 'parallel' &&
        narrowParallelDomain(ancestor, sourceAndTargets) === ancestor
      ) {
        // A transition across the regions of a parallel node exits and
        // reenters the parallel node.
        let parent = ancestor.parent;
        while (parent && parent.type !== 'compound') {
          parent = parent.parent;
        }
        return parent;
      }
      return reenter ? ancestor : narrowParallelDomain(ancestor, effective);
    }
  }
  return reenter
    ? undefined
    : narrowParallelDomain(source.machine.root, effective);
}

function getTargetSetKey({ targets, source, reenter }: TargetSet): string {
  return JSON.stringify([
    source?.id ?? null,
    !!reenter,
    targets.map((target) => target.id).sort()
  ]);
}

/**
 * Collects the state node ids reachable through config targets. Each
 * `transitions` entry is the target set of one transition: its nodes and their
 * default descendants are entered, and the ancestors between them and the
 * transition domain are entered without their initial states. `active` nodes
 * are known to be active, so only the transitions out of them are followed.
 * Nodes and target sets already in `state` are not traversed again.
 */
function collectReachableNodes(
  seeds: {
    readonly transitions?: readonly TargetSet[];
    readonly active?: readonly AnyStateNode[];
  },
  state: Reachability = {
    reachable: new Set(),
    entered: new Set(),
    transitions: new Set()
  }
): Reachability {
  const queue: [node: AnyStateNode, entered: boolean][] = [];
  const visit = (node: AnyStateNode, entered: boolean) => {
    if (entered ? state.entered.has(node.id) : state.reachable.has(node.id)) {
      return;
    }
    state.reachable.add(node.id);
    if (entered) {
      state.entered.add(node.id);
    }
    queue.push([node, entered]);
  };
  const enter = (targetSet: TargetSet) => {
    const key = getTargetSetKey(targetSet);
    if (state.transitions.has(key)) {
      return;
    }
    state.transitions.add(key);
    const boundary = getEntryBoundary(targetSet);
    for (const target of targetSet.targets) {
      visit(target, true);
    }
    const targets = getEffectiveTargets(targetSet.targets);
    // Entering a nested target also enters its ancestors below the domain,
    // but not their initial states. A parallel ancestor enters its other
    // regions by default, unless the same transition targets a node inside
    // them.
    for (const target of targets) {
      let child = target;
      for (
        let parent = target.parent;
        parent &&
        parent !== boundary &&
        (!boundary || isDescendantOrSelf(parent, boundary));
        parent = parent.parent
      ) {
        visit(parent, false);
        if (parent.type === 'parallel') {
          for (const region of getRegions(parent)) {
            if (
              region !== child &&
              !targets.some((other) => isDescendantOrSelf(other, region))
            ) {
              visit(region, true);
            }
          }
        }
        child = parent;
      }
    }
  };
  for (const node of seeds.active ?? []) {
    visit(node, false);
  }
  for (const targetSet of seeds.transitions ?? []) {
    enter(targetSet);
  }
  while (queue.length) {
    const [node, entered] = queue.shift()!;
    if (entered) {
      // Default entry stays inside `node`.
      if (node.initial?.target?.length) {
        enter({ targets: node.initial.target, source: node });
      }
      if (node.type === 'parallel') {
        for (const region of getRegions(node)) {
          visit(region, true);
        }
      }
      if (node.type === 'history' && node.parent) {
        enter({
          targets: getHistoryDefaultTargets(node),
          source: node.parent
        });
      }
    }
    // `node.transitions` already includes `on`, `after`, the compound/parallel
    // `onDone` transitions and the `invoke` `onDone`/`onError`/`onSnapshot`
    // transitions, because `formatTransitions()` folds all of them into it.
    for (const definition of [
      ...[...node.transitions.values()].flat(),
      ...(node.always ?? [])
    ]) {
      if (definition.target?.length) {
        enter({
          targets: definition.target,
          source: definition.source,
          reenter: definition.reenter
        });
      }
    }
  }
  return state;
}

function registerTransition(
  coverage: MutableTestCoverage,
  transition: AnyTransitionDefinition,
  index: number,
  reachable: Set<string>,
  reachabilityUnknown: boolean
): string {
  const id = JSON.stringify([
    'transition',
    transition.source.id,
    transition.eventType || '@eventless',
    index
  ]);
  const sourceUnreachable = !reachable.has(transition.source.id);
  const declaration = {
    unreachable: sourceUnreachable && !reachabilityUnknown,
    unknown: sourceUnreachable && reachabilityUnknown
  };
  coverage.transitionIds.set(transition, id);
  declare(coverage.transitions, id, declaration);
  coverage.graph?.transitions.set(id, {
    source: transition.source.id,
    eventType: transition.eventType || '@eventless'
  });
  // A function transition's targets are only known once it runs.
  if (!transition.to) {
    const targetId = getPropertyTransitionTargetId(id, transition.target);
    declare(coverage.transitionTargets, targetId, declaration);
    coverage.graph?.transitionTargets.set(targetId, id);
  }
  declareAggregate(coverage.eventTypes, transition.eventType || '@eventless', {
    unreachable: sourceUnreachable && !reachabilityUnknown,
    unknown: sourceUnreachable && reachabilityUnknown
  });
  return id;
}

/**
 * Upper bound on statically enumerated transition pairs. Pair universes grow
 * quadratically, so large machines report a truncated universe rather than
 * spending unbounded time and memory on it.
 */
const TRANSITION_PAIR_UNIVERSE_LIMIT = 2000;
/**
 * Machines with more transitions than this skip pair enumeration entirely,
 * since even the static pair universe can grow as O(T^2).
 */
const TRANSITION_PAIR_MACHINE_LIMIT = 500;

/**
 * Derives a transition target id from a transition id, such as
 * `["transition","m.a","GO",0]` to `["transitionTarget","m.a","GO",0,["m.b"]]`.
 */
function getPropertyTransitionTargetId(
  transitionId: string,
  targets: readonly AnyStateNode[] | undefined
): string {
  const targetIds = JSON.stringify(
    (targets ?? []).map((target) => target.id).sort()
  );
  return `["transitionTarget"${transitionId.slice(
    '["transition"'.length,
    -1
  )},${targetIds}]`;
}

function getPropertyTransitionPairId(first: string, second: string): string {
  return `${first} -> ${second}`;
}

function getDescendantIds(node: AnyStateNode): Set<string> {
  const ids = new Set<string>([node.id]);
  for (const descendant of getDescendantStateNodes(node)) {
    ids.add(descendant.id);
  }
  return ids;
}

interface RegisteredTransition {
  readonly id: string;
  readonly transition: AnyTransitionDefinition;
}

/**
 * Declares the pairs of transitions that can run back to back. A pair
 * `(t1, t2)` is possible when `t2`'s source node is within the configuration
 * `t1` can leave behind, approximated as the descendants-or-self of `t1`'s
 * targets (or of its own source when `t1` is targetless).
 *
 * Only pairs of static transitions are declared. A dynamic transition's target
 * is unknown until it runs, so pairs involving one are not part of the
 * universe; when observed at runtime they are still reported as covered.
 */
function declareTransitionPairs(
  coverage: MutableTestCoverage,
  registered: readonly RegisteredTransition[]
): void {
  if (registered.length > TRANSITION_PAIR_MACHINE_LIMIT) {
    // Enumerating pairs is O(T^2); on large machines the universe is both
    // uselessly large and expensive to build, so it is skipped entirely.
    coverage.transitionPairsTruncated = true;
    return;
  }
  const staticTransitions = registered.filter((entry) => !entry.transition.to);
  const bySource = new Map<string, RegisteredTransition[]>();
  for (const entry of staticTransitions) {
    const sourceId = entry.transition.source.id;
    let entries = bySource.get(sourceId);
    if (!entries) {
      entries = [];
      bySource.set(sourceId, entries);
    }
    entries.push(entry);
  }
  const descendants = new Map<string, Set<string>>();
  let declared = 0;
  for (const first of staticTransitions) {
    const roots = first.transition.target?.length
      ? first.transition.target
      : [first.transition.source];
    const firstDeclaration = coverage.transitions.declarations.get(first.id);
    const reachableSources = new Set<string>();
    for (const root of roots) {
      let ids = descendants.get(root.id);
      if (!ids) {
        ids = getDescendantIds(root);
        descendants.set(root.id, ids);
      }
      for (const id of ids) {
        reachableSources.add(id);
      }
    }
    for (const sourceId of reachableSources) {
      for (const second of bySource.get(sourceId) ?? []) {
        if (declared >= TRANSITION_PAIR_UNIVERSE_LIMIT) {
          coverage.transitionPairsTruncated = true;
          return;
        }
        declared++;
        const secondDeclaration = coverage.transitions.declarations.get(
          second.id
        );
        const pairId = getPropertyTransitionPairId(first.id, second.id);
        coverage.graph?.transitionPairs.set(pairId, [first.id, second.id]);
        declare(coverage.transitionPairs, pairId, {
          unreachable:
            !!firstDeclaration?.unreachable || !!secondDeclaration?.unreachable,
          unknown: !!firstDeclaration?.unknown || !!secondDeclaration?.unknown
        });
      }
    }
  }
}

function normalizeRequirements(meta: unknown): readonly string[] {
  const requirements = (meta as { requirements?: unknown } | undefined)
    ?.requirements;
  if (typeof requirements === 'string') {
    return [requirements];
  }
  if (Array.isArray(requirements)) {
    return requirements.filter(
      (requirement): requirement is string => typeof requirement === 'string'
    );
  }
  return [];
}

function declareRequirements(
  coverage: MutableTestCoverage,
  requirements: readonly string[],
  source: string,
  owner: Map<string, readonly string[]>,
  ownerId: string
): void {
  if (!requirements.length) {
    return;
  }
  owner.set(ownerId, [...(owner.get(ownerId) ?? []), ...requirements]);
  for (const requirement of requirements) {
    declare(coverage.requirements, requirement);
    const sources = (coverage.requirementSources[requirement] ??= []);
    if (!sources.includes(source)) {
      sources.push(source);
    }
  }
}

function recordRequirements(
  coverage: MutableTestCoverage,
  requirements: readonly string[] | undefined
): void {
  for (const requirement of requirements ?? []) {
    incrementCoverage(coverage.requirements, requirement);
  }
}

export function createTestCoverage(logic: unknown): MutableTestCoverage {
  const coverage: MutableTestCoverage = {
    runs: 0,
    steps: 0,
    skipped: 0,
    prefixSteps: 0,
    generatedSteps: 0,
    invariantChecks: 0,
    temporalChecks: 0,
    clockAdvances: 0,
    checkpoints: 0,
    stops: 0,
    sutComparisons: 0,
    oracleComparisons: 0,
    states: dimension(),
    stateNodes: dimension(),
    configurations: dimension(),
    statuses: dimension(),
    eventTypes: dimension(),
    eventCases: {},
    transitions: dimension(),
    transitionTargets: dimension(),
    transitionPairs: dimension(),
    transitionPairsTruncated: false,
    graph: null,
    transitionSources: new Set(),
    transitionEntered: new Map(),
    requirements: dimension(),
    requirementSources: {},
    requirementsByStateNode: new Map(),
    requirementsByTransition: new Map(),
    previousTransitionIds: null,
    frontiers: dimension(),
    labels: {},
    temporal: {
      counts: {},
      campaignFailed: new Set(),
      warnings: []
    },
    shrinkRuns: 0,
    transitionIds: new WeakMap(),
    maximumObservedSequenceLength: 0,
    pendingActorSteps: 0
  };
  const machine = logic as Partial<AnyStateMachine>;
  if (!machine.root) {
    for (const target of [
      coverage.states,
      coverage.stateNodes,
      coverage.configurations,
      coverage.eventTypes,
      coverage.transitions,
      coverage.transitionTargets,
      coverage.transitionPairs
    ]) {
      declare(target, '(not statically enumerable)', { unknown: true });
    }
    return coverage;
  }

  const nodes = [machine.root, ...getDescendantStateNodes(machine.root)];
  const reachability = collectReachableNodes({
    transitions: [{ targets: [machine.root] }]
  });
  const { reachable } = reachability;
  coverage.graph = {
    nodes: new Map(nodes.map((node) => [node.id, node])),
    reachability,
    transitions: new Map(),
    transitionTargets: new Map(),
    transitionPairs: new Map()
  };
  const hasReachableDynamicTransition = nodes.some(
    (node) =>
      reachable.has(node.id) &&
      ([...node.transitions.values()].some((definitions) =>
        definitions.some((definition) => !!definition.to)
      ) ||
        (node.always ?? []).some((definition) => !!definition.to))
  );
  const registered: RegisteredTransition[] = [];
  for (const node of nodes) {
    declareRequirements(
      coverage,
      normalizeRequirements(node.meta),
      `stateNode:${node.id}`,
      coverage.requirementsByStateNode,
      node.id
    );
    declare(coverage.stateNodes, node.id, {
      unreachable: !reachable.has(node.id) && !hasReachableDynamicTransition,
      unknown: !reachable.has(node.id) && hasReachableDynamicTransition
    });
    for (const definitions of node.transitions.values()) {
      for (let index = 0; index < definitions.length; index++) {
        registered.push({
          id: registerTransition(
            coverage,
            definitions[index],
            index,
            reachable,
            !reachable.has(node.id) && hasReachableDynamicTransition
          ),
          transition: definitions[index]
        });
      }
    }
    for (let index = 0; index < (node.always?.length ?? 0); index++) {
      registered.push({
        id: registerTransition(
          coverage,
          node.always![index],
          index,
          reachable,
          !reachable.has(node.id) && hasReachableDynamicTransition
        ),
        transition: node.always![index]
      });
    }
  }
  for (const entry of registered) {
    declareRequirements(
      coverage,
      normalizeRequirements((entry.transition as { meta?: unknown }).meta),
      `transition:${entry.id}`,
      coverage.requirementsByTransition,
      entry.id
    );
  }
  declareTransitionPairs(coverage, registered);
  declare(coverage.states, '(runtime serialized states)', { unknown: true });
  declare(coverage.configurations, '(runtime configurations)', {
    unknown: true
  });
  return coverage;
}

export function recordPropertySnapshot(
  coverage: MutableTestCoverage,
  snapshot: Snapshot<unknown>
): void {
  incrementCoverage(coverage.states, getPropertyStateId(snapshot));
  incrementCoverage(
    coverage.configurations,
    getPropertyConfigurationId(snapshot)
  );
  incrementCoverage(coverage.statuses, snapshot.status);
  const nodes =
    (
      snapshot as {
        nodes?: readonly { id: string }[];
        _nodes?: readonly { id: string }[];
      }
    ).nodes ?? (snapshot as { _nodes?: readonly { id: string }[] })._nodes;
  for (const node of nodes ?? []) {
    incrementCoverage(coverage.stateNodes, node.id);
    recordRequirements(coverage, coverage.requirementsByStateNode.get(node.id));
  }
}

export function recordPropertyTransitions(
  coverage: MutableTestCoverage,
  event: EventObject,
  transitions: readonly AnyTransitionDefinition[]
): readonly string[] {
  incrementCoverage(coverage.eventTypes, event.type);
  const ids: string[] = [];
  for (const selected of transitions) {
    const id = getPropertyTransitionId(coverage, selected);
    ids.push(id);
    incrementCoverage(coverage.transitions, id);
    coverage.transitionSources.add(selected.source.id);
    if (selected.target?.length) {
      const targetSet: TargetSet = {
        targets: selected.target,
        source: selected.source,
        reenter: selected.reenter
      };
      coverage.transitionEntered.set(getTargetSetKey(targetSet), targetSet);
    }
    // A resolved function transition carries the targets it chose.
    incrementCoverage(
      coverage.transitionTargets,
      getPropertyTransitionTargetId(id, selected.target)
    );
    recordRequirements(coverage, coverage.requirementsByTransition.get(id));
  }
  if (ids.length) {
    for (const previous of coverage.previousTransitionIds ?? []) {
      for (const current of ids) {
        incrementCoverage(
          coverage.transitionPairs,
          getPropertyTransitionPairId(previous, current)
        );
      }
    }
    coverage.previousTransitionIds = ids;
  }
  return ids;
}

/**
 * Clears the consecutive-transition chain so pairs are only counted within a
 * single run.
 */
export function resetPropertyTransitionPairs(
  coverage: MutableTestCoverage
): void {
  coverage.previousTransitionIds = null;
}

export function getPropertyEventCaseId(
  eventType: string,
  caseName: string
): string {
  return JSON.stringify(['event-case', eventType, caseName]);
}

/**
 * Parses an id produced by {@link getPropertyEventCaseId} back into its event
 * type and case name. Returns `undefined` for ids of any other shape.
 */
export function parsePropertyEventCaseId(
  id: string
): { readonly type: string; readonly name: string } | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(id);
  } catch {
    return undefined;
  }
  if (
    !Array.isArray(parsed) ||
    parsed.length !== 3 ||
    parsed[0] !== 'event-case' ||
    typeof parsed[1] !== 'string' ||
    typeof parsed[2] !== 'string'
  ) {
    return undefined;
  }
  return { type: parsed[1], name: parsed[2] };
}

export function declarePropertyEventCase(
  coverage: MutableTestCoverage,
  id: string,
  weight?: number
): void {
  const existing = coverage.eventCases[id];
  if (!existing) {
    coverage.eventCases[id] = {
      weight: weight ?? 1,
      generated: 0,
      applicable: 0,
      executed: 0,
      ignored: 0
    };
    return;
  }
  if (weight !== undefined && existing.weight !== weight) {
    coverage.eventCases[id] = { ...existing, weight };
  }
}

export function recordPropertyEventCase(
  coverage: MutableTestCoverage,
  id: string,
  stage: TestEventCaseStage
): void {
  declarePropertyEventCase(coverage, id);
  const counts = coverage.eventCases[id] as {
    generated: number;
    applicable: number;
    executed: number;
    ignored: number;
  };
  counts[stage]++;
}

function promoteReachable(
  dimension: MutableDimension,
  isReachable: (id: string) => boolean
): MutableDimension {
  const declarations = new Map(dimension.declarations);
  for (const [id, declaration] of declarations) {
    if ((declaration.unknown || declaration.unreachable) && isReachable(id)) {
      declarations.set(id, { unknown: false, unreachable: false });
    }
  }
  return { counts: dimension.counts, declarations };
}

/**
 * Event coverage counts delivered event types, so wildcard descriptors and
 * eventless transitions are never counted and are not promoted.
 */
function isCountableEventType(eventType: string): boolean {
  return eventType !== '@eventless' && !eventType.includes('*');
}

/**
 * Static reachability follows config targets from the initial state only, so a
 * state node that only a function transition targets is declared `unknown`,
 * and one that only a custom start snapshot activates is declared
 * `unreachable`. Once a run visits such a node, even transiently, it and
 * everything reachable from it through config targets is known to be
 * reachable, so those state nodes and the transitions out of them are reported
 * as `uncovered` until a run covers them.
 */
function withObservedReachability(
  coverage: MutableTestCoverage
): Pick<
  MutableTestCoverage,
  | 'stateNodes'
  | 'eventTypes'
  | 'transitions'
  | 'transitionTargets'
  | 'transitionPairs'
> {
  const { graph } = coverage;
  if (!graph) {
    return coverage;
  }
  const { reachability } = graph;
  const toNodes = (ids: Iterable<string>, known: ReadonlySet<string>) =>
    [...ids].flatMap((id) =>
      known.has(id) ? [] : (graph.nodes.get(id) ?? [])
    );
  const active = toNodes(
    [...Object.keys(coverage.stateNodes.counts), ...coverage.transitionSources],
    reachability.reachable
  );
  const transitions = [...coverage.transitionEntered]
    .filter(([key]) => !reachability.transitions.has(key))
    .map(([, targetSet]) => targetSet);
  if (!active.length && !transitions.length) {
    return coverage;
  }
  const { reachable } = collectReachableNodes(
    { active, transitions },
    {
      reachable: new Set(reachability.reachable),
      entered: new Set(reachability.entered),
      transitions: new Set(reachability.transitions)
    }
  );
  const isTransitionReachable = (id: string) => {
    const transition = graph.transitions.get(id);
    return !!transition && reachable.has(transition.source);
  };
  const reachableEventTypes = new Set<string>();
  for (const { source, eventType } of graph.transitions.values()) {
    if (reachable.has(source) && isCountableEventType(eventType)) {
      reachableEventTypes.add(eventType);
    }
  }
  return {
    stateNodes: promoteReachable(coverage.stateNodes, (id) =>
      reachable.has(id)
    ),
    eventTypes: promoteReachable(coverage.eventTypes, (id) =>
      reachableEventTypes.has(id)
    ),
    transitions: promoteReachable(coverage.transitions, isTransitionReachable),
    transitionTargets: promoteReachable(coverage.transitionTargets, (id) =>
      isTransitionReachable(graph.transitionTargets.get(id) ?? '')
    ),
    transitionPairs: promoteReachable(coverage.transitionPairs, (id) => {
      const parts = graph.transitionPairs.get(id);
      return (
        !!parts &&
        isTransitionReachable(parts[0]) &&
        isTransitionReachable(parts[1])
      );
    })
  };
}

function finalizeDimension(dimension: MutableDimension): TestCoverageDimension {
  const covered = Object.keys(dimension.counts).sort();
  const uncovered: string[] = [];
  const unreachable: string[] = [];
  const unknown: string[] = [];
  for (const [id, declaration] of dimension.declarations) {
    if (dimension.counts[id] !== undefined) {
      continue;
    }
    if (declaration.unknown) {
      unknown.push(id);
    } else if (declaration.unreachable) {
      unreachable.push(id);
    } else {
      uncovered.push(id);
    }
  }
  return {
    counts: { ...dimension.counts },
    covered,
    uncovered: uncovered.sort(),
    unreachable: unreachable.sort(),
    unknown: unknown.sort()
  };
}

export function finalizeTestCoverage(
  coverage: MutableTestCoverage,
  exploration: TestExplorationBounds = {
    strategy: 'property',
    mode: 'pure',
    configuredRuns: null,
    completedRuns: coverage.runs,
    attemptedRuns: coverage.runs,
    shrinkRuns: coverage.shrinkRuns,
    maximumSequenceLength: null,
    maximumObservedSequenceLength: coverage.maximumObservedSequenceLength,
    frontiers: [],
    seeds: [],
    swarm: null,
    target: { best: -Infinity, improvements: 0 },
    truncated: false,
    truncationReasons: [],
    stoppedBecause: 'budget',
    pendingActorSteps: coverage.pendingActorSteps
  }
): TestCoverage {
  // Shrink attempts record no labels, so the share is taken over the attempted
  // runs that were not shrink attempts, and clamped.
  const labelRuns =
    (exploration.attemptedRuns || coverage.runs) - coverage.shrinkRuns;
  const temporalCounts = coverage.temporal.counts;
  const temporalIds = Object.keys(temporalCounts).sort();
  const observed = withObservedReachability(coverage);
  return {
    runs: coverage.runs,
    steps: coverage.steps,
    skipped: coverage.skipped,
    prefixSteps: coverage.prefixSteps,
    generatedSteps: coverage.generatedSteps,
    invariantChecks: coverage.invariantChecks,
    temporalChecks: coverage.temporalChecks,
    clockAdvances: coverage.clockAdvances,
    checkpoints: coverage.checkpoints,
    stops: coverage.stops,
    sutComparisons: coverage.sutComparisons,
    oracleComparisons: coverage.oracleComparisons,
    states: finalizeDimension(coverage.states),
    stateNodes: finalizeDimension(observed.stateNodes),
    configurations: finalizeDimension(coverage.configurations),
    statuses: finalizeDimension(coverage.statuses),
    eventTypes: finalizeDimension(observed.eventTypes),
    eventCases: Object.fromEntries(
      Object.entries(coverage.eventCases)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([id, counts]) => [id, { ...counts }])
    ),
    transitions: finalizeDimension(observed.transitions),
    transitionTargets: finalizeDimension(observed.transitionTargets),
    transitionPairs: {
      ...finalizeDimension(observed.transitionPairs),
      truncated: coverage.transitionPairsTruncated
    },
    requirements: {
      ...finalizeDimension(coverage.requirements),
      sources: Object.fromEntries(
        Object.entries(coverage.requirementSources)
          .sort(([left], [right]) => left.localeCompare(right))
          .map(([id, sources]) => [id, [...sources].sort()])
      )
    },
    frontiers: finalizeDimension(coverage.frontiers),
    labels: Object.fromEntries(
      Object.entries(coverage.labels)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([name, entry]) => [
          name,
          {
            count: entry.count,
            values: Object.fromEntries(
              Object.entries(entry.values).sort(([left], [right]) =>
                left.localeCompare(right)
              )
            ),
            share: labelRuns ? Math.min(1, entry.runs / labelRuns) : 0
          }
        ])
    ),
    temporal: {
      satisfied: temporalIds.filter((id) => temporalCounts[id].satisfied > 0),
      failed: [
        ...new Set([
          ...temporalIds.filter((id) => temporalCounts[id].failed > 0),
          ...coverage.temporal.campaignFailed
        ])
      ].sort(),
      inconclusive: temporalIds.filter(
        (id) =>
          temporalCounts[id].inconclusive > 0 &&
          temporalCounts[id].satisfied === 0 &&
          !coverage.temporal.campaignFailed.has(id)
      ),
      counts: Object.fromEntries(
        temporalIds.map((id) => [id, { ...temporalCounts[id] }])
      ),
      warnings: coverage.temporal.warnings.slice()
    },
    exploration
  };
}

/**
 * Records one occurrence of a label. `seen` is the set of label names already
 * recorded in the current run, so each run contributes at most once to a
 * label's `share`.
 */
export function recordPropertyLabel(
  coverage: MutableTestCoverage,
  name: string,
  value: string | number | boolean | undefined,
  seen: Set<string>
): void {
  const entry = (coverage.labels[name] ??= { count: 0, values: {}, runs: 0 });
  entry.count++;
  if (value !== undefined) {
    const key = String(value);
    entry.values[key] = (entry.values[key] ?? 0) + 1;
  }
  if (!seen.has(name)) {
    seen.add(name);
    entry.runs++;
  }
}

/** Records one run's outcome for a temporal property. */
export function recordPropertyTemporal(
  coverage: MutableTestCoverage,
  id: string,
  outcome: 'satisfied' | 'failed' | 'inconclusive'
): void {
  const counts = (coverage.temporal.counts[id] ??= {
    satisfied: 0,
    failed: 0,
    inconclusive: 0
  });
  counts[outcome]++;
}

export function declarePropertyFrontier(
  coverage: MutableTestCoverage,
  id: string
): void {
  declare(coverage.frontiers, id);
}

type TransitionWithDetails = [
  snapshot: Snapshot<unknown>,
  effects: readonly unknown[],
  transitions: readonly AnyTransitionDefinition[]
];

type MachineMicrosteps = ReadonlyArray<
  readonly [
    snapshot: AnyMachineSnapshot,
    effects: readonly unknown[],
    transitions: readonly AnyTransitionDefinition[]
  ]
>;

function isStateMachine(logic: AnyActorLogic): logic is AnyStateMachine {
  const machine = logic as Partial<AnyStateMachine>;
  return (
    !!machine.root &&
    typeof machine.getStateNodeById === 'function' &&
    typeof machine.getTransitionData === 'function'
  );
}

function withMicrostepDetails(
  result: readonly [Snapshot<unknown>, readonly unknown[]],
  getSteps: () => MachineMicrosteps
): TransitionWithDetails {
  let microsteps: MachineMicrosteps;
  try {
    microsteps = getSteps();
  } catch {
    // The transition result itself already reflects the failure.
    microsteps = [];
  }
  return [
    result[0],
    result[1],
    microsteps.flatMap(([, , transitions]) => transitions)
  ];
}

/**
 * The pure `transition()`, also returning the transitions taken (from
 * `getMicrosteps()`) for coverage attribution.
 */
export function transitionWithDetails(
  logic: AnyActorLogic,
  snapshot: Snapshot<unknown>,
  event: EventObject
): TransitionWithDetails {
  const result = transition(logic, snapshot as never, event as never);
  // An unhandled (or rejected) event returns the same snapshot object and
  // takes no transitions.
  if (!isStateMachine(logic) || result[0] === snapshot) {
    return [result[0], result[1], []];
  }
  return withMicrostepDetails(result, () =>
    getMicrosteps(logic, snapshot as never, event as never)
  );
}

/** The pure `initialTransition()`, with the details of {@link transitionWithDetails}. */
export function initialTransitionWithDetails(
  logic: AnyActorLogic,
  input: unknown
): TransitionWithDetails {
  const result = initialTransition(logic, input as never);
  if (!isStateMachine(logic)) {
    return [result[0], result[1], []];
  }
  return withMicrostepDetails(result, () =>
    getInitialMicrosteps(logic, input as never)
  );
}
