---
'xstate': patch
---

`getPersistedSnapshot()` now keeps a child actor whose invoke id is `__proto__`, instead of dropping it from the persisted children. Restoring such a snapshot brings the child back as with any other id.
