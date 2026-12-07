import { AnyActorSystem } from '../system.ts';
import {
  ActorLogic,
  ActorRefFrom,
  AnyActorRef,
  EventObject,
  Snapshot
} from '../types';
import type { TransitionRejection } from '../rejections.ts';
import { addRejectionListener } from '../createActor.ts';
import { createAttachedLogic } from './attached.ts';

/** @public */
export type SubscriptionSnapshot = Snapshot<undefined> & {
  input: SubscriptionInput<any, any, any, any>;
};

/** @public */
export interface SubscriptionMappers<
  TSnapshot extends Snapshot<unknown>,
  TOutput,
  TMappedEvent extends EventObject
> {
  snapshot?: (snapshot: TSnapshot) => TMappedEvent;
  done?: (output: TOutput) => TMappedEvent;
  error?: (error: unknown) => TMappedEvent;
  rejected?: (
    rejections: readonly TransitionRejection<EventObject>[],
    event: EventObject
  ) => TMappedEvent;
}

/** @public */
export interface SubscriptionInput<
  TSnapshot extends Snapshot<unknown>,
  TOutput,
  TMappedEvent extends EventObject,
  TMappers extends SubscriptionMappers<TSnapshot, TOutput, TMappedEvent>
> {
  actor: AnyActorRef;
  mappers: TMappers;
}

/** @public */
export type SubscriptionActorLogic<
  TSnapshot extends Snapshot<unknown> = Snapshot<unknown>,
  TOutput = unknown,
  TMappedEvent extends EventObject = EventObject
> = ActorLogic<
  SubscriptionSnapshot,
  EventObject,
  SubscriptionInput<
    TSnapshot,
    TOutput,
    TMappedEvent,
    SubscriptionMappers<TSnapshot, TOutput, TMappedEvent>
  >,
  AnyActorSystem,
  EventObject
>;

/** @public */
export type SubscriptionActorRef<
  TSnapshot extends Snapshot<unknown> = Snapshot<unknown>,
  TOutput = unknown,
  TMappedEvent extends EventObject = EventObject
> = ActorRefFrom<SubscriptionActorLogic<TSnapshot, TOutput, TMappedEvent>>;

/**
 * Creates actor logic for subscribing to lifecycle events (done/error/snapshot)
 * from another actor. Used internally by `enq.subscribeTo()`.
 *
 * @public
 */
export function createSubscriptionLogic<
  TSnapshot extends Snapshot<unknown> = Snapshot<unknown>,
  TOutput = unknown,
  TMappedEvent extends EventObject = EventObject
>(): SubscriptionActorLogic<TSnapshot, TOutput, TMappedEvent> {
  return createAttachedLogic(({ actor, mappers }, relay) => {
    const { done, error, snapshot: onSnapshot, rejected } = mappers;
    const stopRejections = rejected
      ? addRejectionListener(actor, (event, rejections) =>
          relay(() => rejected(rejections, event))
        )
      : undefined;
    const subscription = actor.subscribe({
      next: (s: TSnapshot) => {
        if (s.status === 'done') {
          if (done) relay(() => done(s.output as TOutput));
        } else if (s.status === 'error') {
          if (error) relay(() => error(s.error));
        } else if (s.status === 'active' && onSnapshot) {
          relay(() => onSnapshot(s));
        }
      },
      error: (err: unknown) => {
        if (error) relay(() => error(err));
      }
    });
    return stopRejections
      ? {
          unsubscribe: () => {
            stopRejections();
            subscription.unsubscribe();
          }
        }
      : subscription;
  }, '@xstate.subscription');
}

/** @internal The logic of helper actors created by `enq.subscribeTo()`. */
export const subscriptionLogic = /* #__PURE__ */ createSubscriptionLogic();
