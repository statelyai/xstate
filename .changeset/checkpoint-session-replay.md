---
'xstate': patch
---

Durable checkpoints now preserve session numbering when you pin `executionId`. After a restart, a new invocation in the same slot can accept its recorded result and ignore an earlier invocation's result.
