---
'xstate': patch
---

The bundled docs add a guide to versioning machines and migrating persisted snapshots between versions, with either the machine's `migrate` option or `machineVersions()`:

```ts
const checkoutVersions = machineVersions([checkoutV1, checkoutV2]);
const snapshot = await checkoutVersions.migrateSnapshot(stored, {
  to: '2',
  migrations: {
    '1': (snapshot) => ({
      ...snapshot,
      value: snapshot.value === 'payment' ? 'paying' : 'cart',
      context: { quantity: snapshot.context.count, coupon: null }
    })
  }
});
```
