---
'@xstate/store': patch
---

`persist` now restores context values that were set to `undefined`. Previously they were dropped from storage, so a cleared value came back as the initial value after a reload, and stayed set in other tabs that use `subscribeToBroadcastStorage`.

```ts
const store = createStore({
  context: { filter: 'all' as string | undefined },
  on: { clear: () => ({ filter: undefined }) }
}).with(persist({ name: 'filters' }));

store.trigger.clear();
// Before the fix, reloading reset filter to 'all'.
// Now, filter stays undefined after a reload.
```
