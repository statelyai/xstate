---
'xstate': minor
---

`restoreActor()`, `snapshotSchema()` and the durable `restore()` accept `strict: true` to refuse a persisted snapshot that restoration would have to fill in: a missing region of an active parallel state, a short state value such as `{ active: {} }`, or a missing field that `getPersistedSnapshot()` always writes, such as `timers`. The `InvalidSnapshotError` names missing parts by their path, including those inside embedded machine children. Without the option, restoration stays as lenient as before.

```ts
const actor = restoreActor(checkoutMachine, persistedSnapshot, {
  strict: true
});
// A snapshot without the `delivery` region now fails with:
// Persisted snapshot for machine 'checkout' is missing 'value.delivery'.

const schema = snapshotSchema(checkoutMachine, { strict: true });

const [state, effects] = execution.restore(checkpoint, { strict: true });
```
