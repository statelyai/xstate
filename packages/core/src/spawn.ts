import isDevelopment from '#is-development';
import { isMachineSnapshot } from './State.ts';
import { ProcessingStatus, type InternalActorOptions } from './createActor.ts';
import { xstateError } from './xstateError.ts';
import { fail } from './utils.ts';
import { getActorIdPrefix, parseGeneratedActorId } from './system.ts';
import { resolveRegisteredActorSource } from './actorSource.ts';
import {
  ActorFromLogic,
  AnyActor,
  AnyActorLogic,
  AnyActorRef,
  AnyActorScope,
  InputFrom,
  RegistryKeyForLogic,
  SystemRegistry,
  type RequiredLogicInput
} from './types.ts';
import type { ConditionalRequired, IsNotNever } from './typeUtils.ts';

/** @public */
export type Spawner<TSystemRegistry extends SystemRegistry = SystemRegistry> = <
  TLogic extends AnyActorLogic
>(
  src: TLogic,
  ...[options]: ConditionalRequired<
    [
      options?: {
        id?: string;
        registryKey?: RegistryKeyForLogic<TLogic, TSystemRegistry>;
        input?: InputFrom<TLogic>;
        syncSnapshot?: boolean;
      } & { [K in RequiredLogicInput<TLogic>]: InputFrom<TLogic> }
    ],
    IsNotNever<RequiredLogicInput<TLogic>>
  >
) => ActorFromLogic<TLogic>;

export function createSpawner(
  actorScope: AnyActorScope,
  actors: Record<string, AnyActorLogic>,
  spawnedChildren: Record<string, AnyActorRef>
): Spawner {
  return ((src, options) => {
    const referencedSrc = resolveRegisteredActorSource(actors, src);
    const { id } = claimChildId(actorScope, referencedSrc ?? src, options?.id);
    const actor = actorScope.system.createActorRef(src, {
      id,
      parent: actorScope.self,
      syncSnapshot: options?.syncSnapshot,
      input: options?.input,
      src: referencedSrc ?? src,
      registryKey: options?.registryKey
    });
    spawnAllocations.get(actorScope)?.contextActors.push(actor);
    spawnedChildren[actor.id] = actor;
    return actor;
  }) as Spawner;
}

/** @internal Max-merges generated-id counter records, copy-on-write. */
export function mergeActorIdCounters(
  current: Record<string, number> | undefined,
  update: Record<string, number>
): Record<string, number> {
  const merged = { ...current };
  for (const key of Object.keys(update)) {
    merged[key] = Math.max(merged[key] ?? 0, update[key]);
  }
  return merged;
}

// Context factories, invokes and enqueued spawns share ids for one macrostep.
class SpawnAllocation {
  actors: AnyActor[] = [];
  contextActors: AnyActor[] = [];
  counters = new Map<string, number>();
  claimed = new Map<string, AnyActor | undefined>();
  stopped = new Set<AnyActor>();
}

// A null entry marks a macrostep that has not touched any children yet.
const spawnAllocations = new WeakMap<AnyActorScope, SpawnAllocation | null>();

/** @internal */
export function getAllocation(
  actorScope: AnyActorScope,
  localAllocation?: SpawnAllocation
): SpawnAllocation {
  const current = spawnAllocations.get(actorScope);
  if (current !== null)
    return current ?? localAllocation ?? new SpawnAllocation();
  const allocation = new SpawnAllocation();
  spawnAllocations.set(actorScope, allocation);
  return allocation;
}

/** @internal Creates a child and commits its allocation only on success. */
export function createChildActorRef(
  actorScope: AnyActorScope,
  logic: AnyActorLogic,
  options: InternalActorOptions<AnyActorLogic>,
  localAllocation?: SpawnAllocation
): AnyActor {
  const allocation = getAllocation(actorScope, localAllocation);
  try {
    for (const stopped of allocation.stopped) {
      if (
        stopped._parent === actorScope.self ||
        Object.values(
          getWorkingSnapshotOf(actorScope)?.children ?? {}
        ).includes(stopped)
      ) {
        releaseRegistryKeys(actorScope, stopped);
      }
    }
    const actor = actorScope.system.createActorRef(logic, options);
    allocation.actors.push(actor);
    if (options.id !== undefined) {
      allocation.claimed.set(options.id, actor);
    }
    return actor;
  } catch (error) {
    if (
      options.id !== undefined &&
      allocation.claimed.get(options.id) === undefined
    ) {
      allocation.claimed.delete(options.id);
    }
    throw error;
  }
}

/** @internal Discards allocations from an aborted transition. */
export function discardSpawnedActors(
  actorScope: AnyActorScope,
  includeContext = false
): void {
  const allocation = spawnAllocations.get(actorScope);
  if (!allocation) {
    return;
  }
  const actors = allocation.actors.splice(0);
  if (includeContext) {
    actors.push(...allocation.contextActors.splice(0));
  }
  for (const actor of actors) {
    actorScope.system.discardActorRef(actor);
    recordStoppedChild(actorScope, actor);
  }
}

/** @internal Releases tracking refs after successful macrostep calculation. */
export function completeSpawnAllocation(actorScope: AnyActorScope): void {
  const allocation = spawnAllocations.get(actorScope);
  if (!allocation) return;

  // Result validation can still trigger recovery. Keep generated ID counters.
  allocation.actors.length = 0;
  allocation.contextActors.length = 0;
  allocation.claimed.clear();
  allocation.stopped.clear();
}

/** @internal */
export function beginSpawnAllocation(actorScope: AnyActorScope): void {
  spawnAllocations.set(actorScope, null);
}

/** @internal Direct microsteps can share a scope without committing its snapshot. */
export function ensureSpawnAllocation(actorScope: AnyActorScope): void {
  if (!spawnAllocations.has(actorScope)) beginSpawnAllocation(actorScope);
}

function getWorkingSnapshotOf(actorScope: AnyActorScope):
  | {
      _nextActorIds?: Record<string, number>;
      children?: Record<string, AnyActor | undefined>;
    }
  | undefined {
  return (actorScope.self as any)._snapshot;
}

function assertUnreservedPrefix(prefix: string): void {
  if (
    isDevelopment &&
    (prefix.startsWith('xstate.') || prefix.startsWith('@xstate.'))
  ) {
    fail(
      `Child actor ids with the "xstate." or "@xstate." prefix are reserved for internal actors; rename the "${prefix}" source or logic id.`
    );
  }
}

function nextChildIndex(
  actorScope: AnyActorScope,
  allocation: SpawnAllocation,
  prefix: string
): number {
  return Math.max(
    allocation.counters.get(prefix) ?? 0,
    getWorkingSnapshotOf(actorScope)?._nextActorIds?.[prefix] ?? 0
  );
}

/** @internal */
export function nextFreeChildIndex(
  actorScope: AnyActorScope,
  allocation: SpawnAllocation,
  prefix: string
): number {
  let next = nextChildIndex(actorScope, allocation, prefix);
  const children = getWorkingSnapshotOf(actorScope)?.children;
  while (
    allocation.claimed.has(`${prefix}:${next}`) ||
    children?.[`${prefix}:${next}`]
  ) {
    next++;
  }
  return next;
}

/** @internal */
export function claimChildId(
  actorScope: AnyActorScope,
  src: string | AnyActorLogic,
  explicitId?: string,
  localAllocation?: SpawnAllocation
): { id: string; counters?: Record<string, number> } {
  if (explicitId !== undefined) {
    assertChildIdFree(actorScope, explicitId, localAllocation);
    return {
      id: explicitId,
      counters: reserveChildId(actorScope, explicitId, localAllocation)
    };
  }
  if (isDevelopment && !spawnAllocations.has(actorScope)) {
    console.warn(
      'A child id was generated outside a spawn-allocation transaction; ids may repeat across enqueue objects. Transition entry points must call beginSpawnAllocation().'
    );
  }
  const allocation = getAllocation(actorScope, localAllocation);
  const prefix = getActorIdPrefix(src);
  assertUnreservedPrefix(prefix);
  const next = nextFreeChildIndex(actorScope, allocation, prefix);
  const id = `${prefix}:${next}`;
  allocation.counters.set(prefix, next + 1);
  allocation.claimed.set(id, undefined);
  return { id, counters: { [prefix]: next + 1 } };
}

/** @internal */
export function assertChildIdFree(
  actorScope: AnyActorScope,
  id: string,
  localAllocation?: SpawnAllocation
): void {
  const allocation = getAllocation(actorScope, localAllocation);
  const existing = getWorkingSnapshotOf(actorScope)?.children?.[id];
  if (
    allocation.claimed.has(id) ||
    (existing !== undefined &&
      !allocation.stopped.has(existing) &&
      existing.getSnapshot().status === 'active')
  ) {
    fail(
      isDevelopment
        ? `Cannot spawn child actor with id '${id}': the id is already in use by another child of '${actorScope.self.id}'. Stop the existing child before reusing its id.`
        : xstateError(67, id, actorScope.self.id)
    );
  }
  allocation.claimed.set(id, undefined);
}

/** @internal */
export function recordStoppedChild(
  actorScope: AnyActorScope,
  actor: AnyActor,
  localAllocation?: SpawnAllocation
): void {
  const allocation = getAllocation(actorScope, localAllocation);
  allocation.stopped.add(actor);
  if (allocation.claimed.get(actor.id) === actor) {
    allocation.claimed.delete(actor.id);
  }
}

// Release registered descendants in the candidate registry before a replacement initializes.
function releaseRegistryKeys(actorScope: AnyActorScope, actor: AnyActor): void {
  // Aborted allocations may have been discarded before initialization.
  if (actor._processingStatus === ProcessingStatus.Stopped) return;
  const { registryKey } = actor;
  if (registryKey && actorScope.system.get(registryKey) === actor) {
    actorScope.system._unregister(actor);
  }
  const snapshot = actor.getSnapshot();
  if (isMachineSnapshot(snapshot)) {
    for (const child of Object.values(snapshot.children ?? {}) as (
      | AnyActor
      | undefined
    )[]) {
      if (child?._parent === actor) {
        releaseRegistryKeys(actorScope, child);
      }
    }
  }
}

/** @internal */
function reserveChildId(
  actorScope: AnyActorScope,
  id: string,
  localAllocation?: SpawnAllocation
): Record<string, number> | undefined {
  const generated = parseGeneratedActorId(id);
  if (!generated) {
    return undefined;
  }
  assertUnreservedPrefix(generated.prefix);
  const allocation = getAllocation(actorScope, localAllocation);
  const next = Math.max(
    nextChildIndex(actorScope, allocation, generated.prefix),
    generated.index + 1
  );
  allocation.counters.set(generated.prefix, next);
  return { [generated.prefix]: next };
}

/** @internal */
export function takeSpawnAllocationCounters(
  actorScope: AnyActorScope
): Record<string, number> | undefined {
  const counters = spawnAllocations.get(actorScope)?.counters;
  return counters?.size ? Object.fromEntries(counters) : undefined;
}
