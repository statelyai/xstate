# @xstate/store-preact

Preact adapter for [@xstate/store](https://stately.ai/docs/xstate/v6/store/quick-start).

## Installation

```bash
npm install @xstate/store-preact
```

## Quickstart

```tsx
import { createStore, useSelector } from '@xstate/store-preact';
// ...

const store = createStore({
  context: { count: 0 },
  on: {
    inc: (ctx) => ({ ...ctx, count: ctx.count + 1 })
  }
});

const App = () => {
  const count = useSelector(store, (s) => s.context.count);

  return (
    <button onClick={() => store.send({ type: 'inc' })}>Count: {count}</button>
  );
};
```

## API

### `useSelector(store, selector?, compare?)`

Subscribes to a store and returns a selected value.

```tsx
import { createStore, useSelector } from '@xstate/store-preact';
// ...

const store = createStore({
  context: { count: 0 },
  on: {
    inc: (ctx) => ({ ...ctx, count: ctx.count + 1 })
  }
});

const App = () => {
  const count = useSelector(store, (s) => s.context.count);
  // or without selector (returns full snapshot)
  const snapshot = useSelector(store);
  // ...
};
```

**Arguments:**

- `store` - Store created with `createStore()`
- `selector?` - Function to select a value from snapshot
- `compare?` - Equality function (default: `===`)

**Returns:** Selected value (re-renders on change)

---

### `useStore(definition)` or `useStore(logic, input?)`

Creates a stable store instance for the lifetime of a Preact component.

```tsx
import { useSelector, useStore } from '@xstate/store-preact';

const App = () => {
  const store = useStore({
    context: { count: 0 },
    on: {
      inc: (ctx) => ({ ...ctx, count: ctx.count + 1 })
    }
  });

  const count = useSelector(store, (s) => s.context.count);

  return (
    <button onClick={() => store.send({ type: 'inc' })}>Count: {count}</button>
  );
};
```

**Arguments:**

- `definition` - Store configuration object
- `logic` - Store logic created with `createStoreLogic()`
- `input?` - Initial input for `logic`, required when `logic` expects input

**Returns:** Store instance that stays stable across re-renders

---

### `useAtom(atom, selector?, compare?)` or `useAtom(config, input?)`

Subscribes to an existing atom created with `createAtom()` or creates a stable local atom from `createAtomConfig()`. Returns the selected or current plain value.

```tsx
import { createAtom, useAtom } from '@xstate/store-preact';

const countAtom = createAtom(0);

const App = () => {
  const count = useAtom(countAtom);

  return <button onClick={() => countAtom.set((c) => c + 1)}>{count}</button>;
};
```

**Arguments:**

- `atom` - Atom created with `createAtom()`
- `selector?` - Function to select a value from an existing atom
- `compare?` - Equality function for an existing atom. Defaults to `===`.
- `config` - Atom config created with `createAtomConfig()`
- `input?` - Initial input for `config`, required when `config` expects input

**Returns:** Selected or current plain value. The component re-renders when the value changes.

---

### `useAtomState(atom)` or `useAtomState(config, input?)`

Subscribes to an existing atom or creates a stable local atom from `createAtomConfig()` for the lifetime of a Preact component.

```tsx
import { createAtomConfig, useAtomState } from '@xstate/store-preact';

const countConfig = createAtomConfig(
  (input: { initialCount: number }) => input.initialCount
);

const App = () => {
  const [count, countAtom] = useAtomState(countConfig, { initialCount: 1 });

  return <button onClick={() => countAtom.set((c) => c + 1)}>{count}</button>;
};
```

**Arguments:**

- `atom` - Atom created with `createAtom()`
- `config` - Atom config created with `createAtomConfig()`
- `input?` - Initial input for `config`, required when `config` expects input

**Returns:** Readonly `[value, atom]` tuple where `value` is the plain current value. The component re-renders when the value changes.

---

## Re-exports

All exports from `@xstate/store` are re-exported, including `createStore`, `createAtom`, and more.

See the [XState Store docs](https://stately.ai/docs/xstate/v6/store/quick-start) for the full API, and the [framework bindings docs](https://stately.ai/docs/xstate/v6/store/frameworks) for adapter usage.
