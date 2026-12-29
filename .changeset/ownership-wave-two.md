---
'xstate': patch
---

In a running actor, exiting a state no longer stops a spawned actor or another state's invocation that reused the original invocation's ID. Stop the replacement before reentering the state or use a different ID to avoid a duplicate ID error. Restored snapshots retain their previous behavior.
