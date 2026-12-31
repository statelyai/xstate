---
"@xstate/store": patch
---

`store.can` now reports when a store with `undoRedo` or `persist` refuses an event. Previously, it could return `true` even when there was nothing to undo.

```ts
const counter = createStore({
  context: { count: 0 },
  on: { inc: (ctx) => ({ count: ctx.count + 1 }) }
}).with(undoRedo());

counter.can.undo(); // false
counter.trigger.inc();
counter.can.undo(); // true
```
