---
'xstate': patch
---

An invoke `src` function can now choose between actors registered with `setup(...)`. Previously, returning different keys could cause a type error. TypeScript checks `input` against every actor the function can return.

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
