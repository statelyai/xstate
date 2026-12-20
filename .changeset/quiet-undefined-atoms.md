---
'@xstate/store': patch
---

Atoms, computed atoms, and store selections whose value is `undefined` no longer notify subscribers when an update leaves the value `undefined`. A custom `compare` option is now also called when the previous value is `undefined`.

```ts
const store = createStore({
  context: { count: 0, selectedId: undefined as string | undefined },
  on: {
    increment: (context) => ({ ...context, count: context.count + 1 })
  }
});

store.select((context) => context.selectedId).subscribe(console.log);

store.trigger.increment(); // no longer logs `undefined`
```
