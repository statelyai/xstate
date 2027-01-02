---
'xstate': patch
---

Stopping a machine or reaching its final state takes less time when many children are active. Each child still stops once.

```ts
// Before and after, use the same call to stop the parent and its children.
parent.stop();
```
