---
title: Select actor data
description: Subscribe to selected actor data in Svelte with useSelector.
---

`useSelector(actor, selector, compare?)` returns a readable Svelte store that updates only when the selected value changes.

```svelte
<script lang="ts">
  import { useActorRef, useSelector } from '@xstate/svelte';

  const actorRef = useActorRef(checkoutMachine);

  const total = useSelector(actorRef, (snapshot) => snapshot.context.total);
  const isPaying = useSelector(actorRef, (snapshot) => snapshot.matches('paying'));
</script>

<output>{$total}</output>
{#if $isPaying}<progress />{/if}
```

`$total` is Svelte's auto-subscription: the component subscribes when it renders and unsubscribes when it is destroyed.

## Arguments

| Argument | Description |
| --- | --- |
| `actor` | An actor reference. Required. Unlike the Vue package, there is no support for `undefined` or a store of actors. |
| `selector` | `(snapshot) => value`. |
| `compare` | Optional equality function. Defaults to `(a, b) => a === b`. |

The actor only needs `getSnapshot()` and `subscribe(...)`, so any actor reference works, including [invoked or spawned children](../invoke.md).

## Change detection

The binding updates the selected store when `compare(previous, next)` returns `false`. A component that reads `$count` skips updates when only an unrelated context field changes.

```svelte
<script lang="ts">
  const snapshot = useSelector(actorRef, (s) => s); // updates on every transition
  const count = useSelector(actorRef, (s) => s.context.count); // updates when count changes
</script>
```

Reference equality is the default, so a selector that builds a new object updates every time. Pass a comparison function in that case:

```ts
const summary = useSelector(
  actorRef,
  (snapshot) => ({
    step: snapshot.value,
    itemCount: snapshot.context.items.length
  }),
  (a, b) => a.step === b.step && a.itemCount === b.itemCount
);
```

Custom comparison also covers domain-level sameness, such as treating names that differ only in case as unchanged.

## Subscription timing

<!-- subscription refresh from ../src/useSelector.ts and ../src/useActor.ts -->
The `snapshot` readable returned by `useActor(...)` and selections from `useSelector(...)` show the actor's current value when the UI subscribes, including updates sent while the UI was hidden.

If the actor fails, both stores reflect the error snapshot. For example, `useSelector(actorRef, (snapshot) => snapshot.status)` updates to `'error'`. Reading the snapshot or a selection does not handle the actor's error; use a separate `actorRef.subscribe({ error: ... })` handler if needed.

Dropping to zero subscribers unsubscribes from the actor but does not stop it. The actor's lifetime belongs to `useActorRef(...)`, not to the store.

## Selecting from child actors

```ts
// uploadMachine.ts
import { createMachine } from 'xstate';

export const uploadChildMachine = createMachine({
  context: { progress: 0 },
  initial: 'running',
  states: {
    running: {}
  }
});

export const uploadMachine = createMachine({
  initial: 'idle',
  states: {
    idle: {
      on: { start: { target: 'uploading' } }
    },
    uploading: {
      invoke: {
        id: 'upload',
        src: uploadChildMachine
      }
    }
  }
});
```

```svelte
<!-- UploadPanel.svelte -->
<script lang="ts">
  import { useActor } from '@xstate/svelte';
  import { uploadMachine } from './uploadMachine';
  import UploadProgress from './UploadProgress.svelte';

  const { snapshot } = useActor(uploadMachine);
</script>

{#if $snapshot.children.upload}
  {#key $snapshot.children.upload.sessionId}
    <UploadProgress uploadRef={$snapshot.children.upload} />
  {/key}
{/if}
```

```svelte
<!-- UploadProgress.svelte -->
<script lang="ts">
  import { useSelector } from '@xstate/svelte';
  import type { ActorRefFrom } from 'xstate';
  import type { uploadChildMachine } from './uploadMachine';

  export let uploadRef: ActorRefFrom<typeof uploadChildMachine>;

  const progress = useSelector(uploadRef, (s) => s.context.progress);
</script>

<progress value={$progress}></progress>
```

Children exist only while the state that invokes them is active, so read the child inside a block that renders only in that state, and pass it to a child component that calls `useSelector(...)` on it.

## Svelte 5

The package's API is store-based and unchanged under Svelte 5: `$snapshot` and `$count` auto-subscription work in runes mode too. There is no `$state`-based API. To derive from a selection in runes mode, wrap it:

```svelte
<script lang="ts">
  const total = useSelector(actorRef, (s) => s.context.total);
  const formatted = $derived(new Intl.NumberFormat().format($total));
</script>
```

> **Warning:** Auto-subscription only works for stores declared at the top level of a component's script. A store created inside a function or a nested block must be subscribed manually with `get(...)` or `store.subscribe(...)`.

## TypeScript

The snapshot type is inferred from the actor reference.

```ts
import type { SnapshotFrom } from 'xstate';

const selectTotal = (snapshot: SnapshotFrom<typeof checkoutMachine>) =>
  snapshot.context.total;

const total = useSelector(actorRef, selectTotal); // Readable<number>
```

## Selectors cheatsheet

```ts
useSelector(actorRef, (snapshot) => snapshot.context.count);
useSelector(actorRef, (snapshot) => snapshot.matches('loading'));
useSelector(actorRef, selector, (a, b) => a.id === b.id);
```
