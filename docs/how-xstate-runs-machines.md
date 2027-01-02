---
title: How XState runs your machine
description: What happens between sending an event and observing the next snapshot.
---

When an actor receives an event, XState selects transitions, resolves the next snapshot, executes queued effects, and notifies subscribers.

## Transitions are pure

When an event arrives, XState calls the matching transition function. The function computes what should change and returns it. Put external effects in `enq(...)` so XState can defer them until it accepts the transition.

```ts
on: {
  submit: ({ context }, enq) => {
    enq(() => analytics.track('submitted'));
    return { target: 'submitting', context: { ...context, attempts: context.attempts + 1 } };
  }
}
```

The function passed to `enq` runs after XState resolves the snapshot. If a transition needs a result from an external service, invoke the service and handle its completion in a later transition.

Selection records ordinary enqueue calls, including calls inside `try` blocks, without executing their effects. An effect-only transition is enabled even when it returns `undefined`. XState reuses that result when it applies the selected transition.

`enq.spawn(...)`, `enq.listen(...)`, and `enq.subscribeTo(...)` return actor refs. Selection stops at these calls without initializing an actor. An accepted transition runs again with real refs, so `enq.spawn(...).getSnapshot().context` remains available during execution. These calls and direct parent sends still use an internal selection abort. Catching that abort does not discard their effects, but the transition function can run again. Keep transition calculations free of external effects, and use `enq(...)` to schedule those effects.

A losing transition and `snapshot.can(...)` do not execute queued effects or initialize spawned actors. An enqueue handle expires when its callback exits, including when the callback throws. Keep enqueue calls synchronous and inside that callback.

Because transitions are pure, XState can calculate the next snapshot without an actor. [`transition(...)`](utilities.md) does this, so a test can compute a next snapshot directly. Restoring a [persisted snapshot](persistence.md) does not replay effects either.

## One event, one snapshot

Processing one event can involve several internal steps: the event's own transition, then any [`always`](transitions.md) transitions or [choice states](choice-states.md) the new state triggers, repeated until the machine settles. These internal steps are called microsteps. Observers never see them individually.

```text
event received
  → transition function runs (pure, effects queued)
  → always / choice resolution runs until stable
  → one new snapshot is produced
  → queued effects execute, in order
  → subscribers are notified
```

The number of microsteps one event may take is unbounded by default. In development builds, a macrostep that passes 1000 microsteps logs a warning once per machine, naming the actor, the event and the last five states visited. A cycle of `always` transitions or raised events never reaches a stable state, so it runs until the process stops it.

Set `maxIterations` to bound the macrostep. A macrostep that exceeds the bound throws an `InfiniteTransitionError` with the same details, and the actor's status becomes `'error'`:

```ts
const machine = createMachine({
  options: { maxIterations: 5000 },
  // ...
});
```

An actor's subscribers receive one snapshot after the machine settles. If a `submit` transition enters a state with an enabled `always` transition, subscribers see the state reached after both transitions.

## When effects run

Queued effects execute after the next snapshot is resolved, in the order they were enqueued. By the time an effect runs:

- `actor.getSnapshot()` already returns the new snapshot
- spawned and invoked child actors for the new state exist
- the effect still runs even if the state it was queued in has already been exited

If a synchronous queued effect throws while the actor starts or during an event transition and a state `onError` recovers, XState reconciles unfinished child lifecycle effects and timers with the recovered snapshot. It stops removed children and schedules the timers that the recovered snapshot still contains, including delayed `enq.raise` and `enq.sendTo` events. After the synchronous recovery effects finish, it starts pending children retained by recovery. If a custom runtime’s `stopActor` throws synchronously before stopping a child, XState stops the child locally and passes the original error to `onError`. Stopping an unstarted child also releases its allocated descendants without starting them. Other queued effects after the failure are skipped.

Events raised with `enq.raise(...)` are processed before the actor handles the next external event. Events emitted with `enq.emit(...)` reach [`actor.on(...)`](emitted-events.md) handlers after the transition is applied, so a handler that reads the snapshot sees the state the transition produced.

## Which transition runs

When an event arrives, the deepest active state gets the first chance to handle it. If it has no matching transition, or its transition function returns `undefined` without calling `enq`, the event bubbles up through its ancestors. A child can define an event as `undefined` to stop the search along that branch. Wildcards such as `pointer.*` and `*` only match when no exact transition matches at that state.

In a [parallel state](parallel-states.md), the search starts independently from each active leaf. A leaf can select a shared ancestor's transition while another leaf selects a transition in its own region.

An event with no matching transition anywhere is ignored: no state change and no effects. Subscribers are still notified once, with the same snapshot object as before, so a reference check is enough to skip re-rendering.

## Why this design

- A pure transition test can calculate the next snapshot from a snapshot and an event.
- Leaving a state stops its invoked actors. Callback actors can release resources in their cleanup functions.
- Restoring a persisted snapshot skips historical entry effects. [Durable steps](actor-logic.md) can reuse recorded results.
- [Inspection](inspection.md) exposes the event, resulting snapshot, and microsteps for each transition.

## Next steps

- [Transitions](transitions.md) for the full transition reference.
- [Actions](actions.md) for everything `enq` can queue.
- [Testing](testing.md) for asserting on snapshots and pure transition results.
