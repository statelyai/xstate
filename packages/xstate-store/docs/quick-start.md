---
title: Quick start
description: Create and use an XState Store.
---

Use XState Store when you need event-based state without a state machine.

```bash
npm install @xstate/store@alpha
```

```ts
import { createStore } from '@xstate/store';

const store = createStore({
  context: { count: 0 },
  on: {
    increment: (context) => ({ count: context.count + 1 })
  }
});

store.subscribe((snapshot) => console.log(snapshot.context.count));
store.send({ type: 'increment' });
```

Use `store.trigger.increment()` when the event has been declared by name.

Stores work well for a shopping cart, editable table or shared filters. Use XState instead when events depend on a current state, such as a checkout that only accepts `pay` while it is `reviewing`.

## Reusable store logic

Use `createStoreLogic(...)` when several store instances share transitions but start with different input.

```ts
import { createStoreLogic } from '@xstate/store';

const counterLogic = createStoreLogic({
  context: (initialCount: number) => ({ count: initialCount }),
  on: {
    increment: (context) => ({ count: context.count + 1 })
  }
});

const firstCounter = counterLogic.createStore(0);
const secondCounter = counterLogic.createStore(10);
```

This fits one cart per shop widget or one editable draft per open tab.

## Reset a store

Use the reset extension when clearing a form or restarting a counter should restore the initial context.

```ts
import { reset } from '@xstate/store/reset';

const counter = counterLogic.createStore(10).with(reset());
counter.trigger.increment();
counter.trigger.reset();
console.log(counter.getSnapshot().context.count); // 10
```

## Run store logic as an XState actor

Use `fromStore` when a machine needs to own a child that updates data through store transitions. Install XState v6 to use the returned logic with a machine or with `createActor`.

```ts
import { createActor } from 'xstate';
import { fromStore } from '@xstate/store/xstate';

const cartLogic = fromStore({
  context: { items: 0 },
  on: { add: (context) => ({ items: context.items + 1 }) }
});
const cart = createActor(cartLogic).start();
cart.send({ type: 'add' });
console.log(cart.getSnapshot().context.items); // 1
cart.stop();
```

## TypeScript

Context and event types are inferred from the store configuration.

## Store cheatsheet

```ts
store.send({ type: 'event' });
store.trigger.event();
store.getSnapshot();
store.subscribe((snapshot) => console.log(snapshot.context));
createStoreLogic(config).createStore(input);
```
