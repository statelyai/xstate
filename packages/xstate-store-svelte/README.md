# @xstate/store-svelte

Svelte adapter for [@xstate/store](https://stately.ai/docs/xstate/v6/store/quick-start).

## Installation

```bash
npm install @xstate/store-svelte
```

## Quickstart

```svelte
<script>
import { createStore, useSelector } from '@xstate/store-svelte';
// ...

const store = createStore({
  context: { count: 0 },
  on: {
    inc: (ctx) => ({ ...ctx, count: ctx.count + 1 })
  }
});

const count = useSelector(store, (s) => s.context.count);
</script>

<button on:click={() => store.send({ type: 'inc' })}>
  Count: {$count}
</button>
```

## API

### `useSelector(store, selector?, compare?)`

Creates a Svelte readable store that subscribes to an XState store and returns a selected value.

```svelte
<script>
import { createStore, useSelector } from '@xstate/store-svelte';
// ...

const store = createStore({
  context: { count: 0 },
  on: {
    inc: (ctx) => ({ ...ctx, count: ctx.count + 1 })
  }
});

const count = useSelector(store, (s) => s.context.count);
// or without selector (returns full snapshot)
const snapshot = useSelector(store);
</script>

<div>{$count}</div>
```

**Arguments:**

- `store` - Store created with `createStore()`
- `selector?` - Function to select a value from snapshot
- `compare?` - Equality function (default: `===`)

**Returns:** Svelte readable store

---

### `useStore(definition)` or `useStore(logic, input?)`

Creates a store instance for Svelte usage.

```svelte
<script>
import { useSelector, useStore } from '@xstate/store-svelte';

const store = useStore({
  context: { count: 0 },
  on: {
    inc: (ctx) => ({ ...ctx, count: ctx.count + 1 })
  }
});

const count = useSelector(store, (s) => s.context.count);
</script>

<button on:click={() => store.send({ type: 'inc' })}>
  Count: {$count}
</button>
```

**Arguments:**

- `definition` - Store configuration object
- `logic` - Store logic created with `createStoreLogic()`
- `input?` - Initial input for `logic`, required when `logic` expects input

**Returns:** Store instance

---

## Re-exports

All exports from `@xstate/store` are re-exported, including `createStore`, `createAtom`, and more.

See the [XState Store docs](https://stately.ai/docs/xstate/v6/store/quick-start) for the full API, and the [framework bindings docs](https://stately.ai/docs/xstate/v6/store/frameworks) for adapter usage.
