---
'xstate': patch
---

A transition whose domain narrows to an active atomic parallel region (such as a parallel state targeting one of its atomic regions without `reenter: true`) now conflicts with any transition in the same microstep that exits that region or targets it from another state (or with `reenter: true`). Previously, because such a transition has no active descendants to exit, it did not conflict with a descendant transition leaving the parallel state, so both ran and left the atomic region active without its parallel parent.
