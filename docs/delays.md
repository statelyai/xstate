---
title: Delays
description: Configure delayed transitions and delayed events.
---

Use `after` for a transition that occurs after a state has been active for a duration.

```ts
loading: { after: { 5_000: { target: 'timedOut' } } }
```

The timer is scheduled after the state's `entry` function and its queued actions, and is canceled when the state is exited.

Cancellation affects timers already scheduled when it runs. An `enq.cancel(...)` in `entry` runs before that state's `after` timer is scheduled. To cancel an active state timer, exit the state, or enqueue cancellation from a later event handler with the timer's event: `enq.cancel({ event: { type: 'xstate.after', stateId: 'machine.waiting', delay: 1000 } })`. `after` and `timeout` timers have no `id`.

## Named delays

```ts
const appSetup = setup({ delays: { retryDelay: 1_000 } });
```

Delay functions read context after the state's `entry` function has updated it.

```ts
const machine = setup({
  delays: { d: ({ context }) => context.ms }
}).createMachine({
  context: { ms: 0 },
  initial: 'waiting',
  states: {
    waiting: {
      entry: () => ({ context: { ms: 300 } }),
      after: { d: { target: 'done' } }
    },
    done: {}
  }
});
```

The delay above is 300ms. It is computed once on each entry to `waiting`; later context updates do not reschedule the timer.

## Duration formats

A delay is a number of milliseconds, a shorthand duration such as `'250ms'`, `'60m'`, or `'1h10m10s'`, or an ISO 8601 duration such as `'PT1M30S'`, `'PT2H'`, or `'P1D'`.

Write shorthand as one or more number and unit pairs. Use each unit at most once, in descending order (`h`, `m`, `s`, `ms`), with no whitespace or signs. The final pair may contain a decimal, as in `'0.5h'` or `'1m0.5s'`. Use lowercase units. Single seconds and integer millisecond durations also accept uppercase units and surrounding whitespace.

```ts
loading: { after: { '1h10m10s': { target: 'timedOut' } } }
```

A string is looked up in the configured delays first, and parsed as a duration only when no delay of that name exists.

For named delay values in saved JSON or SCXML configurations, use milliseconds as a number or an ISO 8601 string such as `'PT5M'`. Compound shorthand is supported in `after` keys.

The default clock schedules delays longer than 2,147,483,647 milliseconds (about 24.8 days) in smaller intervals. Exiting a state cancels its built-in `after` and `timeout` timers. Delayed events created with `enq.raise` remain pending across state exit. Cancel them with `enq.cancel`, or stop the actor. A [custom clock](create-actor.md#custom-clocks) receives the full delay.

## Delayed events

```ts
enq.raise({ type: 'search' }, { delay: 300, id: 'debounce' });
enq.cancel('debounce');
```

Use delayed transitions for behavior tied to the current state. Use delayed events when another transition may replace or cancel the pending event.

## `after` and `timeout`

`after` schedules a transition at a point in time after a state is entered. A state [`timeout`](timeouts.md) expresses a deadline for the work the state represents and takes its `onTimeout` transition when it expires. Both timers can be used on the same state, and both are canceled when the state is exited. Invocations and async logic accept a `timeout` as well; an invoke `timeout` must be a number of milliseconds, while async logic also accepts duration strings.

Common examples include:

- moving a notification from `visible` to `hidden` after five seconds
- waiting before retrying a failed request
- debouncing search input by canceling the previous delayed event

## Persistence

With the default clock, saving a running actor and restoring it preserves each timer's original deadline, including downtime. Pause/resume and full-delay restart require explicit application behavior. Clocks exposing `now()`, including `SimulatedClock`, restart the declared delay on ordinary actor restoration. See [Persist timers](persistence.md#persist-timers) for the policies, clock limitations and complete examples.

## TypeScript

Named delay references are checked against configured delay sources.

## Delays cheatsheet

```ts
after: { 1000: { target: 'next' } }
enq.raise(event, { delay: 1000, id: 'timer' });
enq.cancel('timer');
```
