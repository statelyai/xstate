# @xstate/store-react

React adapter for [@xstate/store](https://stately.ai/docs/xstate/v6/store/quick-start).

## Installation

```bash
npm install @xstate/store-react
```

## Quickstart

```tsx
import { createStore, useSelector } from '@xstate/store-react';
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

<!-- selector comparison semantics from src/index.ts -->
### `useSelector(store, selector?, compare?)`

Subscribes to a store and returns a selected value.

```tsx
import { createStore, useSelector } from '@xstate/store-react';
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

- `store` - Store or other readable value created with `createStore()`
- `selector?` - Function to select a value from snapshot
- `compare?` - Equality function (default: `===`). Also applies to the full snapshot when `selector` is `undefined`.

**Returns:** Selected value (re-renders on change)

---

<!-- useStore overloads and inspection behavior from packages/xstate-store-react/src/index.ts -->

### `useStore(definition, options?)`

Creates a store instance scoped to a component.

```tsx
import { useStore, useSelector } from '@xstate/store-react';
// ...

const App = () => {
  const store = useStore({
    context: { count: 0 },
    on: {
      inc: (ctx) => ({ ...ctx, count: ctx.count + 1 })
    }
  });

  const count = useSelector(store, (s) => s.context.count);
  // ...
};
```

Pass a stable `inspect` callback or observer in `options.inspect` to observe store events. The inspector subscribes while `inspect` is provided and unsubscribes when `inspect` is removed or the component unmounts.

Changes to `inspect` take effect after a render commits. Suspended or discarded renders keep the previously committed callback active.

Stores emit `@xstate.transition` events with `event`, `snapshot`, `actorRef`, and `rootId`. They omit `microsteps`, `actions`, and `sent`. With `@statelyai/sdk/inspect`, forward store events through `inspector.snapshot(event.rootId, event.snapshot, event.event)` in a stable top-level callback. Direct `inspector.inspect` drops store events because it expects the full XState transition fields. `createInspector()` does not open a browser window automatically. Wait for `inspector.ready` and expose `inspector.inspectorUrl` as a link.

```bash
npm install @statelyai/sdk
```

```tsx
import { useEffect, useState } from 'react';
import { createInspector } from '@statelyai/sdk/inspect';
import {
  type StoreInspectionEvent,
  useSelector,
  useStore
} from '@xstate/store-react';

const inspector = createInspector();

const inspectStore = (event: StoreInspectionEvent) => {
  inspector.snapshot(event.rootId, event.snapshot, event.event);
};

const Counter = () => {
  const [inspectorUrl, setInspectorUrl] = useState<string | null>(null);
  const store = useStore(
    {
      context: { count: 0 },
      on: {
        inc: (ctx) => ({ ...ctx, count: ctx.count + 1 })
      }
    },
    { inspect: inspectStore }
  );

  useEffect(() => {
    let active = true;
    inspector.ready
      .then(() => {
        if (active) {
          setInspectorUrl(inspector.inspectorUrl);
        }
      })
      .catch(() => {});

    return () => {
      active = false;
    };
  }, []);

  const count = useSelector(store, (s) => s.context.count);

  return (
    <div>
      <button onClick={() => store.send({ type: 'inc' })}>
        Count: {count}
      </button>
      {inspectorUrl && (
        <a href={inspectorUrl} target="_blank" rel="noreferrer">
          Open inspector
        </a>
      )}
    </div>
  );
};
```

**Arguments:**

- `definition` - Store configuration object, or store logic created with `createStoreLogic()` (followed by its `input`)
- `options?` - Options object:
  - `inspect?` - Observer or callback that receives [inspection events](https://stately.ai/docs/xstate/v6/inspection) from the store. Store events are `@xstate.transition` events with `event`, `snapshot`, `actorRef`, and `rootId`, and omit `microsteps`, `actions`, and `sent`.

**Returns:** Store instance (stable across re-renders)

---

### `useAtom(atom, selector?, compare?)`

Subscribes to an existing atom created with `createAtom()` and returns its value. You can also call `useAtom(config, input?)` with `createAtomConfig()` to create a stable local atom.

```tsx
import { createAtom, useAtom } from '@xstate/store-react';
// ...

const countAtom = createAtom(0);

const App = () => {
  const count = useAtom(countAtom);

  return <button onClick={() => countAtom.set((c) => c + 1)}>{count}</button>;
};
```

**Arguments:**

- `atom` - Atom created with `createAtom()`, or an atom config created with `createAtomConfig()` followed by `input` when defined
- `selector?` - Function to select a value from an existing atom
- `compare?` - Equality function for an existing atom. Defaults to `===`.

**Returns:** Atom value (re-renders on change)

---

### `useAtomState(atom)` or `useAtomState(config, input?)`

Subscribes to an existing atom or creates a stable local atom from `createAtomConfig()` for the lifetime of a React component.

```tsx
import { createAtomConfig, useAtomState } from '@xstate/store-react';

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

### `createStoreHook(definition)`

Creates a custom hook that returns `[selectedValue, store]`.

```tsx
import { createStoreHook } from '@xstate/store-react';
// ...

const useCountStore = createStoreHook({
  context: { count: 0 },
  on: {
    inc: (ctx, e: { by: number }) => ({ ...ctx, count: ctx.count + e.by })
  }
});

const App = () => {
  const [count, store] = useCountStore((s) => s.context.count);

  return <button onClick={() => store.trigger.inc({ by: 1 })}>{count}</button>;
};
```

**Arguments:**

- `definition` - Store configuration object

**Returns:** Custom hook function

---

## Re-exports

All exports from `@xstate/store` are re-exported, including `createStore`, `createAtom`, and more.

See the [XState Store docs](https://stately.ai/docs/xstate/v6/store/quick-start) for the full API, and the [framework bindings docs](https://stately.ai/docs/xstate/v6/store/frameworks) for adapter usage.
