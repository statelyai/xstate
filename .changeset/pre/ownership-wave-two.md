---
'xstate': patch
---

Exiting a state no longer stops another state's actor when it reuses an invocation ID. Stop the replacement before reentering a state that needs the same ID.

```ts
const replacement = actor.getSnapshot().children.slot;
actor.send({ type: 'leave' }); // Exit the original owner.
// Previously this stopped the replacement. It now stays active.
replacement.getSnapshot().status; // 'active'
```
