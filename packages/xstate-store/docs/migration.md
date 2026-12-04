---
title: Migration
description: Update applications for the current XState Store API.
---

Upgrade the package, then update one store at a time.

```bash
npm install @xstate/store@alpha
```

Check these areas:

- Transition functions return the complete next context.
- Effects use the transition enqueue argument.
- Framework selectors use packages such as `@xstate/store-react`.
- Persistence and undo imports use their extension entry points.
- Tests send public events instead of changing context directly.
- In Store 5, change `fromStore` imports to `@xstate/store/xstate` and install XState v6. With XState v5, use `@xstate/store@4`.

## Preserve fields when migrating a transition

A Store handler returns the next context directly. Include the fields that must survive the event.

```ts
import { createStore } from '@xstate/store';

const cart = createStore({
  context: { currency: 'USD', quantity: 1 },
  on: {
    add: (context, event: { quantity: number }) => ({
      ...context,
      quantity: context.quantity + event.quantity
    })
  }
});

cart.trigger.add({ quantity: 2 });
console.log(cart.getSnapshot().context); // { currency: 'USD', quantity: 3 }
```

If the store is consumed by a framework, exercise the same event through its [binding](frameworks.md) and check the selected value.

Run type checking after each store. Type errors often identify renamed events and incomplete context returns.
