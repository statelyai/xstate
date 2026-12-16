---
title: Utilities
description: Work with actors, snapshots and state values.
---

| Utility | Purpose |
| --- | --- |
| `waitFor(actor, predicate)` | Wait for a matching snapshot. |
| `toPromise(actor)` | Resolve with an actor's output. |
| `initialTransition(logic, input?)` | Get `[snapshot, actions]` for the initial transition without starting an actor. |
| `transition(logic, snapshot, event)` | Calculate `[nextSnapshot, actions]` for an event. |
| `initialSystemTransition(systemLogic, options?)` | Initialize a pure system snapshot; experimental. |
| `systemTransition(systemLogic, snapshot, actorPath, event)` | Settle macrosteps and messages in a system snapshot; experimental. |
| `advanceSystemTime(systemLogic, snapshot, { time })` | Process system timers through an absolute deadline; experimental. |
| `mapState(...)` | Collect `{ stateNode, result }` for each matching active node. Walk from each leaf to its ancestors, visiting shared parents once. |
| `SimulatedClock` | Control time in tests. |
| `getStateNodes(machine.root, snapshot.value)` | List the state nodes a state value represents, from the root down to each active leaf. |
| `isBuiltInExecutableEffect(effect)` | Check whether an effect from `transition(...)` is a built-in effect, such as a spawn, send or cancel, rather than a custom action or an emitted event. |
| `describeExecutableEffect(effect)` | Get a JSON-serializable descriptor of an effect: actor refs become `{ '@actor': address }` and actor logic becomes its source key. Use it to log or store effects; experimental. |
| `getDescendantStateNodes(stateNode)` | From `xstate/graph`: list every state node nested under a state node. |

```ts
const finalSnapshot = await waitFor(actor, (snapshot) =>
  snapshot.matches('complete')
);
```

Use `initialTransition(...)` and `transition(...)` for pure calculations. They do not start actors or run effects; the returned actions describe the effects that an actor would execute. Use `SimulatedClock` to test delays without waiting for real time.

For pure calculations across children, messages and timers, use the experimental
[system transition APIs](system-transitions.md). Each returns `[snapshot, externalEffects]`
and completes macrosteps without running external effects.

For example, a route loader can calculate an initial view without starting a long-lived actor. A timeout test can advance a simulated clock to the retry state.

## Wait for a state or for completion

`waitFor` checks the current snapshot first. Give it a timeout in milliseconds when the event you need may never arrive. A timeout rejects the wait and leaves the actor running. Pass an `AbortSignal` to cancel the wait when its caller goes away.

```ts
import { createActor, createMachine, toPromise, waitFor } from 'xstate';

const job = createMachine({
  initial: 'queued',
  states: {
    queued: { on: { start: { target: 'running' } } },
    running: { on: { finish: { target: 'done' } } },
    done: { type: 'final' }
  },
  output: () => 'report.csv'
});
const actor = createActor(job).start();
const running = waitFor(actor, (s) => s.matches('running'), { timeout: 1000 });
actor.send({ type: 'start' });
console.log((await running).value); // 'running'

const result = toPromise(actor);
actor.send({ type: 'finish' });
console.log(await result); // 'report.csv'
```

## Inspect a transition calculation

`getNextTransitions(snapshot)` lists candidate transitions on active states and their ancestors, including guarded transitions whose conditions may fail. Check a particular payload with `snapshot.can(event)`.

Use `getInitialMicrosteps(machine, input?)` for startup or `getMicrosteps(machine, snapshot, event)` for one event. Each step contains a snapshot, queued effects, and the transitions taken. The initial entry step has an empty transition list. These functions let you see intermediate states without executing effects.

## Utilities cheatsheet

```ts
await waitFor(actor, predicate);
await toPromise(actor);
const [initialSnapshot, initialActions] = initialTransition(logic, input);
const [nextSnapshot, actions] = transition(logic, snapshot, event);
```
