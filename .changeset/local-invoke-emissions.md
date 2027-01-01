---
'xstate': minor
---

Handle events from local invoked actors with `invoke.onEmit`. Restoring the parent reconnects these handlers before the child starts without replaying parent entry actions.

```ts
invoke: {
  src: 'ticker',
  onEmit: {
    tick: ({ event }) => ({ context: { count: event.count } })
  }
}
```
