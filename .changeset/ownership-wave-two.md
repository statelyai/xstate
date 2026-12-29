---
'xstate': patch
---

In a running actor, exiting a state no longer stops a spawned actor or another state's invocation that reused the original invocation's ID. Restored snapshots retain their previous behavior.
