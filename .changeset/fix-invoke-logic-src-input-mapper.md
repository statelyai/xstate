---
'xstate': patch
---

Preserve contextual return typing for `invoke.input` mappers when `invoke.src` is a registered actor logic value alongside `onDone`:

```ts
const validate = createAsyncLogic({
  run: async ({ input }: { input: { type: 'VALIDATE'; id: string } }) => ({
    ok: input.id.length > 0
  })
});

const s = setup({ actors: { validate } });

s.createMachine({
  initial: 'a',
  states: {
    a: {
      invoke: {
        src: validate,
        input: () => ({ type: 'VALIDATE', id: 'x' }),
        onDone: ({ event }) => ({ target: 'b' })
      }
    },
    b: {}
  }
});
```
