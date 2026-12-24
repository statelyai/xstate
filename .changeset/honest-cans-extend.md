---
"@xstate/store": patch
---

`store.can` now returns `false` for events that aren't allowed when the store uses `undoRedo` or `persist`. Before, it returned `true` for every event after either extension was added. `store.can.undo()` and `store.can.redo()` are now also `false` when there's nothing to undo or redo and `persist` comes after `undoRedo`.

```ts
const store = createStore({
  context: { count: 0 },
  on: {
    inc: (ctx) => (ctx.count < 1 ? { count: ctx.count + 1 } : undefined),
  },
}).with(undoRedo());

store.trigger.inc();
store.can.inc(); // false
```
