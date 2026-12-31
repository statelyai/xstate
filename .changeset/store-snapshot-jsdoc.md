---
'@xstate/store': patch
---

Hover over a store snapshot property to see what it contains and how it changes.

```ts
const snapshot = store.getSnapshot();
snapshot.context; // Current store data
snapshot.status; // 'active' for a store created from a config
```
