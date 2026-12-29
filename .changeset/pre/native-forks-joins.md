---
'xstate': minor
---

Added `type: 'fork'` and `type: 'join'` states.

A fork enters several regions of a parallel state at chosen states. A join leaves the parallel state once every participating region is ready. Only transition objects can target a join, not functions.

```ts
const machine = createMachine({
  initial: 'begin',
  states: {
    begin: {
      type: 'fork',
      target: ['checkout.payment.card', 'checkout.stock.checking']
    },
    checkout: {
      type: 'parallel',
      states: {
        payment: {
          initial: 'card',
          states: {
            card: { on: { PAID: { target: 'paid' } } },
            // Stays in `paid` and handles `REFUND` until stock is reserved
            paid: {
              on: { REFUND: { target: 'card' } },
              always: { target: '#ready' }
            }
          }
        },
        stock: {
          initial: 'checking',
          states: {
            // Leaves `checking` and waits at the join
            checking: { on: { RESERVED: { target: '#ready' } } }
          }
        }
      }
    },
    ready: { id: 'ready', type: 'join', target: 'shipping' },
    shipping: {}
  }
});
```
