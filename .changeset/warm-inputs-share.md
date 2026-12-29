---
'xstate': minor
---

Invoke `input` functions now receive the actor `system`. Its registry is typed when the machine comes from `createSystem(...).setup(...)`:

```ts
const system = createSystem({ registry: { cart: cartMachine } });

const machine = system.setup({ actors: { pricing } }).createMachine({
  invoke: {
    src: 'pricing',
    input: ({ system }) => ({
      total: system.get('cart')?.getSnapshot().context.total ?? 0
    })
  }
});
```
