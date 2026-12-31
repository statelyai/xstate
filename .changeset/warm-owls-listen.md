---
'@xstate/store-svelte': patch
---

Svelte subscribers now receive updates triggered by their first callback. Previously, the selector could miss the change from 0 to 1.

```ts
const count = useSelector(store, (s) => s.context.count);
const unsubscribe = count.subscribe((value) => {
  console.log(value);
  if (value === 0) store.trigger.inc();
});
// Before, this logged 0. Now it logs 0 and 1.
```
