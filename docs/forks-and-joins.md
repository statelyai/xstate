---
title: Forks and joins
description: Enter several parallel regions at once and leave when every region is ready.
---

A fork enters several regions of a [parallel state](parallel-states.md) at chosen states. A join leaves a parallel state once every participating region is ready. They match the fork and join pseudostates in UML and the `<<fork>>` and `<<join>>` states in Mermaid.

```ts
import { createActor, createMachine } from 'xstate';

const orderMachine = createMachine({
  initial: 'cart',
  states: {
    cart: { on: { CHECKOUT: { target: 'begin' } } },
    begin: {
      type: 'fork',
      target: ['checkout.payment.card', 'checkout.stock.checking']
    },
    checkout: {
      type: 'parallel',
      on: { CANCEL: { target: 'cancelled' } },
      states: {
        payment: {
          initial: 'choosing',
          states: {
            choosing: { on: { CARD: { target: 'card' } } },
            card: { on: { PAID: { target: 'paid' } } },
            paid: {
              on: { REFUND: { target: 'card' } },
              always: { target: '#ready' }
            }
          }
        },
        stock: {
          initial: 'checking',
          states: {
            checking: { on: { RESERVED: { target: '#ready' } } }
          }
        }
      }
    },
    ready: { id: 'ready', type: 'join', target: 'shipping' },
    shipping: {},
    cancelled: {}
  }
});

const actor = createActor(orderMachine).start();
actor.send({ type: 'CHECKOUT' });
actor.getSnapshot().value;
// { checkout: { payment: 'card', stock: 'checking' } }

actor.send({ type: 'RESERVED' });
actor.getSnapshot().value;
// { checkout: { payment: 'card', stock: 'ready' } }

actor.send({ type: 'PAID' });
actor.getSnapshot().value;
// 'shipping'
```

The machine never rests in the fork or the join itself. Subscribers see the state after the fork's targets or the join's target are entered.

Declare forks and joins inside `states`. Neither can be the machine root.

## Forks

A fork declares `type: 'fork'` and a `target` array with one state in each region it enters. Regions that are not listed start at their `initial` state. The targets must be in different regions of the same parallel state, or machine creation throws.

A fork cannot itself be a region of a parallel state. Declare it beside the parallel state it enters.

A transition can also list the same targets directly. See [targeting several regions at once](parallel-states.md#targeting-several-regions-at-once). Use a fork when several transitions share the targets, or when the fork should appear in a diagram.

## Joins

A join declares `type: 'join'` and one `target`. Place it beside the parallel state, under the same parent. The target is entered once every participating region is ready.

The transition into the join decides what a region does while it waits.

| Transition into the join | While the region waits |
| --- | --- |
| `always` | The region stays in its state and still handles events. |
| `on`, `after`, `onDone` or another triggered transition | The region leaves its state and waits at the join. Its value is the key of the join. |

In the example, `paid` uses `always`. After `PAID`, the region stays in `paid` until stock is reserved, so `REFUND` still works. `checking` uses an event, so after `RESERVED` the value of `stock` is `'ready'`.

The actions and context updates of an `always` transition run when the join is taken, not when the region starts to wait. Those of a triggered transition run with its event. An `always` function that leads to a join must not read from an actor reference returned by `enq.spawn(...)`, because the actor does not exist until the join is taken. If it does, the region leaves its state and waits at the join.

Invocations declared on the region itself keep running while the region waits. They stop when the parallel state is left.

## Participating regions

Every region with a transition to the join participates. Other regions do not hold the join back, and are exited when it is taken.

Targets returned from a transition function are not known when the machine is created. List the regions that use them in `regions`.

```ts
ready: {
  id: 'ready',
  type: 'join',
  target: 'shipping',
  regions: ['payment', 'stock']
}
```

`regions` adds to the regions found from other transitions. Returning a join from a region that does not participate throws.

## Several joins

A parallel state can have several joins, such as one for success and one for failure. The join whose regions are all ready is taken. If more than one is ready, a join that every region has already reached comes first, then document order decides.

```ts
approved: { id: 'approved', type: 'join', target: 'publishing' },
rejected: { id: 'rejected', type: 'join', target: 'editing' }
```

A region that waits at one join after an event has left its state, so it does not count toward another join. A transition declared on the region itself can still move it to another join or back to one of its states, and the first join then loses that arrival. Use `always` when a region can satisfy more than one join, or handle an event on the parallel state to leave early.

Once every participating region has taken its transition to the join, the join is taken before any other `always` transition on the parallel state or inside it. Until then, a region that is held back by an `always` transition can still leave through another one.

## Joins and completion

A region that waits at a join is not done, so the `onDone` of the parallel state does not run. Use `onDone` when every region ends in a [final state](final-states.md). Use a join when only some regions matter, when regions should stay responsive while they wait, or when different combinations lead to different states.

A final state has no outgoing transitions. To join after a region completes, target the join from the `onDone` of the region.

```ts
payment: {
  initial: 'card',
  states: {
    card: { on: { PAID: { target: 'complete' } } },
    complete: { type: 'final' }
  },
  onDone: { target: '#ready' }
}
```

## Join rules

Machine creation throws when any of these rules is broken.

- At least two regions lead to the join, and all belong to the same parallel state.
- The join and the parallel state have the same parent.
- Each participating region has child states, and none of them has the same key as the join.
- A transition to a join has no other target.
- A join is not an `initial` state or a default history target.

Forks and joins accept `id`, `description`, `meta` and `order`. They cannot declare behavior such as `on`, `entry`, `invoke` or `states`.

A join can target a fork, a [choice state](choice-states.md), a [history state](history-states.md) or another join. A join nested inside a region can target a join beside the outer parallel state.

[Deep history](history-states.md) restores a region that was waiting when the parallel state was left another way. Once a join is taken, history records its waiting regions at their `initial` states, so restoring them does not take the join again.

## Persistence

A waiting region is part of the state value, so a [persisted snapshot](persistence.md) needs no extra field. Renaming a join changes the value of regions that wait at it, so treat its key like any other state key when you migrate snapshots.

The [Python and C# packages](https://github.com/statelyai/xstate) do not support forks and joins, so they reject machine JSON that contains them.

## TypeScript

The value of each region includes the keys of the joins beside its parallel state. In the example, `payment` is typed as `'choosing' | 'card' | 'paid' | 'ready'`. The keys of forks and joins are not included in the value of their parent.

## Forks and joins cheatsheet

```ts
begin: { type: 'fork', target: ['checkout.payment', 'checkout.stock'] }

ready: { id: 'ready', type: 'join', target: 'shipping' }

// stay in the state while waiting
paid: { always: { target: '#ready' } }

// leave the state and wait at the join
checking: { on: { RESERVED: { target: '#ready' } } }

// targets returned from functions
ready: { id: 'ready', type: 'join', target: 'shipping', regions: ['payment', 'stock'] }
```
