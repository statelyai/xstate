import isDevelopment from '#is-development';
import { XSTATE_SPAWN, XSTATE_STOP_EFFECT } from './constants.ts';
import {
  getAmbientInspection,
  type AmbientInspection
} from './inspectionAmbient.ts';
import { xstateError } from './xstateError.ts';
import type { ActorSystemRuntime } from './system.ts';
import type { AnyActor, Snapshot } from './types.ts';
import { fail, isFn } from './utils.ts';

// Entry can send to reserved refs, but invoke input needs a readable snapshot.
// Scope the filter to the mapper so reservations and system identity stay intact.
let inputSystem: object | undefined;

/** @internal */
export function resolveInvokeInput<T extends { system: object }>(
  mapper: (args: T) => unknown,
  args: T
): unknown {
  const previous = inputSystem;
  inputSystem = args.system;
  try {
    return mapper(args);
  } finally {
    inputSystem = previous;
  }
}

/** @internal */
export function visibleRegistryActor(
  system: object,
  actor: AnyActor | undefined
): AnyActor | undefined {
  return inputSystem === system && actor?._isInitializing ? undefined : actor;
}

/** @internal */
export function registryActors(
  system: object,
  entries: Iterable<readonly [PropertyKey, AnyActor | undefined]>
) {
  const actors: Record<PropertyKey, AnyActor | undefined> =
    Object.fromEntries(entries);
  if (inputSystem === system) {
    for (const key of Reflect.ownKeys(actors)) {
      if (actors[key]?._isInitializing) {
        delete actors[key];
      }
    }
  }
  return actors;
}

/** @internal */
export function assertRegistryKeyAvailable(
  key: PropertyKey,
  existing: AnyActor | undefined,
  actor: AnyActor
): void {
  if (existing && existing !== actor) {
    fail(
      isDevelopment
        ? `Actor with registry key '${String(key)}' already exists.`
        : xstateError(45, String(key))
    );
  }
}

// Only keys actually claimed during replacement allocation are transferred.
const stoppedRegistryActors = new WeakMap<
  AnyActor['system'],
  (actor: AnyActor) => boolean
>();

/** @internal */
export function withStoppedRegistryActors<T>(
  system: AnyActor['system'],
  stopped: (actor: AnyActor) => boolean,
  allocate: () => T
): T {
  const previous = stoppedRegistryActors.get(system);
  stoppedRegistryActors.set(
    system,
    previous ? (actor) => stopped(actor) || previous(actor) : stopped
  );
  try {
    return allocate();
  } finally {
    if (previous) stoppedRegistryActors.set(system, previous);
    else stoppedRegistryActors.delete(system);
  }
}

/** @internal */
export function isStoppedRegistryActor(
  system: AnyActor['system'],
  existing: AnyActor
): boolean {
  const stopped = stoppedRegistryActors.get(system);
  if (stopped) {
    for (
      let ancestor: AnyActor | undefined = existing;
      ancestor;
      ancestor = ancestor._parent
    ) {
      if (stopped(ancestor)) {
        return true;
      }
    }
  }
  return false;
}

/** Snapshot-scoped actor identity and system view. @internal */
export interface SnapshotActorRef {
  actor: AnyActor;
  systemState: SnapshotSystemState;
}

interface SnapshotSystemState {
  root?: AnyActor;
  children?: Map<string, AnyActor>;
  keyedActors: Map<PropertyKey, AnyActor | undefined>;
  snapshot: AnyActor['system']['_snapshot'];
  sourceSystem: AnyActor['system'];
  sourceVersion: number;
}

// Each view's execution system and whether it forwards inspection. Views
// never chain: they all inherit from the execution system directly.
const snapshotSystemViews = new WeakMap<
  AnyActor['system'],
  {
    executionSystem: AnyActor['system'];
    rootSystem: AnyActor['system'];
    inspection: AmbientInspection | undefined;
  }
>();
// Facilities owned by the execution rather than by one snapshot's view. A view
// reads and writes them on the execution system, so timers, listeners and the
// runtime installed through any snapshot are visible through every other.
const executionFacilities =
  'runtime _timerMap _timerEvents _rejectionListeners _inspectionObservers _emissionListeners'.split(
    ' '
  );
// The durable execution that owns each execution system.
/** A durable execution, as the owner of the views its transitions create. @internal */
export interface ExecutionOwner {
  runtime: Partial<ActorSystemRuntime> | undefined;
  inspection: AmbientInspection;
}
const executionOwners = new WeakMap<AnyActor['system'], ExecutionOwner>();
let ambientExecutionOwner: ExecutionOwner | undefined;
const snapshotActorRefs = new WeakMap<
  object,
  SnapshotActorRef | (() => SnapshotActorRef)
>();
const pendingInitialActors = new WeakMap<object, readonly any[]>();
const emptyKeyedActors = new Map<PropertyKey, AnyActor | undefined>();

/** Collects actors spawned and not subsequently stopped in an effect list. @internal */
export function collectPendingSpawnedActors(
  effects: readonly any[],
  previous?: readonly any[]
): readonly any[] | undefined {
  let pending: Set<any> | undefined;
  for (const effect of effects) {
    if (effect.kind === 'builtin' && effect.type === XSTATE_SPAWN) {
      (pending ??= new Set(previous)).add(effect.actor);
    } else if (
      effect.kind === 'builtin' &&
      effect.type === XSTATE_STOP_EFFECT
    ) {
      if (previous || pending)
        (pending ??= new Set(previous)).delete(effect.actor);
    }
  }
  if (!pending) return previous;
  return pending.size ? Array.from(pending) : undefined;
}

/** Records unexecuted spawns for a pure transition or microstep. @internal */
export function setPendingInitialActors(
  snapshot: Snapshot<unknown>,
  effects: readonly any[],
  previous?: readonly any[]
): readonly any[] | undefined {
  const pending = collectPendingSpawnedActors(effects, previous);
  if (pending) {
    pendingInitialActors.set(snapshot, pending);
  }
  return pending;
}

/** Reads unexecuted spawns for a pure initialTransition() or transition() snapshot. @internal */
export function getPendingInitialActors(
  snapshot: Snapshot<unknown>
): readonly any[] | undefined {
  return pendingInitialActors.get(snapshot);
}

function copyRegisteredActors(
  system: AnyActor['system'],
  state?: SnapshotSystemState
): Map<string, AnyActor> {
  if (state) {
    const children = new Map<string, AnyActor>(state.children);
    if (state.root?.sessionId) {
      children.set(state.root.sessionId, state.root);
    }
    return children;
  }
  return new Map(system.children);
}

function captureRegisteredActors(system: AnyActor['system']): {
  root?: AnyActor;
  children?: Map<string, AnyActor>;
} {
  const root = system._getRootActor?.();
  const peekedChildren = system._peekChildren?.();
  if (!root && !peekedChildren) {
    if (system._getRootActor && system._peekChildren) {
      return {};
    }
    const children = new Map<string, AnyActor>(system.children);
    return children.size ? { children } : {};
  }
  if (!peekedChildren?.size) {
    return root ? { root } : {};
  }
  return { children: new Map<string, AnyActor>(system.children) };
}

function getKeyedActors(
  system: AnyActor['system']
): Map<PropertyKey, AnyActor | undefined> {
  const peek = system._peekKeyedActors;
  if (peek) {
    return peek.call(system) ?? emptyKeyedActors;
  }
  return system.keyedActors;
}

/** Marks topology or persisted runtime state as changed. @internal */
export function markSystemSnapshotDirty(system: AnyActor['system']): void {
  system._snapshotVersion++;
}

function getSystemSnapshotVersion(system: AnyActor['system']): number {
  return system._snapshotVersion;
}

function getSnapshotChildren(
  snapshot: Snapshot<unknown>
): Record<string, AnyActor | undefined> {
  return 'children' in snapshot && snapshot.children
    ? (snapshot.children as Record<string, AnyActor | undefined>)
    : {};
}

/**
 * Creates the isolated receptionist/id view used by a pure branch. Scheduling,
 * relaying and clocks remain delegated to the snapshot's execution system.
 *
 * @internal
 */
export function createSnapshotSystem(
  baseSystem: AnyActor['system'],
  children: Record<string, AnyActor | undefined>,
  baseState?: SnapshotSystemState,
  owner?: ExecutionOwner
): AnyActor['system'] {
  const baseView = snapshotSystemViews.get(baseSystem);
  const baseExecutionSystem = baseView?.executionSystem ?? baseSystem;
  // The runtime system under every view. A view runs its methods against the
  // execution system's facilities.
  const rootSystem = baseView?.rootSystem ?? baseSystem;
  const forks =
    owner !== undefined && executionOwners.get(baseExecutionSystem) !== owner;
  // A view an execution owns reports to that execution's inspector.
  const ambient = getAmbientInspection();
  const inspection =
    owner?.inspection ??
    (ambient && (baseView ? baseView.inspection : ambient));
  const registeredActors = copyRegisteredActors(baseSystem, baseState);
  const keyedActors = new Map<PropertyKey, AnyActor | undefined>(
    baseState?.keyedActors ?? getKeyedActors(baseSystem)
  );
  const reverseKeyedActors = new WeakMap<AnyActor, PropertyKey>();
  let committedKeys: typeof keyedActors | undefined;
  let readingCommitted = false;
  const keysForRead = () =>
    readingCommitted ? (committedKeys ?? keyedActors) : keyedActors;
  // The view's execution system; adoption can make the view its own.
  const execution = () => snapshotSystemViews.get(system)!.executionSystem;
  const forwards = () => {
    const inspection = snapshotSystemViews.get(system)!.inspection;
    return (
      inspection !== undefined &&
      (getAmbientInspection() !== inspection || inspection.isActive())
    );
  };
  const system: AnyActor['system'] = Object.assign(
    Object.create(baseExecutionSystem),
    {
      children: registeredActors,
      _peekChildren: () => registeredActors,
      keyedActors,
      reverseKeyedActors,
      _snapshot: { ...(baseState?.snapshot ?? baseSystem._snapshot) },
      _snapshotVersion: baseState?.sourceVersion ?? baseSystem._snapshotVersion,
      _register: (sessionId: string, actor: AnyActor) => {
        registeredActors.set(sessionId, actor);
        markSystemSnapshotDirty(system);
        return sessionId;
      },
      _unregister: (actor: AnyActor) => {
        if (actor.sessionId) {
          registeredActors.delete(actor.sessionId);
        }
        const registryKey = reverseKeyedActors.get(actor);
        if (
          registryKey !== undefined &&
          keyedActors.get(registryKey) === actor
        ) {
          committedKeys ??= new Map(keyedActors);
          keyedActors.delete(registryKey);
        }
        reverseKeyedActors.delete(actor);
        markSystemSnapshotDirty(system);
      },
      _set: (registryKey: PropertyKey, actor: AnyActor) => {
        const existing = keyedActors.get(registryKey);
        if (existing && !isStoppedRegistryActor(system, existing)) {
          assertRegistryKeyAvailable(registryKey, existing, actor);
        }
        if (existing !== actor) {
          committedKeys ??= new Map(keyedActors);
          if (existing && reverseKeyedActors.get(existing) === registryKey) {
            reverseKeyedActors.delete(existing);
          }
        }
        keyedActors.set(registryKey, actor);
        reverseKeyedActors.set(actor, registryKey);
        markSystemSnapshotDirty(system);
      },
      _withRegistryTransaction<T>(calculate: () => T): T {
        return calculate();
      },
      _withCommittedRegistry<T>(read: () => T): T {
        const previous = readingCommitted;
        readingCommitted = true;
        try {
          return read();
        } finally {
          readingCommitted = previous;
        }
      },
      get: (registryKey: PropertyKey) =>
        visibleRegistryActor(system, keysForRead().get(registryKey)),
      getAll: () => registryActors(system, keysForRead()),
      onEmitted: (listener: Parameters<AnyActor['system']['onEmitted']>[0]) =>
        rootSystem.onEmitted.call(execution(), listener),
      _notifyEmitted: (
        actorRef: AnyActor,
        event: Parameters<AnyActor['system']['_notifyEmitted']>[1]
      ) => rootSystem._notifyEmitted.call(execution(), actorRef, event),
      // Pure transition resolution must not leak topology inspection events
      // into a live runtime system — planning branches stay silent. The one
      // exception is a durable execution's own transitions (marked by the
      // ambient inspector at creation time): there the pure path IS the
      // execution, so inspection forwards to the execution system's observers.
      _hasInspectionObservers: () =>
        forwards() &&
        (rootSystem._hasInspectionObservers?.call(execution()) ?? false),
      _sendInspectionEvent: (
        event: Parameters<AnyActor['system']['_sendInspectionEvent']>[0]
      ) => {
        if (forwards()) {
          rootSystem._sendInspectionEvent.call(execution(), event);
        }
      }
    }
  );

  const executionSystem = forks ? system : baseExecutionSystem;
  if (forks) {
    forkFacilities(system, baseExecutionSystem, owner!);
  } else {
    for (const key of executionFacilities) {
      Object.defineProperty(system, key, {
        configurable: true,
        get: () => (execution() as any)[key],
        set: (value) => {
          (execution() as any)[key] = value;
        }
      });
    }
  }
  snapshotSystemViews.set(system, {
    executionSystem,
    rootSystem,
    inspection
  });
  if (forks) {
    owner.inspection.attach(system);
  }

  for (const [registryKey, actor] of keyedActors) {
    if (!actor) {
      continue;
    }
    reverseKeyedActors.set(actor, registryKey);
  }
  for (const actor of Object.values(children)) {
    if (!actor) {
      continue;
    }
    if (actor.sessionId) {
      registeredActors.set(actor.sessionId, actor);
    }
    const registryKey = actor.registryKey;
    if (registryKey) {
      keyedActors.set(registryKey, actor);
      reverseKeyedActors.set(actor, registryKey);
    }
  }

  return system;
}

/** Returns the system that owns a snapshot view's observers. @internal */
export function getInspectionBaseSystem(
  system: AnyActor['system']
): AnyActor['system'] {
  return snapshotSystemViews.get(system)?.executionSystem ?? system;
}

/**
 * Makes `system` the execution system of `owner`, a new incarnation: it gets
 * the owner's runtime and the pending timers it saw, and starts with no
 * listeners or inspectors, so nothing registered on another execution
 * observes it.
 */
function forkFacilities(
  system: AnyActor['system'],
  from: AnyActor['system'],
  owner: ExecutionOwner
): void {
  const timers = (from as any)._timerMap;
  for (const key of executionFacilities) {
    Object.defineProperty(system, key, {
      configurable: true,
      writable: true,
      value:
        key === 'runtime'
          ? owner.runtime
          : key === '_timerEvents' && (from as any)._timerEvents
            ? { ...(from as any)._timerEvents }
            : key === '_timerMap' && timers
              ? { ...timers }
              : undefined
    });
  }
  executionOwners.set(system, owner);
}

/**
 * Makes `owner` own `system` before it installs its runtime there, and
 * returns whether it does. An unowned view forks in place, so the install
 * never reaches the system it was derived from. A system another execution
 * owns is left alone.
 *
 * @internal
 */
export function adoptSystem(
  system: AnyActor['system'],
  owner: ExecutionOwner
): boolean {
  const view = snapshotSystemViews.get(system);
  const current = executionOwners.get(view?.executionSystem ?? system);
  if (current === owner) {
    if (view) {
      view.inspection = owner.inspection;
    }
    return true;
  }
  // A system another execution owns stays with it.
  if (current) {
    return false;
  }
  if (!view) {
    executionOwners.set(system, owner);
    return true;
  }
  forkFacilities(system, view.executionSystem, owner);
  view.executionSystem = system;
  view.inspection = owner.inspection;
  owner.inspection.attach(system);
  return true;
}

/**
 * Runs `fn` as a transition of `owner`. A view it derives from a system the
 * owner does not own forks into the owner's own execution system.
 *
 * @internal
 */
export function withExecutionOwner<T>(owner: ExecutionOwner, fn: () => T): T {
  const previous = ambientExecutionOwner;
  ambientExecutionOwner = owner;
  try {
    return fn();
  } finally {
    ambientExecutionOwner = previous;
  }
}

/** Hands the ambient owner to the first scope that asks for it. @internal */
export function takeExecutionOwner(): ExecutionOwner | undefined {
  const owner = ambientExecutionOwner;
  ambientExecutionOwner = undefined;
  return owner;
}

/** Returns the actor identity associated with a transition snapshot. @internal */
export function getSnapshotActorRef(
  snapshot: Snapshot<unknown>
): SnapshotActorRef | undefined {
  const entry = snapshotActorRefs.get(snapshot);
  if (isFn(entry)) {
    const created = entry();
    snapshotActorRefs.set(snapshot, created);
    return created;
  }
  return entry;
}

/** Reads an already materialized snapshot association without creating one. @internal */
export function peekSnapshotActorRef(
  snapshot: Snapshot<unknown>
): SnapshotActorRef | undefined {
  const entry = snapshotActorRefs.get(snapshot);
  return isFn(entry) ? undefined : entry;
}

/** Returns the existing identity provider without resolving it. @internal */
export function getSnapshotActorRefProvider(
  snapshot: Snapshot<unknown>
): (() => SnapshotActorRef) | undefined {
  const entry = snapshotActorRefs.get(snapshot);
  return entry && (isFn(entry) ? entry : () => entry);
}

/** Defers actor/system identity allocation until a snapshot capability is used. @internal */
export function setLazySnapshotActorRef(
  snapshot: Snapshot<unknown>,
  create: () => SnapshotActorRef
): void {
  snapshotActorRefs.set(snapshot, create);
}

/**
 * Copies an internal actor association without rebuilding its system view.
 *
 * @internal
 */
export function copySnapshotActorRef(
  source: Snapshot<unknown>,
  target: Snapshot<unknown>
): boolean {
  const entry = snapshotActorRefs.get(source);
  if (entry) {
    snapshotActorRefs.set(target, entry);
    return true;
  }
  return false;
}

/** Refreshes the only topology change made by an otherwise idle root start. */
export function refreshSnapshotActorRefRoot(
  snapshot: Snapshot<unknown>,
  actor: AnyActor,
  system: AnyActor['system']
): boolean {
  const ref = peekSnapshotActorRef(snapshot);
  const sourceVersion = getSystemSnapshotVersion(system);
  if (
    ref?.actor !== actor ||
    ref.systemState.sourceSystem !== system ||
    ref.systemState.sourceVersion + 1 !== sourceVersion ||
    system._getRootActor?.() !== actor ||
    system._peekChildren?.()
  ) {
    return false;
  }
  ref.systemState.root = actor;
  ref.systemState.sourceVersion = sourceVersion;
  return true;
}

/**
 * Associates a transition snapshot with an actor and an immutable system view.
 * The internal association is excluded from enumeration and persistence.
 *
 * @internal
 */
export function setSnapshotActorRef(
  snapshot: Snapshot<unknown>,
  actor: AnyActor,
  baseSystem: AnyActor['system'] = actor.system,
  previousSnapshot?: Snapshot<unknown>
): void {
  const sourceVersion = getSystemSnapshotVersion(baseSystem);
  const previousRef = previousSnapshot
    ? getSnapshotActorRef(previousSnapshot)
    : undefined;
  const reusableRef =
    previousRef?.actor === actor ? previousRef : peekSnapshotActorRef(snapshot);

  if (
    reusableRef?.actor === actor &&
    reusableRef.systemState.sourceSystem === baseSystem &&
    reusableRef.systemState.sourceVersion === sourceVersion
  ) {
    snapshotActorRefs.set(snapshot, reusableRef);
    return;
  }

  const capturedActors = captureRegisteredActors(baseSystem);
  let children = capturedActors.children;
  const baseKeyedActors = getKeyedActors(baseSystem);
  let keyedActors = baseKeyedActors.size
    ? new Map(baseKeyedActors)
    : emptyKeyedActors;
  for (const child of Object.values(getSnapshotChildren(snapshot))) {
    if (!child) {
      continue;
    }
    if (child.sessionId) {
      (children ??= new Map()).set(child.sessionId, child);
    }
    const registryKey = child.registryKey;
    if (registryKey) {
      if (keyedActors === emptyKeyedActors) {
        keyedActors = new Map();
      }
      keyedActors.set(registryKey, child);
    }
  }
  snapshotActorRefs.set(snapshot, {
    actor,
    systemState: {
      ...capturedActors,
      children,
      keyedActors,
      snapshot: { ...baseSystem._snapshot },
      sourceSystem: baseSystem,
      sourceVersion
    }
  } satisfies SnapshotActorRef);
}
