---
'xstate': patch
---

Child actors are now stopped when their parent machine errors because an action or a guard throws. Previously, invoked and spawned actors kept running, and calling `actor.stop()` afterwards did not stop them.

```ts
const machine = createMachine({
  invoke: {
    src: fromCallback(() => {
      const socket = new WebSocket(url);
      return () => socket.close(); // now runs when the action below throws
    })
  },
  on: {
    message: {
      actions: () => {
        throw new Error('Invalid message');
      }
    }
  }
});
```
