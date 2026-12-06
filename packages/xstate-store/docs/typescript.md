---
title: TypeScript
description: Derive types from an XState Store.
---

Store context, events, emitted events and triggers are inferred from the configuration. Declare a handler's payload fields in its event parameter.

```ts
import { createStore } from '@xstate/store';

const store = createStore({
  context: { quantity: 0 },
  on: {
    add: (context, event: { amount: number }) => ({
      quantity: context.quantity + event.amount
    })
  }
});

store.trigger.add({ amount: 2 });
store.send({ type: 'add', amount: 3 });
console.log(store.getSnapshot().context.quantity); // 5
```

The trigger takes the payload. With `send`, include the `type` field too. TypeScript rejects a string for `amount` in either call.

```ts
import type { SnapshotFromStore } from '@xstate/store';

type StoreSnapshot = SnapshotFromStore<typeof store>;
```

Use `EventFromStore<typeof store>` when another function needs to accept every store event.

```ts
import type { EventFromStore } from '@xstate/store';

function sendFromQueue(event: EventFromStore<typeof store>) {
  store.send(event);
}
```

Prefer derived types over duplicate interfaces. This keeps consumers aligned with the store.

## TypeScript cheatsheet

```ts
type Snapshot = SnapshotFromStore<typeof store>;
type Context = Snapshot['context'];
type Event = EventFromStore<typeof store>;
```
