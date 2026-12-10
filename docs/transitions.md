---
title: Transitions
description: Configure event, delayed, eventless and completion transitions.
---

A transition describes how a state responds to an event.

```ts
idle: { on: { start: { target: 'active' } } }
```

## Transition properties

<!-- transition config properties from packages/core/src/types.v6.ts -->

| Property | Description |
| --- | --- |
| `target` | Target state or states: a sibling key, a `.`-separated path, a `.child` descendant, or a `#id` (a state's whole explicit or implicit id; see [target by id](#target-by-id)). Escape a literal dot in a key as `\\.`. |
| `matches` | Event payload that must match. |
| `context` | Context patch or mapper. |
| `input` | Input for the target state. |
| `reenter` | Re-enter the source state when targeting it. |
| `meta` | Per-transition metadata. |
| `description` | Human-readable description. |
| `to` | Transition function in an object, for example to attach a `description`. |

Use `schemas.transitionMeta` to type transition metadata separately from state
metadata. If omitted, transition metadata uses `schemas.meta`.

```ts
schemas: {
  meta: z.object({ label: z.string() }),
  transitionMeta: z.object({ trackingId: z.number() })
}
```

There is no `guard` property. Conditions live inside the transition function, which returns `undefined` to decline the event and allow parent fallback. Return `reject([...])` to consume the event with typed reasons. See [rejections](rejections.md). Check the condition before calling `enq`: a function that calls `enq` is taken even if it returns `undefined`. See [guards](guards.md).

A targetless transition can update context and run effects without leaving the current state. It does not run exit or entry behavior, even with `reenter: true`. Specify a target and set `reenter: true` when a self-transition should run exit and entry behavior again.

```ts
on: {
  rename: ({ context, event }) => ({
    context: { ...context, name: event.name }
  }),
  restart: { target: 'active', reenter: true }
}
```

## Target by id

A `#` target names one state by its id. The text after `#` is matched exactly against the state ids and is never split into a path. A state's id is its explicit `id`, or else its implicit id: the path from the root joined by `.`, prefixed by the machine `id` when there is one.

When a descendant targets the machine root by id without `reenter: true`, the root remains active and its invocations keep running. The root's initial transition resets its descendants and supplies `initial.input` to the new states. Use `reenter: true` to run the root's exit and entry effects and restart its invocations.

Targeting the machine root by id is specific to XState. The top-level [`<scxml>` element](https://www.w3.org/TR/scxml/#scxml) is a document wrapper. In SCXML, a transition from a descendant to its named compound ancestor exits and re-enters that ancestor.

```ts
const machine = createMachine({
  id: 'shop',
  initial: 'browsing',
  states: {
    browsing: {
      on: {
        edit: { target: '#flow' },
        review: { target: '#shop.wizard.review' }
      }
    },
    wizard: {
      id: 'flow',
      initial: 'details',
      states: { details: {}, review: {} }
    }
  }
});
```

`#flow` targets `wizard` by its explicit id. `#shop.wizard.review` targets `review` by its implicit id. `#flow.review` is not a valid target: no state has the id `flow.review`, and an id is not combined with a relative path. Creating the machine with it throws:

```
No state has id "flow.review". Use "#shop.wizard.review", or give that state an id.
```

Only an id followed by a path fails. Any whole id is a valid target, including an explicit id that contains dots: `id: 'checkout.v2'` is targeted as `#checkout.v2`, without escaping. Key segments in implicit ids keep their `\\.` escapes (`#shop.foo\\.bar`).

## Transition functions

See [transition functions and graph analysis](transition-functions.md) for why functions preserve type narrowing, how to keep destinations visible and the limits of static extraction.

To attach a description or match event payload fields, put the transition
function under `to`. The `matches` object is typed against the incoming event.
The function receives the same typed arguments and its result follows the same
context and target rules as a function written directly on the event. Put
`target`, `context`, and `reenter` in the function result, not on the wrapper;
the runtime does not apply those static wrapper settings. For a target state
that takes input, the wrapper's `input` supplies a default when the function
result omits `input`.

```ts
submit: {
  description: 'Submit valid data',
  to: ({ context }) => {
    if (!context.valid) return;
    return { target: 'submitting' };
  }
}
```

```ts
submit: ({ context, event }, enq) => {
  if (!context.valid) return;
  enq(() => console.log('Submitted', event));
  return {
    target: 'submitting',
    context: { ...context, submittedAt: event.submittedAt }
  };
}
```

Pass `submittedAt` in the event from the caller. Reading wall time or randomness inside a transition makes replay nondeterministic; see [durable execution](durable-execution.md#determinism-constraints).

Returning `undefined` prevents the transition, unless the function already called `enq`: any `enq` call selects the transition, which then runs as a targetless transition with the queued effects. That is why the example returns before enqueuing.

Transition functions must be synchronous. A transition function that returns a promise throws an execution error, which a state `onError` can recover. Move async work into an invoked or spawned actor, or into an effect enqueued with `enq(...)`. The `enq` handle is only valid while the function runs: calling `enq.*` after the function returned throws in development and does nothing in production.

`always` runs without an external event. `after` runs after a delay. `onDone`, `onError` and `onTimeout` handle actor outcomes.

When an `after` timer, state timeout, or delayed `enq.raise(...)` becomes due, the delayed event is processed before `always` is reevaluated. Eventless transitions then settle before immediately raised events are processed. Timer bookkeeping does not itself run `always`: a delayed `enq.sendTo(...)` delivers its event without reevaluating eventless transitions in the sender. If the sender is also the recipient, it processes the delivered event and then reevaluates `always`.

If an `always` condition depends only on context updated through transitions, it is reevaluated during those updates and cannot become enabled silently while the machine waits. This also applies to observable values whose updates reach the machine as events and update context. The timer ordering issue concerns conditions that read outside mutable values or depend on the current event. `always` does not poll outside values for changes.

Use targetless transitions for edits that keep a form on the same step. Use re-entering transitions to restart a timer, subscription or invoked request.

Put shared transitions on a parent state. Setting a child's event handler to `undefined` stops the search for that event along that branch. In a [parallel state](parallel-states.md), another active leaf can still select the parent transition. Wildcards such as `pointer.*` match an event family when no exact transition matches.

```ts
on: {
  'pointer.*': { target: 'tracking' },
  '*': { target: 'unexpectedEvent' }
}
```

### Postconditions

Return an experimental `ensures` map alongside the context patch or target.
Each named synchronous predicate receives `{ before, after, event }`. The
snapshots expose `context`, `value`, and `status`. Use immutable context updates
to preserve the values available through `before`.

```ts
withdraw: ({ context, event }) => ({
  context: { balance: context.balance - event.amount },
  ensures: {
    debitsExactAmount: ({ before, after, event }) =>
      after.context.balance === before.context.balance - event.amount
  }
})
```

XState checks these predicates only when it takes the transition. A rejected
transition has no postconditions to evaluate, even if a parallel region accepts
the event. Transitions taken together in a parallel microstep share its before
and after snapshots. The after snapshot includes exit and entry updates. Later
eventless or raised-event microsteps have their own snapshots.

A failed postcondition raises `ContractViolationError` with the assertion name
and source state ID. A pure transition throws. A live actor reports the error
without committing the candidate snapshot or running that event's queued
effects. Use [machine invariants](configuration.md#machine-invariants) for
conditions that must hold after the machine settles.

## Match event payloads

Internal lifecycle events use stable category types and carry the identity of what produced them:

| Event type | Identity |
| --- | --- |
| `xstate.done.actor` | `actorId`, `sessionId` |
| `xstate.error.actor` | `actorId`, `sessionId` |
| `xstate.timeout.actor` | `actorId`, `sessionId` |
| `xstate.done.state` | `stateId` |
| `xstate.after` | `stateId`, `delay` |
| `xstate.timeout.state` | `stateId` |

Use `matches` to select one payload of an event type:

```ts
on: {
  'xstate.done.actor': {
    matches: { actorId: 'job' },
    target: 'complete'
  }
}
```

`matches` is a shallow partial pattern over the event's payload, compared by identity, so use it with primitive values. It is checked before the transition function runs. It works on any event, not only lifecycle events. `onDone`, `onError`, `onTimeout` and `after` set `matches` for you, which is how each one selects its own actor or state.

## One transition per event

Transition arrays are not accepted by the authoring APIs. An event maps to a single transition. Return a target from a transition function to choose among several, and use `matches` to select a payload. Serialized transition arrays are still accepted by `machineFromJSON(...)`.

```ts
on: {
  submit: ({ context }) =>
    context.role === 'admin'
      ? { target: 'adminReview' }
      : { target: 'standardReview' }
}
```

## Unhandled events

An event is unhandled when no transition in the active states, including wildcard transitions, handles it. A transition function that returns `undefined` and enqueues nothing does not handle the event. An unhandled event leaves the actor unchanged.

The pure `transition(logic, snapshot, event)` API returns the same snapshot object and no effects for an unhandled event. A handled event always returns a new snapshot object, even when a transition function returns `{}`. Use `isUnhandled(...)` to check:

```ts
import { isUnhandled, transition } from 'xstate';

const result = transition(machine, snapshot, event);
if (isUnhandled(snapshot, result)) {
  // no transition handled `event`
}
```

A running actor reports an unhandled event through the `onUnhandledEvent` option of `createActor(...)`. In the [inspection](inspection.md) stream, the `@xstate.transition` event for an unhandled event carries the unchanged snapshot reference. In development, an actor without an `onUnhandledEvent` callback logs one warning per event type for that actor. For `xstate.route`, it logs one warning per destination for that actor. Reserved lifecycle and timer events delivered by actors, and actor stop events, are not reported. Ordinary sends of reserved lifecycle events are rejected as [dead letters](systems.md#dead-letters). Other unhandled events are reported even when their names start with `xstate.`, including obsolete names such as `xstate.done.actor.save`.

## TypeScript

Transition targets are checked against authored state paths. Event schemas narrow `event` inside transition functions.

## Transitions cheatsheet

```ts
on: { submit: { target: 'loading' } }
on: { rename: ({ context, event }) => ({ context: { ...context, name: event.name } }) }
on: { cancel: undefined }
always: { target: 'ready' }
after: { 1000: { target: 'idle' } }
on: { 'xstate.done.actor': { matches: { actorId: 'job' }, target: 'done' } }
onDone: { target: 'success' }
onError: { target: 'failure' }
on: { edit: { target: '#flow' } } // whole explicit or implicit id
```
