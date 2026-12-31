---
'xstate': patch
---

A generic machine can now update its context without changing states. Previously, TypeScript could report a missing target even when the event and context used the same type.

```ts
function editor<T extends object>(data: T) {
  return setup({
    schemas: {
      context: types<{ data: T }>(),
      events: { replace: types<{ data: T }>() }
    }
  }).createMachine({
    context: { data },
    initial: 'editing',
    states: {
      editing: {
        on: {
          replace: ({ event }) => ({ context: { data: event.data } })
        }
      }
    }
  });
}
```
