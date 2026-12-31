---
'xstate': patch
---

When you restore an actor with the default clock, overdue timers now run in deadline order. Previously, a later deadline could run first if you scheduled it first.

```ts
// Both deadlines have passed. The reminder was due before the expiry.
const actor = restoreActor(machine, saved).start();
// Before, the actor could expire before sending the reminder.
// Now it handles the reminder first.
```
