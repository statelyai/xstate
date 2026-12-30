# @xstate/solid

The [@xstate/solid package](https://github.com/statelyai/xstate/tree/next/packages/xstate-solid) contains utilities for using [XState](https://github.com/statelyai/xstate) with [SolidJS](https://github.com/solidjs/solid).

## Quick Start

1. Install `xstate` and `@xstate/solid`:

```bash
npm i xstate@beta @xstate/solid@beta
```

2. Import the `useActor` hook:

```js
import { useActor } from '@xstate/solid';
import { createMachine } from 'xstate';

const toggleMachine = createMachine({
  id: 'toggle',
  initial: 'inactive',
  states: {
    inactive: {
      on: { TOGGLE: { target: 'active' } }
    },
    active: {
      on: { TOGGLE: { target: 'inactive' } }
    }
  }
});

export const Toggler = () => {
  const [snapshot, send] = useActor(toggleMachine);

  return (
    <button onClick={() => send({ type: 'TOGGLE' })}>
      {snapshot.value === 'inactive'
        ? 'Click to activate'
        : 'Active! Click to deactivate'}
    </button>
  );
};
```

## API

### `useActor(logic, options?)`

A SolidJS hook that interprets the given `logic` and starts an actor that runs for the lifetime of the component.

**Arguments**

- `logic`

  ```js
  // existing machine
  const [snapshot, send] = useActor(machine);
  ```

**Returns** a tuple of `[snapshot, send, actorRef]`:

- `snapshot` - Represents the current snapshot of the logic. This is a read-only value that is tracked by SolidJS for granular reactivity.
- `send` - A function that sends events to the running service.
- `actorRef` - The created service.

### `fromActorRef(actorRef)`

A SolidJS hook that subscribes to emitted changes from an existing [actor](https://stately.ai/docs/xstate/v6/actors).

**Arguments**

- `actorRef` - an actor object that contains `.send(...)` and `.subscribe(...)` methods. Allows a [Solid signal](https://docs.solidjs.com/reference/solid-js/reactivity/create-signal/) (or function) to dynamically specify an actor.

```js
const snapshot = fromActorRef(someSpawnedActor);
```

### `useActorRef(logic, options?)`

A SolidJS hook that returns the `actorRef` created from the `logic` with the `options`, if specified. It starts the actor and runs it for the lifetime of the component. This is similar to `useActor`.

`useActorRef` returns a static reference (to just the interpreted logic) which will not rerender when its snapshot changes.

**Arguments**

- `logic`
- `options` (optional) - [Actor options](https://stately.ai/docs/xstate/v6/create-actor#actor-options)

```js
import { useActorRef } from '@xstate/solid';
import { someMachine } from '../path/to/someMachine';

const App = () => {
  const actorRef = useActorRef(someMachine);

  // ...
};
```

With options:

```js
// ...

const App = () => {
  const actorRef = useActorRef(someMachine, {
    input: {/* ... */}
  });

  // ...
};
```

## Matching States

When using [hierarchical](https://stately.ai/docs/xstate/v6/statecharts#parent-states) and [parallel](https://stately.ai/docs/xstate/v6/parallel-states) machines, the state values will be objects, not strings. In this case, it is best to use [`snapshot.matches(...)`](https://stately.ai/docs/xstate/v6/states#matching-state-values).

The SolidJS [Switch and Match Components](https://docs.solidjs.com/reference/solid-js/components-jsx/switch-and-match/) are ideal for this use case:

```jsx
const Loader = () => {
  const [snapshot, send] = useActor(/* ... */);

  return (
    <div>
      <Switch fallback={null}>
        <Match when={snapshot.matches('idle')}>
          <Loader.Idle />
        </Match>
        <Match when={snapshot.matches({ loading: 'user' })}>
          <Loader.LoadingUser />
        </Match>
        <Match when={snapshot.matches({ loading: 'friends' })}>
          <Loader.LoadingFriends />
        </Match>
      </Switch>
    </div>
  );
};
```

## Persisted and Rehydrated State

Restore an actor with `restoreActor(...)` from `xstate/persist` and pass it to `useActor(...)`:

```js
import { createActor } from 'xstate';
import { restoreActor } from 'xstate/persist';

// Get the persisted snapshot from somewhere, e.g. localStorage
const stored = localStorage.getItem('some-persisted-state-key');

const App = () => {
  const actor = stored
    ? restoreActor(someMachine, JSON.parse(stored))
    : createActor(someMachine);
  const [snapshot, send] = useActor(actor);

  // With a stored value, snapshot starts from the persisted snapshot instead of the machine's initial snapshot

  return (/* ... */)
}
```

## Actor refs

The `actorRef` created in `useActor(logic)` can be referenced as the third returned value:

```js
//                     vvvvvvvv
const [snapshot, send, actorRef] = useActor(someMachine);
```

You can subscribe to that `actorRef`'s snapshot changes once the component has mounted, with [`onSettled`](https://docs.solidjs.com/reference/solid-js/lifecycle-actions/on-settled/):

```js
// ...

onSettled(() => {
  const subscription = actorRef.subscribe((snapshot) => {
    // simple snapshot logging
    console.log(snapshot);
  });

  return () => subscription.unsubscribe();
});
```
