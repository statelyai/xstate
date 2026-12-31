---
'xstate': patch
---

Saving an actor with an active `enq.listen`, `enq.subscribeTo` or `enq.ask` helper now reports E84. Previously, restoring the snapshot silently lost the helper. Stop the helper or wait for the request to finish before saving.

```ts
// STOP_LISTENING calls enq.stop on the stored listener reference.
actor.send({ type: 'STOP_LISTENING' });
const saved = actor.getPersistedSnapshot();
```
