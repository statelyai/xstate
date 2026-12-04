---
"xstate": minor
---

Add experimental machine invariants and transition postconditions. Declare named checks in `invariants` at the machine root and return `ensures` from a transition function to check its before and after snapshots.

```ts
const machine = createMachine({
  context: { balance: 10 },
  invariants: {
    nonNegativeBalance: ({ snapshot }) => snapshot.context.balance >= 0
  },
  on: {
    debit: ({ context }) => ({
      context: { balance: context.balance - 1 },
      ensures: {
        debitsOne: ({ before, after }) =>
          after.context.balance === before.context.balance - 1
      }
    })
  }
});
```
