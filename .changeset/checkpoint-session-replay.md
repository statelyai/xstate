---
'xstate': patch
---

Durable checkpoints now preserve embedded child sessions and future session numbering when you pin `executionId`. After a restart, the parent can accept a finished child's reply from the host mailbox and ignore a late reply from an earlier job in the same slot.
