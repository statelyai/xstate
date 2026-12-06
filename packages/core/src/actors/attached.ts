import { XSTATE_STOP } from '../constants.ts';
import { systemLogicMetadata } from '../systemLogicMetadata.ts';
import type {
  AnyActor,
  EventObject,
  Snapshot,
  Subscription
} from '../types.ts';
import { createSendToEffect } from '../transitionActions.ts';

const subscriptions = /* #__PURE__ */ new WeakMap<AnyActor, Subscription>();
export const XSTATE_ATTACHED_FORWARD = 'xstate.attached.forward';

/**
 * Internal factory for actor logic that attaches to another actor on start
 * (`enq.listen()` / `enq.subscribeTo()`) and detaches when stopped.
 */
export function createAttachedLogic(
  attach: (
    input: any,
    relay: (getEvent: () => EventObject) => void
  ) => Subscription | undefined,
  id?: string
): any {
  const initialTransition = (input: unknown) =>
    [
      { status: 'active', output: undefined, error: undefined, input },
      []
    ] as const;

  const logic = {
    id,
    start: (state: any, { self, system }: any) => {
      const target = state.input.actor;
      if (!target || target.getSnapshot().status === 'stopped') {
        return;
      }
      const subscription = attach(state.input, (getEvent) => {
        if (self.getSnapshot().status !== 'stopped' && self._parent) {
          system._relay(self, self, {
            type: XSTATE_ATTACHED_FORWARD,
            event: getEvent()
          });
        }
      });
      if (!subscription) {
        return;
      }
      let parentSub: Subscription | undefined;
      let done = false;
      const unsubscribe = () => {
        if (!done) {
          done = true;
          subscription.unsubscribe();
          parentSub?.unsubscribe();
        }
      };
      if (self._parent) {
        parentSub = self._parent.subscribe({
          complete: unsubscribe,
          error: unsubscribe
        });
      }
      subscriptions.set(self, { unsubscribe });
    },
    transition: (state: any, event: EventObject, scope: any) => {
      const self: AnyActor = scope.self;
      if (event.type === XSTATE_ATTACHED_FORWARD) {
        return [
          state,
          state.status === 'active' && self._parent
            ? [
                createSendToEffect(
                  scope,
                  self._parent,
                  (event as EventObject & { event: EventObject }).event
                )
              ]
            : []
        ];
      }
      if (event.type === XSTATE_STOP) {
        subscriptions.get(self)?.unsubscribe();
        subscriptions.delete(self);
        return [{ ...state, status: 'stopped', error: undefined }, []];
      }
      return [state, []];
    },
    initialTransition,
    getInitialSnapshot: (_: unknown, input: unknown) =>
      initialTransition(input)[0],
    getPersistedSnapshot: (snapshot: Snapshot<unknown>) => snapshot,
    restoreSnapshot: (snapshot: Snapshot<unknown>) => snapshot,
    isInternalEventType: (eventType: string) =>
      eventType === XSTATE_ATTACHED_FORWARD
  };
  Object.defineProperty(logic, systemLogicMetadata, { value: { kind: id } });
  return logic;
}
