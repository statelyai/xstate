---
'@xstate/effect': patch
---

An external `stop()` on an actor created with `createEffectActor` now stops the whole local child tree at once, including grandchildren, also while a durable operation is pending.
