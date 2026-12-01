---
title: Use with your framework
description: Connect XState actors to React, Vue, Svelte, and Solid components.
---

The React, Vue, Svelte, and Solid bindings connect an actor to a component. Each binding provides a way to start an actor and subscribe to its snapshots or a selected value.

Install the package for your framework alongside `xstate`:

```bash
npm install xstate@beta @xstate/react@beta
```

## React

[`@xstate/react`](../packages/xstate-react/docs/use-machine.md) provides hooks for running and reading actors.

```tsx
import { useActor } from '@xstate/react';

function Player() {
  const [snapshot, send] = useActor(playerMachine);

  return (
    <button onClick={() => send({ type: 'play' })}>
      {snapshot.matches('playing') ? 'Playing' : 'Play'}
    </button>
  );
}
```

- [`useActor` and `useActorRef`](../packages/xstate-react/docs/use-machine.md)
- [Selectors with `useSelector`](../packages/xstate-react/docs/selectors.md)
- [Shared actors with `createActorContext`](../packages/xstate-react/docs/shared-actors.md)
- [Input and snapshots](../packages/xstate-react/docs/input-and-snapshots.md)
- [Server rendering](../packages/xstate-react/docs/server-rendering.md)

## Vue

[`@xstate/vue`](../packages/xstate-vue/docs/use-machine.md) provides composables. `useActor` returns a reactive `snapshot` ref and a `send` function.

- [`useActor` and `useActorRef`](../packages/xstate-vue/docs/use-machine.md)
- [Selectors](../packages/xstate-vue/docs/selectors.md)
- [Shared actors](../packages/xstate-vue/docs/shared-actors.md)
- [Server rendering](../packages/xstate-vue/docs/server-rendering.md)

## Svelte

[`@xstate/svelte`](../packages/xstate-svelte/docs/use-machine.md) provides stores. `useSelector` returns a readable store you can subscribe to with `$`.

- [`useActor` and `useActorRef`](../packages/xstate-svelte/docs/use-machine.md)
- [Selectors](../packages/xstate-svelte/docs/selectors.md)
- [Shared actors](../packages/xstate-svelte/docs/shared-actors.md)
- [Server rendering](../packages/xstate-svelte/docs/server-rendering.md)

## Solid

[`@xstate/solid`](../packages/xstate-solid/docs/use-machine.md) provides primitives. Use `fromActorRef` with `createMemo` for fine-grained reactive reads.

- [`useActor` and `useActorRef`](../packages/xstate-solid/docs/use-machine.md)
- [Selectors](../packages/xstate-solid/docs/selectors.md)
- [Shared actors](../packages/xstate-solid/docs/shared-actors.md)
- [Server rendering](../packages/xstate-solid/docs/server-rendering.md)

## Choose who owns the actor

Use the component binding when unmounting the component should stop the actor. If a player must keep playing while a route changes, create the actor in a parent that stays mounted and pass its reference to the route. Read a selector there. On the server, create a fresh actor for each request.

## Other frameworks and no framework

Any environment that can call `createActor(...)`, `actor.subscribe(...)`, and [`actor.select(...)`](selectors.md) can integrate XState. Actors also run without any framework: on servers for [backend workflows](backend-workflows.md), in workers, and in plain scripts.

For simple event-based state without statecharts, see [`@xstate/store`](../packages/xstate-store/docs/quick-start.md), which ships bindings for React, Vue, Svelte, Solid, Preact, and Angular.
