---
'@xstate/codemod': patch
---

The migration command now reports removed APIs and `systemId` options that need manual edits. It exits with code 2 when you need to review a call.

```ts
// Before
createActor(machine, { systemId: 'worker' });
// After
createActor(machine, { registryKey: 'worker' });
```
