---
title: Persistence
description: Persist and restore XState Store context.
---

Use the persistence extension from `@xstate/store/persist`.

```ts
import { persist } from '@xstate/store/persist';

const persistedStore = store.with(
  persist({
    name: 'cart',
    storage: localStorage
  })
);
```

Choose a stable key. Do not store secrets in browser storage.

The default snapshot strategy stores context. Use `pick` to store only part of it; on hydration the stored part is shallowly merged over the initial context, or combined by your own `merge(persisted, current)`. Context keys set to `undefined` are restored as `undefined`. Use `throttle` for frequent edits such as a draft document, and `filter` to skip transient events such as hover changes.

Use the event strategy when the event history is useful for replay or audit. A positive `maxEvents` caps the stored history: older events are folded into a context checkpoint and replay starts from it.

```ts
store.with(persist({ name: 'cart', strategy: 'event', maxEvents: 100 }));
```

## Version and migrate stored data

Stored data records the `version` option it was written with (`0` by default). When you change the shape of the persisted context, bump `version` and provide `migrate(stored, storedVersion)`. It runs during hydration whenever the stored version differs from the current one, and returns the current shape:

```ts
const cartStore = createStore({
  context: { items: [] as string[], coupon: null as string | null },
  on: {
    add: (context, event: { item: string }) => ({
      ...context,
      items: [...context.items, event.item]
    })
  }
}).with(
  persist({
    name: 'cart',
    version: 2,
    migrate: (stored, storedVersion) => {
      if (storedVersion === 1) {
        // version 1 stored a comma-separated string
        return { items: stored.items.split(','), coupon: null };
      }
      throw new Error(`Unknown cart version ${storedVersion}`);
    }
  })
);
```

Without `migrate`, data from another version is merged into the context unchanged, so always add a migration when you bump `version`. If `migrate` throws, `onError` receives the error and the store keeps its current context: the initial context, unless events changed it before hydration finished. Send events only after hydration (see `isHydrated` below) if you rely on this reset. With `strategy: 'event'`, events sent before a failed hydration are not saved as history, so their changes can be lost on reload. The store still counts as hydrated, so its next write replaces the stored data. That is what you want for old data, but an older tab that throws on newer data overwrites it too, so keep outdated tabs from writing, for example by reloading them when the version changes. With `strategy: 'event'`, `migrate` receives and returns the stored events array instead of context. It does not see the checkpoint that `maxEvents` saved, so replay starts from that checkpoint's old context shape. If the context shape changes and you use `maxEvents`, have `migrate` throw for older versions so the store starts fresh. Calling `clearStorage(store)` alone is not enough, because it keeps the live context, which may already hold the old checkpoint's shape.

## Storage adapters

`storage` defaults to `localStorage`. Any object with `getItem`, `setItem` and `removeItem` works, including asynchronous storage such as React Native's `AsyncStorage` or an IndexedDB wrapper. Wrap it with `createJSONStorage(() => storage)` so that a missing storage (during server rendering) and read or write failures (such as a full quota) do not throw. The wrapper swallows those failures, so they never reach `onError`, and removal through it (as in `clearStorage`) is best-effort. `onError` still receives errors from deserializing or migrating stored data:

```ts
import { createJSONStorage, persist } from '@xstate/store/persist';

store.with(
  persist({
    name: 'cart',
    storage: createJSONStorage(() => localStorage),
    onError: (error) => reportError(error) // invalid or unmigratable data
  })
);
```

Synchronous storage hydrates when the store is created. Asynchronous storage, or `skipHydration: true`, needs `await rehydrateStore(store)`. `isHydrated(store)` reports whether hydration has run, for example to show a placeholder until it has. It is also `true` when storage was empty, a wrapped read failed, or migration threw, so it does not prove that saved data was restored:

```ts
import { isHydrated, rehydrateStore } from '@xstate/store/persist';

await rehydrateStore(persistedStore);
isHydrated(persistedStore); // true
```

## Sync across tabs

Wrap the storage with `createBroadcastStorage(storage)` to announce each write on a `BroadcastChannel`, then call `subscribeToBroadcastStorage(store)` in every tab. When another tab writes the same key, the store rehydrates from storage. Without a custom `merge`, the first tab to save wins: a change that still waits for `throttle` is replaced when another tab saves different data. A change made while the stored data is being read is kept, and the data that was read is ignored:

```ts
import {
  createBroadcastStorage,
  persist,
  subscribeToBroadcastStorage
} from '@xstate/store/persist';

const cartStore = store.with(
  persist({ name: 'cart', storage: createBroadcastStorage(localStorage) })
);

const unsubscribe = subscribeToBroadcastStorage(cartStore);
```

The channel is named `'xstate-store'`; pass `{ channel }` as the second argument to use another one. `subscribeToBroadcastStorage` throws if the store's storage was not created by `createBroadcastStorage`, and `createBroadcastStorage` throws where `BroadcastChannel` is unavailable, such as during server rendering.

## Flushing and clearing storage

`await flushStorage(store)` writes buffered changes and waits for queued asynchronous writes, including writes queued by events sent from `onDone` callbacks. Synchronous storage writes finish before the call returns.

`await clearStorage(store)` cancels buffered writes and removes saved data after already queued writes finish. It keeps the store's live context. With `strategy: 'event'`, the next hydrated event starts a new history with the current context as its checkpoint; events from before the clear are not saved again. Calling `store.can` or `store.transition` does not consume the reset or write to storage.

When using asynchronous storage or `skipHydration: true`, call `await rehydrateStore(store)` before expecting writes. If storage is empty after a clear, changes made before hydration remain in the live context and become part of the checkpoint on the next event.

```ts
import { clearStorage, flushStorage } from '@xstate/store/persist';

await flushStorage(persistedStore);
await clearStorage(persistedStore);
```

## TypeScript

`pick`, `merge` and `migrate` use the store's context type. Keep migration return values compatible with the current context.

## Persistence cheatsheet

```ts
store.with(
  persist({ name, storage, version, migrate, pick, merge, filter, throttle })
);
store.with(persist({ name, strategy: 'event', maxEvents, version, migrate }));

createJSONStorage(() => localStorage);
createBroadcastStorage(localStorage, { channel });
subscribeToBroadcastStorage(store);
await rehydrateStore(store);
isHydrated(store);
await flushStorage(store);
await clearStorage(store);
```
