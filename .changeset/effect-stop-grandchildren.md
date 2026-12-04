---
'@xstate/effect': patch
---

An external `stop()` on an actor created with `createEffectActor` now stops all local descendants at once, even while a durable operation is pending. This includes descendants restored from a snapshot.
