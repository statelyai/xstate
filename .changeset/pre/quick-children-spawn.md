---
'xstate': patch
---

Spawning many children in a single transition is faster. Each spawned child used to copy all of the children spawned before it, so spawning 1,000 children took more than twice as long as it does now.
