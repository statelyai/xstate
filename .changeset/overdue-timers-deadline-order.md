---
'xstate': patch
---

Restoring an actor with several overdue timers now delivers them earliest deadline first, not in the order they were scheduled.
