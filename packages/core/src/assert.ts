import isDevelopment from '#is-development';
import {
  EventDescriptor,
  EventObject,
  ExtractEvent,
  NormalizeDescriptor
} from './types.ts';
import { matchesEventDescriptor, toArray } from './utils.ts';
import { xstateError } from './xstateError.ts';

// `AssertedEvent` keeps the narrowing `ExtractEvent` gives concrete event types
// and adds a branch that also resolves when `TEvent` is an unresolved generic
// type parameter, e.g.:
//
// function example<T extends SomeEventUnion>(event: T) {
//   assertEvent(event, 'someType');
//   event.someProp; // previously a type error; now narrows correctly
// }
//
// `ExtractEvent` nests a `TEvent['type']` check inside its distribution over
// `TEvent`, which TypeScript leaves opaque while `TEvent` is still generic.
// Matching `{ type: infer TType }` and testing the fresh `TType` parameter
// resolves independently of that distribution. The test mirrors
// `EventDescriptorMatches`: `true` is the check type so a member whose `type`
// is itself a union (e.g. `'a' | 'b'`) still matches a descriptor for one of
// its constituents, and the descriptor is also tested against `TType`, so a
// member like `{ type: 'greet.${string}' }` is kept for `'greet.hello'`.
//
// Catch-all unions keep the existing ExtractEvent behavior. Open descriptors
// keep every event type that can overlap, including a wildcard's bare prefix.
// Exact descriptors use the supplemental narrowing when specified alone.
type IsUnion<TType, TComparison = TType> = TType extends TComparison
  ? [TComparison] extends [TType]
    ? false
    : true
  : never;

// An open string type creates an index signature instead of required keys.
type OpenString<TType extends string> = TType extends unknown
  ? {} extends Record<TType, unknown>
    ? TType
    : never
  : never;

type PossiblyMatchingEvent<
  TEvent extends EventObject,
  TNormalizedDescriptor extends string
> = TEvent extends { type: infer TType extends string }
  ? [TType & TNormalizedDescriptor] extends [never]
    ? never
    : TEvent
  : never;

type AssertedEvent<
  TEvent extends EventObject,
  TDescriptor extends EventDescriptor<TEvent>,
  TNormalizedDescriptor extends string = NormalizeDescriptor<TDescriptor>
> =
  | ExtractEvent<TEvent, TDescriptor>
  | (string extends TEvent['type']
      ? never
      : [OpenString<TNormalizedDescriptor>] extends [never]
        ? IsUnion<TDescriptor> extends true
          ? never
          : TEvent extends { type: infer TType extends string }
            ? true extends
                | (TType extends TNormalizedDescriptor ? true : false)
                | (TNormalizedDescriptor extends TType ? true : false)
              ? TEvent
              : never
            : never
        : PossiblyMatchingEvent<TEvent, TNormalizedDescriptor>);

/**
 * Asserts that the given event object is of the specified type or types. Throws
 * an error if the event object is not of the specified types.
 *
 * @example
 *
 * ```ts
 * // ...
 * entry: ({ event }) => {
 *   assertEvent(event, 'doNothing');
 *   // event is { type: 'doNothing' }
 * },
 * // ...
 * exit: ({ event }) => {
 *   assertEvent(event, 'greet');
 *   // event is { type: 'greet'; message: string }
 *
 *   assertEvent(event, ['greet', 'notify']);
 *   // event is { type: 'greet'; message: string }
 *   // or { type: 'notify'; message: string; level: 'info' | 'error' }
 * },
 * ```
 * @public
 */
export function assertEvent<
  TEvent extends EventObject,
  TAssertedDescriptor extends EventDescriptor<TEvent>
>(
  event: TEvent,
  type: TAssertedDescriptor | readonly TAssertedDescriptor[]
): asserts event is AssertedEvent<TEvent, TAssertedDescriptor> {
  const types = toArray(type);

  const matches = types.some((descriptor) =>
    matchesEventDescriptor(event.type, descriptor as string)
  );

  if (!matches) {
    throw new Error(
      isDevelopment
        ? `Expected event ${JSON.stringify(event)} to have ${
            types.length === 1
              ? `type matching "${types[0]}"`
              : `one of types matching "${types.join('", "')}"`
          }`
        : xstateError(74, event.type, types.join(', '))
    );
  }
}
