<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/statelyai/public-assets/main/logos/xstate-logo-white-nobg.svg">
    <img alt="XState" src="https://raw.githubusercontent.com/statelyai/public-assets/main/logos/xstate-logo-black-nobg.svg" width="200">
  </picture>
</h1>

<!-- Public API and dependencies from packages/core/package.json and packages/core/src/index.ts. -->

XState is a JavaScript and TypeScript library for state machines and actors. Use it when the same event should do different things depending on the current state. A media player ignores `pause` while stopped and pauses while playing.

XState v6 is in beta. [Migrate from v5](https://stately.ai/docs/xstate/v6/xstate-v5-to-v6).

[Quick start](#quick-start) · [Start with a coding agent](#start-with-a-coding-agent) · [Interactive examples](#interactive-examples) · [v6 documentation](https://stately.ai/docs/xstate/v6/quick-start)

https://github.com/user-attachments/assets/cb3f3ce5-d165-4987-a359-3ccb639b9b9a

[Simulate the player in Stately Studio][player] without signing in. Send `play`, then `pause`. Select the `play` step in the history and try `stop` instead.

## How XState works

<!-- Public APIs and experimental contracts from packages/core/src/index.ts, docs/typescript.md, docs/configuration.md, docs/transitions.md and docs/durable-execution.md. -->

- [State machines and statecharts](https://stately.ai/docs/xstate/v6/statecharts) define which events each state handles. Group checkout steps under a parent state that handles `cancel`, or use parallel states for independent controls.
- [Actors](https://stately.ai/docs/xstate/v6/actors) run logic, receive events, and publish snapshots. [Invoke an actor](https://stately.ai/docs/xstate/v6/invoke) to start an upload when a state becomes active and stop it when the state exits.
- [Type safety](https://stately.ai/docs/xstate/v6/typescript) starts with `schemas`. Use `types<T>()` for TypeScript inference. For [runtime validation](https://stately.ai/docs/xstate/v6/typescript#runtime-validation), use a Standard Schema library such as Zod and enable `standardSchemaValidator()` (experimental).
- [Invariants](https://stately.ai/docs/xstate/v6/configuration#machine-invariants) check rules that must hold after the machine settles. Use [`ensures`](https://stately.ai/docs/xstate/v6/transitions#postconditions) to check a specific transition, such as whether a retry increments the count once. Both checks are experimental.
- [XState Durable](https://stately.ai/docs/xstate/v6/durable-execution) runs a machine on a workflow host that persists progress, manages timers, and resumes work after a restart. The `xstate/durable` API is experimental.
- [Test transitions](https://stately.ai/docs/xstate/v6/testing) without running effects. [Model-based tests](https://stately.ai/docs/xstate/v6/model-based-testing) exercise paths through the machine. [Inspect running actors](https://stately.ai/docs/xstate/v6/inspect-actor-systems) to trace their events and snapshots.

## Quick start

<!-- Install tag from packages/core/package.json. scripts/check-packed-consumer.mjs typechecks the examples and runs the player. -->

```sh
npm install xstate@beta
```

<details>
<summary>Run the media player in TypeScript</summary>

Each entry in `schemas.events` gives TypeScript an event name and a payload type. These three events need no payload. An actor runs one instance of the machine, starting in `stopped`.

```ts
import { createActor, createMachine, types } from 'xstate';

const playerMachine = createMachine({
  id: 'player',
  schemas: {
    events: {
      play: types<{}>(),
      pause: types<{}>(),
      stop: types<{}>()
    }
  },
  initial: 'stopped',
  states: {
    stopped: {
      on: { play: { target: 'playing' } }
    },
    playing: {
      on: {
        pause: { target: 'paused' },
        stop: { target: 'stopped' }
      }
    },
    paused: {
      on: {
        play: { target: 'playing' },
        stop: { target: 'stopped' }
      }
    }
  }
});

const player = createActor(playerMachine).start();

player.send({ type: 'pause' });
console.log(player.getSnapshot().value); // 'stopped'

player.send({ type: 'play' });
console.log(player.getSnapshot().can({ type: 'pause' })); // true

player.send({ type: 'pause' });
console.log(player.getSnapshot().value); // 'paused'
```

Only `playing` handles `pause`. Use `snapshot.can({ type: 'pause' })` to decide whether to enable the Pause button.

[Build your first machine](https://stately.ai/docs/xstate/v6/your-first-machine) · [Read a snapshot](https://stately.ai/docs/xstate/v6/snapshots) · [Subscribe to an actor](https://stately.ai/docs/xstate/v6/listen-and-subscribe)

</details>

## Start with a coding agent

<!-- Agent authoring and verification guidance from docs/agents.md and the bundled docs in packages/core. -->

Paste this prompt into a coding agent from your project directory.

```text
Use XState v6 and TypeScript to model one workflow in this project.

In an existing app, find a feature where several flags decide which
actions are allowed. Write tests for its current behavior, then replace
those flags with a state machine. Preserve the UI and public API.
In a new project, build a file upload with cancel and retry.

Check the installed XState version. If missing, install xstate@beta.
Ask before changing an existing major version. Read agents.md and
index.md in the installed xstate package's docs directory.

Define typed events and keep transition targets visible. Use an
invoked actor for async work so leaving its state stops the actor.

Test the main path, an ignored event, and any failure, cancellation,
and retry paths. Run the tests and typecheck. Show me the event
sequences you tested and how to open the machine in Stately Studio.
```

## Interactive examples

Expand an example to see its code and diagram. Select the diagram to simulate the machine in Stately Studio without signing in or sending network requests.

<details>
<summary>Retry a failed upload with an async actor and <code>ensures</code></summary>

Entering `uploading` starts an [async actor](https://stately.ai/docs/xstate/v6/async-logic). If the request fails, the machine enters `failed`. The `retry` [transition function](https://stately.ai/docs/xstate/v6/transition-functions) returns both the next state and the change to `context`. The experimental [`ensures` check](https://stately.ai/docs/xstate/v6/transitions#postconditions) verifies that each retry increments the count once.

<a href="https://editor.stately.ai/viz#machine=Ly8geHN0YXRlLXZlcnNpb246IDYKaW1wb3J0IHsgY3JlYXRlQXN5bmNMb2dpYywgY3JlYXRlTWFjaGluZSwgdHlwZXMgfSBmcm9tICd4c3RhdGUnOwoKY29uc3QgdXBsb2FkID0gY3JlYXRlQXN5bmNMb2dpYyh7CiAgcnVuOiBhc3luYyAoeyBzaWduYWwgfSkgPT4gewogICAgY29uc3QgcmVzcG9uc2UgPSBhd2FpdCBmZXRjaCgnL3VwbG9hZCcsIHsKICAgICAgbWV0aG9kOiAnUE9TVCcsCiAgICAgIGJvZHk6IG5ldyBCbG9iKFsnSGVsbG8nXSksCiAgICAgIHNpZ25hbAogICAgfSk7CiAgICBpZiAoIXJlc3BvbnNlLm9rKSB0aHJvdyBuZXcgRXJyb3IoJ1VwbG9hZCBmYWlsZWQnKTsKICB9Cn0pOwoKY29uc3QgdXBsb2FkTWFjaGluZSA9IGNyZWF0ZU1hY2hpbmUoewogIGlkOiAndXBsb2FkJywKICBzY2hlbWFzOiB7CiAgICBjb250ZXh0OiB0eXBlczx7IHJldHJpZXM6IG51bWJlciB9PigpLAogICAgZXZlbnRzOiB7CiAgICAgIHJldHJ5OiB0eXBlczx7fT4oKQogICAgfQogIH0sCiAgY29udGV4dDogeyByZXRyaWVzOiAwIH0sCiAgaW5pdGlhbDogJ3VwbG9hZGluZycsCiAgc3RhdGVzOiB7CiAgICB1cGxvYWRpbmc6IHsKICAgICAgaW52b2tlOiB7CiAgICAgICAgc3JjOiB1cGxvYWQsCiAgICAgICAgb25Eb25lOiB7IHRhcmdldDogJ2NvbXBsZXRlJyB9LAogICAgICAgIG9uRXJyb3I6IHsgdGFyZ2V0OiAnZmFpbGVkJyB9CiAgICAgIH0KICAgIH0sCiAgICBmYWlsZWQ6IHsKICAgICAgb246IHsKICAgICAgICByZXRyeTogKHsgY29udGV4dCB9KSA9PiAoewogICAgICAgICAgdGFyZ2V0OiAndXBsb2FkaW5nJywKICAgICAgICAgIGNvbnRleHQ6IHsgcmV0cmllczogY29udGV4dC5yZXRyaWVzICsgMSB9LAogICAgICAgICAgZW5zdXJlczogewogICAgICAgICAgICBjb3VudGVkT25jZTogKHsgYmVmb3JlLCBhZnRlciB9KSA9PgogICAgICAgICAgICAgIGFmdGVyLmNvbnRleHQucmV0cmllcyA9PT0gYmVmb3JlLmNvbnRleHQucmV0cmllcyArIDEKICAgICAgICAgIH0KICAgICAgICB9KQogICAgICB9CiAgICB9LAogICAgY29tcGxldGU6IHsgdHlwZTogJ2ZpbmFsJyB9CiAgfQp9KTs&amp;format=xstate&amp;mode=Simulate&amp;expanded=1">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/readme/upload-dark.png">
    <img src=".github/readme/upload-light.png" width="650" alt="The upload failed. Retry increments the retry count and starts another upload.">
  </picture>
</a>

[Simulate the upload][upload]. Choose the error event, then `retry`. To run this code in your app, replace `/upload` with your upload endpoint.

```ts
import { createAsyncLogic, createMachine, types } from 'xstate';

const upload = createAsyncLogic({
  run: async ({ signal }) => {
    const response = await fetch('/upload', {
      method: 'POST',
      body: new Blob(['Hello']),
      signal
    });
    if (!response.ok) throw new Error('Upload failed');
  }
});

const uploadMachine = createMachine({
  id: 'upload',
  schemas: {
    context: types<{ retries: number }>(),
    events: {
      retry: types<{}>()
    }
  },
  context: { retries: 0 },
  initial: 'uploading',
  states: {
    uploading: {
      invoke: {
        src: upload,
        onDone: { target: 'complete' },
        onError: { target: 'failed' }
      }
    },
    failed: {
      on: {
        retry: ({ context }) => ({
          target: 'uploading',
          context: { retries: context.retries + 1 },
          ensures: {
            countedOnce: ({ before, after }) =>
              after.context.retries === before.context.retries + 1
          }
        })
      }
    },
    complete: { type: 'final' }
  }
});
```

</details>

<details>
<summary>Mute a video call with parallel states</summary>

Muting the microphone leaves the camera on. [Parallel states](https://stately.ai/docs/xstate/v6/parallel-states) let each control respond independently.

<a href="https://editor.stately.ai/viz#machine=Ly8geHN0YXRlLXZlcnNpb246IDYKaW1wb3J0IHsgY3JlYXRlTWFjaGluZSwgdHlwZXMgfSBmcm9tICd4c3RhdGUnOwoKY29uc3QgY2FsbE1hY2hpbmUgPSBjcmVhdGVNYWNoaW5lKHsKICBpZDogJ2NhbGwnLAogIHNjaGVtYXM6IHsKICAgIGV2ZW50czogewogICAgICBtdXRlOiB0eXBlczx7fT4oKSwKICAgICAgdW5tdXRlOiB0eXBlczx7fT4oKSwKICAgICAgZW5hYmxlOiB0eXBlczx7fT4oKSwKICAgICAgZGlzYWJsZTogdHlwZXM8e30-KCkKICAgIH0KICB9LAogIHR5cGU6ICdwYXJhbGxlbCcsCiAgc3RhdGVzOiB7CiAgICBtaWNyb3Bob25lOiB7CiAgICAgIGluaXRpYWw6ICdsaXZlJywKICAgICAgc3RhdGVzOiB7CiAgICAgICAgbGl2ZTogeyBvbjogeyBtdXRlOiB7IHRhcmdldDogJ211dGVkJyB9IH0gfSwKICAgICAgICBtdXRlZDogeyBvbjogeyB1bm11dGU6IHsgdGFyZ2V0OiAnbGl2ZScgfSB9IH0KICAgICAgfQogICAgfSwKICAgIGNhbWVyYTogewogICAgICBpbml0aWFsOiAnb2ZmJywKICAgICAgc3RhdGVzOiB7CiAgICAgICAgb2ZmOiB7IG9uOiB7IGVuYWJsZTogeyB0YXJnZXQ6ICdvbicgfSB9IH0sCiAgICAgICAgb246IHsgb246IHsgZGlzYWJsZTogeyB0YXJnZXQ6ICdvZmYnIH0gfSB9CiAgICAgIH0KICAgIH0KICB9Cn0pOw&amp;format=xstate&amp;mode=Simulate&amp;expanded=1">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/readme/call-dark.png">
    <img src=".github/readme/call-light.png" width="600" alt="The microphone is muted and the camera is on at the same time.">
  </picture>
</a>

[Simulate the call][call]. Send `enable`, then `mute`. Try `disable` and check the microphone state.

```ts
import { createMachine, types } from 'xstate';

const callMachine = createMachine({
  id: 'call',
  schemas: {
    events: {
      mute: types<{}>(),
      unmute: types<{}>(),
      enable: types<{}>(),
      disable: types<{}>()
    }
  },
  type: 'parallel',
  states: {
    microphone: {
      initial: 'live',
      states: {
        live: { on: { mute: { target: 'muted' } } },
        muted: { on: { unmute: { target: 'live' } } }
      }
    },
    camera: {
      initial: 'off',
      states: {
        off: { on: { enable: { target: 'on' } } },
        on: { on: { disable: { target: 'off' } } }
      }
    }
  }
});
```

</details>

<details>
<summary>Cancel checkout from a nested state</summary>

The parent state `order` handles `cancel` from both `address` and `payment`. Only `payment` accepts `submit`. Its target `#checkout.placed` refers to the [state ID](https://stately.ai/docs/xstate/v6/transitions#target-by-id) outside `order`.

<a href="https://editor.stately.ai/viz#machine=Ly8geHN0YXRlLXZlcnNpb246IDYKaW1wb3J0IHsgY3JlYXRlTWFjaGluZSwgdHlwZXMgfSBmcm9tICd4c3RhdGUnOwoKY29uc3QgY2hlY2tvdXRNYWNoaW5lID0gY3JlYXRlTWFjaGluZSh7CiAgaWQ6ICdjaGVja291dCcsCiAgc2NoZW1hczogewogICAgZXZlbnRzOiB7CiAgICAgIGNoZWNrb3V0OiB0eXBlczx7fT4oKSwKICAgICAgbmV4dDogdHlwZXM8e30-KCksCiAgICAgIGJhY2s6IHR5cGVzPHt9PigpLAogICAgICBzdWJtaXQ6IHR5cGVzPHt9PigpLAogICAgICBjYW5jZWw6IHR5cGVzPHt9PigpCiAgICB9CiAgfSwKICBpbml0aWFsOiAnY2FydCcsCiAgc3RhdGVzOiB7CiAgICBjYXJ0OiB7IG9uOiB7IGNoZWNrb3V0OiB7IHRhcmdldDogJ29yZGVyJyB9IH0gfSwKICAgIG9yZGVyOiB7CiAgICAgIGluaXRpYWw6ICdhZGRyZXNzJywKICAgICAgc3RhdGVzOiB7CiAgICAgICAgYWRkcmVzczogeyBvbjogeyBuZXh0OiB7IHRhcmdldDogJ3BheW1lbnQnIH0gfSB9LAogICAgICAgIHBheW1lbnQ6IHsKICAgICAgICAgIG9uOiB7CiAgICAgICAgICAgIGJhY2s6IHsgdGFyZ2V0OiAnYWRkcmVzcycgfSwKICAgICAgICAgICAgc3VibWl0OiB7IHRhcmdldDogJyNjaGVja291dC5wbGFjZWQnIH0KICAgICAgICAgIH0KICAgICAgICB9CiAgICAgIH0sCiAgICAgIG9uOiB7IGNhbmNlbDogeyB0YXJnZXQ6ICdjYXJ0JyB9IH0KICAgIH0sCiAgICBwbGFjZWQ6IHsgdHlwZTogJ2ZpbmFsJyB9CiAgfQp9KTs&amp;format=xstate&amp;mode=Simulate&amp;expanded=1">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/readme/checkout-dark.png">
    <img src=".github/readme/checkout-light.png" width="336" alt="Checkout is at payment. Cancel returns to the cart and submit places the order.">
  </picture>
</a>

[Simulate checkout][checkout]. Send `checkout`, then `next`. Compare `cancel` with `submit`.

```ts
import { createMachine, types } from 'xstate';

const checkoutMachine = createMachine({
  id: 'checkout',
  schemas: {
    events: {
      checkout: types<{}>(),
      next: types<{}>(),
      back: types<{}>(),
      submit: types<{}>(),
      cancel: types<{}>()
    }
  },
  initial: 'cart',
  states: {
    cart: { on: { checkout: { target: 'order' } } },
    order: {
      initial: 'address',
      states: {
        address: { on: { next: { target: 'payment' } } },
        payment: {
          on: {
            back: { target: 'address' },
            submit: { target: '#checkout.placed' }
          }
        }
      },
      on: { cancel: { target: 'cart' } }
    },
    placed: { type: 'final' }
  }
});
```

</details>

<details>
<summary>Resume playback after reconnecting with a history state</summary>

The [history state](https://stately.ai/docs/xstate/v6/history-states) remembers which child of `player` was active before the connection dropped. On the first connection, there is no history, so the player starts in `stopped`.

<a href="https://editor.stately.ai/viz#machine=Ly8geHN0YXRlLXZlcnNpb246IDYKaW1wb3J0IHsgY3JlYXRlTWFjaGluZSwgdHlwZXMgfSBmcm9tICd4c3RhdGUnOwoKY29uc3QgY29ubmVjdGlvbk1hY2hpbmUgPSBjcmVhdGVNYWNoaW5lKHsKICBpZDogJ2Nvbm5lY3Rpb24nLAogIHNjaGVtYXM6IHsKICAgIGV2ZW50czogewogICAgICByZWNvbm5lY3Q6IHR5cGVzPHt9PigpLAogICAgICBkaXNjb25uZWN0OiB0eXBlczx7fT4oKSwKICAgICAgcGxheTogdHlwZXM8e30-KCksCiAgICAgIHN0b3A6IHR5cGVzPHt9PigpCiAgICB9CiAgfSwKICBpbml0aWFsOiAnb2ZmbGluZScsCiAgc3RhdGVzOiB7CiAgICBvZmZsaW5lOiB7IG9uOiB7IHJlY29ubmVjdDogeyB0YXJnZXQ6ICdwbGF5ZXIuaGlzdCcgfSB9IH0sCiAgICBwbGF5ZXI6IHsKICAgICAgaW5pdGlhbDogJ3N0b3BwZWQnLAogICAgICBzdGF0ZXM6IHsKICAgICAgICBzdG9wcGVkOiB7IG9uOiB7IHBsYXk6IHsgdGFyZ2V0OiAncGxheWluZycgfSB9IH0sCiAgICAgICAgcGxheWluZzogeyBvbjogeyBzdG9wOiB7IHRhcmdldDogJ3N0b3BwZWQnIH0gfSB9LAogICAgICAgIGhpc3Q6IHsgdHlwZTogJ2hpc3RvcnknLCB0YXJnZXQ6ICdzdG9wcGVkJyB9CiAgICAgIH0sCiAgICAgIG9uOiB7IGRpc2Nvbm5lY3Q6IHsgdGFyZ2V0OiAnb2ZmbGluZScgfSB9CiAgICB9CiAgfQp9KTs&amp;format=xstate&amp;mode=Simulate&amp;expanded=1">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/readme/connection-dark.png">
    <img src=".github/readme/connection-light.png" width="450" alt="After reconnecting, the player resumes in playing instead of starting over.">
  </picture>
</a>

[Simulate a lost connection][connection]. Send `reconnect`, `play`, `disconnect`, then `reconnect`.

```ts
import { createMachine, types } from 'xstate';

const connectionMachine = createMachine({
  id: 'connection',
  schemas: {
    events: {
      reconnect: types<{}>(),
      disconnect: types<{}>(),
      play: types<{}>(),
      stop: types<{}>()
    }
  },
  initial: 'offline',
  states: {
    offline: { on: { reconnect: { target: 'player.hist' } } },
    player: {
      initial: 'stopped',
      states: {
        stopped: { on: { play: { target: 'playing' } } },
        playing: { on: { stop: { target: 'stopped' } } },
        hist: { type: 'history', target: 'stopped' }
      },
      on: { disconnect: { target: 'offline' } }
    }
  }
});
```

</details>

## Edit a machine in Stately Studio

Select **Edit a copy** when available to open a separate machine in your local workspace. Editing requires sign-in and permission to edit. The shared example stays unchanged.

To visualize your own code, select **New machine** in Stately Studio and paste your machine definition. You can also open machines from the [Stately VS Code extension](https://marketplace.visualstudio.com/items?itemName=statelyai.stately-vscode).

[Configuration reference](https://stately.ai/docs/xstate/v6/configuration) · [More examples](https://github.com/statelyai/xstate/tree/next/examples) · [Discord](https://discord.gg/xstate)

## Choose a package

<!-- Package selection and store example from docs/choose-xstate.md and packages/xstate-store/README.md. -->

Use `xstate` when states determine which events are allowed or when actors coordinate work. For a flat transition table, see [`xstate/fsm`](https://stately.ai/docs/xstate/v6/fsm).

If events update shared data without state-dependent rules, start with [`@xstate/store`](https://github.com/statelyai/xstate/tree/next/packages/xstate-store). It works independently of XState.

<details>
<summary>Update a counter with @xstate/store</summary>

```ts
import { createStore } from '@xstate/store';

const counter = createStore({
  context: { count: 0 },
  on: {
    increment: (context, event: { by: number }) => ({
      count: context.count + event.by
    })
  }
});

counter.trigger.increment({ by: 2 });
```

</details>

## Frameworks and packages

<!-- Framework integrations and companion packages from packages/*/package.json and docs/frameworks.md. -->

Use the same machine with [React](https://github.com/statelyai/xstate/tree/next/packages/xstate-react), [Vue](https://github.com/statelyai/xstate/tree/next/packages/xstate-vue), [Svelte](https://github.com/statelyai/xstate/tree/next/packages/xstate-svelte), or [Solid](https://github.com/statelyai/xstate/tree/next/packages/xstate-solid). See the [framework guide](https://stately.ai/docs/xstate/v6/frameworks).

| Package | Use it for |
| --- | --- |
| [`xstate`](#quick-start) | Statecharts, actors, and orchestration |
| [`xstate/fsm`](https://stately.ai/docs/xstate/v6/fsm) | Flat finite state machines with pure transitions |
| [`@xstate/store`](https://github.com/statelyai/xstate/tree/next/packages/xstate-store) | Standalone event-based stores and reactive atoms |
| [`@xstate/effect`](https://github.com/statelyai/xstate/tree/next/packages/xstate-effect) | Effect 4 integration for actors, schemas, and streams |
| [`@xstate/webmcp`](https://github.com/statelyai/xstate/tree/next/packages/xstate-webmcp) | Exposing actors and stores as WebMCP tools |
| [`@xstate/scxml`](https://stately.ai/docs/xstate/v6/scxml) | Creating machines from SCXML documents |
| [`@statelyai/sdk/inspect`](https://stately.ai/docs/xstate/v6/migrate-inspector) | Observing actor events and snapshots |
| [`@statelyai/test`](https://github.com/statelyai/test) | Model-based and property-based testing of apps |

### Templates

<!-- Template paths and frameworks from templates/*/package.json. -->

- TypeScript ([CodeSandbox](https://codesandbox.io/p/devbox/github/statelyai/xstate/tree/next/templates/vanilla-ts), [StackBlitz](https://stackblitz.com/github/statelyai/xstate/tree/next/templates/vanilla-ts))
- React ([CodeSandbox](https://codesandbox.io/p/devbox/github/statelyai/xstate/tree/next/templates/react-ts), [StackBlitz](https://stackblitz.com/github/statelyai/xstate/tree/next/templates/react-ts))
- Vue ([CodeSandbox](https://codesandbox.io/p/devbox/github/statelyai/xstate/tree/next/templates/vue-ts), [StackBlitz](https://stackblitz.com/github/statelyai/xstate/tree/next/templates/vue-ts))
- Svelte ([CodeSandbox](https://codesandbox.io/p/devbox/github/statelyai/xstate/tree/next/templates/svelte-ts), [StackBlitz](https://stackblitz.com/github/statelyai/xstate/tree/next/templates/svelte-ts))

### Other languages

<!-- Language implementations from python/README.md and csharp/README.md. -->

- [Python](https://github.com/statelyai/xstate/tree/next/python) ([PyPI](https://pypi.org/project/xstate/))
- [C#](https://github.com/statelyai/xstate/tree/next/csharp) ([NuGet](https://www.nuget.org/packages/XState))

### Statechart resources

- [Why state machines](https://stately.ai/docs/xstate/v6/why-state-machines)
- [The World of Statecharts](https://statecharts.github.io/) by Erik Mogensen
- [Statecharts: A Visual Formalism for Complex Systems](https://www.sciencedirect.com/science/article/pii/0167642387900359/pdf) by David Harel
- [SCXML specification](https://www.w3.org/TR/scxml/)

## Sponsors

Special thanks to the sponsors who support this open-source project:

<img src="https://opencollective.com/xstate/tiers/backer/badge.svg?label=sponsors&color=brightgreen" />

## SemVer policy

We do not intend to introduce breaking changes to the runtime API in minor or patch releases. Changes to runtime behavior in minor releases can affect specific machine configurations. Check the [release notes](https://github.com/statelyai/xstate/releases) before upgrading.

Minor releases can change TypeScript declarations or drop support for older TypeScript versions.

Each integration release updates its peer dependency range to include the latest XState version. You can usually update `xstate` independently. When you update an integration such as `@xstate/react`, update `xstate` too.

<!-- Versioned Studio sources match the TypeScript examples above. See scripts/check-packed-consumer.mjs. -->

[player]: https://editor.stately.ai/viz#machine=Ly8geHN0YXRlLXZlcnNpb246IDYKaW1wb3J0IHsgY3JlYXRlQWN0b3IsIGNyZWF0ZU1hY2hpbmUsIHR5cGVzIH0gZnJvbSAneHN0YXRlJzsKCmNvbnN0IHBsYXllck1hY2hpbmUgPSBjcmVhdGVNYWNoaW5lKHsKICBpZDogJ3BsYXllcicsCiAgc2NoZW1hczogewogICAgZXZlbnRzOiB7CiAgICAgIHBsYXk6IHR5cGVzPHt9PigpLAogICAgICBwYXVzZTogdHlwZXM8e30-KCksCiAgICAgIHN0b3A6IHR5cGVzPHt9PigpCiAgICB9CiAgfSwKICBpbml0aWFsOiAnc3RvcHBlZCcsCiAgc3RhdGVzOiB7CiAgICBzdG9wcGVkOiB7CiAgICAgIG9uOiB7IHBsYXk6IHsgdGFyZ2V0OiAncGxheWluZycgfSB9CiAgICB9LAogICAgcGxheWluZzogewogICAgICBvbjogewogICAgICAgIHBhdXNlOiB7IHRhcmdldDogJ3BhdXNlZCcgfSwKICAgICAgICBzdG9wOiB7IHRhcmdldDogJ3N0b3BwZWQnIH0KICAgICAgfQogICAgfSwKICAgIHBhdXNlZDogewogICAgICBvbjogewogICAgICAgIHBsYXk6IHsgdGFyZ2V0OiAncGxheWluZycgfSwKICAgICAgICBzdG9wOiB7IHRhcmdldDogJ3N0b3BwZWQnIH0KICAgICAgfQogICAgfQogIH0KfSk7&format=xstate&mode=Simulate&expanded=1
[upload]: https://editor.stately.ai/viz#machine=Ly8geHN0YXRlLXZlcnNpb246IDYKaW1wb3J0IHsgY3JlYXRlQXN5bmNMb2dpYywgY3JlYXRlTWFjaGluZSwgdHlwZXMgfSBmcm9tICd4c3RhdGUnOwoKY29uc3QgdXBsb2FkID0gY3JlYXRlQXN5bmNMb2dpYyh7CiAgcnVuOiBhc3luYyAoeyBzaWduYWwgfSkgPT4gewogICAgY29uc3QgcmVzcG9uc2UgPSBhd2FpdCBmZXRjaCgnL3VwbG9hZCcsIHsKICAgICAgbWV0aG9kOiAnUE9TVCcsCiAgICAgIGJvZHk6IG5ldyBCbG9iKFsnSGVsbG8nXSksCiAgICAgIHNpZ25hbAogICAgfSk7CiAgICBpZiAoIXJlc3BvbnNlLm9rKSB0aHJvdyBuZXcgRXJyb3IoJ1VwbG9hZCBmYWlsZWQnKTsKICB9Cn0pOwoKY29uc3QgdXBsb2FkTWFjaGluZSA9IGNyZWF0ZU1hY2hpbmUoewogIGlkOiAndXBsb2FkJywKICBzY2hlbWFzOiB7CiAgICBjb250ZXh0OiB0eXBlczx7IHJldHJpZXM6IG51bWJlciB9PigpLAogICAgZXZlbnRzOiB7CiAgICAgIHJldHJ5OiB0eXBlczx7fT4oKQogICAgfQogIH0sCiAgY29udGV4dDogeyByZXRyaWVzOiAwIH0sCiAgaW5pdGlhbDogJ3VwbG9hZGluZycsCiAgc3RhdGVzOiB7CiAgICB1cGxvYWRpbmc6IHsKICAgICAgaW52b2tlOiB7CiAgICAgICAgc3JjOiB1cGxvYWQsCiAgICAgICAgb25Eb25lOiB7IHRhcmdldDogJ2NvbXBsZXRlJyB9LAogICAgICAgIG9uRXJyb3I6IHsgdGFyZ2V0OiAnZmFpbGVkJyB9CiAgICAgIH0KICAgIH0sCiAgICBmYWlsZWQ6IHsKICAgICAgb246IHsKICAgICAgICByZXRyeTogKHsgY29udGV4dCB9KSA9PiAoewogICAgICAgICAgdGFyZ2V0OiAndXBsb2FkaW5nJywKICAgICAgICAgIGNvbnRleHQ6IHsgcmV0cmllczogY29udGV4dC5yZXRyaWVzICsgMSB9LAogICAgICAgICAgZW5zdXJlczogewogICAgICAgICAgICBjb3VudGVkT25jZTogKHsgYmVmb3JlLCBhZnRlciB9KSA9PgogICAgICAgICAgICAgIGFmdGVyLmNvbnRleHQucmV0cmllcyA9PT0gYmVmb3JlLmNvbnRleHQucmV0cmllcyArIDEKICAgICAgICAgIH0KICAgICAgICB9KQogICAgICB9CiAgICB9LAogICAgY29tcGxldGU6IHsgdHlwZTogJ2ZpbmFsJyB9CiAgfQp9KTs&format=xstate&mode=Simulate&expanded=1
[call]: https://editor.stately.ai/viz#machine=Ly8geHN0YXRlLXZlcnNpb246IDYKaW1wb3J0IHsgY3JlYXRlTWFjaGluZSwgdHlwZXMgfSBmcm9tICd4c3RhdGUnOwoKY29uc3QgY2FsbE1hY2hpbmUgPSBjcmVhdGVNYWNoaW5lKHsKICBpZDogJ2NhbGwnLAogIHNjaGVtYXM6IHsKICAgIGV2ZW50czogewogICAgICBtdXRlOiB0eXBlczx7fT4oKSwKICAgICAgdW5tdXRlOiB0eXBlczx7fT4oKSwKICAgICAgZW5hYmxlOiB0eXBlczx7fT4oKSwKICAgICAgZGlzYWJsZTogdHlwZXM8e30-KCkKICAgIH0KICB9LAogIHR5cGU6ICdwYXJhbGxlbCcsCiAgc3RhdGVzOiB7CiAgICBtaWNyb3Bob25lOiB7CiAgICAgIGluaXRpYWw6ICdsaXZlJywKICAgICAgc3RhdGVzOiB7CiAgICAgICAgbGl2ZTogeyBvbjogeyBtdXRlOiB7IHRhcmdldDogJ211dGVkJyB9IH0gfSwKICAgICAgICBtdXRlZDogeyBvbjogeyB1bm11dGU6IHsgdGFyZ2V0OiAnbGl2ZScgfSB9IH0KICAgICAgfQogICAgfSwKICAgIGNhbWVyYTogewogICAgICBpbml0aWFsOiAnb2ZmJywKICAgICAgc3RhdGVzOiB7CiAgICAgICAgb2ZmOiB7IG9uOiB7IGVuYWJsZTogeyB0YXJnZXQ6ICdvbicgfSB9IH0sCiAgICAgICAgb246IHsgb246IHsgZGlzYWJsZTogeyB0YXJnZXQ6ICdvZmYnIH0gfSB9CiAgICAgIH0KICAgIH0KICB9Cn0pOw&format=xstate&mode=Simulate&expanded=1
[checkout]: https://editor.stately.ai/viz#machine=Ly8geHN0YXRlLXZlcnNpb246IDYKaW1wb3J0IHsgY3JlYXRlTWFjaGluZSwgdHlwZXMgfSBmcm9tICd4c3RhdGUnOwoKY29uc3QgY2hlY2tvdXRNYWNoaW5lID0gY3JlYXRlTWFjaGluZSh7CiAgaWQ6ICdjaGVja291dCcsCiAgc2NoZW1hczogewogICAgZXZlbnRzOiB7CiAgICAgIGNoZWNrb3V0OiB0eXBlczx7fT4oKSwKICAgICAgbmV4dDogdHlwZXM8e30-KCksCiAgICAgIGJhY2s6IHR5cGVzPHt9PigpLAogICAgICBzdWJtaXQ6IHR5cGVzPHt9PigpLAogICAgICBjYW5jZWw6IHR5cGVzPHt9PigpCiAgICB9CiAgfSwKICBpbml0aWFsOiAnY2FydCcsCiAgc3RhdGVzOiB7CiAgICBjYXJ0OiB7IG9uOiB7IGNoZWNrb3V0OiB7IHRhcmdldDogJ29yZGVyJyB9IH0gfSwKICAgIG9yZGVyOiB7CiAgICAgIGluaXRpYWw6ICdhZGRyZXNzJywKICAgICAgc3RhdGVzOiB7CiAgICAgICAgYWRkcmVzczogeyBvbjogeyBuZXh0OiB7IHRhcmdldDogJ3BheW1lbnQnIH0gfSB9LAogICAgICAgIHBheW1lbnQ6IHsKICAgICAgICAgIG9uOiB7CiAgICAgICAgICAgIGJhY2s6IHsgdGFyZ2V0OiAnYWRkcmVzcycgfSwKICAgICAgICAgICAgc3VibWl0OiB7IHRhcmdldDogJyNjaGVja291dC5wbGFjZWQnIH0KICAgICAgICAgIH0KICAgICAgICB9CiAgICAgIH0sCiAgICAgIG9uOiB7IGNhbmNlbDogeyB0YXJnZXQ6ICdjYXJ0JyB9IH0KICAgIH0sCiAgICBwbGFjZWQ6IHsgdHlwZTogJ2ZpbmFsJyB9CiAgfQp9KTs&format=xstate&mode=Simulate&expanded=1
[connection]: https://editor.stately.ai/viz#machine=Ly8geHN0YXRlLXZlcnNpb246IDYKaW1wb3J0IHsgY3JlYXRlTWFjaGluZSwgdHlwZXMgfSBmcm9tICd4c3RhdGUnOwoKY29uc3QgY29ubmVjdGlvbk1hY2hpbmUgPSBjcmVhdGVNYWNoaW5lKHsKICBpZDogJ2Nvbm5lY3Rpb24nLAogIHNjaGVtYXM6IHsKICAgIGV2ZW50czogewogICAgICByZWNvbm5lY3Q6IHR5cGVzPHt9PigpLAogICAgICBkaXNjb25uZWN0OiB0eXBlczx7fT4oKSwKICAgICAgcGxheTogdHlwZXM8e30-KCksCiAgICAgIHN0b3A6IHR5cGVzPHt9PigpCiAgICB9CiAgfSwKICBpbml0aWFsOiAnb2ZmbGluZScsCiAgc3RhdGVzOiB7CiAgICBvZmZsaW5lOiB7IG9uOiB7IHJlY29ubmVjdDogeyB0YXJnZXQ6ICdwbGF5ZXIuaGlzdCcgfSB9IH0sCiAgICBwbGF5ZXI6IHsKICAgICAgaW5pdGlhbDogJ3N0b3BwZWQnLAogICAgICBzdGF0ZXM6IHsKICAgICAgICBzdG9wcGVkOiB7IG9uOiB7IHBsYXk6IHsgdGFyZ2V0OiAncGxheWluZycgfSB9IH0sCiAgICAgICAgcGxheWluZzogeyBvbjogeyBzdG9wOiB7IHRhcmdldDogJ3N0b3BwZWQnIH0gfSB9LAogICAgICAgIGhpc3Q6IHsgdHlwZTogJ2hpc3RvcnknLCB0YXJnZXQ6ICdzdG9wcGVkJyB9CiAgICAgIH0sCiAgICAgIG9uOiB7IGRpc2Nvbm5lY3Q6IHsgdGFyZ2V0OiAnb2ZmbGluZScgfSB9CiAgICB9CiAgfQp9KTs&format=xstate&mode=Simulate&expanded=1
