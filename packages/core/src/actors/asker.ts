import {
  ActorStoppedError,
  AskTimeoutError,
  EventRejectedError,
  getInactiveAskTargetError,
  onAskUnstartedStop,
  validateReply,
  type AnyReplyToken,
  type ReplyEvent
} from '../ask.ts';
import { XSTATE_STOP } from '../constants.ts';
import { systemLogicMetadata } from '../systemLogicMetadata.ts';
import {
  createSendToEffect,
  createTerminationEffect
} from '../transitionActions.ts';
import type {
  AnyActor,
  AnyEventObject,
  EventObject,
  Snapshot,
  Subscription
} from '../types.ts';

/** @public */
export interface AskerInput {
  actor: AnyActor;
  event: AnyEventObject;
  reply: (reply: any) => EventObject;
  error?: (error: Error) => EventObject;
  timeout?: number;
}

/** @public */
export type AskerSnapshot = Snapshot<undefined> & {
  input: AskerInput;
  /** Whether the request was sent; a restored asker does not send it again. */
  sent: boolean;
};

const SENT = 'xstate.ask.sent';
const FAILED = 'xstate.ask.failed';
const cleanups = /* #__PURE__ */ new WeakMap<AnyActor, Subscription>();

function release(self: AnyActor) {
  cleanups.get(self)?.unsubscribe();
  cleanups.delete(self);
}

// Qualified by the execution id: helper addresses are parent/id paths, which
// repeat across executions and across systems.
function requestIdOf(self: AnyActor, system: any): string {
  return `${system?._identity?.executionId ?? ''}:${self.address}`;
}

function finish(
  scope: any,
  state: AskerSnapshot,
  event: EventObject | undefined
) {
  const self: AnyActor = scope.self;
  release(self);
  const done = {
    ...state,
    status: 'done' as const,
    error: undefined
  };
  return [
    done,
    [
      ...(event && self._parent
        ? [createSendToEffect(scope, self._parent, event)]
        : []),
      createTerminationEffect(scope, done)
    ]
  ] as const;
}

/**
 * The logic of helper actors created by `enq.ask()`: sends one request with a
 * reply token addressed to itself, then maps the reply (or a failure) into an
 * event for its parent and finishes. Like Akka's `context.ask`, the temporary
 * actor keeps the asker's own transitions pure.
 *
 * @internal
 */
export const askerLogic: any = /* #__PURE__ */ (() => {
  const initialTransition = (input: AskerInput) =>
    [
      {
        status: 'active',
        output: undefined,
        error: undefined,
        input,
        sent: false
      } as AskerSnapshot,
      []
    ] as const;

  const logic = {
    id: '@xstate.asker',
    start: (state: AskerSnapshot, { self, system }: any) => {
      const { actor, event, timeout } = state.input;
      const fail = (error: Error) =>
        system._relay(self, self, { type: FAILED, error });
      let snapshot:
        | {
            status?: string;
            error?: unknown;
            check?: (event: AnyEventObject) => any;
          }
        | undefined;
      try {
        snapshot = actor?.getSnapshot();
      } catch (error) {
        fail(error as Error);
        return;
      }
      const inactiveError = getInactiveAskTargetError(actor, event, snapshot);
      if (inactiveError) {
        fail(inactiveError);
        return;
      }
      const subs: Subscription[] = [];
      cleanups.set(self, {
        unsubscribe: () => subs.forEach((s) => s.unsubscribe())
      });
      subs.push(
        actor.subscribe({
          error: (err: unknown) =>
            fail(new ActorStoppedError(event, { cause: err })),
          complete: () => fail(new ActorStoppedError(event))
        })
      );
      // The helper is not one of the parent's snapshot children, so it stops
      // itself when the parent stops, finishes or fails.
      const parent: AnyActor | undefined = self._parent;
      if (parent) {
        const release = () => {
          cleanups.get(self)?.unsubscribe();
          cleanups.delete(self);
          self._stop?.();
        };
        subs.push(parent.subscribe({ complete: release, error: release }));
      }
      // Rejects before observers complete when a target that never started is stopped.
      const onUnstartedStop = () => fail(new ActorStoppedError(event));
      subs.push(onAskUnstartedStop(actor, onUnstartedStop));
      if (timeout !== undefined) {
        const id = system._clock.setTimeout(
          () => fail(new AskTimeoutError(event, timeout)),
          timeout
        );
        subs.push({ unsubscribe: () => system._clock.clearTimeout(id) });
      }
      // The reply is addressed within the target's system. When the target
      // belongs to another system, this helper registers there as an ask
      // receiver under a system-qualified address.
      const targetSystem = actor.system;
      const requestId = requestIdOf(self, system);
      let replyAddress: string = self.address;
      if (targetSystem && targetSystem !== system) {
        replyAddress = `xstate.ask.${system._identity?.executionId ?? ''}:${self.address}`;
        const receivers: Map<string, AnyActor> = (targetSystem._askReceivers ??=
          new Map());
        receivers.set(replyAddress, self);
        subs.push({ unsubscribe: () => receivers.delete(replyAddress) });
      }
      // A request refused at the target's delivery boundary (for example by
      // event validation) is a dead letter there, not a transition.
      if (targetSystem?.onRejectedEvent) {
        subs.push(
          targetSystem.onRejectedEvent((rejection: any) => {
            if (rejection.event?.replyTo?.requestId === requestId) {
              fail(
                new EventRejectedError(event, undefined, {
                  cause: rejection.error
                })
              );
            }
          })
        );
      }
      if (state.sent) {
        return;
      }
      const replyTo: AnyReplyToken = {
        '@actor': replyAddress,
        requestId,
        requestType: event.type
      };
      const request = { ...event, replyTo };
      let check: any;
      try {
        check = snapshot?.check?.(request);
      } catch (error) {
        fail(error as Error);
        return;
      }
      if (check && check.status !== 'accepted') {
        fail(
          new EventRejectedError(
            event,
            check.status === 'unhandled'
              ? undefined
              : check.rejections.flatMap((r: any) => r.reasons)
          )
        );
        return;
      }
      system._relay(self, self, { type: SENT });
      system._relay(self, actor, request);
    },
    transition: (state: AskerSnapshot, event: AnyEventObject, scope: any) => {
      if (event.type === XSTATE_STOP) {
        cleanups.get(scope.self)?.unsubscribe();
        cleanups.delete(scope.self);
        return [{ ...state, status: 'stopped', error: undefined }, []];
      }
      if (state.status !== 'active') {
        return [state, []];
      }
      if (event.type === SENT) {
        return [{ ...state, sent: true }, []];
      }
      if (event.type === FAILED) {
        release(scope.self);
        return finish(scope, state, state.input.error?.(event.error));
      }
      if (
        event.type === 'xstate.reply' &&
        (event as ReplyEvent).requestId ===
          requestIdOf(scope.self, scope.system)
      ) {
        // Released before the mapper runs, so a throwing mapper leaks nothing.
        release(scope.self);
        const invalid = validateReply(state.input.actor, event as ReplyEvent);
        return finish(
          scope,
          state,
          invalid
            ? state.input.error?.(invalid)
            : state.input.reply((event as ReplyEvent).value)
        );
      }
      return [state, []];
    },
    initialTransition,
    getInitialSnapshot: (_: unknown, input: AskerInput) =>
      initialTransition(input)[0],
    getPersistedSnapshot: (snapshot: Snapshot<unknown>) => snapshot,
    restoreSnapshot: (snapshot: Snapshot<unknown>) => snapshot,
    isInternalEventType: (eventType: string) =>
      eventType === SENT || eventType === FAILED
  };
  Object.defineProperty(logic, systemLogicMetadata, {
    value: { kind: '@xstate.asker' }
  });
  return logic;
})();
