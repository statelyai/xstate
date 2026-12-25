---
'@xstate/store': patch
---

`undoRedo` and `reset` now use the right starting state when applied after `persist`. Before, they read the saved value again, so `undo` could add to a count and `reset` did nothing.

```ts
const store = createStore({
  context: { count: 0 },
  on: { inc: (ctx) => ({ count: ctx.count + 1 }) }
})
  .with(persist({ name: 'count' }))
  .with(undoRedo());
```

`undo` now goes back towards the state the store loaded, and `reset` restores the `context` passed to `createStore`.

When `persist` loads newer state later, for example with `rehydrateStore` or after another tab writes, `undo` goes back to that state. Loading state is not an undo step. It clears the undo history from before, unless the loaded state is the same as the current one.
