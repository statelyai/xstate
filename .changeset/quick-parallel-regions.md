---
'xstate': patch
---

Machines with many parallel regions now process events faster. Selecting the transitions to take no longer does work that grows quadratically with the number of active regions.
