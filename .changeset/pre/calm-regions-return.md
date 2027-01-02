---
'xstate': patch
---

When a history target resolves to an active region, the region keeps its invoked actors and its siblings keep their current states. This also works when one history state defaults to another.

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

const actor = createActor(machine).start();
actor.send({ type: 'RESET' });
// Before, entering player again could cause a duplicate actor ID error.
// Now player returns to paused and the same player actor keeps running.
```
