---
'xstate': patch
---

Durable checkpoints now preserve active embedded child sessions and future session numbering when you pin `executionId`. After a restart, a replacement job can accept its recorded result and ignore a late result from the previous job.
