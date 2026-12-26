---
'xstate': patch
---

`invoke` configs and `spawn(...)` / `enq.spawn(...)` options now throw on the removed `systemId` option, like `createActor(...)` does. Before, the child actor started without being registered. Use `registryKey` instead:

```ts
createMachine({
  invoke: { src: socket, registryKey: 'socket' },
  entry: (_, enq) => {
    enq.spawn(logger, { registryKey: 'logger' });
  }
});
```
