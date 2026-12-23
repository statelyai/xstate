---
'xstate': patch
---

Fix restarting a child actor with the same `registryKey` in a single transition. A parent can call `enq.stop(ref)` followed by `enq.spawn(logic, { registryKey })` without the registry reporting a duplicate actor.
