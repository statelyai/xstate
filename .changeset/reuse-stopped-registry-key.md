---
'xstate': patch
---

Fix restarting a child actor with the same `registryKey` in a single transition. A parent can call `enq.stop(ref)` followed by `enq.spawn(logic, { registryKey })` without the registry reporting a duplicate actor. This also allows the replacement to register its own descendants under keys used by the stopped subtree. Only keys actually claimed by the replacement are transferred. If a synchronous effect interrupts the restart and the parent recovers, unfinished child lifecycle effects are reconciled with the recovered snapshot. Stopping an unstarted replacement also releases its allocated descendants.
