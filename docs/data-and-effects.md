---
title: Data and effects
description: Store data in context and run effects from transitions.
---

States describe behavior. Context stores data used by that behavior.

## Update context

Return a shallow patch containing the top-level fields to change.

```ts
import { createActor, createMachine } from 'xstate';

const counterMachine = createMachine({
  context: { count: 0, label: 'Downloads' },
  on: {
    increment: ({ context }) => ({
      context: { count: context.count + 1 }
    })
  }
});
```

```ts
const counter = createActor(counterMachine).start();
counter.send({ type: 'increment' });
console.log(counter.getSnapshot().context); // { count: 1, label: 'Downloads' }
```

XState preserves `label` because the patch omits it. A nested object is replaced as a whole. For example, to change a draft title while keeping its body, return `{ context: { draft: { ...context.draft, title: event.title } } }`. Treat previously returned snapshots as immutable. See [context](context.md).

## Run effects

Use the enqueue argument to schedule effects.

```ts
const machine = createMachine({
  on: {
    save: ({ context }, enq) => {
      enq(() => console.log('Saved', context));
    }
  }
});
```

The transition decides what should happen. The actor executes the queued effect after the next snapshot is resolved.

Use `enq.raise(...)` to send an event back to the same actor and `enq.sendTo(...)` to send an event to another actor.

## Real examples

- A shopping cart uses states for `editing` and `checkingOut`, context for items and totals, and an effect to persist the cart.
- A file upload uses states for `idle`, `uploading` and `failed`, context for progress and the filename, and an effect to report analytics.

Keep values that change behavior as states. Keep supporting data in context. Run work outside the transition as an effect or actor.
