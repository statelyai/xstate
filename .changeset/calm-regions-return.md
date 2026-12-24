---
'xstate': patch
---

Transitions to a history state no longer enter states that are already active. For example, when a history state of a parallel state defaults to one region, that region now stays active and its invoked actors keep running, just as when the region is targeted directly. Previously its entry actions ran again, and a region with an invoked actor stopped the machine with an error.

A history state whose default is another history state now resolves the same way. That other history state no longer shows up in the snapshot value.

```ts
const machine = createMachine({
  type: 'parallel',
  on: { RESET: { target: '.hist' } },
  states: {
    player: {
      invoke: { src: playerLogic },
      initial: 'paused',
      states: { paused: {}, playing: {} }
    },
    volume: {},
    hist: { type: 'history', target: 'player' }
  }
});
```
