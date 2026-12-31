---
'@xstate/store': patch
---

If a broadcast triggers a failed storage read, the store now calls `onError`. Previously, the rejected promise went unhandled.

```ts
const synced = store.with(
  persist({
    name: 'counter',
    storage: createBroadcastStorage(storage),
    onError: (error) => console.error(error)
  })
);
const unsubscribe = subscribeToBroadcastStorage(synced);
```
