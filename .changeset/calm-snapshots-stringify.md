---
'xstate': patch
---

`JSON.stringify(snapshot)` no longer throws `Converting circular structure to JSON` after a machine has recorded history. `snapshot.toJSON()` now represents `historyValue` as state IDs, like `actor.getPersistedSnapshot()`.
