---
'xstate': minor
---

TypeScript now checks that `system.createActor(machine)` provides the registry keys and actor types the machine needs. Previously, a machine that reads `model` could run in a system that declared only `cart`.

```ts
const step = createSystem<{ model: typeof modelMachine }>()
  .setup()
  .createMachine({
    entry: ({ system }) => {
      system?.get('model');
    }
  });

createSystem({ registry: { model: modelMachine } }).createActor(step); // ok
createSystem({ registry: { cart: cartMachine } }).createActor(step);
// Error: This machine needs a compatible 'model' in the system's registry.
```

Machines registered in `actors` are checked too. Systems without a declared registry are not checked.
