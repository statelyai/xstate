---
title: Selectors
description: Derive values from store snapshots.
---

A selector returns the value a consumer needs. Framework selectors receive a store snapshot.

```ts
const selectTotal = (snapshot: SnapshotFromStore<typeof store>) =>
  snapshot.context.items.reduce((total, item) => total + item.price, 0);
```

Framework bindings subscribe to the selected value and avoid updates when it stays equal.

Use `store.select(...)` outside a framework. Its selector receives context and returns a readable value.

```ts
const total = store.select((context) =>
  context.items.reduce((sum, item) => sum + item.price, 0)
);

total.get();
total.subscribe((value) => console.log(value));
```

Select a cart total, visible rows or an unread count instead of subscribing every consumer to the whole store.

## Name a shared selector

Declare selectors on reusable store logic when several consumers need the same calculation. Read or subscribe to the resulting selection on `store.selectors`.

```ts
import { createStoreLogic } from '@xstate/store';

type Cart = { quantity: number; unitPrice: number };
const cartLogic = createStoreLogic({
  context: (input: Cart) => input,
  on: { add: (context) => ({ ...context, quantity: context.quantity + 1 }) },
  selectors: { total: (context: Cart) => context.quantity * context.unitPrice }
});
const cart = cartLogic.createStore({ quantity: 2, unitPrice: 5 });
cart.trigger.add();
console.log(cart.selectors.total.get()); // 15
```

## Atoms

Use an atom for one independent value or a value derived from other atoms.

```ts
import { createAtom } from '@xstate/store';

const query = createAtom('');
const normalizedQuery = createAtom(() => query.get().trim().toLowerCase());

query.set('  State Machines  ');
normalizedQuery.get(); // 'state machines'
```

Use a reducer atom to restrict how callers update a single value. Here the caller supplies a volume adjustment and the reducer enforces the range.

```ts
import { createReducerAtom } from '@xstate/store';

const volume = createReducerAtom(5, (current, delta: number) =>
  Math.max(0, Math.min(10, current + delta))
);
volume.send(8);
console.log(volume.get()); // 10
```

Use `createAsyncAtom` for a derived value that loads asynchronously. Read dependencies before the first `await`; changing one can start a new request. Pass the signal to the request so recomputation cancels the previous one.

```ts
import { createAsyncAtom, createAtom } from '@xstate/store';

const documentId = createAtom('draft');
const contents = createAsyncAtom(async ({ signal }) => {
  const response = await fetch('/documents/' + documentId.get(), { signal });
  if (!response.ok) throw new Error('Could not load document');
  return response.text();
});

contents.subscribe((value) => {
  if (value.status === 'done') console.log(value.data);
  if (value.status === 'error') console.error(value.error);
});
```

Render a loading state for `pending` and read `error` for `error`. A late result from a superseded request cannot replace the current result.

Use a [source atom](./source-atoms.md) for an external snapshot value whose
listener should be shared across direct and derived subscribers.

## TypeScript

Use `SnapshotFromStore<typeof store>` when a standalone selector needs an explicit snapshot type.

## Selectors cheatsheet

```ts
const value = selector(store.getSnapshot());
const selected = store.select((context) => context.value);
selected.get();
const atom = createAtom(initialValue);
atom.get();
atom.set(nextValue);
```
