---
'xstate': patch
---

Only declared state names count as targets. Previously, a name such as `toString` could match an inherited property and leave the actor in the wrong state. Restoring an undeclared state now reports `InvalidSnapshotError`.

```ts
createMachine({
  initial: 'idle',
  states: { idle: { on: { GO: { target: 'toString' } } } }
});
// Before, GO left the actor idle.
// Now machine creation fails because no state named toString exists.
```
