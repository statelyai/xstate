---
'xstate': patch
---

When a transition replaces a timer, the replacement keeps its own deadline. Previously, a retry could use the first timer's deadline and inspection could report the replacement twice.

```ts
const machine = createMachine({
  on: {
    GO: (_, enq) => {
      enq.raise({ type: 'FIRST' }, { id: 'shared', delay: 100 });
      enq.raise({ type: 'SECOND' }, { id: 'shared', delay: 5000 });
    }
  }
});
// Only SECOND remains pending, with a delay of 5000 ms.
```
