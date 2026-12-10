import isDevelopment from '#is-development';
import { createCallbackLogic } from './actors/callback.ts';
import { createActor } from './createActor.ts';
import type { StandardSchemaV1 } from './schema.types.ts';
import type { AnyActorSystem } from './system.ts';
import type {
  AnyActor,
  AnyEventObject,
  EventObject,
  SerializedActorRef
} from './types.ts';
import { fail, isObj, isStr } from './utils.ts';

declare const replyBrand: unique symbol;

/**
 * An opaque, serializable handle for answering one request, carried by an
 * askable event as `event.replyTo`. It holds the asker's address (like a
 * {@link SerializedActorRef}) and the id of the request it answers. Store it in
 * `context` to answer from a later transition with `enq.reply(token, value)`.
 *
 * @public
 */
export interface ReplyToken<TReply = unknown> {
  /** The asker's logical address. */
  '@actor': string;
  /** Correlates the reply with the request it answers. */
  requestId: string;
  /** The type of the event that made the request. */
  requestType: string;
  /** @internal Phantom field carrying the reply type. */
  readonly [replyBrand]?: (reply: TReply) => void;
}

/** @public */
export type AnyReplyToken = ReplyToken<any>;

/**
 * The event a reply token's address receives when the request is answered.
 *
 * @public
 */
export interface ReplyEvent<TReply = unknown> {
  type: 'xstate.reply';
  requestId: string;
  requestType: string;
  value: TReply;
}

/** @public */
export interface AskOptions {
  /** Rejects with a {@link AskTimeoutError} after this many milliseconds. */
  timeout?: number;
  /** Rejects with the signal's reason when aborted. */
  signal?: AbortSignal;
  /**
   * Whether to reject with {@link RequestDroppedError} once the actor has
   * processed the request but no live actor in the system holds its reply
   * token anymore. Defaults to `true`. Turn it off when the token is kept
   * somewhere the runtime cannot see, such as a closure or another system.
   */
  detectDrop?: boolean;
}

/**
 * Thrown by `actor.ask(...)` when the actor would not accept the request in
 * its current state. Nothing was sent and no state changed.
 *
 * @public
 */
export class EventRejectedError extends Error {
  public override readonly name = 'EventRejectedError';
  constructor(
    public readonly event: EventObject,
    /** The `reject(...)` reasons, when the machine declared any. */
    public readonly rejections?: readonly unknown[],
    options?: { cause?: unknown }
  ) {
    super(
      isDevelopment
        ? `Actor did not accept the "${event.type}" request in its current state.`
        : `Rejected: ${event.type}`,
      options
    );
  }
}

/**
 * Thrown by `actor.ask(...)` when the actor stops, finishes or fails before it
 * answers the request. A failure is passed as `cause`.
 *
 * @public
 */
export class ActorStoppedError extends Error {
  public override readonly name = 'ActorStoppedError';
  constructor(
    public readonly event: EventObject,
    options?: { cause?: unknown }
  ) {
    super(
      isDevelopment
        ? `Actor stopped before it answered the "${event.type}" request.`
        : `Stopped: ${event.type}`,
      options
    );
  }
}

/**
 * Thrown by `actor.ask(...)` when no reply arrives within `timeout`.
 *
 * @public
 */
export class AskTimeoutError extends Error {
  public override readonly name = 'AskTimeoutError';
  constructor(
    public readonly event: EventObject,
    public readonly timeout: number
  ) {
    super(
      isDevelopment
        ? `No reply to the "${event.type}" request within ${timeout}ms.`
        : `Timeout: ${event.type}`
    );
  }
}

/**
 * Thrown by `actor.ask(...)` when the actor processed the request but dropped
 * its reply token: after a macrostep, no live actor in the system holds the
 * token in its snapshot (for example in `context`) or has it queued, and the
 * request was not answered. Overwriting a stored token with a newer one drops
 * the older request.
 *
 * @public
 */
export class RequestDroppedError extends Error {
  public override readonly name = 'RequestDroppedError';
  constructor(public readonly event: EventObject) {
    super(
      isDevelopment
        ? `The "${event.type}" request was dropped without a reply: no actor holds its replyTo token anymore.`
        : `Dropped: ${event.type}`
    );
  }
}

function isReplyToken(value: unknown): value is AnyReplyToken {
  return (
    isObj(value) &&
    isStr((value as AnyReplyToken)['@actor']) &&
    isStr((value as AnyReplyToken).requestId) &&
    isStr((value as AnyReplyToken).requestType)
  );
}

/** @internal Builds the reply event and its target for `enq.reply(...)`. */
export function resolveReply(
  token: unknown,
  value: unknown
): { target: SerializedActorRef; event: ReplyEvent } | undefined {
  if (token === undefined) {
    // The event was sent with plain `send` (fire-and-forget): nobody is
    // waiting, so there is nobody to reply to.
    return undefined;
  }
  if (!isReplyToken(token)) {
    fail(
      isDevelopment
        ? 'enq.reply(...) requires the reply token from an askable event (event.replyTo).'
        : 'Invalid reply token'
    );
  }
  return {
    target: { '@actor': token['@actor'] },
    event: {
      type: 'xstate.reply',
      requestId: token.requestId,
      requestType: token.requestType,
      value
    }
  };
}

interface PendingAsk {
  /** Set once the asked actor has finished a macrostep for the request. */
  processed: boolean;
  drop: () => void;
}

type AskSystem = AnyActorSystem & {
  _askReceivers?: Map<string, AnyActor>;
  _nextAskId?: number;
  _pendingAsks?: Map<string, PendingAsk>;
  _askCheckScheduled?: boolean;
};

/**
 * Called after an actor finishes a macrostep. While asks with drop detection
 * are pending, marks the request processed and schedules a reachability
 * check for their reply tokens once synchronous delivery has settled.
 *
 * @internal
 */
export function notifyAskMacrostep(
  system: AnyActorSystem,
  event: AnyEventObject
): void {
  const sys = system as AskSystem;
  const pending = sys._pendingAsks;
  if (!pending?.size) return;
  const requestId = (event as { replyTo?: { requestId?: unknown } }).replyTo
    ?.requestId;
  const entry = isStr(requestId) ? pending.get(requestId) : undefined;
  if (entry) entry.processed = true;
  if (sys._askCheckScheduled) return;
  sys._askCheckScheduled = true;
  queueMicrotask(() => {
    sys._askCheckScheduled = false;
    checkDroppedAsks(sys);
  });
}

function checkDroppedAsks(system: AskSystem): void {
  const pending = system._pendingAsks;
  if (!pending?.size) return;
  let anyProcessed = false;
  for (const entry of pending.values()) {
    anyProcessed ||= entry.processed;
  }
  if (!anyProcessed) return;

  const held = new Set<string>();
  const seen = new WeakSet<object>();
  const actors = new Set<AnyActor>(system._peekChildren?.()?.values() ?? []);
  const root = (
    system as { _getRootActor?: () => AnyActor | undefined }
  )._getRootActor?.();
  if (root) actors.add(root);
  for (const actor of actors) {
    collectTokens(actor.getSnapshot(), held, seen);
    const mailbox = (actor as { mailbox?: { _q?: unknown[]; _i?: number } })
      .mailbox;
    if (mailbox?._q) {
      for (let i = mailbox._i ?? 0; i < mailbox._q.length; i++) {
        collectTokens(mailbox._q[i], held, seen);
      }
    }
  }
  for (const [requestId, entry] of pending) {
    if (entry.processed && !held.has(requestId)) {
      entry.drop();
    }
  }
}

// Keys of a machine snapshot that hold structure rather than data.
const skippedSnapshotKeys = new Set(['machine', 'nodes', 'children']);

function collectTokens(
  value: unknown,
  held: Set<string>,
  seen: WeakSet<object>
): void {
  if (!isObj(value) || seen.has(value)) return;
  seen.add(value);
  if (isReplyToken(value)) {
    held.add(value.requestId);
    return;
  }
  // Actor refs are scanned as actors of the system, not through references.
  if (typeof (value as { send?: unknown }).send === 'function') return;
  if (Array.isArray(value) || value instanceof Set) {
    for (const item of value) collectTokens(item, held, seen);
    return;
  }
  if (value instanceof Map) {
    for (const item of value.values()) collectTokens(item, held, seen);
    return;
  }
  for (const key in value) {
    if (!skippedSnapshotKeys.has(key)) {
      collectTokens((value as Record<string, unknown>)[key], held, seen);
    }
  }
}

/**
 * Sends `event` to `actor` with a fresh `replyTo` token and resolves with the
 * value the actor passes to `enq.reply(token, value)`.
 *
 * @internal Use `actor.ask(...)`.
 */
export function ask(
  actor: AnyActor,
  event: AnyEventObject,
  options: AskOptions = {}
): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const { signal, timeout, detectDrop = true } = options;
    if (signal?.aborted) {
      // oxlint-disable-next-line typescript/prefer-promise-reject-errors
      reject(signal.reason);
      return;
    }
    const snapshot = actor.getSnapshot() as {
      status: string;
      check?: (event: EventObject) => {
        status: string;
        rejections?: readonly unknown[];
      };
    };
    if (snapshot.status !== 'active') {
      reject(new ActorStoppedError(event));
      return;
    }

    const system = actor.system as AskSystem;
    // The execution id keeps tokens restored from another system from
    // addressing this system's asks.
    const requestId = `${system._identity?.executionId ?? ''}:${(system._nextAskId = (system._nextAskId ?? 0) + 1)}`;
    const address = `xstate.ask.${requestId}`;
    const replyTo: AnyReplyToken = {
      '@actor': address,
      requestId,
      requestType: event.type
    };
    const request = { ...event, replyTo };

    const check = snapshot.check?.(request);
    if (check && check.status !== 'accepted') {
      reject(
        new EventRejectedError(
          event,
          check.status === 'unhandled'
            ? undefined
            : (check.rejections as any[]).flatMap((r) => r.reasons)
        )
      );
      return;
    }

    let settled = false;
    let timer: unknown;
    const onAbort = () => settle(reject, signal!.reason);
    const receivers = (system._askReceivers ??= new Map());
    const pending = (system._pendingAsks ??= new Map());

    const receiver = createActor(
      createCallbackLogic<ReplyEvent>(({ receive }) => {
        receive((reply) => {
          if (reply.type === 'xstate.reply' && reply.requestId === requestId) {
            settle(resolve, reply.value);
          }
        });
      }),
      { id: address }
    );

    function settle(fn: (value: any) => void, value: unknown) {
      if (settled) return;
      settled = true;
      receivers.delete(address);
      pending.delete(requestId);
      statusSub.unsubscribe();
      deadLetterSub.unsubscribe();
      signal?.removeEventListener('abort', onAbort);
      if (timer !== undefined) system._clock.clearTimeout(timer);
      receiver.stop();
      fn(value);
    }

    receiver.start();
    receivers.set(address, receiver);
    const statusSub = actor.subscribe({
      error: (err) =>
        settle(reject, new ActorStoppedError(event, { cause: err })),
      complete: () => settle(reject, new ActorStoppedError(event))
    });
    // An event refused at the delivery boundary (for example by event
    // validation) never reaches a transition.
    const deadLetterSub = system.onRejectedEvent((rejection) => {
      if (
        (rejection.event as { replyTo?: { requestId?: unknown } }).replyTo
          ?.requestId === requestId
      ) {
        settle(
          reject,
          new EventRejectedError(event, undefined, {
            cause: rejection.error
          })
        );
      }
    });
    if (detectDrop) {
      pending.set(requestId, {
        processed: false,
        drop: () => settle(reject, new RequestDroppedError(event))
      });
    }
    signal?.addEventListener('abort', onAbort, { once: true });
    if (timeout !== undefined) {
      timer = system._clock.setTimeout(
        () => settle(reject, new AskTimeoutError(event, timeout)),
        timeout
      );
    }

    actor.send(request);
  });
}

type ReplySchemasOf<TLogic> = TLogic extends {
  _stateSchema: {
    schemas: {
      replies: infer TReplies extends Record<string, StandardSchemaV1>;
    };
  };
}
  ? TReplies
  : {};

/**
 * The reply value type actor logic declares for the request event `TType` in
 * `schemas.replies`.
 *
 * @public
 */
export type ReplyFromLogic<
  TLogic,
  TType extends string
> = ReplySchemasOf<TLogic>[TType &
  keyof ReplySchemasOf<TLogic>] extends infer TSchema extends StandardSchemaV1
  ? StandardSchemaV1.InferOutput<TSchema>
  : never;

/**
 * The events that can be passed to `actor.ask(...)`: the logic's events whose
 * type has a `schemas.replies` entry, without `replyTo`.
 *
 * @public
 */
export type AskableEventFromLogic<
  TLogic,
  TEvent extends EventObject
> = string extends keyof ReplySchemasOf<TLogic>
  ? never
  : TEvent extends { type: keyof ReplySchemasOf<TLogic> & string }
    ? Omit<TEvent, 'replyTo'>
    : never;

/**
 * Adds `replyTo` to each event whose type has an entry in `TReplySchemaMap`.
 *
 * @public
 */
export type WithReplyTo<
  TEvent extends EventObject,
  TReplySchemaMap extends Record<string, StandardSchemaV1>
> = TEvent extends { type: keyof TReplySchemaMap & string }
  ? TEvent & {
      replyTo?: ReplyToken<
        StandardSchemaV1.InferOutput<TReplySchemaMap[TEvent['type']]>
      >;
    }
  : TEvent;

type SendEventOf<TActorRef> =
  NonNullable<TActorRef> extends {
    send: (event: infer TEvent) => void;
  }
    ? TEvent
    : never;

/**
 * The events an actor ref accepts with a `replyTo` token, without the token:
 * what `enq.ask(ref, event, ...)` accepts.
 *
 * @public
 */
export type AskableEventFromActorRef<TActorRef> =
  SendEventOf<TActorRef> extends infer TEvent
    ? TEvent extends { replyTo?: AnyReplyToken }
      ? 'replyTo' extends keyof TEvent
        ? Omit<TEvent, 'replyTo'>
        : never
      : never
    : never;

/**
 * The reply type an actor ref declares for the request event `TType`.
 *
 * @public
 */
export type ReplyFromActorRef<TActorRef, TType extends string> =
  Extract<SendEventOf<TActorRef>, { type: TType }> extends {
    replyTo?: ReplyToken<infer TReply>;
  }
    ? TReply
    : never;
