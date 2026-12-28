---
'xstate': patch
---

`machineFromJSON()` now looks up guard, action, actor, delay and evaluator names by own key only. A name that only exists on `Object.prototype`, such as `toString` or `constructor`, now fails with the usual "Missing … source" error instead of being accepted:

```ts
machineFromJSON({
  initial: 'idle',
  states: {
    idle: { on: { GO: { target: 'done', guard: { type: 'toString' } } } },
    done: {}
  }
});
// Error: Missing guard source "toString"
// (before, the machine was created and GO went to 'done')
```
