---
'@xstate/store-svelte': patch
---

`useSelector` now delivers changes made while a subscriber is handling the initial value, such as an event sent from that first callback.

```ts
useSelector(store, (s) => s.context.status).subscribe((status) => {
  if (status === 'idle') store.trigger.start();
});
```
