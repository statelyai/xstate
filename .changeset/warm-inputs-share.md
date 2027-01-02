---
'xstate': minor
---

Invoke `input` functions can now read registered actors through `system`. TypeScript checks the registry keys when you use `createSystem(...).setup(...)`.

```ts
const system = createSystem({ registry: { cart: cartMachine } });

const machine = system.setup({ actors: { pricing } }).createMachine({
  invoke: [
    { src: cartMachine, registryKey: 'cart' },
    {
      src: 'pricing',
      input: ({ system }) => ({
        total: system.get('cart')?.getSnapshot().context.total ?? 0
      })
    }
  ]
});
```

The pricing actor reads the cart’s initial total. If you list pricing first, the cart has no snapshot yet. `system.get('cart')` returns `undefined`, so pricing receives `0`.
