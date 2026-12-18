---
title: Framework bindings
description: Use XState Store with a UI framework.
---

Select the part of a store snapshot that a component renders. For example, this React component subscribes to the counter from the [Store quick start](quick-start.md).

```tsx
import { useSelector } from '@xstate/store-react';

export function Counter() {
  const count = useSelector(store, (snapshot) => snapshot.context.count);
  return <button onClick={() => store.trigger.increment()}>{count}</button>;
}
```

## Read a selected value

| Package | Select from an existing store | Read the result |
| --- | --- | --- |
| `@xstate/store-react` | `useSelector(store, selectCount)` | Use the value during render. |
| `@xstate/store-preact` | `useSelector(store, selectCount)` | Use the value during render. |
| `@xstate/store-vue` | `useSelector(store, selectCount)` | Read `count.value` in script or `count` in the template. |
| `@xstate/store-svelte` | `useSelector(store, selectCount)` | Read `$count` in the component. |
| `@xstate/store-solid` | `useSelector(store, selectCount)` | Call the accessor, `count()`, in JSX. |
| `@xstate/store-angular` | `injectStore(store, selectCount)` | Call the signal, `count()`, in the template. Create it in an injection context. |

For each row, `selectCount` receives a snapshot and returns `snapshot.context.count`.

## Choose the store lifetime

Pass the same store to components that share edits. To give two editors independent undo histories, create one store per editor. During server rendering, create a store per request so users cannot see each other's state.

## Create a store or atom inside a component

For state that belongs to one component instance, let the binding create it. `useStore(config)` creates a store once for the component's lifetime. `useAtomState(config, input?)` does the same for an atom created from `createAtomConfig(...)`, and returns `[value, atom]`:

```tsx
import { createAtomConfig } from '@xstate/store';
import { useAtomState, useSelector, useStore } from '@xstate/store-react';

const countConfig = createAtomConfig(
  (input: { initialCount: number }) => input.initialCount
);

export function Counter() {
  const [count, countAtom] = useAtomState(countConfig, { initialCount: 1 });
  return <button onClick={() => countAtom.set((n) => n + 1)}>{count}</button>;
}

export function Toggle() {
  const store = useStore({
    context: { on: false },
    on: { toggle: (context) => ({ on: !context.on }) }
  });
  const on = useSelector(store, (snapshot) => snapshot.context.on);
  return <button onClick={() => store.trigger.toggle()}>{on ? 'On' : 'Off'}</button>;
}
```

`createAtomConfig(initialValue)` or `createAtomConfig((input) => initialValue)` describes an atom without creating it, as `createStoreConfig(config)` does for a store. Pass an existing atom to `useAtomState` instead to read and set a shared atom. `useStore` is available in every binding except Angular; `useAtomState` is available in the React, Preact, Vue and Solid bindings.

`isAtom(value)` checks whether a value is an atom, and `shallowEqual(a, b)` compares two values one level deep. Pass `shallowEqual` as the `compare` argument of `useSelector` when a selector returns a new object or array on every call.
