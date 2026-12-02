import { assertEvent, InspectionEvent } from '../src';

describe('assertEvent generics', () => {
  it('narrows a non-generic event the same way as before', () => {
    function handle(event: InspectionEvent) {
      assertEvent(event, '@xstate.transition');
      event.event satisfies { type: string };
    }
  });

  it('narrows an event behind a generic type parameter (#5448)', () => {
    // This previously failed to compile: TS couldn't resolve the asserted
    // type for a generic `TEvent`, so every property access on `event`
    // after the assertion errored with "Property '...' does not exist".
    function handle<TEvent extends InspectionEvent>(event: TEvent) {
      assertEvent(event, '@xstate.transition');
      event.type satisfies '@xstate.transition';
      event.event satisfies { type: string };
    }
  });

  it('excludes properties that only exist on other members of the generic union', () => {
    // Guards against a fix that widens the assertion instead of narrowing it
    // correctly: `parentRef` exists on the `@xstate.actor` variant, but not on
    // the one asserted here, so it must still be a type error.
    function handle<TEvent extends InspectionEvent>(event: TEvent) {
      assertEvent(event, '@xstate.transition');
      // @ts-expect-error `parentRef` only exists on `@xstate.actor`
      event.parentRef;
    }
  });

  it('still rejects an invalid descriptor for a generic type parameter', () => {
    // The compile-time descriptor-validity check must still work when
    // `TEvent` is generic - this is what stops `assertEvent(event, 'typo')`
    // from silently compiling.
    function handle<TEvent extends InspectionEvent>(event: TEvent) {
      // @ts-expect-error
      assertEvent(event, 'not-a-real-descriptor');
    }
  });
});

describe('assertEvent with union-typed `type` fields', () => {
  type Events =
    | { type: 'a' | 'b'; value: string }
    | { type: 'c'; count: number };

  it('narrows a concrete event whose `type` is a union of literals', () => {
    // Regression guard: `{ type: 'a' | 'b' }` is not assignable to
    // `{ type: 'a' }`, so an assertion based on plain assignability collapsed
    // this member to `never` and `event.value` failed with "Property 'value'
    // does not exist on type 'never'". It must still narrow via the matched
    // descriptor `'a'`.
    function handle(event: Events) {
      assertEvent(event, 'a');
      event.value satisfies string;
    }
  });

  it('narrows a generic event whose `type` is a union of literals', () => {
    function handle<TEvent extends Events>(event: TEvent) {
      assertEvent(event, 'a');
      event.value satisfies string;
    }
  });

  it('excludes properties from union members that do not match (concrete)', () => {
    function handle(event: Events) {
      assertEvent(event, 'a');
      // @ts-expect-error `count` only exists on the `{ type: 'c' }` member
      event.count;
    }
  });

  it('excludes properties from union members that do not match (generic)', () => {
    function handle<TEvent extends Events>(event: TEvent) {
      assertEvent(event, 'a');
      // @ts-expect-error `count` only exists on the `{ type: 'c' }` member
      event.count;
    }
  });

  it('still rejects an invalid descriptor for a union-typed `type` field', () => {
    function handleConcrete(event: Events) {
      // @ts-expect-error
      assertEvent(event, 'not-a-real-descriptor');
    }
    function handleGeneric<TEvent extends Events>(event: TEvent) {
      // @ts-expect-error
      assertEvent(event, 'not-a-real-descriptor');
    }
  });
});

describe('assertEvent with a catch-all event union', () => {
  type Events =
    | { type: string; raw: unknown }
    | { type: 'greet'; message: string };

  it('narrows a concrete catch-all union to the matching literal member', () => {
    function handle(event: Events) {
      assertEvent(event, 'greet');
      event.message satisfies string;
      // @ts-expect-error `raw` only exists on the catch-all member
      event.raw;
    }
  });

  it('does not expose a member payload for a generic catch-all union', () => {
    // For `TEvent` = the whole union the assertion leaves only the literal
    // member; for `TEvent` = the catch-all member alone it may leave an event
    // without `message`. Neither payload is safe for every `TEvent`.
    function handle<TEvent extends Events>(event: TEvent) {
      assertEvent(event, 'greet');
      // @ts-expect-error `message` is not guaranteed for every `TEvent`
      event.message;
      // @ts-expect-error `raw` is not guaranteed for every `TEvent`
      event.raw;
    }
  });

  it('falls back to the catch-all member when no literal matches', () => {
    function handle(event: Events) {
      assertEvent(event, 'other');
      event.raw satisfies unknown;
      // @ts-expect-error `message` only exists on the literal member
      event.message;
    }
  });

  it('narrows a concrete catch-all union to the catch-all member for a `string` descriptor', () => {
    function handle(event: Events, descriptor: string) {
      assertEvent(event, descriptor);
      event.raw satisfies unknown;
      // @ts-expect-error `message` only exists on the literal member
      event.message;
    }
  });

  it('falls back to the catch-all member when no literal member is assignable', () => {
    // `{ type: 'a' | 'b' }` is not assignable to the descriptor `'a'`.
    function handle(
      event: { type: string; raw: unknown } | { type: 'a' | 'b'; value: string }
    ) {
      assertEvent(event, 'a');
      event.raw satisfies unknown;
      // @ts-expect-error `value` only exists on the literal member
      event.value;
    }
  });
});

describe('assertEvent with a template-literal event member', () => {
  type Events =
    | { type: `greet.${string}`; raw: unknown }
    | { type: 'greet.hello'; message: string };

  it('keeps the template-literal member for a concrete event', () => {
    // A `greet.${string}` event may have the type `greet.hello` without `message`,
    // so neither payload is guaranteed after the assertion.
    function handle(event: Events) {
      assertEvent(event, 'greet.hello');
      event.type satisfies `greet.${string}`;
      // @ts-expect-error `raw` only exists on the template-literal member
      event.raw;
      // @ts-expect-error `message` is not guaranteed
      event.message;
    }
  });

  it('keeps the template-literal member for a generic event', () => {
    function handle<TEvent extends Events>(event: TEvent) {
      assertEvent(event, 'greet.hello');
      // @ts-expect-error `raw` only exists on the template-literal member
      event.raw;
      // @ts-expect-error `message` is not guaranteed
      event.message;
    }
  });
});

describe('assertEvent with overlapping template-literal event members', () => {
  type Events =
    | { type: `greet.${string}.hello`; message: string }
    | { type: `greet.good.${string}`; raw: unknown };

  it('requires a payload check for a template descriptor in generic code', () => {
    function handle<TEvent extends Events>(
      event: TEvent,
      descriptor: `greet.${string}.hello`
    ) {
      assertEvent(event, descriptor);
      // @ts-expect-error a matching event can carry raw instead
      event.message;
      return 'message' in event && typeof event.message === 'string'
        ? event.message.length
        : undefined;
    }

    expect(
      handle({ type: 'greet.good.hello', raw: null }, 'greet.good.hello')
    ).toBeUndefined();
    expect(
      handle({ type: 'greet.good.hello', message: 'hello' }, 'greet.good.hello')
    ).toBe(5);
  });

  it('requires a payload check for a template descriptor on a concrete union', () => {
    function handle(event: Events, descriptor: `greet.${string}.hello`) {
      assertEvent(event, descriptor);
      // @ts-expect-error a matching event can carry raw instead
      event.message;
      return 'message' in event ? event.message.length : undefined;
    }
    expect(
      handle({ type: 'greet.good.hello', raw: null }, 'greet.good.hello')
    ).toBeUndefined();
  });
});

it('keeps the bare prefix when asserting a generic wildcard event', () => {
  type Events =
    | { type: 'greet'; prefix: true }
    | { type: `greet.${string}`; raw: string };

  function handle<TEvent extends Events>(event: TEvent) {
    assertEvent(event, 'greet.*');
    // @ts-expect-error A bare `greet` event has no raw payload.
    event.raw;
    return 'raw' in event && typeof event.raw === 'string'
      ? event.raw.length
      : undefined;
  }

  expect(handle({ type: 'greet', prefix: true })).toBeUndefined();
  expect(handle({ type: 'greet.hello', raw: 'hello' })).toBe(5);
});

describe('assertEvent with an array of descriptors', () => {
  type Events =
    | { type: `greet.${string}`; raw: unknown }
    | { type: 'leave'; message: string }
    | { type: 'other'; count: number };

  it('narrows a generic event for a single descriptor', () => {
    function handle<TEvent extends Events>(event: TEvent) {
      assertEvent(event, 'leave');
      event.message satisfies string;
    }
  });

  it('does not expose a payload for a generic event with several descriptors', () => {
    // A `greet.${string}` event can have the type `greet.hello` without `message`.
    function handle<TEvent extends Events>(event: TEvent) {
      assertEvent(event, ['greet.hello', 'leave']);
      // @ts-expect-error a matching greet event has no `message`
      event.message;
    }
  });
});
