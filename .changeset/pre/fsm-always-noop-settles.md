---
"xstate": patch
---

In `xstate/fsm`, a literal `always` transition with no target or with its own state as the target now throws a configuration error. Remove the transition or use an `always` function that returns `undefined` when it should stop.

```ts
createFSM({
  context: { ready: false },
  initial: 'idle',
  states: {
    idle: {
      always: ({ context }) =>
        context.ready ? undefined : { context: { ready: true } }
    }
  }
});
```
