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
