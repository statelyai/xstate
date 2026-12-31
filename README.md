<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/statelyai/public-assets/main/logos/xstate-logo-white-nobg.svg">
    <img alt="XState" src="https://raw.githubusercontent.com/statelyai/public-assets/main/logos/xstate-logo-black-nobg.svg" width="200">
  </picture>
</h1>

<!-- Version and runtime dependencies from packages/core/package.json. -->

XState v6 (beta) models application logic with state machines and actors. Use it in JavaScript or TypeScript, in the browser or on the server, with no runtime dependencies.

[Quick start](#quick-start) · [Examples](#interactive-examples) · [v6 beta docs](https://github.com/statelyai/xstate/blob/next/docs/quick-start.md) · [Migrate from v5](https://github.com/statelyai/xstate/blob/next/docs/xstate-v5-to-v6.md)

<!-- Studio links encode the createMachine configs below as base64url JSON. Capture the same simulations in .github/readme when changing a machine. -->

[![Stately Studio highlights stopped, playing, paused, playing, and stopped as the player receives events.](.github/readme/player.gif)][player]

[Simulate the player in Stately Studio][player] without signing in. Send `play`, then `pause`. Select an earlier step in the history to try a different event.

## Quick start

<!-- Install tag from packages/core/package.json and player example using createMachine and createActor from packages/core/src/index.ts. -->

```sh
npm install xstate@beta
```

The player starts in `stopped`. Each state's `on` property lists the events it handles and their target states.

```ts
import { createActor, createMachine } from 'xstate';

const playerMachine = createMachine({
  id: 'player',
  initial: 'stopped',
  states: {
    stopped: { on: { play: { target: 'playing' } } },
    playing: {
      on: { pause: { target: 'paused' }, stop: { target: 'stopped' } }
    },
    paused: { on: { play: { target: 'playing' }, stop: { target: 'stopped' } } }
  }
});

const player = createActor(playerMachine).start();
player.send({ type: 'play' });
console.log(player.getSnapshot().value); // 'playing'

player.send({ type: 'pause' });
console.log(player.getSnapshot().value); // 'paused'
```

Only `playing` handles `pause`. Sending `pause` again leaves the player in `paused`. To decide whether to enable a Pause button, use `player.getSnapshot().can({ type: 'pause' })`.

[Build your first machine](https://github.com/statelyai/xstate/blob/next/docs/your-first-machine.md) · [Read a snapshot](https://github.com/statelyai/xstate/blob/next/docs/snapshots.md) · [Subscribe to an actor](https://github.com/statelyai/xstate/blob/next/docs/listen-and-subscribe.md)

## Interactive examples

Select a diagram to run the machine in Stately Studio. Each simulation starts in the initial state. Follow the steps below the diagram to reach the highlighted states.

To edit a copy, expand the code below the diagram. In Stately Studio, sign in with edit access, select **New machine**, and paste the code. Try adding a `cancel` transition from `failed` to `ready` in the upload example.

<!-- Statechart examples use the transition, parallel, compound, and history state types in packages/core/src/types.ts. -->

| [Retry an upload][upload] | [Mute a video call][call] |
| --- | --- |
| [![Failed upload with retry available](.github/readme/upload.png)][upload] | [![Microphone muted while the camera stays on](.github/readme/call.png)][call] |
| Send `start`, then `failure`. Send `retry` to start uploading again. | Send `enable`, then `mute`. The camera stays on because the two controls use [parallel states](https://github.com/statelyai/xstate/blob/next/docs/parallel-states.md). |

<details>
<summary>File upload code</summary>

```ts
import { createMachine } from 'xstate';

const uploadMachine = createMachine({
  id: 'upload',
  initial: 'ready',
  states: {
    ready: { on: { start: { target: 'uploading' } } },
    uploading: {
      on: {
        success: { target: 'complete' },
        failure: { target: 'failed' },
        cancel: { target: 'ready' }
      }
    },
    failed: { on: { retry: { target: 'uploading' } } },
    complete: { type: 'final' }
  }
});
```

</details>

<details>
<summary>Video call code</summary>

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

</details>

| [Cancel checkout][checkout] | [Resume playback][connection] |
| --- | --- |
| [![Checkout in payment with cancel available on the parent order state](.github/readme/checkout.png)][checkout] | [![Reconnected player restored to playing through its history state](.github/readme/connection.png)][connection] |
| Send `checkout`, then `next`. The parent state `order` handles `cancel` from either `address` or `payment`. | Send `reconnect`, `play`, `disconnect`, then `reconnect`. The [history state](https://github.com/statelyai/xstate/blob/next/docs/history-states.md) restores `playing`. |

<details>
<summary>Checkout code</summary>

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

</details>

<details>
<summary>Resume playback code</summary>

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

</details>

[player]: https://editor.stately.ai/viz#machine=eyJpZCI6InBsYXllciIsImluaXRpYWwiOiJzdG9wcGVkIiwic3RhdGVzIjp7InN0b3BwZWQiOnsib24iOnsicGxheSI6eyJ0YXJnZXQiOiJwbGF5aW5nIn19fSwicGxheWluZyI6eyJvbiI6eyJwYXVzZSI6eyJ0YXJnZXQiOiJwYXVzZWQifSwic3RvcCI6eyJ0YXJnZXQiOiJzdG9wcGVkIn19fSwicGF1c2VkIjp7Im9uIjp7InBsYXkiOnsidGFyZ2V0IjoicGxheWluZyJ9LCJzdG9wIjp7InRhcmdldCI6InN0b3BwZWQifX19fX0&format=xstate&mode=Simulate&panels=simulation&simulation.openPanelOnStart=true
[upload]: https://editor.stately.ai/viz#machine=eyJpZCI6InVwbG9hZCIsImluaXRpYWwiOiJyZWFkeSIsInN0YXRlcyI6eyJyZWFkeSI6eyJvbiI6eyJzdGFydCI6eyJ0YXJnZXQiOiJ1cGxvYWRpbmcifX19LCJ1cGxvYWRpbmciOnsib24iOnsic3VjY2VzcyI6eyJ0YXJnZXQiOiJjb21wbGV0ZSJ9LCJmYWlsdXJlIjp7InRhcmdldCI6ImZhaWxlZCJ9LCJjYW5jZWwiOnsidGFyZ2V0IjoicmVhZHkifX19LCJmYWlsZWQiOnsib24iOnsicmV0cnkiOnsidGFyZ2V0IjoidXBsb2FkaW5nIn19fSwiY29tcGxldGUiOnsidHlwZSI6ImZpbmFsIn19fQ&format=xstate&mode=Simulate&expanded=1
[checkout]: https://editor.stately.ai/viz#machine=eyJpZCI6ImNoZWNrb3V0IiwiaW5pdGlhbCI6ImNhcnQiLCJzdGF0ZXMiOnsiY2FydCI6eyJvbiI6eyJjaGVja291dCI6eyJ0YXJnZXQiOiJvcmRlciJ9fX0sIm9yZGVyIjp7ImluaXRpYWwiOiJhZGRyZXNzIiwic3RhdGVzIjp7ImFkZHJlc3MiOnsib24iOnsibmV4dCI6eyJ0YXJnZXQiOiJwYXltZW50In19fSwicGF5bWVudCI6eyJvbiI6eyJiYWNrIjp7InRhcmdldCI6ImFkZHJlc3MifSwic3VibWl0Ijp7InRhcmdldCI6IiNjaGVja291dC5wbGFjZWQifX19fSwib24iOnsiY2FuY2VsIjp7InRhcmdldCI6ImNhcnQifX19LCJwbGFjZWQiOnsidHlwZSI6ImZpbmFsIn19fQ&format=xstate&mode=Simulate&expanded=1
[call]: https://editor.stately.ai/viz#machine=eyJpZCI6ImNhbGwiLCJ0eXBlIjoicGFyYWxsZWwiLCJzdGF0ZXMiOnsibWljcm9waG9uZSI6eyJpbml0aWFsIjoibGl2ZSIsInN0YXRlcyI6eyJsaXZlIjp7Im9uIjp7Im11dGUiOnsidGFyZ2V0IjoibXV0ZWQifX19LCJtdXRlZCI6eyJvbiI6eyJ1bm11dGUiOnsidGFyZ2V0IjoibGl2ZSJ9fX19fSwiY2FtZXJhIjp7ImluaXRpYWwiOiJvZmYiLCJzdGF0ZXMiOnsib2ZmIjp7Im9uIjp7ImVuYWJsZSI6eyJ0YXJnZXQiOiJvbiJ9fX0sIm9uIjp7Im9uIjp7ImRpc2FibGUiOnsidGFyZ2V0Ijoib2ZmIn19fX19fX0&format=xstate&mode=Simulate&expanded=1
[connection]: https://editor.stately.ai/viz#machine=eyJpZCI6ImNvbm5lY3Rpb24iLCJpbml0aWFsIjoib2ZmbGluZSIsInN0YXRlcyI6eyJvZmZsaW5lIjp7Im9uIjp7InJlY29ubmVjdCI6eyJ0YXJnZXQiOiJwbGF5ZXIuaGlzdCJ9fX0sInBsYXllciI6eyJpbml0aWFsIjoic3RvcHBlZCIsInN0YXRlcyI6eyJzdG9wcGVkIjp7Im9uIjp7InBsYXkiOnsidGFyZ2V0IjoicGxheWluZyJ9fX0sInBsYXlpbmciOnsib24iOnsic3RvcCI6eyJ0YXJnZXQiOiJzdG9wcGVkIn19fSwiaGlzdCI6eyJ0eXBlIjoiaGlzdG9yeSIsInRhcmdldCI6InN0b3BwZWQifX0sIm9uIjp7ImRpc2Nvbm5lY3QiOnsidGFyZ2V0Ijoib2ZmbGluZSJ9fX19fQ&format=xstate&mode=Simulate&expanded=1

## Working with XState

<!-- Documentation topics from docs/meta.json. -->

- [States and events](https://github.com/statelyai/xstate/blob/next/docs/states-events-transitions.md) define which transitions are possible.
- [Transition functions](https://github.com/statelyai/xstate/blob/next/docs/transition-functions.md) can check a condition and update [context](https://github.com/statelyai/xstate/blob/next/docs/context.md). Use [typestates](https://github.com/statelyai/xstate/blob/next/docs/typestates.md) to narrow context by state.
- [Invoke an actor](https://github.com/statelyai/xstate/blob/next/docs/invoke.md) to start work when a state becomes active and stop it when the state exits. See [async requests](https://github.com/statelyai/xstate/blob/next/docs/async-requests.md).
- [Inspect an actor system](https://github.com/statelyai/xstate/blob/next/docs/inspect-actor-systems.md) to follow events between running actors.
- [Test a machine](https://github.com/statelyai/xstate/blob/next/docs/testing.md) or [generate paths](https://github.com/statelyai/xstate/blob/next/docs/model-based-testing.md) through its states.

[Configuration reference](https://github.com/statelyai/xstate/blob/next/docs/configuration.md) · [More examples](https://github.com/statelyai/xstate/tree/next/examples) · [VS Code extension](https://marketplace.visualstudio.com/items?itemName=statelyai.stately-vscode) · [Discord](https://discord.gg/xstate)

<!-- experimental whole-system transitions from packages/core/src/systemTransition.ts -->

For pure actor-system simulation, the experimental `initialSystemTransition`,
`systemTransition` and `advanceSystemTime` APIs return an immutable system snapshot
and external effects as data. See [pure system transitions](docs/system-transitions.md).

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

We aim to keep the runtime API compatible across minor and patch releases. Changes to runtime behavior in minor releases can affect specific machine configurations. Check the [release notes](https://github.com/statelyai/xstate/releases) before upgrading.

Minor releases can change TypeScript declarations or drop support for older TypeScript versions.

Each integration release updates its peer dependency range to include the latest XState version. You can usually update `xstate` independently. When you update an integration such as `@xstate/react`, update `xstate` too.
