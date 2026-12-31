# @xstate/store-solid

Solid.js adapter for [@xstate/store](https://stately.ai/docs/xstate/v6/store/quick-start).

## Installation

```bash
npm install @xstate/store-solid
```

## Quickstart

```tsx
import { createStore, useSelector } from '@xstate/store-solid';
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
    <button onClick={() => store.send({ type: 'inc' })}>
      Count: {count()}
    </button>
  );
};
```

## API

<!-- selector subscription semantics from src/index.ts -->
### `useSelector(store, selector, compare?)`

Returns a read-only signal of the selected value from the store's current snapshot. The signal updates when the selected value changes.

```tsx
import { createStore, useSelector } from '@xstate/store-solid';
// ...

const store = createStore({
  context: { count: 0 },
  on: {
    inc: (ctx) => ({ ...ctx, count: ctx.count + 1 })
  }
});

const App = () => {
  const count = useSelector(store, (s) => s.context.count);

  return <div>{count()}</div>;
};
```

**Arguments:**

- `store` - Store created with `createStore()`
- `selector` - Function to select a value from snapshot
- `compare?` - Equality function (default: `===`)

**Returns:** Read-only signal of the selected value

`useSelector` works with the store's readable snapshot interface, while store-specific code can still use `store.getSnapshot()` directly.

---

### `useStore(definition)` or `useStore(logic, input?)`

Creates a store instance for the current Solid owner.

```tsx
import { useSelector, useStore } from '@xstate/store-solid';

const App = () => {
  const store = useStore({
    context: { count: 0 },
    on: {
      inc: (ctx) => ({ ...ctx, count: ctx.count + 1 })
    }
  });

  const count = useSelector(store, (s) => s.context.count);

  return (
    <button onClick={() => store.send({ type: 'inc' })}>
      Count: {count()}
    </button>
  );
};
```

**Arguments:**

- `definition` - Store configuration object
- `logic` - Store logic created with `createStoreLogic()`
- `input?` - Initial input for `logic`, required when `logic` expects input

**Returns:** Store instance

---

### `useAtom(atom, selector?, compare?)` or `useAtom(config, input?)`

Subscribes to an existing atom created with `createAtom()` or creates a local atom from `createAtomConfig()`. Returns the value as an `Accessor<T>`.

```tsx
import { createAtom, useAtom } from '@xstate/store-solid';

const countAtom = createAtom(0);

const App = () => {
  const count = useAtom(countAtom);

  return (
    <button onClick={() => countAtom.set((c) => c + 1)}>{count()}</button>
  );
};
```

**Arguments:**

- `atom` - Atom created with `createAtom()`
- `selector?` - Function to select a value from an existing atom
- `compare?` - Equality function for an existing atom. Defaults to `===`.
- `config` - Atom config created with `createAtomConfig()`
- `input?` - Initial input for `config`, required when `config` expects input

**Returns:** `Accessor<T>`, a read-only Solid signal called as `count()` in JSX

---

### `useAtomState(atom)` or `useAtomState(config, input?)`

Subscribes to an existing atom or creates a local atom from `createAtomConfig()` for the lifetime of a Solid owner.

```tsx
import { createAtomConfig, useAtomState } from '@xstate/store-solid';

const countConfig = createAtomConfig(
  (input: { initialCount: number }) => input.initialCount
);

const App = () => {
  const [count, countAtom] = useAtomState(countConfig, { initialCount: 1 });

  return (
    <button onClick={() => countAtom.set((c) => c + 1)}>{count()}</button>
  );
};
```

**Arguments:**

- `atom` - Atom created with `createAtom()`
- `config` - Atom config created with `createAtomConfig()`
- `input?` - Initial input for `config`, required when `config` expects input

**Returns:** Readonly `[accessor, atom]` tuple where `accessor` is `Accessor<T>`, called as `count()` in JSX

---

## Re-exports

All exports from `@xstate/store` are re-exported, including `createStore`, `createAtom`, and more.

See the [XState Store docs](https://stately.ai/docs/xstate/v6/store/quick-start) for the full API, and the [framework bindings docs](https://stately.ai/docs/xstate/v6/store/frameworks) for adapter usage.
