import type {
  AnyActorLogic,
  AnyEventObject,
  ExecutableEffect,
  Snapshot
} from './types.ts';

/** @experimental */
export type ActorValidationBoundary =
  | 'input'
  | 'event'
  | 'context'
  | 'state.input'
  | 'state.context'
  | 'emitted'
  | 'reply'
  | 'output'
  | 'child';

/** @experimental */
export type ActorValidationEventOrigin = 'external' | 'actor' | 'raised';

/** @experimental */
export type ActorValidationRequest =
  | {
      kind: 'input';
      logic: AnyActorLogic;
      input: unknown;
    }
  | {
      kind: 'event';
      logic: AnyActorLogic;
      event: AnyEventObject;
      eventOrigin: Exclude<ActorValidationEventOrigin, 'raised'>;
    }
  | {
      kind: 'result';
      logic: AnyActorLogic;
      snapshot: Snapshot<unknown>;
      effects: readonly ExecutableEffect[];
    };

/**
 * Runtime schema validator installed on actor logic.
 *
 * @experimental
 */
export interface ActorLogicValidator {
  check(request: ActorValidationRequest): Error | undefined;
}
