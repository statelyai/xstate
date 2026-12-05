import {
  allocateChildId,
  assertChildIdFree,
  trackContextSpawn,
  reserveChildId
} from './transitionActions.ts';
import { resolveRegisteredActorSource } from './actorSource.ts';
import {
  ActorFromLogic,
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
    // Generated ids come from the same transaction allocator as `enq.spawn`,
    // so context-factory allocations persist with the snapshot and never
    // collide with later spawns.
    const id =
      options?.id ?? allocateChildId(actorScope, referencedSrc ?? src).id;
    if (options?.id !== undefined) {
      assertChildIdFree(actorScope, options.id);
      reserveChildId(actorScope, options.id);
    }
    const actor = actorScope.system.createActorRef(src, {
      id,
      parent: actorScope.self,
      syncSnapshot: options?.syncSnapshot,
      input: options?.input,
      src: referencedSrc ?? src,
      registryKey: options?.registryKey
    });
    trackContextSpawn(actorScope, actor);
    spawnedChildren[actor.id] = actor;
    return actor;
  }) as Spawner;
}
