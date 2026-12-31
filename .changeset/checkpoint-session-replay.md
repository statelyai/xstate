---
'xstate': patch
---

Durable checkpoints preserve child sessions when you pin `executionId`. Previously a restart could renumber a finished child and discard its queued reply.

```ts
// Both hosts use the same executionId.
const saved = execution.checkpoint(snapshot);
const [restored] = restartedExecution.restore(saved);
// The parent accepts the queued reply and ignores replies from replaced children.
```
