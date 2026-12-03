import type { AnyActor, AnyActorScope } from './types.ts';

/** Marks the internal lazy scope without imposing structure on custom runtimes. @internal */
export const lazyActorScope = Symbol();

type InternalActorScope = AnyActorScope & {
  _parent?: AnyActor;
  [lazyActorScope]?: true;
};

/** Whether actor capabilities are represented by a lazy pure-transition scope. @internal */
export function isLazyActorScope(actorScope: AnyActorScope): boolean {
  return !!(actorScope as InternalActorScope)[lazyActorScope];
}

/** Reads parent metadata without otherwise touching actor capabilities. @internal */
export function getActorScopeParent(
  actorScope: AnyActorScope
): AnyActor | undefined {
  return isLazyActorScope(actorScope)
    ? (actorScope as InternalActorScope)._parent
    : actorScope.self._parent;
}

function attachScope(args: any, actorScope: AnyActorScope, mode: 1 | 2 | 3) {
  const lazy = isLazyActorScope(actorScope);
  const set = (key: string, get: () => unknown) =>
    lazy
      ? Object.defineProperty(args, key, { enumerable: true, get })
      : (args[key] = get());
  set('self', () => actorScope.self);
  if (mode > 1) {
    set('parent', () => getActorScopeParent(actorScope));
  }
  if (mode > 2) {
    set('system', () => actorScope.system);
  }
  return args;
}

/** Adds only `self`, preserving callback surfaces that expose no other capabilities. @internal */
export function withActorSelf<T extends object>(
  args: T,
  actorScope: AnyActorScope
): T & Pick<AnyActorScope, 'self'> {
  return attachScope(args, actorScope, 1);
}

/** Adds the actor reference and parent without exposing the system. @internal */
export function withActorSelfAndParent<T extends object>(
  args: T,
  actorScope: AnyActorScope
): T & Pick<AnyActorScope, 'self'> & { parent: AnyActor | undefined } {
  return attachScope(args, actorScope, 2);
}

/** Adds actor capabilities without reading them until the callback does. @internal */
export function withActorScope<T extends object>(
  args: T,
  actorScope: AnyActorScope
): T &
  Pick<AnyActorScope, 'self' | 'system'> & {
    parent: AnyActor | undefined;
  } {
  return attachScope(args, actorScope, 3);
}
