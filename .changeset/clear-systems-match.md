---
'xstate': minor
---

`system.createActor(machine)` now reports a type error when the machine was made with another `createSystem(...)` registry that the system does not satisfy. A machine can declare the actors it needs with types only:

```ts
const step = createSystem<{ model: typeof modelMachine }>()
  .setup()
  .createMachine({
    /* system.get('model') is typed */
  });

createSystem({ registry: { model: modelMachine } }).createActor(step); // ok
createSystem({ registry: { cart: cartMachine } }).createActor(step);
// Error: This machine needs a compatible 'model' in the system's registry.
```

Machines registered in `actors` are checked too. Systems without a declared registry are not checked.
