<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/statelyai/public-assets/main/logos/xstate-logo-white-nobg.svg">
    <img alt="XState" src="https://raw.githubusercontent.com/statelyai/public-assets/main/logos/xstate-logo-black-nobg.svg" width="200">
  </picture>
</h1>

<!-- Public API and dependencies from packages/core/package.json and packages/core/src/index.ts. -->

XState is a JavaScript and TypeScript library for state machines and actors. Use it when the same event should do different things depending on the current state. A media player can pause while playing, ignore pause while stopped, and resume where it left off.

This is the v6 beta. Its APIs differ from [XState v5](https://stately.ai/docs). [Migrate from v5](https://github.com/statelyai/xstate/blob/next/docs/xstate-v5-to-v6.md).

[Quick start](#quick-start) · [Interactive examples](#interactive-examples) · [Choose a package](#choose-a-package) · [v6 documentation](https://github.com/statelyai/xstate/blob/next/docs/quick-start.md)

<a href="https://cdn.jsdelivr.net/gh/statelyai/xstate@7e073d39d505bd72994fb89bccff601e699e756e/.github/readme/player.mp4">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/readme/player-dark.png">
    <img src=".github/readme/player-light.png" width="840" alt="Play the video showing the pause event, the highlighted XState code, and the paused state in Stately Studio.">
  </picture>
</a>

[Watch the 20-second video](https://cdn.jsdelivr.net/gh/statelyai/xstate@7e073d39d505bd72994fb89bccff601e699e756e/.github/readme/player.mp4) · [Simulate the player in Stately Studio][player]

The diagram comes from the machine below. Send `play`, then `pause` in Studio. Select the `play` step in the history and try `stop` instead.

## Quick start

<!-- Install tag from packages/core/package.json. The first TypeScript example runs in scripts/check-packed-consumer.mjs. -->

```sh
npm install xstate@beta
```

The machine defines which events each state handles. An actor runs one instance of the machine, starting in `stopped`.

```ts
import { createActor, createMachine } from 'xstate';

const playerMachine = createMachine({
  id: 'player',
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

Only `playing` handles `pause`. The first `pause` leaves the player in `stopped`. After `play`, the same event takes it to `paused`. Use `snapshot.can({ type: 'pause' })` to decide whether to enable the Pause button.

[Build your first machine](https://github.com/statelyai/xstate/blob/next/docs/your-first-machine.md) · [Read a snapshot](https://github.com/statelyai/xstate/blob/next/docs/snapshots.md) · [Subscribe to an actor](https://github.com/statelyai/xstate/blob/next/docs/listen-and-subscribe.md)

## Interactive examples

Open any diagram to simulate its machine in Stately Studio without signing in. The simulation follows transitions without running your network requests.

### Retry a failed upload

Entering `uploading` starts an [async actor](https://github.com/statelyai/xstate/blob/next/docs/async-logic.md). If the request fails, the machine enters `failed`. In v6, the `retry` [transition function](https://github.com/statelyai/xstate/blob/next/docs/transition-functions.md) returns both the next state and the change to `context`.

<a href="https://editor.stately.ai/viz#machine=Ly8geHN0YXRlLXZlcnNpb246IDYKaW1wb3J0IHsgY3JlYXRlQXN5bmNMb2dpYywgY3JlYXRlTWFjaGluZSB9IGZyb20gJ3hzdGF0ZSc7Cgpjb25zdCB1cGxvYWQgPSBjcmVhdGVBc3luY0xvZ2ljKHsKICBydW46IGFzeW5jICh7IHNpZ25hbCB9KSA9PiB7CiAgICBjb25zdCByZXNwb25zZSA9IGF3YWl0IGZldGNoKCcvdXBsb2FkJywgewogICAgICBtZXRob2Q6ICdQT1NUJywKICAgICAgYm9keTogbmV3IEJsb2IoWydIZWxsbyddKSwKICAgICAgc2lnbmFsCiAgICB9KTsKICAgIGlmICghcmVzcG9uc2Uub2spIHRocm93IG5ldyBFcnJvcignVXBsb2FkIGZhaWxlZCcpOwogIH0KfSk7Cgpjb25zdCB1cGxvYWRNYWNoaW5lID0gY3JlYXRlTWFjaGluZSh7CiAgaWQ6ICd1cGxvYWQnLAogIGNvbnRleHQ6IHsgcmV0cmllczogMCB9LAogIGluaXRpYWw6ICd1cGxvYWRpbmcnLAogIHN0YXRlczogewogICAgdXBsb2FkaW5nOiB7CiAgICAgIGludm9rZTogewogICAgICAgIHNyYzogdXBsb2FkLAogICAgICAgIG9uRG9uZTogeyB0YXJnZXQ6ICdjb21wbGV0ZScgfSwKICAgICAgICBvbkVycm9yOiB7IHRhcmdldDogJ2ZhaWxlZCcgfQogICAgICB9CiAgICB9LAogICAgZmFpbGVkOiB7CiAgICAgIG9uOiB7CiAgICAgICAgcmV0cnk6ICh7IGNvbnRleHQgfSkgPT4gKHsKICAgICAgICAgIHRhcmdldDogJ3VwbG9hZGluZycsCiAgICAgICAgICBjb250ZXh0OiB7IHJldHJpZXM6IGNvbnRleHQucmV0cmllcyArIDEgfQogICAgICAgIH0pCiAgICAgIH0KICAgIH0sCiAgICBjb21wbGV0ZTogeyB0eXBlOiAnZmluYWwnIH0KICB9Cn0pOw&amp;format=xstate&amp;mode=Simulate&amp;expanded=1">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/readme/upload-dark.png">
    <img src=".github/readme/upload-light.png" width="540" alt="The upload failed. Retry increments the retry count and starts another upload.">
  </picture>
</a>

[Simulate the upload][upload]. Choose the error event, then `retry`. To run this code in your app, replace `/upload` with your upload endpoint.

```ts
import { createAsyncLogic, createMachine } from 'xstate';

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
          context: { retries: context.retries + 1 }
        })
      }
    },
    complete: { type: 'final' }
  }
});
```

### Mute a video call

Muting the microphone leaves the camera on. [Parallel states](https://github.com/statelyai/xstate/blob/next/docs/parallel-states.md) let each control respond independently.

<a href="https://editor.stately.ai/viz#machine=Ly8geHN0YXRlLXZlcnNpb246IDYKaW1wb3J0IHsgY3JlYXRlTWFjaGluZSB9IGZyb20gJ3hzdGF0ZSc7Cgpjb25zdCBjYWxsTWFjaGluZSA9IGNyZWF0ZU1hY2hpbmUoewogIGlkOiAnY2FsbCcsCiAgdHlwZTogJ3BhcmFsbGVsJywKICBzdGF0ZXM6IHsKICAgIG1pY3JvcGhvbmU6IHsKICAgICAgaW5pdGlhbDogJ2xpdmUnLAogICAgICBzdGF0ZXM6IHsKICAgICAgICBsaXZlOiB7IG9uOiB7IG11dGU6IHsgdGFyZ2V0OiAnbXV0ZWQnIH0gfSB9LAogICAgICAgIG11dGVkOiB7IG9uOiB7IHVubXV0ZTogeyB0YXJnZXQ6ICdsaXZlJyB9IH0gfQogICAgICB9CiAgICB9LAogICAgY2FtZXJhOiB7CiAgICAgIGluaXRpYWw6ICdvZmYnLAogICAgICBzdGF0ZXM6IHsKICAgICAgICBvZmY6IHsgb246IHsgZW5hYmxlOiB7IHRhcmdldDogJ29uJyB9IH0gfSwKICAgICAgICBvbjogeyBvbjogeyBkaXNhYmxlOiB7IHRhcmdldDogJ29mZicgfSB9IH0KICAgICAgfQogICAgfQogIH0KfSk7&amp;format=xstate&amp;mode=Simulate&amp;expanded=1">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/readme/call-dark.png">
    <img src=".github/readme/call-light.png" width="600" alt="The microphone is muted and the camera is on at the same time.">
  </picture>
</a>

[Simulate the call][call]. Send `enable`, then `mute`. Try `disable` and check the microphone state.

```ts
import { createMachine } from 'xstate';

const callMachine = createMachine({
  id: 'call',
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

### Cancel checkout

The parent state `order` handles `cancel` from both `address` and `payment`. Only `payment` accepts `submit`. Its target `#checkout.placed` refers to the [state ID](https://github.com/statelyai/xstate/blob/next/docs/transitions.md#target-by-id) outside `order`.

<a href="https://editor.stately.ai/viz#machine=Ly8geHN0YXRlLXZlcnNpb246IDYKaW1wb3J0IHsgY3JlYXRlTWFjaGluZSB9IGZyb20gJ3hzdGF0ZSc7Cgpjb25zdCBjaGVja291dE1hY2hpbmUgPSBjcmVhdGVNYWNoaW5lKHsKICBpZDogJ2NoZWNrb3V0JywKICBpbml0aWFsOiAnY2FydCcsCiAgc3RhdGVzOiB7CiAgICBjYXJ0OiB7IG9uOiB7IGNoZWNrb3V0OiB7IHRhcmdldDogJ29yZGVyJyB9IH0gfSwKICAgIG9yZGVyOiB7CiAgICAgIGluaXRpYWw6ICdhZGRyZXNzJywKICAgICAgc3RhdGVzOiB7CiAgICAgICAgYWRkcmVzczogeyBvbjogeyBuZXh0OiB7IHRhcmdldDogJ3BheW1lbnQnIH0gfSB9LAogICAgICAgIHBheW1lbnQ6IHsKICAgICAgICAgIG9uOiB7CiAgICAgICAgICAgIGJhY2s6IHsgdGFyZ2V0OiAnYWRkcmVzcycgfSwKICAgICAgICAgICAgc3VibWl0OiB7IHRhcmdldDogJyNjaGVja291dC5wbGFjZWQnIH0KICAgICAgICAgIH0KICAgICAgICB9CiAgICAgIH0sCiAgICAgIG9uOiB7IGNhbmNlbDogeyB0YXJnZXQ6ICdjYXJ0JyB9IH0KICAgIH0sCiAgICBwbGFjZWQ6IHsgdHlwZTogJ2ZpbmFsJyB9CiAgfQp9KTs&amp;format=xstate&amp;mode=Simulate&amp;expanded=1">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/readme/checkout-dark.png">
    <img src=".github/readme/checkout-light.png" width="336" alt="Checkout is at payment. Cancel returns to the cart and submit places the order.">
  </picture>
</a>

[Simulate checkout][checkout]. Send `checkout`, then `next`. Compare `cancel` with `submit`.

```ts
import { createMachine } from 'xstate';

const checkoutMachine = createMachine({
  id: 'checkout',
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

### Resume playback after reconnecting

The [history state](https://github.com/statelyai/xstate/blob/next/docs/history-states.md) remembers which child of `player` was active before the connection dropped. On the first connection, there is no history, so the player starts in `stopped`.

<a href="https://editor.stately.ai/viz#machine=Ly8geHN0YXRlLXZlcnNpb246IDYKaW1wb3J0IHsgY3JlYXRlTWFjaGluZSB9IGZyb20gJ3hzdGF0ZSc7Cgpjb25zdCBjb25uZWN0aW9uTWFjaGluZSA9IGNyZWF0ZU1hY2hpbmUoewogIGlkOiAnY29ubmVjdGlvbicsCiAgaW5pdGlhbDogJ29mZmxpbmUnLAogIHN0YXRlczogewogICAgb2ZmbGluZTogeyBvbjogeyByZWNvbm5lY3Q6IHsgdGFyZ2V0OiAncGxheWVyLmhpc3QnIH0gfSB9LAogICAgcGxheWVyOiB7CiAgICAgIGluaXRpYWw6ICdzdG9wcGVkJywKICAgICAgc3RhdGVzOiB7CiAgICAgICAgc3RvcHBlZDogeyBvbjogeyBwbGF5OiB7IHRhcmdldDogJ3BsYXlpbmcnIH0gfSB9LAogICAgICAgIHBsYXlpbmc6IHsgb246IHsgc3RvcDogeyB0YXJnZXQ6ICdzdG9wcGVkJyB9IH0gfSwKICAgICAgICBoaXN0OiB7IHR5cGU6ICdoaXN0b3J5JywgdGFyZ2V0OiAnc3RvcHBlZCcgfQogICAgICB9LAogICAgICBvbjogeyBkaXNjb25uZWN0OiB7IHRhcmdldDogJ29mZmxpbmUnIH0gfQogICAgfQogIH0KfSk7&amp;format=xstate&amp;mode=Simulate&amp;expanded=1">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/readme/connection-dark.png">
    <img src=".github/readme/connection-light.png" width="450" alt="After reconnecting, the player resumes in playing instead of starting over.">
  </picture>
</a>

[Simulate a lost connection][connection]. Send `reconnect`, `play`, `disconnect`, then `reconnect`.

```ts
import { createMachine } from 'xstate';

const connectionMachine = createMachine({
  id: 'connection',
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

## Edit a machine in Stately Studio

To edit a diagram, select **Edit a copy** in the standalone simulation when available. Studio opens a separate machine in your local workspace. Editing requires sign-in and permission to edit. The original link keeps its starting definition.

To visualize your own code, select **New machine** in Stately Studio and paste your machine definition. You can also open machines from the [Stately VS Code extension](https://marketplace.visualstudio.com/items?itemName=statelyai.stately-vscode).

## Migrating from v5

<!-- v6 authoring replacements from src/index.ts, src/transitionActions.ts and src/types.ts -->

| XState v5 | XState v6 |
| --- | --- |
| `assign(...)` | Return a shallow `{ context: { ... } }` patch from a transition, entry or exit function. |
| `fromPromise(fn)` | `createAsyncLogic({ run: fn })` from `xstate`. |
| `types: {} as { ... }` | `schemas` with `types<T>()` for type-only schemas or Standard Schema for runtime schemas. |
| `{ target, guard, actions }` | A transition function that checks its condition and returns `{ target, context }`. Queue effects with `enq`. |

## Working with XState

<!-- Documentation topics from docs/meta.json. -->

- [States and events](https://github.com/statelyai/xstate/blob/next/docs/states-events-transitions.md) define which transitions are possible.
- [Transition functions](https://github.com/statelyai/xstate/blob/next/docs/transition-functions.md) can check a condition and update [context](https://github.com/statelyai/xstate/blob/next/docs/context.md). Use [typestates](https://github.com/statelyai/xstate/blob/next/docs/typestates.md) to narrow context by state.
- [Invoke an actor](https://github.com/statelyai/xstate/blob/next/docs/invoke.md) to start work when a state becomes active and stop it when the state exits. See [async requests](https://github.com/statelyai/xstate/blob/next/docs/async-requests.md).
- [Inspect an actor system](https://github.com/statelyai/xstate/blob/next/docs/inspect-actor-systems.md) to follow events between running actors.
- [Test a machine](https://github.com/statelyai/xstate/blob/next/docs/testing.md) or [generate paths](https://github.com/statelyai/xstate/blob/next/docs/model-based-testing.md) through its states.

[Configuration reference](https://github.com/statelyai/xstate/blob/next/docs/configuration.md) · [More examples](https://github.com/statelyai/xstate/tree/next/examples) · [VS Code extension](https://marketplace.visualstudio.com/items?itemName=statelyai.stately-vscode) · [Discord](https://discord.gg/xstate)

## Choose a package

<!-- Package selection and store example from docs/choose-xstate.md and packages/xstate-store/README.md. -->

Use `xstate` when states determine which events are allowed or when actors coordinate work. For a flat transition table, see [`xstate/fsm`](https://github.com/statelyai/xstate/blob/next/docs/fsm.md).

If events update shared data without state-dependent rules, start with [`@xstate/store`](https://github.com/statelyai/xstate/tree/next/packages/xstate-store). It works independently of XState.

```ts
import { createStore } from '@xstate/store';

const counter = createStore({
  context: { count: 0 },
  on: {
    increment: (context) => ({ count: context.count + 1 })
  }
});
```

## Frameworks and packages

<!-- Framework integrations and companion packages from packages/*/package.json and docs/frameworks.md. -->

Use the same machine with [React](https://github.com/statelyai/xstate/tree/next/packages/xstate-react), [Vue](https://github.com/statelyai/xstate/tree/next/packages/xstate-vue), [Svelte](https://github.com/statelyai/xstate/tree/next/packages/xstate-svelte), or [Solid](https://github.com/statelyai/xstate/tree/next/packages/xstate-solid). See the [framework guide](https://github.com/statelyai/xstate/blob/next/docs/frameworks.md).

| Package | Use it for |
| --- | --- |
| [`xstate`](#quick-start) | Statecharts, actors, and orchestration |
| [`xstate/fsm`](https://github.com/statelyai/xstate/blob/next/docs/fsm.md) | Flat finite state machines with pure transitions |
| [`@xstate/store`](https://github.com/statelyai/xstate/tree/next/packages/xstate-store) | Standalone event-based stores and reactive atoms |
| [`@xstate/effect`](https://github.com/statelyai/xstate/tree/next/packages/xstate-effect) | Effect 4 integration for actors, schemas, and streams |
| [`@xstate/webmcp`](https://github.com/statelyai/xstate/tree/next/packages/xstate-webmcp) | Exposing actors and stores as WebMCP tools |
| [`@xstate/scxml`](https://github.com/statelyai/xstate/blob/next/docs/scxml.md) | Creating machines from SCXML documents |
| [`@statelyai/sdk/inspect`](https://github.com/statelyai/xstate/blob/next/docs/migrate-inspector.md) | Observing actor events and snapshots |
| [`@statelyai/test`](https://github.com/statelyai/test) | Model-based and property-based testing of apps |

### Templates

<!-- Template paths and frameworks from templates/*/package.json. -->

- TypeScript ([CodeSandbox](https://codesandbox.io/p/devbox/github/statelyai/xstate/tree/next/templates/vanilla-ts), [StackBlitz](https://stackblitz.com/github/statelyai/xstate/tree/next/templates/vanilla-ts))
- React ([CodeSandbox](https://codesandbox.io/p/devbox/github/statelyai/xstate/tree/next/templates/react-ts), [StackBlitz](https://stackblitz.com/github/statelyai/xstate/tree/next/templates/react-ts))
- Vue ([CodeSandbox](https://codesandbox.io/p/devbox/github/statelyai/xstate/tree/next/templates/vue-ts), [StackBlitz](https://stackblitz.com/github/statelyai/xstate/tree/next/templates/vue-ts))
- Svelte ([CodeSandbox](https://codesandbox.io/p/devbox/github/statelyai/xstate/tree/next/templates/svelte-ts), [StackBlitz](https://stackblitz.com/github/statelyai/xstate/tree/next/templates/svelte-ts))

### Other languages

[Python](https://github.com/statelyai/xstate/tree/next/python) and [C#](https://github.com/statelyai/xstate/tree/next/csharp) follow XState v6 semantics and release independently on [PyPI](https://pypi.org/project/xstate/) and [NuGet](https://www.nuget.org/packages/XState).

### Statechart resources

- [Why state machines](https://github.com/statelyai/xstate/blob/next/docs/why-state-machines.md)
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

[player]: https://editor.stately.ai/viz#machine=Ly8geHN0YXRlLXZlcnNpb246IDYKaW1wb3J0IHsgY3JlYXRlQWN0b3IsIGNyZWF0ZU1hY2hpbmUgfSBmcm9tICd4c3RhdGUnOwoKY29uc3QgcGxheWVyTWFjaGluZSA9IGNyZWF0ZU1hY2hpbmUoewogIGlkOiAncGxheWVyJywKICBpbml0aWFsOiAnc3RvcHBlZCcsCiAgc3RhdGVzOiB7CiAgICBzdG9wcGVkOiB7CiAgICAgIG9uOiB7IHBsYXk6IHsgdGFyZ2V0OiAncGxheWluZycgfSB9CiAgICB9LAogICAgcGxheWluZzogewogICAgICBvbjogewogICAgICAgIHBhdXNlOiB7IHRhcmdldDogJ3BhdXNlZCcgfSwKICAgICAgICBzdG9wOiB7IHRhcmdldDogJ3N0b3BwZWQnIH0KICAgICAgfQogICAgfSwKICAgIHBhdXNlZDogewogICAgICBvbjogewogICAgICAgIHBsYXk6IHsgdGFyZ2V0OiAncGxheWluZycgfSwKICAgICAgICBzdG9wOiB7IHRhcmdldDogJ3N0b3BwZWQnIH0KICAgICAgfQogICAgfQogIH0KfSk7&format=xstate&mode=Simulate&expanded=1
[upload]: https://editor.stately.ai/viz#machine=Ly8geHN0YXRlLXZlcnNpb246IDYKaW1wb3J0IHsgY3JlYXRlQXN5bmNMb2dpYywgY3JlYXRlTWFjaGluZSB9IGZyb20gJ3hzdGF0ZSc7Cgpjb25zdCB1cGxvYWQgPSBjcmVhdGVBc3luY0xvZ2ljKHsKICBydW46IGFzeW5jICh7IHNpZ25hbCB9KSA9PiB7CiAgICBjb25zdCByZXNwb25zZSA9IGF3YWl0IGZldGNoKCcvdXBsb2FkJywgewogICAgICBtZXRob2Q6ICdQT1NUJywKICAgICAgYm9keTogbmV3IEJsb2IoWydIZWxsbyddKSwKICAgICAgc2lnbmFsCiAgICB9KTsKICAgIGlmICghcmVzcG9uc2Uub2spIHRocm93IG5ldyBFcnJvcignVXBsb2FkIGZhaWxlZCcpOwogIH0KfSk7Cgpjb25zdCB1cGxvYWRNYWNoaW5lID0gY3JlYXRlTWFjaGluZSh7CiAgaWQ6ICd1cGxvYWQnLAogIGNvbnRleHQ6IHsgcmV0cmllczogMCB9LAogIGluaXRpYWw6ICd1cGxvYWRpbmcnLAogIHN0YXRlczogewogICAgdXBsb2FkaW5nOiB7CiAgICAgIGludm9rZTogewogICAgICAgIHNyYzogdXBsb2FkLAogICAgICAgIG9uRG9uZTogeyB0YXJnZXQ6ICdjb21wbGV0ZScgfSwKICAgICAgICBvbkVycm9yOiB7IHRhcmdldDogJ2ZhaWxlZCcgfQogICAgICB9CiAgICB9LAogICAgZmFpbGVkOiB7CiAgICAgIG9uOiB7CiAgICAgICAgcmV0cnk6ICh7IGNvbnRleHQgfSkgPT4gKHsKICAgICAgICAgIHRhcmdldDogJ3VwbG9hZGluZycsCiAgICAgICAgICBjb250ZXh0OiB7IHJldHJpZXM6IGNvbnRleHQucmV0cmllcyArIDEgfQogICAgICAgIH0pCiAgICAgIH0KICAgIH0sCiAgICBjb21wbGV0ZTogeyB0eXBlOiAnZmluYWwnIH0KICB9Cn0pOw&format=xstate&mode=Simulate&expanded=1
[call]: https://editor.stately.ai/viz#machine=Ly8geHN0YXRlLXZlcnNpb246IDYKaW1wb3J0IHsgY3JlYXRlTWFjaGluZSB9IGZyb20gJ3hzdGF0ZSc7Cgpjb25zdCBjYWxsTWFjaGluZSA9IGNyZWF0ZU1hY2hpbmUoewogIGlkOiAnY2FsbCcsCiAgdHlwZTogJ3BhcmFsbGVsJywKICBzdGF0ZXM6IHsKICAgIG1pY3JvcGhvbmU6IHsKICAgICAgaW5pdGlhbDogJ2xpdmUnLAogICAgICBzdGF0ZXM6IHsKICAgICAgICBsaXZlOiB7IG9uOiB7IG11dGU6IHsgdGFyZ2V0OiAnbXV0ZWQnIH0gfSB9LAogICAgICAgIG11dGVkOiB7IG9uOiB7IHVubXV0ZTogeyB0YXJnZXQ6ICdsaXZlJyB9IH0gfQogICAgICB9CiAgICB9LAogICAgY2FtZXJhOiB7CiAgICAgIGluaXRpYWw6ICdvZmYnLAogICAgICBzdGF0ZXM6IHsKICAgICAgICBvZmY6IHsgb246IHsgZW5hYmxlOiB7IHRhcmdldDogJ29uJyB9IH0gfSwKICAgICAgICBvbjogeyBvbjogeyBkaXNhYmxlOiB7IHRhcmdldDogJ29mZicgfSB9IH0KICAgICAgfQogICAgfQogIH0KfSk7&format=xstate&mode=Simulate&expanded=1
[checkout]: https://editor.stately.ai/viz#machine=Ly8geHN0YXRlLXZlcnNpb246IDYKaW1wb3J0IHsgY3JlYXRlTWFjaGluZSB9IGZyb20gJ3hzdGF0ZSc7Cgpjb25zdCBjaGVja291dE1hY2hpbmUgPSBjcmVhdGVNYWNoaW5lKHsKICBpZDogJ2NoZWNrb3V0JywKICBpbml0aWFsOiAnY2FydCcsCiAgc3RhdGVzOiB7CiAgICBjYXJ0OiB7IG9uOiB7IGNoZWNrb3V0OiB7IHRhcmdldDogJ29yZGVyJyB9IH0gfSwKICAgIG9yZGVyOiB7CiAgICAgIGluaXRpYWw6ICdhZGRyZXNzJywKICAgICAgc3RhdGVzOiB7CiAgICAgICAgYWRkcmVzczogeyBvbjogeyBuZXh0OiB7IHRhcmdldDogJ3BheW1lbnQnIH0gfSB9LAogICAgICAgIHBheW1lbnQ6IHsKICAgICAgICAgIG9uOiB7CiAgICAgICAgICAgIGJhY2s6IHsgdGFyZ2V0OiAnYWRkcmVzcycgfSwKICAgICAgICAgICAgc3VibWl0OiB7IHRhcmdldDogJyNjaGVja291dC5wbGFjZWQnIH0KICAgICAgICAgIH0KICAgICAgICB9CiAgICAgIH0sCiAgICAgIG9uOiB7IGNhbmNlbDogeyB0YXJnZXQ6ICdjYXJ0JyB9IH0KICAgIH0sCiAgICBwbGFjZWQ6IHsgdHlwZTogJ2ZpbmFsJyB9CiAgfQp9KTs&format=xstate&mode=Simulate&expanded=1
[connection]: https://editor.stately.ai/viz#machine=Ly8geHN0YXRlLXZlcnNpb246IDYKaW1wb3J0IHsgY3JlYXRlTWFjaGluZSB9IGZyb20gJ3hzdGF0ZSc7Cgpjb25zdCBjb25uZWN0aW9uTWFjaGluZSA9IGNyZWF0ZU1hY2hpbmUoewogIGlkOiAnY29ubmVjdGlvbicsCiAgaW5pdGlhbDogJ29mZmxpbmUnLAogIHN0YXRlczogewogICAgb2ZmbGluZTogeyBvbjogeyByZWNvbm5lY3Q6IHsgdGFyZ2V0OiAncGxheWVyLmhpc3QnIH0gfSB9LAogICAgcGxheWVyOiB7CiAgICAgIGluaXRpYWw6ICdzdG9wcGVkJywKICAgICAgc3RhdGVzOiB7CiAgICAgICAgc3RvcHBlZDogeyBvbjogeyBwbGF5OiB7IHRhcmdldDogJ3BsYXlpbmcnIH0gfSB9LAogICAgICAgIHBsYXlpbmc6IHsgb246IHsgc3RvcDogeyB0YXJnZXQ6ICdzdG9wcGVkJyB9IH0gfSwKICAgICAgICBoaXN0OiB7IHR5cGU6ICdoaXN0b3J5JywgdGFyZ2V0OiAnc3RvcHBlZCcgfQogICAgICB9LAogICAgICBvbjogeyBkaXNjb25uZWN0OiB7IHRhcmdldDogJ29mZmxpbmUnIH0gfQogICAgfQogIH0KfSk7&format=xstate&mode=Simulate&expanded=1
