---
'xstate': patch
'@xstate/solid': patch
---

Solid's `fromActorRef` and `useActor` update when an actor fails. Observing the snapshot leaves error handling to the parent or an explicit error subscriber.

```ts
const snapshot = fromActorRef(actor);
actor.send({ type: 'FAIL' });
// Previously, reading the snapshot could hide an unhandled error.
// The signal still updates, and the error reaches the parent.
snapshot().status; // 'error'
```
