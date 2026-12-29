---
'xstate': patch
---

In machines created with `setup(...)`, an invoke `src` function can now return different actors without a type error. `input` is checked against every actor the function can return:

```ts
setup({
  schemas: { context: types<{ step: 'address' | 'payment' }>() },
  actors: { address: addressMachine, payment: paymentMachine }
}).createMachine({
  context: { step: 'address' },
  invoke: {
    src: ({ context }) => context.step
  }
});
```

A child whose `src` function returns registered logic, such as `({ actors }) => actors.payment`, can now be restored from a persisted snapshot. Previously only a function returning a registered key could.
