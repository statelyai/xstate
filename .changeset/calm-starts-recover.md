---
'xstate': patch
---

When a state's `onError` recovers from a queued effect that throws, the actor now runs the timers and children that its snapshot still contains. Previously, `after`, `timeout` and delayed events queued after the failing effect never fired. If the effect threw while the actor started, its invoked and spawned children never ran either.

```ts
const machine = createMachine({
  initial: 'loading',
  states: {
    loading: {
      entry: (_, enq) => {
        enq(() => analytics.track('loading')); // throws
      },
      invoke: { src: loadData, onDone: { target: 'ready' } },
      after: { 5_000: { target: 'timedOut' } },
      onError: () => ({})
    },
    ready: {},
    timedOut: {}
  }
});

// Before, the actor stayed in `loading`. Now `loadData` runs,
// and the actor moves to `timedOut` if it takes longer than 5 seconds.
createActor(machine).start();
```
