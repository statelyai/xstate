---
'@xstate/store': patch
---

`persist` with `strategy: 'event'` no longer loses changes made before the store hydrates from empty asynchronous storage. Previously, the live store kept them, but they were missing after a reload.

```ts
const store = createStore({
  context: { count: 0 },
  on: { inc: (context) => ({ count: context.count + 1 }) }
}).with(persist({ name: 'counter', storage: asyncStorage, strategy: 'event' }));

store.trigger.inc();
await rehydrateStore(store); // nothing stored yet
store.trigger.inc();
// After a reload, `count` is now 2 instead of 1
```
