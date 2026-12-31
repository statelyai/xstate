---
'@xstate/store': patch
---

A delayed storage read no longer replaces a newer edit. When another tab saves, a pending write no longer echoes the same snapshot back to that tab.

```ts
const loading = rehydrateStore(store);
store.trigger.inc();
await loading;
// Previously an older snapshot could undo the increment.
```
