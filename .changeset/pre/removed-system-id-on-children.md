---
'xstate': patch
---

`invoke`, `spawn` and `enq.spawn` now reject the old `systemId` option. Previously, the child started without registering its name. Use `registryKey` to register it.

```ts
// Before
const oldOptions = { systemId: 'socket' };

// After
createMachine({
  invoke: { src: socket, registryKey: 'socket' }
});
```
