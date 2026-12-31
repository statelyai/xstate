# @xstate/store-vue

Vue adapter for [@xstate/store](https://stately.ai/docs/xstate/v6/store/quick-start).

## Installation

```bash
npm install @xstate/store-vue
```

## Quickstart

```vue
<script setup>
import { createStore, useSelector } from '@xstate/store-vue';
// ...

const store = createStore({
  context: { count: 0 },
  on: {
    inc: (ctx) => ({ ...ctx, count: ctx.count + 1 })
  }
});

const count = useSelector(store, (s) => s.context.count);
</script>

<template>
  <button @click="store.send({ type: 'inc' })">Count: {{ count }}</button>
</template>
```

## API

### `useSelector(store, selector?, compare?)`

A composable that subscribes to a store and returns a selected value as a readonly ref.

```vue
<script setup>
import { createStore, useSelector } from '@xstate/store-vue';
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

<template>
  <div>{{ count }}</div>
</template>
```

**Arguments:**

- `store` - Store or other readable value created with `createStore()`
- `selector?` - Function to select a value from snapshot
- `compare?` - Equality function (default: `===`)

**Returns:** Readonly ref of the selected value

---

### `useStore(definition)` or `useStore(logic, input?)`

Creates a store instance for the current Vue setup scope.

```vue
<script setup>
import { useSelector, useStore } from '@xstate/store-vue';

const store = useStore({
  context: { count: 0 },
  on: {
    inc: (ctx) => ({ ...ctx, count: ctx.count + 1 })
  }
});

const count = useSelector(store, (s) => s.context.count);
</script>

<template>
  <button @click="store.send({ type: 'inc' })">Count: {{ count }}</button>
</template>
```

**Arguments:**

- `definition` - Store configuration object
- `logic` - Store logic created with `createStoreLogic()`
- `input?` - Initial input for `logic`, required when `logic` expects input

**Returns:** Store instance

---

### `useAtom(atom, selector?, compare?)` or `useAtom(config, input?)`

Subscribes to an existing atom created with `createAtom()` or creates a local atom from `createAtomConfig()`. Returns the value as `Readonly<Ref<T>>`.

```vue
<script setup>
import { createAtom, useAtom } from '@xstate/store-vue';

const countAtom = createAtom(0);
const count = useAtom(countAtom);
</script>

<template>
  <button @click="countAtom.set((c) => c + 1)">{{ count }}</button>
</template>
```

**Arguments:**

- `atom` - Atom created with `createAtom()`
- `selector?` - Function to select a value from an existing atom
- `compare?` - Equality function for an existing atom. Defaults to `===`.
- `config` - Atom config created with `createAtomConfig()`
- `input?` - Initial input for `config`, required when `config` expects input

**Returns:** `Readonly<Ref<T>>`, unwrapped in `<template>` and read through `.value` in `<script setup>`

---

### `useAtomState(atom)` or `useAtomState(config, input?)`

Subscribes to an existing atom or creates a local atom from `createAtomConfig()` for the lifetime of a Vue setup scope.

```vue
<script setup lang="ts">
import { createAtomConfig, useAtomState } from '@xstate/store-vue';

const countConfig = createAtomConfig(
  (input: { initialCount: number }) => input.initialCount
);

const [count, countAtom] = useAtomState(countConfig, { initialCount: 1 });
</script>

<template>
  <button @click="countAtom.set((c) => c + 1)">{{ count }}</button>
</template>
```

**Arguments:**

- `atom` - Atom created with `createAtom()`
- `config` - Atom config created with `createAtomConfig()`
- `input?` - Initial input for `config`, required when `config` expects input

**Returns:** Readonly `[valueRef, atom]` tuple where `valueRef` is `Readonly<Ref<T>>`, unwrapped in `<template>` and read through `.value` in `<script setup>`

---

## Re-exports

All exports from `@xstate/store` are re-exported, including `createStore`, `createAtom`, and more.

See the [XState Store docs](https://stately.ai/docs/xstate/v6/store/quick-start) for the full API, and the [framework bindings docs](https://stately.ai/docs/xstate/v6/store/frameworks) for adapter usage.
