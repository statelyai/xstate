import { restoreLogicSnapshot } from '../persist/index.ts';
import {
  prepareMachineSnapshot,
  type CheckpointRestore
} from '../persist/prepareMachineSnapshot.ts';
import { StateMachine } from '../StateMachine.ts';
import { isSnapshotRecord } from '../persistedSnapshotValidation.ts';
import {
  getMissingParts,
  missingPartsError
} from '../persistedSnapshotCompleteness.ts';
import { isMachineSnapshot } from '../State.ts';
import { getTimerStart, recordTimerStart } from '../timerClock.ts';
import {
  describeExecutableEffect,
  type ExecutableEffectDescriptor
} from '../effectDescriptor.ts';
import { deliverEvent } from '../runtimeHelpers.ts';
import {
  attachSnapshotActorRef,
  createInertActorScope
} from '../inertActorScope.ts';
import { isRemoteActorRef } from '../remoteActorRef.ts';
import { createStartEffect, createTimerEffect } from '../transitionActions.ts';
import {
  adoptSystem,
  getInspectionBaseSystem,
  getSnapshotActorRef,
  peekSnapshotActorRef,
  withExecutionOwner
} from '../snapshotActorRef.ts';
import {
  encodeAddressSegment,
  withExecutionIdentity,
  withSystemInspector,
  getRootActorId,
  RUNTIME_OPERATIONS,
  type ActorSystemRuntime
} from '../system.ts';
import type { InspectionEvent } from '../inspection.ts';
import type { AmbientInspection } from '../inspectionAmbient.ts';
import { reportUnhandledError } from '../reportUnhandledError.ts';
import { initialTransition, transition } from '../transition.ts';
import type {
  AnyActor,
  AnyActorLogic,
  AnyEventObject,
  AnyStateMachine,
  CustomExecutableEffect,
  EventFromLogic,
  ExecutableEffectFrom,
  ExecutableEffect,
  InputFrom,
  LogicalTimer,
  OutputFrom,
  SerializedActorRef,
  Snapshot,
  SnapshotFrom,
  Subscription,
  TimerKey
} from '../types.ts';
import { matchesTimerOccurrence } from '../timerKey.ts';

/** @experimental */
export interface DurableEffectMetadata {
  /** Stable within one durable execution. */
  id: string;
  transitionIndex: number;
  effectIndex: number;
}

/** @experimental */
export interface DurableWaitMetadata {
  /** Stable within one durable execution. */
  id: string;
  transitionIndex: number;
}

/**
 * An event addressed to a durable execution's root actor, captured while
 * effects settled. `source` is the live reference of the sending actor when
 * one initiated the send.
 *
 * @experimental
 */
export interface DurableRootEvent<TEvent> {
  event: TEvent;
  source: AnyActor | undefined;
}

/**
 * A root-addressed event that the execution received but has not processed,
 * stored in a checkpoint. `source` is the sender's logical address.
 *
 * @experimental
 */
export interface DurableInboxEntry {
  event: AnyEventObject;
  source: SerializedActorRef | undefined;
}

/**
 * Everything needed to resume an execution: the persisted snapshot, the next
 * transition index, optional session data and unprocessed events. Persist
 * the whole object atomically and pass it to `restore()`.
 *
 * @experimental
 */
export interface DurableCheckpoint {
  snapshot: Snapshot<unknown>;
  nextTransitionIndex: number;
  nextSessionId?: number;
  /** Session numbers for embedded children, including those awaiting result delivery. */
  childSessions?: Record<string, number>;
  inbox: DurableInboxEntry[];
}

function captureChildSessions(snapshot: unknown, executionId: string) {
  const sessions: Record<string, number> = {};
  const prefix = executionId + ':';
  function visit(state: unknown) {
    if (!isMachineSnapshot(state)) return;
    for (const child of Object.values<AnyActor | undefined>(state.children)) {
      if (!child || isRemoteActorRef(child)) continue;
      if (child.sessionId?.startsWith(prefix)) {
        const number = Number(child.sessionId.slice(prefix.length));
        if (Number.isSafeInteger(number) && number >= 1) {
          sessions[child.address] = number;
        }
      }
      if ('logic' in child && child.logic instanceof StateMachine) {
        visit(child.getSnapshot());
      }
    }
  }
  visit(snapshot);
  return Object.keys(sessions).length ? { childSessions: sessions } : {};
}

function savedChildren(snapshot: unknown) {
  return isSnapshotRecord(snapshot) && isSnapshotRecord(snapshot.children)
    ? Object.entries(snapshot.children)
    : [];
}

function isEmbeddedChild(child: unknown): child is Record<string, unknown> {
  if (isSnapshotRecord(child)) {
    if (child.remote === undefined || child.remote === false) return true;
    if (
      child.remote === true &&
      typeof child.address === 'string' &&
      typeof child.src === 'string'
    )
      return false;
  }
  throw new TypeError('Invalid child in checkpoint childSessions.');
}

function restoreChildSessions(
  checkpoint: DurableCheckpoint,
  executionId: string,
  root: string,
  logic: AnyActorLogic,
  strict?: boolean
) {
  const { childSessions, nextSessionId } = checkpoint;
  if (childSessions === undefined) return;
  if (!isSnapshotRecord(childSessions) || nextSessionId === undefined) {
    throw new TypeError(
      'The checkpoint childSessions require a session counter and an address map.'
    );
  }

  const sessions = new Map<string, string>();
  const reserved = new Set<number>();
  const unmatched = new Set(Object.keys(childSessions));
  for (const address of unmatched) {
    const number = childSessions[address];
    if (
      !Number.isSafeInteger(number) ||
      number < 1 ||
      number >= nextSessionId ||
      reserved.has(number)
    ) {
      throw new RangeError('Invalid or conflicting checkpoint childSessions.');
    }
    reserved.add(number);
  }

  const machines = new Map<
    string,
    ReturnType<typeof prepareMachineSnapshot> | { error: unknown }
  >();
  const legacyInactive: string[] = [];
  function isSnapshotStatus(status: unknown) {
    return (
      status === 'active' ||
      status === 'done' ||
      status === 'error' ||
      status === 'stopped'
    );
  }

  function consumeSavedChild(address: string, child: Record<string, unknown>) {
    const { src } = child;
    if (
      child.address !== address ||
      !isSnapshotRecord(child.snapshot) ||
      (src !== undefined &&
        typeof src !== 'string' &&
        (!isSnapshotRecord(src) ||
          typeof src.transition !== 'function' ||
          typeof src.getInitialSnapshot !== 'function')) ||
      (child.syncSnapshot !== undefined &&
        typeof child.syncSnapshot !== 'boolean') ||
      (child.registryKey !== undefined && typeof child.registryKey !== 'string')
    ) {
      throw new TypeError(
        'Invalid embedded child address or snapshot in checkpoint childSessions.'
      );
    }
    // A recorded leaf may persist custom data without an XState status.
    const recorded = unmatched.delete(address);
    if (
      !recorded &&
      child.snapshot.status !== 'done' &&
      child.snapshot.status !== 'error' &&
      child.snapshot.status !== 'stopped'
    ) {
      throw new RangeError('Missing checkpoint childSessions entry.');
    }
    return recorded;
  }

  // The current registry cannot identify a retired source. Only account for
  // recorded descendants backed by a machine envelope. Never restore them.
  function isMachineEnvelope(snapshot: unknown) {
    if (!isSnapshotRecord(snapshot)) return false;
    const { status, value, machine, historyValue, timers, nextTimerId } =
      snapshot;
    return (
      isSnapshotStatus(status) &&
      (typeof value === 'string' || isSnapshotRecord(value)) &&
      (machine === undefined ||
        (isSnapshotRecord(machine) &&
          typeof machine.id === 'string' &&
          typeof machine.version === 'string')) &&
      isSnapshotRecord(historyValue) &&
      Array.isArray(timers) &&
      typeof nextTimerId === 'number' &&
      Number.isSafeInteger(nextTimerId) &&
      nextTimerId >= 0
    );
  }

  function recordedChildren(snapshot: unknown, parent: string) {
    if (!isMachineEnvelope(snapshot)) return [];
    const children = savedChildren(snapshot);
    if (
      !children.some(([id]) =>
        unmatched.has(parent + '/' + encodeAddressSegment(id))
      )
    ) {
      return [];
    }
    return children;
  }

  function retire(snapshot: unknown, parent: string) {
    const children = recordedChildren(snapshot, parent);
    for (const [id, child] of children) {
      if (!isEmbeddedChild(child)) continue;
      const address = parent + '/' + encodeAddressSegment(id);
      if (consumeSavedChild(address, child)) {
        retire(child.snapshot, address);
      }
    }
  }

  // Give migrations their own child records so in-place edits cannot change
  // the saved paths we reconcile. Leave opaque payloads and inline logic alone.
  function migrationInput(snapshot: unknown, parent: string): unknown {
    if (!isSnapshotRecord(snapshot) || !isSnapshotRecord(snapshot.children))
      return snapshot;
    const children = Object.fromEntries(
      savedChildren(snapshot).map(([id, child]) => {
        if (!isSnapshotRecord(child)) return [id, child];
        const address = parent + '/' + encodeAddressSegment(id);
        const copy = { ...child };
        if (unmatched.has(address) && isMachineEnvelope(child.snapshot)) {
          copy.snapshot = migrationInput(child.snapshot, address);
        }
        return [id, copy];
      })
    );
    return { ...snapshot, children };
  }

  const visit = (
    state: Snapshot<unknown>,
    parent: string,
    source: AnyActorLogic,
    original: unknown,
    ancestorMigrated = false,
    path = ''
  ) => {
    if (!(source instanceof StateMachine)) {
      if (ancestorMigrated) retire(original, parent);
      return;
    }
    const saved = ancestorMigrated
      ? recordedChildren(original, parent)
      : savedChildren(original);
    let prepared;
    try {
      prepared = prepareMachineSnapshot(
        source,
        state,
        (snapshot) =>
          saved.length ? migrationInput(snapshot, parent) : snapshot,
        strict
      );
    } catch (error) {
      if (parent === root) throw error;
      // Without the missing parts, the sessions below cannot be matched either.
      const missing = getMissingParts(error);
      if (missing) {
        throw missingPartsError(
          logic as AnyStateMachine,
          missing.map((part) => path + part)
        );
      }
      // Let the actor's restore hook handle the failure. No descendants will start.
      machines.set(parent, { error });
    }
    if (prepared) machines.set(parent, prepared);
    const snapshotChildren = prepared?.snapshotChildren;
    const retained = new Map<string, unknown>();
    // Match the map against what was saved, before migration added or
    // removed children. Only retained addresses reuse a session.
    for (const [id, child] of saved) {
      if (!isEmbeddedChild(child)) continue;
      const address = parent + '/' + encodeAddressSegment(id);
      const recorded = consumeSavedChild(address, child);
      const current =
        snapshotChildren && Object.hasOwn(snapshotChildren, id)
          ? snapshotChildren[id]
          : undefined;
      if (
        !current ||
        current.remote ||
        current.snapshot === undefined ||
        (current.address !== undefined && current.address !== address)
      ) {
        if (recorded) retire(child.snapshot, address);
        continue;
      }
      if (recorded) {
        sessions.set(address, executionId + ':' + childSessions[address]);
      } else {
        legacyInactive.push(address);
      }
      retained.set(id, child.snapshot);
    }
    if (!prepared || !snapshotChildren) return;
    for (const [id, child] of Object.entries(snapshotChildren)) {
      if (child.remote || child.snapshot === undefined) continue;
      const address = parent + '/' + encodeAddressSegment(id);
      visit(
        child.snapshot,
        address,
        prepared.childLogics.get(id)!,
        retained.get(id),
        ancestorMigrated || prepared.migrated,
        `${path}children.${id}.snapshot.`
      );
    }
  };
  visit(checkpoint.snapshot, root, logic, checkpoint.snapshot);
  if (unmatched.size) {
    throw new TypeError('Unknown address in checkpoint childSessions.');
  }
  let number = 1;
  for (const address of legacyInactive) {
    while (reserved.has(number)) number++;
    if (number >= nextSessionId) {
      throw new RangeError(
        'Insufficient session numbers for checkpoint childSessions.'
      );
    }
    sessions.set(address, executionId + ':' + number++);
  }
  return { sessions, machines };
}

// Lifecycle events that address a child by `actorId`. Snapshot updates are
// not stored: a restored child reports its current snapshot when it starts.
const storedLifecycleEvents = new Set([
  'xstate.done.actor',
  'xstate.error.actor',
  'xstate.timeout.actor',
  'xstate.rejection.actor'
]);

function isCheckpoint(value: unknown): value is DurableCheckpoint {
  return (
    !!value &&
    typeof value === 'object' &&
    'inbox' in value &&
    'nextTransitionIndex' in value &&
    'snapshot' in value
  );
}

function isInboxEntry(item: unknown): item is DurableInboxEntry {
  if (!item || typeof item !== 'object') return false;
  const { event, source } = item as Partial<DurableInboxEntry>;
  return (
    !!event &&
    typeof event.type === 'string' &&
    (source === undefined ||
      (!!source &&
        typeof source['@actor'] === 'string' &&
        (source.incarnation === undefined ||
          typeof source.incarnation === 'string')))
  );
}

/** @experimental */
export interface DurableEffect<TEffect> extends DurableEffectMetadata {
  effect: TEffect;
  /**
   * Serializable view of the effect: actor references replaced by logical
   * addresses and actor sources by source keys, for journaling and
   * deduplication. Payload fields are only as serializable as their values.
   */
  descriptor: ExecutableEffectDescriptor;
}

/**
 * A durable host adapter: the runtime operations that execute this
 * execution's effects, plus the durable loop hooks.
 *
 * The runtime operations (`sendEvent`, `scheduleTimer`, …) are installed on
 * the actor system of every snapshot the execution produces, including
 * children created during transitions and actors rehydrated from restored
 * snapshots. Operations initiated by live child actors (parent sends,
 * timers, terminations) route to them without any per-actor wiring; omitted
 * operations keep their default local behavior.
 *
 * By default, events addressed to this execution's root actor do not reach
 * `sendEvent` during `executeEffects`: the execution captures and retains
 * them, and `waitForEvent()` hands them out before deferring to this adapter. While the loop is parked, a root-addressed event reaches
 * `enqueueRootEvent`, or the broader `sendEvent` override when implemented,
 * so the host can place it in its own mailbox.
 *
 * @experimental
 */
export interface DurableExecutionAdapter<
  TLogic extends AnyActorLogic
> extends Partial<ActorSystemRuntime> {
  /**
   * Absolute clock in milliseconds, defaulting to Date.now. Checkpoints and
   * resumed executions must use the same time origin. Replay hosts should
   * return the recorded scheduling time rather than the replay's wall clock.
   */
  now?(): number;
  /**
   * Accepts a timer synchronously, or fulfills its promise when registration
   * accepts the timer and its delay begins. For a new timer, that acceptance
   * time is read through now() and persisted. Retried/restored timers retain
   * their original deadline; hosts must honor it during registration.
   */
  scheduleTimer?: ActorSystemRuntime['scheduleTimer'];
  /**
   * Enqueues an event addressed to this execution's root while the durable
   * loop is parked in `waitForEvent()`, or at any time with
   * `captureRootEvents: false`. Use this when the host only owns the
   * root mailbox; implementing `sendEvent` instead takes ownership of delivery
   * for every target and must use `deliverEvent` for co-located actors.
   */
  enqueueRootEvent?(
    source: AnyActor | undefined,
    event: AnyEventObject
  ): void | PromiseLike<void>;
  /**
   * Executes a custom action as a durable host step or activity. The host
   * should identify the action by `type` and memoize or deduplicate it using
   * `metadata.id`.
   */
  executeAction(
    action: CustomExecutableEffect,
    metadata: DurableEffectMetadata,
    runtime: Partial<ActorSystemRuntime>
  ): void | PromiseLike<void>;
  /**
   * Creates the runtime used by one effect, for hosts that key operations by
   * effect ID. Overrides the adapter's runtime operations
   * operation-by-operation; operations it omits keep their behavior. The
   * complete effect is provided for hosts that need serializable actor
   * source, input, event or target data beyond the runtime method arguments.
   */
  runtime?(
    metadata: DurableEffectMetadata,
    effect: ExecutableEffectFrom<TLogic>
  ): Partial<ActorSystemRuntime>;
  /**
   * Waits durably for the next event addressed to this execution. Typed to
   * also accept plain event objects: an adapter written against
   * `AnyActorLogic` (a generic host library) cannot produce
   * `EventFromLogic<TLogic>`, and the events a host relays are runtime data
   * anyway — the execution narrows at its own boundary.
   */
  waitForEvent(
    metadata: DurableWaitMetadata
  ):
    | EventFromLogic<TLogic>
    | AnyEventObject
    | PromiseLike<EventFromLogic<TLogic> | AnyEventObject>;
  /** Index assigned to the first transition. Defaults to `0`. */
  transitionIndex?: number;
  /**
   * Pins this execution's actor identity. Session ids become
   * `<executionId>:<n>`, a deterministic function of actor-creation order, so
   * a replay re-creates the same session ids and journaled completion events
   * (which carry the producing incarnation's `sessionId`) still match the
   * children the replay re-creates. Without it, session ids embed a random
   * per-process system id and journaled internal events go stale across
   * replays. Uniqueness across executions is the host's responsibility.
   */
  executionId?: string;
}

/** @experimental */
export class DurableExecutionCancelledError extends Error {
  constructor() {
    super('Durable execution was stopped');
    this.name = 'DurableExecutionCancelledError';
  }
}

/** @experimental */
export class DurableExecutionResumeError extends Error {
  constructor() {
    super(
      'run() can only start a fresh durable execution; resume checkpoints with restore() and the explicit transition loop'
    );
    this.name = 'DurableExecutionResumeError';
  }
}

/**
 * The snapshot type a durable execution hands back: the logic's own snapshot,
 * intersected with the base `Snapshot` union so the `status`/`output`/`error`
 * discriminant stays visible even when `TLogic` is an unresolved type
 * parameter (a generic host library), where `SnapshotFrom` alone is opaque.
 *
 * @experimental
 */
export type DurableSnapshot<TLogic extends AnyActorLogic> =
  SnapshotFrom<TLogic> & Snapshot<OutputFrom<TLogic>>;

/** @experimental */
export interface DurableExecution<TLogic extends AnyActorLogic> {
  /**
   * The logical address of this execution's root actor: the logic's own name,
   * or `x:0` for anonymous logic. Known before any transition runs, so hosts
   * can label mailboxes and wire messages without a snapshot.
   */
  readonly rootAddress: string;
  /** The machine's id, for pinning a journal to the logic that produced it. */
  readonly machineId: string;
  /**
   * The machine's declared `version`. Persist it with the execution and
   * reject a worker whose machine version differs: a changed machine
   * reorders effect ids, and memoized results silently misalign.
   */
  readonly machineVersion: string | undefined;
  /** Index assigned to the next transition. Persist this with checkpoints. */
  readonly nextTransitionIndex: number;
  /**
   * Returns a checkpoint of `snapshot`: its persisted form, the next
   * transition index, optional nextSessionId and childSessions for pinned
   * executions, and the inbox of root events captured by settled
   * `executeEffects` batches but not yet taken by `waitForEvent()`. Call it
   * after `executeEffects` resolves. Inbox event payloads are stored as they
   * are, so they must be serializable data, like timer events in persisted
   * snapshots. Lifecycle events for children no longer in `snapshot` are
   * dropped, and child snapshot updates are not stored: a restored child
   * reports its current snapshot when it starts.
   */
  checkpoint(
    snapshot: SnapshotFrom<TLogic>,
    options?: unknown
  ): DurableCheckpoint;
  /**
   * Restores a checkpoint on a fresh execution. Accepts a `checkpoint()`
   * result, whose inbox `waitForEvent()` hands out first, or a bare persisted
   * snapshot. Returns effects that start active embedded children and re-arm
   * pending root timers; execute them with `executeEffects` before waiting or
   * processing the next event. Does not send a machine event, replay entry
   * actions, or advance the transition index. Restoration effect IDs use
   * `restore:<index>:<effect>`.
   *
   * With `strict: true`, throws an `InvalidSnapshotError` if restoration would
   * have to fill in a missing part of the snapshot.
   */
  restore(
    checkpoint: DurableCheckpoint | Snapshot<unknown>,
    options?: { strict?: boolean }
  ): [
    snapshot: DurableSnapshot<TLogic>,
    effects: DurableEffect<ExecutableEffectFrom<TLogic>>[]
  ];
  initialTransition(
    ...[input]: undefined extends InputFrom<TLogic>
      ? [input?: InputFrom<TLogic>]
      : [input: InputFrom<TLogic>]
  ): [
    snapshot: DurableSnapshot<TLogic>,
    effects: DurableEffect<ExecutableEffectFrom<TLogic>>[]
  ];
  transition(
    snapshot: SnapshotFrom<TLogic>,
    event: EventFromLogic<TLogic>
  ): [
    snapshot: DurableSnapshot<TLogic>,
    effects: DurableEffect<ExecutableEffectFrom<TLogic>>[]
  ];
  /**
   * Observes subsequent transitions and newly announced actors until
   * unsubscribed. Subscribing does not replay past actor announcements.
   */
  inspect(observer: (inspectionEvent: InspectionEvent) => void): Subscription;
  /**
   * Returns the actor reference behind a snapshot produced by this execution,
   * for addressing and inspection. `undefined` for snapshots this execution
   * has not seen (for example a freshly deserialized checkpoint that has not
   * been passed through `restore()` or `transition()` yet).
   *
   * With an `address`, returns the live actor at that logical address in the
   * snapshot's actor tree instead — the root itself, one of its transitive
   * children, or `undefined` when no live actor has that address (for
   * example a timer firing for an actor that already completed).
   */
  getActorRef(
    snapshot: SnapshotFrom<TLogic>,
    address?: string
  ): AnyActor | undefined;
  /**
   * Executes effects and resolves only when every runtime operation they
   * transitively initiated — including operations from live child actors
   * reacting to delivered events — has been accepted by the runtime; a
   * failed operation rejects it. Operations are handed to the runtime one at
   * a time, in initiation order.
   *
   * By default, events addressed to this execution's root actor produced along
   * the way are retained, in order, and handed out by `waitForEvent()`
   * before it defers to the adapter — so the drive loop is just
   * `transition(snapshot, await waitForEvent())` + `executeEffects`.
   */
  executeEffects(
    effects: readonly DurableEffect<ExecutableEffectFrom<TLogic>>[]
  ): Promise<void>;
  /**
   * Resolves with the next event addressed to this execution's root actor:
   * an event a prior `executeEffects` batch captured (an invoked actor
   * completing, a child reporting up), or — once none are queued — whatever
   * the adapter's durable wait produces. With `captureRootEvents: false`,
   * delegates to the adapter's wait once a restored inbox is empty.
   */
  waitForEvent(): Promise<EventFromLogic<TLogic>>;
  run(
    ...[input]: undefined extends InputFrom<TLogic>
      ? [input?: InputFrom<TLogic>]
      : [input: InputFrom<TLogic>]
  ): Promise<OutputFrom<TLogic>>;
}

/**
 * Creates a host-neutral durable execution around pure actor transitions.
 *
 * The returned transition methods only calculate snapshots and tag their
 * effects. Persistence, retries, messaging, timers and child execution remain
 * responsibilities of the adapter.
 *
 * @experimental
 */
export interface DurableExecutionOptions {
  /**
   * Retains root-addressed events produced during `executeEffects` until the
   * batch succeeds. Defaults to `true`. Set to `false` for a live host that
   * owns a single FIFO mailbox: all root events then reach the adapter's
   * `sendEvent` or `enqueueRootEvent`, including during effect execution.
   * The host owns their ordering and must handle events from failed batches.
   */
  captureRootEvents?: boolean;
  /**
   * Observes the execution's inspection events — actor lifecycle, event
   * routing, transitions — across the whole live actor tree. The host-side
   * home for operation logs and instrumentation, so adapters stay pure
   * physics.
   */
  inspect?: (inspectionEvent: InspectionEvent) => void;
}

/** @experimental */
export function createDurable<TLogic extends AnyActorLogic>(
  logic: TLogic,
  adapter: DurableExecutionAdapter<TLogic>,
  options?: DurableExecutionOptions
): DurableExecution<TLogic> {
  let nextTransitionIndex = adapter.transitionIndex ?? 0;
  const startingTransitionIndex = nextTransitionIndex;
  let restored = false;
  const now = () => adapter.now?.() ?? Date.now();
  const observedRoots = new WeakSet<AnyActor>();
  let lastTransitionIndex =
    nextTransitionIndex === 0 ? undefined : nextTransitionIndex - 1;
  interface TimerDeadline {
    deadline: number;
    delay: number;
  }
  const restoredTimerDeadlines = new WeakMap<ExecutableEffect, TimerDeadline>();

  if (!Number.isSafeInteger(nextTransitionIndex) || nextTransitionIndex < 0) {
    throw new RangeError('transitionIndex must be a non-negative safe integer');
  }

  const tagEffects = (
    effects: ExecutableEffectFrom<TLogic>[],
    restoring = false
  ): DurableEffect<ExecutableEffectFrom<TLogic>>[] => {
    const transitionIndex = restoring
      ? nextTransitionIndex
      : nextTransitionIndex++;
    lastTransitionIndex = restoring
      ? (lastTransitionIndex ?? transitionIndex)
      : transitionIndex;
    return effects.map((effect, effectIndex) => {
      const tagged = {
        id: `${restoring ? 'restore:' : ''}${transitionIndex}:${effectIndex}`,
        transitionIndex,
        effectIndex,
        effect
      } as DurableEffect<(typeof effects)[number]>;
      // Journaling hosts read the descriptor; executing hosts never do, so
      // compute it (and its address walks) lazily, once.
      let descriptor: ExecutableEffectDescriptor | undefined;
      Object.defineProperty(tagged, 'descriptor', {
        enumerable: true,
        get: () => (descriptor ??= describeExecutableEffect(effect))
      });
      return tagged;
    });
  };

  // The root's address as the root actor reports it: root-event capture
  // compares against `target.address`, which percent-encodes each segment.
  const rootAddress = encodeAddressSegment(getRootActorId(logic));
  const machineId = (logic as { id?: string }).id ?? rootAddress;
  const machineVersion = (logic as { version?: string }).version;
  // One identity object for the whole execution: session numbering continues
  // across this execution's transitions, and a replay (a fresh createDurable
  // with the same executionId) re-numbers identically.
  const executionIdentity = adapter.executionId
    ? { executionId: adapter.executionId, nextSessionId: 0 }
    : undefined;

  // The adapter's runtime operations, picked off the flat adapter shape.
  const systemRuntime: Partial<ActorSystemRuntime> = {};
  for (const operation of [
    ...RUNTIME_OPERATIONS,
    'sendEvent',
    'runStep',
    'runLogic'
  ] as const) {
    const impl = adapter[operation];
    if (impl) {
      (systemRuntime as Record<string, unknown>)[operation] =
        impl.bind(adapter);
    }
  }
  const hasSystemRuntime =
    Object.keys(systemRuntime).length > 0 || !!adapter.enqueueRootEvent;

  // One batch per `executeEffects` call. The wrapped runtime stays installed
  // on the actor system for the whole execution, so it also sees operations
  // initiated while the loop is parked in `waitForEvent()` (for example a
  // live child reacting to a host-originated delivery). Those belong to the
  // host's domain: they run untracked and uncaptured, so a parked-window
  // failure cannot be attributed to an unrelated later batch. Discarding a
  // failed batch discards its captures and failures with it.
  interface Batch {
    rootEvents: DurableRootEvent<AnyEventObject>[];
    failures: unknown[];
    pending: Set<Promise<void>>;
  }
  let currentBatch: Batch | undefined;

  // Root-addressed events captured by settled batches, waiting for the drive
  // loop to take them through `waitForEvent()`.
  const pendingRootEvents: DurableRootEvent<AnyEventObject>[] = [];

  // For a stored lifecycle event: the child it addresses in `snapshot`, or
  // `null` when that child is gone. `undefined` for any other event.
  const lifecycleChild = (
    snapshot: unknown,
    event: AnyEventObject
  ): AnyActor | null | undefined => {
    if (
      !isMachineSnapshot(snapshot) ||
      !storedLifecycleEvents.has(event.type) ||
      typeof event.actorId !== 'string'
    ) {
      return undefined;
    }
    return snapshot.children[event.actorId] ?? null;
  };

  // Every inter-actor edge is an async handoff to the runtime, and every
  // handoff queues behind the last one: hosts whose step or activity model
  // forbids concurrent entries depend on that, and so does deterministic
  // replay. An operation must therefore never await another operation of the
  // same execution through the actor system — it would wait behind itself.
  let operationTail: Promise<unknown> = Promise.resolve();

  const track = (batch: Batch, operation: Promise<void>): Promise<void> => {
    batch.pending.add(operation);
    void operation
      .catch((error) => {
        // Collect the failure so it reaches `executeEffects` even when the
        // operation leaves the pending set before settle() samples it.
        batch.failures.push(error);
      })
      .then(() => batch.pending.delete(operation));
    return operation;
  };

  const handOff = (
    batch: Batch,
    run: () => void | PromiseLike<void>
  ): PromiseLike<void> => {
    const operation = operationTail.then(run).then(() => undefined);
    operationTail = operation.catch(() => {});
    return track(batch, operation);
  };

  // Hands an operation over according to where it was initiated: batched
  // during `executeEffects`, immediate while the loop is parked.
  const dispatch = (run: () => void | PromiseLike<void>) =>
    currentBatch ? handOff(currentBatch, run) : run();

  const drain = async (batch: Batch): Promise<void> => {
    while (batch.pending.size) {
      await Promise.allSettled([...batch.pending]);
    }
  };

  const settle = async (batch: Batch): Promise<void> => {
    await drain(batch);
    if (batch.failures.length) {
      throw batch.failures[0];
    }
  };

  function wrapRuntime(
    runtime: Partial<ActorSystemRuntime>,
    localDeliveryFallback: boolean,
    // When set, operations neither this runtime nor the adapter implements
    // keep the behavior they would have had without a per-effect runtime,
    // running against the operation's own actor's system (per-system timer
    // bookkeeping must land on that system, not the root's). Safe from
    // re-entrant dispatch: that system's installed runtime lacks these
    // operations by construction, so the call falls through to local
    // behavior.
    fallbackToActorSystem = false,
    timerDeadline?: TimerDeadline
  ): Partial<ActorSystemRuntime> {
    const wrapped: Partial<ActorSystemRuntime> = {};
    for (const operation of RUNTIME_OPERATIONS) {
      const impl = (runtime[operation] ??
        (fallbackToActorSystem
          ? (...args: unknown[]) => {
              const owner = (
                operation === 'spawnActor' ? args[1] : args[0]
              ) as AnyActor;
              return (
                owner.system[operation] as (
                  ...args: unknown[]
                ) => void | PromiseLike<void>
              )(...args);
            }
          : undefined)) as
        | ((...args: unknown[]) => void | PromiseLike<void>)
        | undefined;
      if (impl) {
        (wrapped as Record<string, unknown>)[operation] = (
          ...args: unknown[]
        ) =>
          dispatch(() => {
            // Runtime operations can queue behind asynchronous child startup.
            // Calculate the remaining time when dispatching to the adapter.
            if (operation === 'scheduleTimer' && timerDeadline) {
              args[2] = Math.max(0, timerDeadline.deadline - now());
            }
            if (operation === 'scheduleTimer') {
              const source = args[0] as AnyActor;
              const key = args[1] as TimerKey;
              const timer = (
                source.getSnapshot()?.timers as
                  | readonly LogicalTimer[]
                  | undefined
              )?.find((pending) => matchesTimerOccurrence(pending, key));
              if (timer) {
                const previousStart = getTimerStart(timer);
                if (previousStart !== undefined && !timerDeadline) {
                  args[2] = Math.min(
                    timer.delay,
                    Math.max(0, previousStart + timer.delay - now())
                  );
                }
                const result = impl(...args);
                if (result) {
                  return Promise.resolve(result).then(() => {
                    recordTimerStart(timer, previousStart ?? now());
                  });
                }
                recordTimerStart(timer, previousStart ?? now());
                return;
              }
            }
            return impl(...args);
          });
      }
    }
    // A step is an orchestration frame: it may itself await runtime
    // operations of this execution, so it passes through undispatched —
    // queuing it on the operation tail would make it wait behind (and
    // deadlock with) the operations its own body initiates.
    if (runtime.runStep) {
      wrapped.runStep = runtime.runStep;
    }
    if (runtime.runLogic) {
      wrapped.runLogic = runtime.runLogic;
    }
    wrapped.sendEvent = (source, target, event) => {
      const captureBatch =
        options?.captureRootEvents !== false ? currentBatch : undefined;
      if (
        !captureBatch &&
        target.address === rootAddress &&
        !runtime.sendEvent &&
        adapter.enqueueRootEvent
      ) {
        return dispatch(() => adapter.enqueueRootEvent!(source, event));
      }
      if (
        !captureBatch &&
        target.address === rootAddress &&
        !runtime.sendEvent
      ) {
        // The root actor is inert; delivering locally would enqueue into a
        // mailbox that never runs, silently losing the event.
        throw new Error(
          `A root-addressed event ("${event.type}") was produced outside batch capture (for example, while the durable loop was parked), but the adapter has no enqueueRootEvent or sendEvent to receive it. Implement enqueueRootEvent to place root-addressed events in the host's mailbox.`
        );
      }
      if (captureBatch && target.address === rootAddress) {
        captureBatch.rootEvents.push({ event, source });
        return;
      }
      const impl = runtime.sendEvent;
      if (impl) {
        return dispatch(() => impl(source, target, event));
      }
      if (localDeliveryFallback) {
        return dispatch(() => deliverEvent(source, target, event));
      }
      throw new TypeError(
        `The durable runtime does not support the sendEvent operation (target '${target.address}')`
      );
    };
    return wrapped;
  }

  const wrappedSystemRuntime = hasSystemRuntime
    ? wrapRuntime(systemRuntime, true)
    : undefined;

  // Depth-first walk of the live actor tree by logical address. Subtrees
  // whose address is not a prefix of the target are pruned.
  function findByAddress(
    actor: AnyActor,
    address: string
  ): AnyActor | undefined {
    if (actor.address === address) {
      return actor;
    }
    if (!address.startsWith(`${actor.address}/`)) {
      return undefined;
    }
    const children = (
      actor.getSnapshot() as { children?: Record<string, AnyActor | undefined> }
    ).children;
    for (const child of Object.values(children ?? {})) {
      const found = child && findByAddress(child, address);
      if (found) {
        return found;
      }
    }
    return undefined;
  }

  const inspectionObservers = new Set<
    (inspectionEvent: InspectionEvent) => void
  >();
  if (options?.inspect) {
    inspectionObservers.add(options.inspect);
  }
  const isInspected = () => inspectionObservers.size > 0;

  function dispatchInspection(inspectionEvent: InspectionEvent): void {
    for (const observer of Array.from(inspectionObservers)) {
      try {
        observer(inspectionEvent);
      } catch (err) {
        reportUnhandledError(err);
      }
    }
  }

  // The runtime systems that hold this execution's inspection observers,
  // each with the execution's subscription while it is inspected. Systems
  // constructed inside a transition are attached at construction (the
  // ambient inspection); visiting snapshots covers systems materialized
  // outside that window — a snapshot's system first touched here, or a
  // restored child's foreign system.
  // Keep earlier systems eligible for inspection without retaining their snapshots.
  type InspectionSystem = AnyActor['system'];
  const executionSystems = new Set<WeakRef<InspectionSystem>>();
  const subscriptions = new WeakMap<
    InspectionSystem,
    Subscription | undefined
  >();
  const untrackSystem = new FinalizationRegistry<WeakRef<InspectionSystem>>(
    (ref) => executionSystems.delete(ref)
  );

  function wireInspection(system: InspectionSystem): void {
    const baseSystem = getInspectionBaseSystem(system);
    if (!subscriptions.has(baseSystem)) {
      const ref = new WeakRef(baseSystem);
      subscriptions.set(baseSystem, undefined);
      executionSystems.add(ref);
      untrackSystem.register(baseSystem, ref);
    }
    if (isInspected() && !subscriptions.get(baseSystem)) {
      subscriptions.set(baseSystem, baseSystem.inspect(dispatchInspection));
    }
  }

  function startInspection(): void {
    for (const ref of executionSystems) {
      const system = ref.deref();
      if (system) wireInspection(system);
    }
  }

  function stopInspection(): void {
    for (const ref of executionSystems) {
      const system = ref.deref();
      if (system) {
        subscriptions.get(system)?.unsubscribe();
        subscriptions.set(system, undefined);
      }
    }
  }

  const ambientInspection: AmbientInspection = {
    attach: wireInspection,
    isActive: isInspected
  };

  const owner = {
    runtime: wrappedSystemRuntime,
    inspection: ambientInspection
  };
  function inExecution<T>(fn: () => T): T {
    return withExecutionOwner(owner, () =>
      withSystemInspector(ambientInspection, fn)
    );
  }

  const seenSnapshots = new WeakSet<object>();
  function markSnapshotSeen<TSnapshot>(snapshot: TSnapshot): TSnapshot {
    if (typeof snapshot === 'object' && snapshot !== null) {
      seenSnapshots.add(snapshot);
    }
    return snapshot;
  }

  function installSystemRuntime<TSnapshot>(
    snapshot: TSnapshot,
    recursive = false
  ): TSnapshot {
    if ((snapshot as Snapshot<unknown>).status === 'error') {
      const root = getSnapshotActorRef(snapshot as Snapshot<unknown>)?.actor;
      if (root && !observedRoots.has(root)) {
        // The host consumes error snapshots (run() rejects with their error).
        // Observe before termination effects execute, without materializing
        // otherwise lazy roots during successful pure transitions.
        root.subscribe({ error() {} });
        observedRoots.add(root);
      }
    }
    const ref = (
      wrappedSystemRuntime || isInspected()
        ? getSnapshotActorRef(snapshot as Snapshot<unknown>)
        : peekSnapshotActorRef(snapshot as Snapshot<unknown>)
    )?.actor;
    const systems = new Set<AnyActor['system']>();
    const visit = (actor: AnyActor) => {
      if (!systems.has(actor.system)) {
        systems.add(actor.system);
        if (adoptSystem(actor.system, owner)) {
          if (wrappedSystemRuntime) {
            actor.system.runtime = wrappedSystemRuntime;
          }
          wireInspection(actor.system);
        }
      }
      if (recursive) {
        const children = (
          actor.getSnapshot() as {
            children?: Record<string, AnyActor | undefined>;
          }
        ).children;
        for (const child of Object.values(children ?? {})) {
          if (child) {
            visit(child);
          }
        }
      }
    };
    if (ref) {
      visit(ref);
    }
    if (!recursive || !ref) {
      const children = (
        snapshot as {
          children?: Record<string, AnyActor | undefined>;
        }
      ).children;
      for (const child of Object.values(children ?? {})) {
        if (child) {
          visit(child);
        }
      }
    }
    return snapshot;
  }

  const execution: DurableExecution<TLogic> = {
    rootAddress,
    machineId,
    machineVersion,
    get nextTransitionIndex() {
      return nextTransitionIndex;
    },
    checkpoint(snapshot, persistOptions) {
      const inbox: DurableInboxEntry[] = [];
      for (const { event, source } of pendingRootEvents) {
        const child = lifecycleChild(snapshot, event);
        if (
          event.type === 'xstate.snapshot.actor' ||
          (child !== undefined &&
            (!child ||
              (event.sessionId !== undefined &&
                child.sessionId !== undefined &&
                child.sessionId !== event.sessionId)))
        ) {
          continue;
        }
        inbox.push({
          event,
          source: source && {
            '@actor': source.address,
            ...(isRemoteActorRef(source) && source.sessionId !== undefined
              ? { incarnation: source.sessionId }
              : {})
          }
        });
      }
      return {
        snapshot: (logic.getPersistedSnapshot?.(
          snapshot,
          persistOptions as any
        ) ?? snapshot) as Snapshot<unknown>,
        nextTransitionIndex,
        ...(executionIdentity && {
          nextSessionId: executionIdentity.nextSessionId,
          ...(logic instanceof StateMachine &&
            (persistOptions as { embedChildren?: boolean } | undefined)
              ?.embedChildren !== false &&
            captureChildSessions(snapshot, executionIdentity.executionId))
        }),
        inbox
      };
    },
    restore(checkpointOrSnapshot, options) {
      const checkpoint = isCheckpoint(checkpointOrSnapshot)
        ? checkpointOrSnapshot
        : undefined;
      if (
        restored ||
        nextTransitionIndex !== startingTransitionIndex ||
        currentBatch
      ) {
        throw new Error('restore() requires a fresh durable execution');
      }
      let prepared: CheckpointRestore | undefined;
      if (checkpoint) {
        if (
          !Array.isArray(checkpoint.inbox) ||
          !checkpoint.inbox.every(isInboxEntry)
        ) {
          throw new TypeError('The checkpoint inbox is invalid.');
        }
        if (
          adapter.transitionIndex !== undefined &&
          adapter.transitionIndex !== checkpoint.nextTransitionIndex
        ) {
          throw new RangeError(
            `The adapter's transitionIndex (${adapter.transitionIndex}) does not match the checkpoint's nextTransitionIndex (${checkpoint.nextTransitionIndex}).`
          );
        }
        if (
          !Number.isSafeInteger(checkpoint.nextTransitionIndex) ||
          checkpoint.nextTransitionIndex < 0
        ) {
          throw new RangeError(
            'nextTransitionIndex must be a non-negative safe integer'
          );
        }
        if (
          executionIdentity &&
          checkpoint.nextSessionId !== undefined &&
          (!Number.isSafeInteger(checkpoint.nextSessionId) ||
            checkpoint.nextSessionId < 0)
        ) {
          throw new RangeError(
            'nextSessionId must be a non-negative safe integer'
          );
        }
        if (executionIdentity) {
          prepared = restoreChildSessions(
            checkpoint,
            executionIdentity.executionId,
            rootAddress,
            logic,
            options?.strict
          );
        }
        nextTransitionIndex = checkpoint.nextTransitionIndex;
        lastTransitionIndex =
          nextTransitionIndex === 0 ? undefined : nextTransitionIndex - 1;
      }
      const persistedSnapshot = checkpoint
        ? checkpoint.snapshot
        : (checkpointOrSnapshot as Snapshot<unknown>);
      const { snapshot, scope } = inExecution(() =>
        withExecutionIdentity(executionIdentity, () => {
          const scope = createInertActorScope(logic);
          // Counter-only legacy records with embedded children still need
          // their original allocation order during restoration.
          if (
            executionIdentity &&
            checkpoint?.nextSessionId !== undefined &&
            (prepared ||
              !(logic instanceof StateMachine) ||
              !savedChildren(checkpoint.snapshot).some(
                ([, child]) => isSnapshotRecord(child) && !child.remote
              ))
          ) {
            // Materialize the root first, then reserve the saved range before
            // restore hooks or newly migrated children can allocate sessions.
            const identity = scope.system._identity;
            identity.nextSessionId = Math.max(
              identity.nextSessionId,
              checkpoint.nextSessionId
            );
          }
          const snapshot = restoreLogicSnapshot(
            logic,
            persistedSnapshot,
            scope,
            prepared,
            options?.strict
          );
          return {
            snapshot: installSystemRuntime(
              attachSnapshotActorRef(scope, snapshot),
              true
            ) as DurableSnapshot<TLogic>,
            scope
          };
        })
      );
      markSnapshotSeen(snapshot);
      for (const { event, source } of checkpoint?.inbox ?? []) {
        const child = lifecycleChild(snapshot, event);
        // A replacement at the same id must not inherit the previous child's reply.
        if (
          child === null ||
          (child &&
            prepared &&
            !isRemoteActorRef(child) &&
            !prepared.sessions.has(child.address))
        ) {
          continue;
        }
        pendingRootEvents.push({
          event:
            child && child.sessionId !== undefined && 'sessionId' in event
              ? { ...event, sessionId: child.sessionId }
              : event,
          source:
            source &&
            execution.getActorRef(
              snapshot as SnapshotFrom<TLogic>,
              source['@actor']
            )
        });
      }
      const effects: ExecutableEffect[] = [];
      if ((snapshot as Snapshot<unknown>).status === 'active') {
        const { children, timers } = snapshot as {
          children?: Record<string, AnyActor | undefined>;
          timers?: readonly LogicalTimer[];
        };
        for (const child of Object.values(children ?? {})) {
          if (
            child &&
            !isRemoteActorRef(child) &&
            child.getSnapshot().status === 'active'
          ) {
            effects.push(createStartEffect(child));
          }
        }
        for (const timer of timers ?? []) {
          const effect = createTimerEffect(scope, timer, timer.delay);
          if (timer.scheduledAt !== undefined) {
            restoredTimerDeadlines.set(effect, {
              deadline: timer.scheduledAt + timer.delay,
              delay: timer.delay
            });
          }
          effects.push(effect);
        }
      }
      if (executionIdentity && checkpoint?.nextSessionId !== undefined) {
        executionIdentity.nextSessionId = Math.max(
          executionIdentity.nextSessionId,
          checkpoint.nextSessionId
        );
      }
      restored = true;
      return [
        snapshot,
        tagEffects(effects as ExecutableEffectFrom<TLogic>[], true)
      ];
    },
    initialTransition(...args) {
      if (restored) {
        throw new Error(
          'initialTransition() cannot initialize a restored execution'
        );
      }
      const [snapshot, effects] = inExecution(() =>
        withExecutionIdentity(executionIdentity, () =>
          initialTransition(logic, ...args)
        )
      );
      return [
        markSnapshotSeen(installSystemRuntime(snapshot)),
        tagEffects(effects)
      ];
    },
    transition(snapshot, event) {
      markSnapshotSeen(snapshot);
      const [nextSnapshot, effects] = inExecution(() =>
        withExecutionIdentity(executionIdentity, () =>
          transition(logic, snapshot, event)
        )
      );
      return [
        markSnapshotSeen(installSystemRuntime(nextSnapshot)),
        tagEffects(effects)
      ];
    },
    inspect(observer) {
      const entry = (inspectionEvent: InspectionEvent) =>
        observer(inspectionEvent);
      const wasInspected = isInspected();
      inspectionObservers.add(entry);
      if (!wasInspected) {
        startInspection();
      }
      return {
        unsubscribe: () => {
          if (inspectionObservers.delete(entry) && !isInspected()) {
            stopInspection();
          }
        }
      };
    },
    getActorRef(snapshot, address) {
      if (
        typeof snapshot !== 'object' ||
        snapshot === null ||
        !seenSnapshots.has(snapshot)
      ) {
        return undefined;
      }
      const root = getSnapshotActorRef(snapshot as Snapshot<unknown>)?.actor;
      if (root && adoptSystem(root.system, owner)) {
        wireInspection(root.system);
      }
      if (!root || address === undefined) {
        return root;
      }
      return findByAddress(root, address);
    },
    async executeEffects(effects) {
      if (currentBatch) {
        throw new Error(
          'executeEffects calls must not overlap: await the previous call before starting the next batch.'
        );
      }
      const batch: Batch = {
        rootEvents: [],
        failures: [],
        pending: new Set()
      };
      currentBatch = batch;
      // `undefined` lets the effect's default parameter (the actor's system,
      // and through it the installed `systemRuntime`) apply; without any
      // runtime, the empty object makes unsupported operations throw instead
      // of silently running local behavior on a durable host.
      const fallbackRuntime = hasSystemRuntime ? undefined : {};
      try {
        for (const tagged of effects) {
          const { effect } = tagged;
          const metadata: DurableEffectMetadata = {
            id: tagged.id,
            transitionIndex: tagged.transitionIndex,
            effectIndex: tagged.effectIndex
          };
          const perEffectRuntime = adapter.runtime?.(metadata, effect);
          const timerDeadline = restoredTimerDeadlines.get(effect);
          // A per-effect runtime overrides the system runtime
          // operation-by-operation; operations it omits keep the system
          // runtime's behavior.
          const runtime =
            perEffectRuntime || timerDeadline
              ? wrapRuntime(
                  { ...systemRuntime, ...perEffectRuntime },
                  hasSystemRuntime,
                  !!perEffectRuntime || hasSystemRuntime,
                  timerDeadline
                )
              : fallbackRuntime;
          if (effect.kind === 'action') {
            // Custom actions have no default-parameter fallback to the actor's
            // system, so hand them the wrapped system runtime directly.
            await adapter.executeAction(
              effect,
              metadata,
              runtime ?? wrappedSystemRuntime ?? {}
            );
          } else {
            await effect.exec(runtime);
          }
        }
        await settle(batch);
        pendingRootEvents.push(...batch.rootEvents);
      } catch (error) {
        // Drain before discarding so batch-initiated operations are not still
        // running when the retrying host re-executes the effects. The failed
        // batch's captures and failures are discarded with it.
        await drain(batch);
        throw error;
      } finally {
        // Runs after `settle()`/`drain()`, so operations the batch initiated
        // are still treated as in-batch while they finish.
        currentBatch = undefined;
      }
    },
    async waitForEvent() {
      if (lastTransitionIndex === undefined) {
        throw new Error(
          'Cannot wait for an event before the first transition or restore'
        );
      }
      // Root-bound events produced while effects executed are handed out
      // before durably waiting for an external event.
      const queued = pendingRootEvents.shift();
      if (queued) {
        return queued.event as EventFromLogic<TLogic>;
      }
      return adapter.waitForEvent({
        id:
          restored && nextTransitionIndex === 0
            ? 'event:restore:0'
            : `event:${lastTransitionIndex}`,
        transitionIndex: lastTransitionIndex
      }) as Promise<EventFromLogic<TLogic>>;
    },
    async run(...args) {
      if (
        restored ||
        startingTransitionIndex !== 0 ||
        nextTransitionIndex !== startingTransitionIndex
      ) {
        throw new DurableExecutionResumeError();
      }
      let [snapshot, effects] = execution.initialTransition(...args);
      await execution.executeEffects(effects);

      while ((snapshot as Snapshot<OutputFrom<TLogic>>).status === 'active') {
        const event = await execution.waitForEvent();
        [snapshot, effects] = execution.transition(snapshot, event);
        await execution.executeEffects(effects);
      }

      const terminalSnapshot = snapshot as Snapshot<OutputFrom<TLogic>>;
      if (terminalSnapshot.status === 'done') {
        return terminalSnapshot.output;
      }
      if (terminalSnapshot.status === 'error') {
        throw terminalSnapshot.error;
      }
      throw new DurableExecutionCancelledError();
    }
  };

  return execution;
}
