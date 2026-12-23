---
'xstate': patch
---

State names are now looked up by own key only. A transition target, initial state or state value that names a property inherited from `Object.prototype`, such as `toString` or `constructor`, now fails with the usual "does not exist" or "not found" error instead of being accepted:

```ts
createMachine({
  initial: 'a',
  states: { a: { on: { GO: { target: 'toString' } } } }
});
// Error: Invalid transition definition for state node 'a':
// Child state 'toString' does not exist on ''
// (before, the machine was created and GO left the actor in 'a')
```

Restoring a persisted snapshot whose state value has such a key, like `{ active: { toString: {} } }`, now fails with `InvalidSnapshotError`.
