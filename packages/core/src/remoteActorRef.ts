import isDevelopment from '#is-development';
import { xstateError } from './xstateError.ts';
import type { AnyActorSystem } from './system.ts';
import type {
  AnyActor,
  AnyEventObject,
  SerializedActorRef,
  Snapshot,
  Subscription
} from './types.ts';
import { fail, isObj, isStr, noop } from './utils.ts';

const emptySubscription: Subscription = { unsubscribe: noop };
const subscribeInert = (): Subscription => emptySubscription;
const getRemoteSnapshot = (): Snapshot<undefined> => remoteSnapshot;

const restoreHint =
  'or restore this snapshot with embedded children on the runtime that owns them.';

/** @internal */
export function isRemoteActorRef(actorRef: AnyActor): boolean {
  return (actorRef as { _remote?: boolean })._remote === true;
}

/**
 * @internal Whether a send target is an actor reference that went through
 * JSON (`actor.toJSON()`): plain data carrying an address, not an actor.
 */
export function isSerializedActorRef(
  target: unknown
): target is SerializedActorRef {
  if (
    !isObj(target) ||
    Array.isArray(target) ||
    !isStr((target as SerializedActorRef)['@actor'])
  ) {
    return false;
  }
  for (const key in target) {
    if (key !== '@actor' && key !== 'incarnation') {
      return false;
    }
  }
  const inc = (target as SerializedActorRef).incarnation;
  return inc === undefined || isStr(inc);
}

/** @internal The actor id that the last segment of an address encodes. */
export function getAddressId(address: string): string {
  const segment = address.slice(address.lastIndexOf('/') + 1);
  return segment.includes('%')
    ? segment.replaceAll('%2F', '/').replaceAll('%25', '%')
    : segment;
}

/** @internal The error reported when no live actor has a serialized address. */
export function createMissingAddressError(target: SerializedActorRef): Error {
  return new Error(
    !isDevelopment
      ? xstateError(
          50,
          ...(target.incarnation === undefined
            ? [target['@actor']]
            : [target['@actor'], target.incarnation])
        )
      : target.incarnation === undefined
        ? `Unable to send event to actor '${target['@actor']}': no live actor has that address`
        : `Unable to send event to actor '${target['@actor']}' (incarnation '${target.incarnation}'): no live actor has that address and incarnation`
  );
}

/**
 * @internal The live actor a serialized ref names: the actor at its address,
 * and, when the ref carries an `incarnation`, only that incarnation. A ref
 * without one follows whichever actor is live at the address.
 */
export function resolveSerializedActorRef(
  system: { _getByAddress?: (address: string) => AnyActor | undefined },
  target: SerializedActorRef
): AnyActor | undefined {
  const live = system._getByAddress?.(target['@actor']);
  return live &&
    (target.incarnation === undefined || live.sessionId === target.incarnation)
    ? live
    : undefined;
}

/**
 * The lifecycle-only snapshot a remote handle exposes. `active` is accurate
 * by construction: a completion removes the child from its parent's
 * `children`, so a handle only exists while the child is presumed active,
 * and the terminal result arrives as a completion event instead of a
 * snapshot. Full snapshots are a co-location capability.
 */
const remoteSnapshot: Snapshot<undefined> = Object.freeze({
  status: 'active' as const,
  output: undefined,
  error: undefined
});

/**
 * Creates the inert ref `enq.spawn(...)` returns while a transition is only
 * evaluated (for example by `snapshot.can(...)`, or to resolve conflicting
 * transitions) and no actor is created. It carries the identity the spawn
 * would get, accepts and drops events, exposes the same lifecycle-only
 * snapshot as a remote handle, and serializes like any actor ref. Its address
 * is unknown when the evaluating scope is detached from the parent actor.
 *
 * @internal
 */
export function createInertActorRef(options: {
  id: string;
  address: string | undefined;
  src: string | undefined;
}): AnyActor {
  const { id, address } = options;
  const handle = {
    ref: undefined as unknown as AnyActor,
    id,
    address,
    src: options.src,
    sessionId: undefined,
    send: noop,
    getSnapshot: getRemoteSnapshot,
    subscribe: subscribeInert,
    on: subscribeInert,
    toJSON(): SerializedActorRef {
      if (address === undefined) {
        fail(
          isDevelopment
            ? `Cannot serialize actor ref '${id}': it was returned by a spawn during speculative transition evaluation, which creates no actor and has no parent address.`
            : xstateError(51, id)
        );
      }
      return { '@actor': address };
    }
  };
  return (handle.ref = handle as unknown as AnyActor);
}

/**
 * Creates a location-transparent handle to an actor whose state lives with
 * another runtime. The handle is constructed from identity alone — no lookup
 * — and every send routes through the system's runtime; its state is not
 * synchronously readable.
 *
 * The surface is deliberately minimal: it covers every member the runtime
 * reaches for a restored child (send/_send, lifecycle via start/_stop and
 * system.stopActor, persistence, subscribe/on as inert subscriptions).
 * Members that only make sense for a co-located actor (public stop(),
 * select(), trigger) throw a descriptive error rather than being absent, so
 * calling one reports what went wrong instead of a bare TypeError. Observable
 * interop and _processingStatus are omitted entirely.
 *
 * @internal
 */
export function createRemoteActorRef(
  system: AnyActorSystem,
  options: {
    id: string;
    address: string;
    src: string;
    parent: AnyActor | undefined;
    registryKey?: string;
    syncSnapshot?: boolean;
    incarnation?: string;
  }
): AnyActor {
  const { address } = options;
  const handle = {
    _remote: true as const,
    ref: undefined as unknown as AnyActor,
    id: options.id,
    address,
    src: options.src,
    registryKey: options.registryKey,
    sessionId: options.incarnation as string,
    system,
    _parent: options.parent,
    _syncSnapshot: options.syncSnapshot,
    send(event: AnyEventObject) {
      void system.sendEvent(undefined, ref, event);
    },
    _send: (event: AnyEventObject) =>
      fail(
        isDevelopment
          ? `Remote actor '${address}' has no local mailbox to receive "${event.type}". Its state lives with another runtime; install a runtime that can reach it (via \`createDurable\`'s adapter runtime operations, or \`system.runtime\`) before sending, ${restoreHint}`
          : xstateError(52, address, event.type)
      ),
    getSnapshot: getRemoteSnapshot,
    getPersistedSnapshot: (): never =>
      fail(
        isDevelopment
          ? `Cannot persist remote actor '${address}' from here: its state lives with the runtime that owns it. Persist it there, ${restoreHint}`
          : xstateError(53, address)
      ),
    start: noop,
    _stop: noop,
    stop: () =>
      fail(
        isDevelopment
          ? `Cannot stop remote actor '${address}' directly: stopping is a co-located operation. Stop it through the system runtime that owns it (\`system.stopActor(ref)\`), ${restoreHint}`
          : xstateError(54, address)
      ),
    select: () =>
      fail(
        isDevelopment
          ? `Cannot select from remote actor '${address}': its snapshot is not synchronously readable because its state lives with another runtime. Read it on the runtime that owns it, ${restoreHint}`
          : xstateError(55, address)
      ),
    get trigger(): never {
      return fail(
        isDevelopment
          ? `Remote actor '${address}' has no \`trigger\` shorthand: it requires a co-located actor. Use \`send(...)\`, which routes through the system runtime.`
          : xstateError(56, address)
      );
    },
    subscribe: subscribeInert,
    on: subscribeInert,
    _isRunning: () => false,
    toJSON: (): SerializedActorRef => ({ '@actor': address })
  };
  const ref = handle as unknown as AnyActor;
  handle.ref = ref;
  return ref;
}
