import { createActor } from './createActor.ts';
import { isMachineSnapshot } from './State.ts';
import {
  createSnapshotSystem,
  getSnapshotActorRef,
  getSnapshotActorRefProvider,
  peekSnapshotActorRef,
  setLazySnapshotActorRef,
  setSnapshotActorRef,
  takeExecutionOwner,
  type ExecutionOwner,
  type SnapshotActorRef
} from './snapshotActorRef.ts';
import {
  ActorScope,
  AnyActor,
  AnyActorLogic,
  AnyActorScope,
  EmittedFrom,
  EventFromLogic,
  Snapshot,
  SnapshotFrom
} from './types.ts';
import { lazyActorScope } from './actorScope.ts';
import { isAmbientInspectionActive } from './inspectionAmbient.ts';
import { isObj, noop } from './utils.ts';

/** @internal */
export function setInertActorScopeSnapshot<T>(
  actorScope: AnyActorScope,
  snapshot: T,
  attachActorRef = true
): T {
  const lazyState = getLazyInertActorState(actorScope);
  if (lazyState) {
    lazyState.snapshot = snapshot;
    lazyState.identity?.setSnapshot(snapshot);
    const scope = lazyState.materialized ?? lazyState.identity?.peekScope();
    if (scope) {
      (scope.self as any)._snapshot = snapshot;
    }
  } else {
    (actorScope.self as any)._snapshot = snapshot;
  }
  if (attachActorRef && isObj(snapshot)) {
    setSnapshotActorRef(snapshot as any, actorScope.self);
  }
  return snapshot;
}

/** @internal */
export function isInertActorScope(actorScope: AnyActorScope): boolean {
  return (
    !!getLazyInertActorState(actorScope) ||
    !!(actorScope.self as any).options?._inert
  );
}

/** @internal */
export function attachSnapshotActorRef<TSnapshot>(
  actorScope: AnyActorScope,
  snapshot: TSnapshot,
  previousSnapshot?: unknown
): TSnapshot {
  setInertActorScopeSnapshot(actorScope, snapshot, false);
  // An unhandled event retains the original snapshot's identity and system.
  if (snapshot === previousSnapshot) return snapshot;
  const lazyState = getLazyInertActorState(actorScope);
  snapshotActorScopes.set(snapshot as object, actorScope);
  const create = () => {
    setSnapshotActorRef(
      snapshot as Snapshot<unknown>,
      actorScope.self,
      actorScope.system
    );
    return getSnapshotActorRef(snapshot as Snapshot<unknown>)!;
  };
  if (lazyState) {
    if (lazyState.materialized) {
      lazyState.identityProvider = create;
    } else {
      lazyState.identityProvider ??= create;
    }
  }
  setLazySnapshotActorRef(snapshot as Snapshot<unknown>, create);
  return snapshot;
}

type IdentityScope = {
  setSnapshot(snapshot: unknown): void;
  getScope(): AnyActorScope;
  peekScope(): AnyActorScope | undefined;
  getRef(snapshot?: unknown): SnapshotActorRef;
};

type LazyInertActorState = {
  snapshot: unknown;
  materialized?: AnyActorScope;
  identity?: IdentityScope;
  sourceRef?: (snapshot?: unknown) => SnapshotActorRef;
  sourceChildren: Record<string, AnyActor | undefined>;
  identityProvider?: (snapshot?: unknown) => SnapshotActorRef;
  parent?: AnyActor;
  parentKnown: boolean;
  owner?: ExecutionOwner;
  materialize: () => AnyActorScope;
};

/** Records the materialized scope and releases its consumed source. */
function commitMaterialization(
  state: LazyInertActorState,
  scope: AnyActorScope
): AnyActorScope {
  // Dropping the consumed source keeps this scope from retaining earlier snapshots.
  state.sourceRef = undefined;
  state.sourceChildren = {};
  state.materialized = scope;
  state.materialize = () => scope;
  return scope;
}

const lazyInertActorState = Symbol();
type LazyInertActorScope = AnyActorScope & {
  [lazyInertActorState]?: LazyInertActorState;
};
const snapshotActorScopes = new WeakMap<object, AnyActorScope>();
let inertActorMaterializationObserver: (() => void) | undefined;

function getLazyInertActorState(
  actorScope: AnyActorScope
): LazyInertActorState | undefined {
  return (actorScope as LazyInertActorScope)[lazyInertActorState];
}

function materializeInertActorScope(actorScope: AnyActorScope): AnyActorScope {
  return getLazyInertActorState(actorScope)!.materialize();
}

const lazyInertActorScopePrototype: Record<PropertyKey, any> = {
  [lazyActorScope]: true,
  get _parent() {
    const actorScope = this as AnyActorScope;
    const state = getLazyInertActorState(actorScope)!;
    return state.parentKnown
      ? state.parent
      : materializeInertActorScope(actorScope).self._parent;
  }
};
for (const key of 'self defer id logger sessionId stopChild system emit actionExecutor'.split(
  ' '
)) {
  Object.defineProperty(lazyInertActorScopePrototype, key, {
    get() {
      return (materializeInertActorScope(this as AnyActorScope) as any)[key];
    }
  });
}

/** Reads the system without materializing a lazy planning scope. @internal */
export function peekActorScopeSystem(actorScope: AnyActorScope) {
  const state = getLazyInertActorState(actorScope);
  return state
    ? (state.materialized ?? state.identity?.peekScope())?.system
    : actorScope.system;
}

/** Test-only allocation instrumentation. @internal */
export function setInertActorMaterializationObserver(
  observer: (() => void) | undefined
): void {
  inertActorMaterializationObserver = observer;
}

/** Creates a transactional planning scope backed by an inert actor. */
function createMaterializedInertActorScope<T extends AnyActorLogic>(
  actorLogic: T,
  sourceRef: ((snapshot?: unknown) => SnapshotActorRef) | undefined,
  sourceChildren: Record<string, AnyActor | undefined>,
  currentSnapshot: SnapshotFrom<T> | undefined,
  sourceSelf?: AnyActor,
  owner?: ExecutionOwner
): AnyActorScope {
  inertActorMaterializationObserver?.();
  const snapshotRef = sourceRef?.(currentSnapshot);
  const previousSelf = sourceSelf ?? snapshotRef?.actor;
  const baseSystem = previousSelf?.system;
  const system =
    previousSelf && baseSystem
      ? createSnapshotSystem(
          baseSystem,
          sourceChildren,
          sourceSelf ? undefined : snapshotRef?.systemState,
          owner
        )
      : undefined;
  const self = createActor(
    actorLogic as AnyActorLogic,
    {
      _inert: true,
      ...(previousSelf
        ? {
            id: previousSelf.id,
            _sessionId: previousSelf.sessionId
          }
        : {}),
      ...(system ? { _systemRef: { current: system } } : {})
    } as any
  );
  if (!system) {
    self.system = createSnapshotSystem(self.system, {});
  }
  if (previousSelf?._parent) {
    self._parent = previousSelf._parent;
    // `address` memoizes on first read assuming `_parent` is final; nothing
    // reads it between construction and this assignment, but drop any memo so
    // a future construction-time read cannot pin a root-shaped address.
    (self as unknown as { _address?: string })._address = undefined;
  }
  const scope = Object.create((self as any)._actorScope, {
    defer: { value: noop },
    stopChild: { value: (child: AnyActor) => (child as any)._stop() },
    actionExecutor: { value: noop },
    _snapshot: {
      enumerable: true,
      configurable: true,
      get: () => (self as any)._snapshot,
      set: (snapshot: SnapshotFrom<T>) => {
        (self as any)._snapshot = snapshot;
      }
    }
  });
  if (currentSnapshot) {
    scope._snapshot = currentSnapshot;
  }
  return scope;
}

function createIdentityScope<T extends AnyActorLogic>(
  actorLogic: T,
  sourceSelf: AnyActor | undefined,
  owner: ExecutionOwner | undefined
): IdentityScope {
  const identitySnapshot = {} as Snapshot<unknown>;
  let identityRef: SnapshotActorRef | undefined;
  const cell: {
    scope?: AnyActorScope;
    snapshot?: WeakRef<object>;
  } = {};
  const setSnapshot = (snapshot: unknown) => {
    cell.snapshot = isObj(snapshot) ? new WeakRef(snapshot) : undefined;
  };
  const getIdentityScope = () => {
    if (!cell.scope) {
      cell.scope = createMaterializedInertActorScope(
        actorLogic,
        undefined,
        {},
        undefined,
        sourceSelf,
        owner
      );
      const actor = Object.getPrototypeOf(cell.scope).self;
      Object.defineProperty(actor, '_snapshot', {
        configurable: true,
        enumerable: true,
        ...(isAmbientInspectionActive()
          ? { writable: true, value: cell.snapshot?.deref() }
          : { get: () => cell.snapshot?.deref(), set: setSnapshot })
      });
    }
    return cell.scope;
  };
  return {
    setSnapshot,
    getScope: getIdentityScope,
    peekScope: () => cell.scope,
    getRef: (snapshot?: unknown) => {
      if (!cell.snapshot?.deref() && snapshot !== undefined) {
        setSnapshot(snapshot);
      }
      if (identityRef) {
        return identityRef;
      }
      const scope = getIdentityScope();
      setSnapshotActorRef(identitySnapshot, scope.self, scope.system);
      return (identityRef = getSnapshotActorRef(identitySnapshot)!);
    }
  };
}

/** @internal */
export function createInertActorScope<T extends AnyActorLogic>(
  actorLogic: T,
  snapshot?: SnapshotFrom<T>,
  sourceSelf?: AnyActor,
  sourceActorScope?: AnyActorScope
): AnyActorScope {
  const objSnap = isObj(snapshot) ? (snapshot as Snapshot<unknown>) : undefined;
  const sourceScope =
    sourceActorScope ?? (objSnap && snapshotActorScopes.get(objSnap));
  const sourceState = sourceScope && getLazyInertActorState(sourceScope);
  const eagerSourceRef = objSnap && peekSnapshotActorRef(objSnap);
  const sourceRef =
    sourceState?.identityProvider ??
    (objSnap && getSnapshotActorRefProvider(objSnap));
  const state = {
    snapshot,
    sourceRef,
    // A running `sourceSelf` reads its live registry, which may no longer hold
    // children that the snapshot still lists. Other snapshots keep theirs.
    sourceChildren:
      !sourceSelf && isMachineSnapshot(snapshot)
        ? (snapshot as any).children
        : {},
    identityProvider: sourceRef,
    parent:
      sourceSelf?._parent ??
      sourceState?.parent ??
      eagerSourceRef?.actor._parent,
    // Only the outermost scope of an owned transition belongs to the owner;
    // scopes for its intermediate snapshots inherit it, and nested pure
    // transitions run unowned.
    owner: sourceActorScope ? sourceState?.owner : takeExecutionOwner(),
    parentKnown:
      !!sourceSelf ||
      !!sourceState?.parentKnown ||
      !!eagerSourceRef ||
      !snapshot
  } as LazyInertActorState;
  if (!state.identityProvider && !snapshot) {
    const identity = createIdentityScope(actorLogic, sourceSelf, state.owner);
    state.identity = identity;
    state.materialize = () => {
      const scope = identity.getScope();
      Object.defineProperty(Object.getPrototypeOf(scope).self, '_snapshot', {
        configurable: true,
        enumerable: true,
        writable: true,
        value: state.snapshot
      });
      return commitMaterialization(state, scope);
    };
    state.identityProvider = identity.getRef;
  } else {
    state.materialize = () => {
      const scope = createMaterializedInertActorScope(
        actorLogic,
        state.sourceRef,
        state.sourceChildren,
        state.snapshot as SnapshotFrom<T>,
        sourceSelf,
        state.owner
      );
      return commitMaterialization(state, scope);
    };
  }
  const actorScope = Object.create(lazyInertActorScopePrototype) as ActorScope<
    SnapshotFrom<T>,
    EventFromLogic<T>,
    any,
    EmittedFrom<T>
  >;
  (actorScope as LazyInertActorScope)[lazyInertActorState] = state;
  return actorScope;
}
