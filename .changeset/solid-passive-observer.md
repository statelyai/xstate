---
'xstate': patch
'@xstate/solid': patch
---

Solid's `fromActorRef` and `useActor` update when an actor fails. Observing the snapshot leaves error handling to the parent or an explicit error subscriber.

```ts
const snapshot = fromActorRef(actor);
actor.send({ type: 'FAIL' });
// Previously the signal could stay active. It now reflects the failure.
snapshot().status; // 'error'
```
