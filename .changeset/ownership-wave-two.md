---
'xstate': patch
---

Exiting a state no longer stops a spawned actor or another state's invocation that reused the original invocation's ID.
