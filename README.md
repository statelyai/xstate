<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/statelyai/public-assets/main/logos/xstate-logo-white-nobg.svg">
    <img alt="XState" src="https://raw.githubusercontent.com/statelyai/public-assets/main/logos/xstate-logo-black-nobg.svg" width="200">
  </picture>
</h1>

<!-- Public API and dependencies from packages/core/package.json and packages/core/src/index.ts. -->

XState is a JavaScript and TypeScript library for state machines, statecharts, and actors.

XState v6 is in beta. [v6 documentation](https://stately.ai/docs/xstate/v6/quick-start) · [Migrate from v5](https://stately.ai/docs/xstate/v6/xstate-v5-to-v6) · [Stable v5 docs](https://stately.ai/docs/xstate/v5/quick-start)

[Quick start](#quick-start) · [Coding agents](#start-with-a-coding-agent) · [Examples](#interactive-examples) · [Frameworks](#frameworks)

A video needs both a successful upload and approval before it can go live. If the upload fails, the reviewer can still approve the video.

<a href="https://editor.stately.ai/viz#machine=Ly8geHN0YXRlLXZlcnNpb246IDYKaW1wb3J0IHsgY3JlYXRlQWN0b3IsIGNyZWF0ZU1hY2hpbmUsIHR5cGVzIH0gZnJvbSAneHN0YXRlJzsKCmNvbnN0IHB1Ymxpc2hNYWNoaW5lID0gY3JlYXRlTWFjaGluZSh7CiAgaWQ6ICdwdWJsaXNoJywKICBzY2hlbWFzOiB7CiAgICBtZXRhOiB0eXBlczx7ICdAc3RhdGVseWFpLmNvbG9yJzogc3RyaW5nIH0-KCksCiAgICBldmVudHM6IHsKICAgICAgZmFpbDogdHlwZXM8e30-KCksCiAgICAgIHJldHJ5OiB0eXBlczx7fT4oKSwKICAgICAgZmluaXNoOiB0eXBlczx7fT4oKSwKICAgICAgYXBwcm92ZTogdHlwZXM8e30-KCksCiAgICAgIHJlamVjdDogdHlwZXM8e30-KCksCiAgICAgIHJldmlzZTogdHlwZXM8e30-KCkKICAgIH0KICB9LAogIGluaXRpYWw6ICdwcmVwYXJpbmcnLAogIHN0YXRlczogewogICAgcHJlcGFyaW5nOiB7CiAgICAgIHR5cGU6ICdwYXJhbGxlbCcsCiAgICAgIHN0YXRlczogewogICAgICAgIHVwbG9hZDogewogICAgICAgICAgaW5pdGlhbDogJ3VwbG9hZGluZycsCiAgICAgICAgICBzdGF0ZXM6IHsKICAgICAgICAgICAgdXBsb2FkaW5nOiB7CiAgICAgICAgICAgICAgbWV0YTogeyAnQHN0YXRlbHlhaS5jb2xvcic6ICdibHVlJyB9LAogICAgICAgICAgICAgIG9uOiB7CiAgICAgICAgICAgICAgICBmYWlsOiB7IHRhcmdldDogJ2ZhaWxlZCcgfSwKICAgICAgICAgICAgICAgIGZpbmlzaDogeyB0YXJnZXQ6ICd1cGxvYWRlZCcgfQogICAgICAgICAgICAgIH0KICAgICAgICAgICAgfSwKICAgICAgICAgICAgZmFpbGVkOiB7CiAgICAgICAgICAgICAgbWV0YTogeyAnQHN0YXRlbHlhaS5jb2xvcic6ICdyZWQnIH0sCiAgICAgICAgICAgICAgb246IHsgcmV0cnk6IHsgdGFyZ2V0OiAndXBsb2FkaW5nJyB9IH0KICAgICAgICAgICAgfSwKICAgICAgICAgICAgdXBsb2FkZWQ6IHsKICAgICAgICAgICAgICBtZXRhOiB7ICdAc3RhdGVseWFpLmNvbG9yJzogJ2dyZWVuJyB9LAogICAgICAgICAgICAgIHR5cGU6ICdmaW5hbCcKICAgICAgICAgICAgfQogICAgICAgICAgfQogICAgICAgIH0sCiAgICAgICAgcmV2aWV3OiB7CiAgICAgICAgICBpbml0aWFsOiAncGVuZGluZycsCiAgICAgICAgICBzdGF0ZXM6IHsKICAgICAgICAgICAgcGVuZGluZzogewogICAgICAgICAgICAgIG1ldGE6IHsgJ0BzdGF0ZWx5YWkuY29sb3InOiAneWVsbG93JyB9LAogICAgICAgICAgICAgIG9uOiB7CiAgICAgICAgICAgICAgICBhcHByb3ZlOiB7IHRhcmdldDogJ2FwcHJvdmVkJyB9LAogICAgICAgICAgICAgICAgcmVqZWN0OiB7IHRhcmdldDogJ2NoYW5nZXMnIH0KICAgICAgICAgICAgICB9CiAgICAgICAgICAgIH0sCiAgICAgICAgICAgIGNoYW5nZXM6IHsKICAgICAgICAgICAgICBtZXRhOiB7ICdAc3RhdGVseWFpLmNvbG9yJzogJ29yYW5nZScgfSwKICAgICAgICAgICAgICBvbjogeyByZXZpc2U6IHsgdGFyZ2V0OiAncGVuZGluZycgfSB9CiAgICAgICAgICAgIH0sCiAgICAgICAgICAgIGFwcHJvdmVkOiB7CiAgICAgICAgICAgICAgbWV0YTogeyAnQHN0YXRlbHlhaS5jb2xvcic6ICd0ZWFsJyB9LAogICAgICAgICAgICAgIHR5cGU6ICdmaW5hbCcKICAgICAgICAgICAgfQogICAgICAgICAgfQogICAgICAgIH0KICAgICAgfSwKICAgICAgb25Eb25lOiB7IHRhcmdldDogJ3B1Ymxpc2hlZCcgfQogICAgfSwKICAgIHB1Ymxpc2hlZDogewogICAgICBtZXRhOiB7ICdAc3RhdGVseWFpLmNvbG9yJzogJ3B1cnBsZScgfSwKICAgICAgdHlwZTogJ2ZpbmFsJwogICAgfQogIH0KfSk7&amp;format=xstate&amp;mode=Simulate&amp;expanded=1">
  <picture>
    <source media="(prefers-reduced-motion: reduce) and (prefers-color-scheme: dark)" srcset=".github/readme/publish-dark.png">
    <source media="(prefers-reduced-motion: reduce)" srcset=".github/readme/publish-light.png">
    <source media="(prefers-color-scheme: dark)" srcset=".github/readme/publish-dark.gif">
    <img src=".github/readme/publish-light.gif" width="840" alt="Upload and review run in parallel. The upload fails, review finishes, and the upload retries. Publishing waits for both to finish.">
  </picture>
</a>

[Simulate publishing in Stately Studio][publish] without signing in. Send `fail`, `approve`, `retry`, then `finish`. Approval survives the retry.

## Quick start

<!-- Install tag from packages/core/package.json. scripts/check-packed-consumer.mjs typechecks the examples and runs the publishing workflow. -->

```sh
npm install xstate@beta
```

<details>
<summary>Run the publishing workflow in TypeScript</summary>

The machine receives upload and review events. It does not transfer a file. The `meta` fields set the colors in Studio.

```ts
import { createActor, createMachine, types } from 'xstate';

const publishMachine = createMachine({
  id: 'publish',
  schemas: {
    meta: types<{ '@statelyai.color': string }>(),
    events: {
      fail: types<{}>(),
      retry: types<{}>(),
      finish: types<{}>(),
      approve: types<{}>(),
      reject: types<{}>(),
      revise: types<{}>()
    }
  },
  initial: 'preparing',
  states: {
    preparing: {
      type: 'parallel',
      states: {
        upload: {
          initial: 'uploading',
          states: {
            uploading: {
              meta: { '@statelyai.color': 'blue' },
              on: {
                fail: { target: 'failed' },
                finish: { target: 'uploaded' }
              }
            },
            failed: {
              meta: { '@statelyai.color': 'red' },
              on: { retry: { target: 'uploading' } }
            },
            uploaded: {
              meta: { '@statelyai.color': 'green' },
              type: 'final'
            }
          }
        },
        review: {
          initial: 'pending',
          states: {
            pending: {
              meta: { '@statelyai.color': 'yellow' },
              on: {
                approve: { target: 'approved' },
                reject: { target: 'changes' }
              }
            },
            changes: {
              meta: { '@statelyai.color': 'orange' },
              on: { revise: { target: 'pending' } }
            },
            approved: {
              meta: { '@statelyai.color': 'teal' },
              type: 'final'
            }
          }
        }
      },
      onDone: { target: 'published' }
    },
    published: {
      meta: { '@statelyai.color': 'purple' },
      type: 'final'
    }
  }
});

const publisher = createActor(publishMachine).start();

publisher.send({ type: 'fail' });
publisher.send({ type: 'approve' });
publisher.send({ type: 'retry' });
console.log(publisher.getSnapshot().value);
// { preparing: { upload: 'uploading', review: 'approved' } }

publisher.send({ type: 'finish' });
console.log(publisher.getSnapshot().value); // 'published'
```

[Build your first machine](https://stately.ai/docs/xstate/v6/your-first-machine) · [Read a snapshot](https://stately.ai/docs/xstate/v6/snapshots) · [Subscribe to an actor](https://stately.ai/docs/xstate/v6/listen-and-subscribe)

</details>

## Core principles

<!-- Statechart and actor semantics from docs/statecharts.md, docs/actors.md and docs/invoke.md. -->

### State machines and statecharts

A [state machine](https://stately.ai/docs/xstate/v6/states-events-transitions) defines which events each state handles and what changes when it handles one. A [statechart](https://stately.ai/docs/xstate/v6/statecharts) lets you nest states and run parts of the machine in parallel. In the publishing example, `retry` changes only the upload state. The parent state finishes when both regions reach a final state.

### Actors

An [actor](https://stately.ai/docs/xstate/v6/actors) runs one instance of logic. It receives events and publishes snapshots of its state. Create one actor per video so that `publisher.send({ type: 'retry' })` retries only that video's upload. A state can also [invoke a child actor](https://stately.ai/docs/xstate/v6/invoke) to do work while that state is active. Leaving the state stops the child.

## Start with a coding agent

<!-- Agent authoring and verification guidance from docs/agents.md and the bundled docs in packages/core. -->

Copy a prompt into your coding agent from your project directory.

<details>
<summary>Replace conflicting flags in an existing app</summary>

```text
Find one workflow with
conflicting status flags.
Test its current behavior.

Use XState v6 and TypeScript.
Ask before upgrading XState.
Read docs/agents.md in the
installed xstate package.

Replace the flags with a
machine. Keep the existing
UI and API. Type the events.
Test success, failure and
an ignored event.

Run tests and typecheck.
Show me the machine in
Stately Studio.
```

</details>

<details>
<summary>Build a file upload in a new project</summary>

```text
Install xstate@beta and read
docs/agents.md in the package.

Build a typed upload machine.
Invoke an actor to upload
the file. Pass its abort
signal to fetch.

Test that cancel stops the
request and retry starts
another one.

Run tests and typecheck.
Show me the machine in
Stately Studio.
```

</details>

## Interactive examples

Expand an example for its TypeScript and simulation. Studio follows the transitions without running your application code.

<details>
<summary>Ignore pause when the player is stopped</summary>

[Simulate the player][player]. Send `play`, then `pause`. Only `playing` handles `pause`. Use `snapshot.can({ type: 'pause' })` to decide whether to enable the Pause button.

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

</details>

<details>
<summary>Cancel or retry an upload with an invoked actor</summary>

Entering `uploading` starts an [async actor](https://stately.ai/docs/xstate/v6/async-logic). Leaving it through `cancel` aborts the request through `signal`. The `retry` [transition function](https://stately.ai/docs/xstate/v6/transition-functions) increments the count. Its experimental [`ensures` check](https://stately.ai/docs/xstate/v6/transitions#postconditions) verifies that the count increased by one.

<a href="https://editor.stately.ai/viz#machine=Ly8geHN0YXRlLXZlcnNpb246IDYKaW1wb3J0IHsgY3JlYXRlQXN5bmNMb2dpYywgY3JlYXRlTWFjaGluZSwgdHlwZXMgfSBmcm9tICd4c3RhdGUnOwoKY29uc3QgdXBsb2FkID0gY3JlYXRlQXN5bmNMb2dpYyh7CiAgcnVuOiBhc3luYyAoeyBzaWduYWwgfSkgPT4gewogICAgY29uc3QgcmVzcG9uc2UgPSBhd2FpdCBmZXRjaCgnL3VwbG9hZCcsIHsKICAgICAgbWV0aG9kOiAnUE9TVCcsCiAgICAgIGJvZHk6IG5ldyBCbG9iKFsnSGVsbG8nXSksCiAgICAgIHNpZ25hbAogICAgfSk7CiAgICBpZiAoIXJlc3BvbnNlLm9rKSB0aHJvdyBuZXcgRXJyb3IoJ1VwbG9hZCBmYWlsZWQnKTsKICB9Cn0pOwoKY29uc3QgdXBsb2FkTWFjaGluZSA9IGNyZWF0ZU1hY2hpbmUoewogIGlkOiAndXBsb2FkJywKICBzY2hlbWFzOiB7CiAgICBtZXRhOiB0eXBlczx7ICdAc3RhdGVseWFpLmNvbG9yJzogc3RyaW5nIH0-KCksCiAgICBjb250ZXh0OiB0eXBlczx7IHJldHJpZXM6IG51bWJlciB9PigpLAogICAgZXZlbnRzOiB7CiAgICAgIGNhbmNlbDogdHlwZXM8e30-KCksCiAgICAgIHJldHJ5OiB0eXBlczx7fT4oKQogICAgfQogIH0sCiAgY29udGV4dDogeyByZXRyaWVzOiAwIH0sCiAgaW5pdGlhbDogJ3VwbG9hZGluZycsCiAgc3RhdGVzOiB7CiAgICB1cGxvYWRpbmc6IHsKICAgICAgbWV0YTogeyAnQHN0YXRlbHlhaS5jb2xvcic6ICdibHVlJyB9LAogICAgICBpbnZva2U6IHsKICAgICAgICBpZDogJ3VwbG9hZEZpbGUnLAogICAgICAgIHNyYzogdXBsb2FkLAogICAgICAgIG9uRG9uZTogeyB0YXJnZXQ6ICdjb21wbGV0ZScgfSwKICAgICAgICBvbkVycm9yOiB7IHRhcmdldDogJ2ZhaWxlZCcgfQogICAgICB9LAogICAgICBvbjogeyBjYW5jZWw6IHsgdGFyZ2V0OiAnY2FuY2VsbGVkJyB9IH0KICAgIH0sCiAgICBjYW5jZWxsZWQ6IHsKICAgICAgbWV0YTogeyAnQHN0YXRlbHlhaS5jb2xvcic6ICdvcmFuZ2UnIH0sCiAgICAgIHR5cGU6ICdmaW5hbCcKICAgIH0sCiAgICBmYWlsZWQ6IHsKICAgICAgbWV0YTogeyAnQHN0YXRlbHlhaS5jb2xvcic6ICdyZWQnIH0sCiAgICAgIG9uOiB7CiAgICAgICAgcmV0cnk6ICh7IGNvbnRleHQgfSkgPT4gKHsKICAgICAgICAgIHRhcmdldDogJ3VwbG9hZGluZycsCiAgICAgICAgICBjb250ZXh0OiB7IHJldHJpZXM6IGNvbnRleHQucmV0cmllcyArIDEgfSwKICAgICAgICAgIGVuc3VyZXM6IHsKICAgICAgICAgICAgY291bnRlZE9uY2U6ICh7IGJlZm9yZSwgYWZ0ZXIgfSkgPT4KICAgICAgICAgICAgICBhZnRlci5jb250ZXh0LnJldHJpZXMgPT09IGJlZm9yZS5jb250ZXh0LnJldHJpZXMgKyAxCiAgICAgICAgICB9CiAgICAgICAgfSkKICAgICAgfQogICAgfSwKICAgIGNvbXBsZXRlOiB7CiAgICAgIG1ldGE6IHsgJ0BzdGF0ZWx5YWkuY29sb3InOiAnZ3JlZW4nIH0sCiAgICAgIHR5cGU6ICdmaW5hbCcKICAgIH0KICB9Cn0pOw&amp;format=xstate&amp;mode=Simulate&amp;expanded=1">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/readme/upload-dark.png">
    <img src=".github/readme/upload-light.png" width="760" alt="The upload failed. Retry starts another request and increments the retry count.">
  </picture>
</a>

[Simulate the upload][upload]. Choose the error event, then `retry` and `cancel`. Studio lets you choose the request outcome. To run the example in your app, replace `/upload` with your endpoint.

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
    meta: types<{ '@statelyai.color': string }>(),
    context: types<{ retries: number }>(),
    events: {
      cancel: types<{}>(),
      retry: types<{}>()
    }
  },
  context: { retries: 0 },
  initial: 'uploading',
  states: {
    uploading: {
      meta: { '@statelyai.color': 'blue' },
      invoke: {
        id: 'uploadFile',
        src: upload,
        onDone: { target: 'complete' },
        onError: { target: 'failed' }
      },
      on: { cancel: { target: 'cancelled' } }
    },
    cancelled: {
      meta: { '@statelyai.color': 'orange' },
      type: 'final'
    },
    failed: {
      meta: { '@statelyai.color': 'red' },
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
    complete: {
      meta: { '@statelyai.color': 'green' },
      type: 'final'
    }
  }
});
```

</details>

<details>
<summary>Mute a video call with parallel states</summary>

[Parallel states](https://stately.ai/docs/xstate/v6/parallel-states) let you control the camera and microphone independently.

<a href="https://editor.stately.ai/viz#machine=Ly8geHN0YXRlLXZlcnNpb246IDYKaW1wb3J0IHsgY3JlYXRlTWFjaGluZSwgdHlwZXMgfSBmcm9tICd4c3RhdGUnOwoKY29uc3QgY2FsbE1hY2hpbmUgPSBjcmVhdGVNYWNoaW5lKHsKICBpZDogJ2NhbGwnLAogIHNjaGVtYXM6IHsKICAgIG1ldGE6IHR5cGVzPHsgJ0BzdGF0ZWx5YWkuY29sb3InOiBzdHJpbmcgfT4oKSwKICAgIGV2ZW50czogewogICAgICBtdXRlOiB0eXBlczx7fT4oKSwKICAgICAgdW5tdXRlOiB0eXBlczx7fT4oKSwKICAgICAgZW5hYmxlOiB0eXBlczx7fT4oKSwKICAgICAgZGlzYWJsZTogdHlwZXM8e30-KCkKICAgIH0KICB9LAogIHR5cGU6ICdwYXJhbGxlbCcsCiAgc3RhdGVzOiB7CiAgICBtaWNyb3Bob25lOiB7CiAgICAgIGluaXRpYWw6ICdsaXZlJywKICAgICAgc3RhdGVzOiB7CiAgICAgICAgbGl2ZTogewogICAgICAgICAgbWV0YTogeyAnQHN0YXRlbHlhaS5jb2xvcic6ICd0ZWFsJyB9LAogICAgICAgICAgb246IHsgbXV0ZTogeyB0YXJnZXQ6ICdtdXRlZCcgfSB9CiAgICAgICAgfSwKICAgICAgICBtdXRlZDogewogICAgICAgICAgbWV0YTogeyAnQHN0YXRlbHlhaS5jb2xvcic6ICdvcmFuZ2UnIH0sCiAgICAgICAgICBvbjogeyB1bm11dGU6IHsgdGFyZ2V0OiAnbGl2ZScgfSB9CiAgICAgICAgfQogICAgICB9CiAgICB9LAogICAgY2FtZXJhOiB7CiAgICAgIGluaXRpYWw6ICdvZmYnLAogICAgICBzdGF0ZXM6IHsKICAgICAgICBvZmY6IHsKICAgICAgICAgIG1ldGE6IHsgJ0BzdGF0ZWx5YWkuY29sb3InOiAncHVycGxlJyB9LAogICAgICAgICAgb246IHsgZW5hYmxlOiB7IHRhcmdldDogJ29uJyB9IH0KICAgICAgICB9LAogICAgICAgIG9uOiB7CiAgICAgICAgICBtZXRhOiB7ICdAc3RhdGVseWFpLmNvbG9yJzogJ2dyZWVuJyB9LAogICAgICAgICAgb246IHsgZGlzYWJsZTogeyB0YXJnZXQ6ICdvZmYnIH0gfQogICAgICAgIH0KICAgICAgfQogICAgfQogIH0KfSk7&amp;format=xstate&amp;mode=Simulate&amp;expanded=1">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/readme/call-dark.png">
    <img src=".github/readme/call-light.png" width="600" alt="The microphone is muted and the camera is on.">
  </picture>
</a>

[Simulate the call][call]. Send `enable`, then `mute`. Try `disable` and check the microphone state.

```ts
import { createMachine, types } from 'xstate';

const callMachine = createMachine({
  id: 'call',
  schemas: {
    meta: types<{ '@statelyai.color': string }>(),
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
        live: {
          meta: { '@statelyai.color': 'teal' },
          on: { mute: { target: 'muted' } }
        },
        muted: {
          meta: { '@statelyai.color': 'orange' },
          on: { unmute: { target: 'live' } }
        }
      }
    },
    camera: {
      initial: 'off',
      states: {
        off: {
          meta: { '@statelyai.color': 'purple' },
          on: { enable: { target: 'on' } }
        },
        on: {
          meta: { '@statelyai.color': 'green' },
          on: { disable: { target: 'off' } }
        }
      }
    }
  }
});
```

</details>

<details>
<summary>Cancel checkout from a nested state</summary>

The parent state `order` handles `cancel` from both `address` and `payment`. Only `payment` accepts `submit`. Its target `#checkout.placed` refers to the [state ID](https://stately.ai/docs/xstate/v6/transitions#target-by-id) outside `order`.

<a href="https://editor.stately.ai/viz#machine=Ly8geHN0YXRlLXZlcnNpb246IDYKaW1wb3J0IHsgY3JlYXRlTWFjaGluZSwgdHlwZXMgfSBmcm9tICd4c3RhdGUnOwoKY29uc3QgY2hlY2tvdXRNYWNoaW5lID0gY3JlYXRlTWFjaGluZSh7CiAgaWQ6ICdjaGVja291dCcsCiAgc2NoZW1hczogewogICAgbWV0YTogdHlwZXM8eyAnQHN0YXRlbHlhaS5jb2xvcic6IHN0cmluZyB9PigpLAogICAgZXZlbnRzOiB7CiAgICAgIGNoZWNrb3V0OiB0eXBlczx7fT4oKSwKICAgICAgbmV4dDogdHlwZXM8e30-KCksCiAgICAgIGJhY2s6IHR5cGVzPHt9PigpLAogICAgICBzdWJtaXQ6IHR5cGVzPHt9PigpLAogICAgICBjYW5jZWw6IHR5cGVzPHt9PigpCiAgICB9CiAgfSwKICBpbml0aWFsOiAnY2FydCcsCiAgc3RhdGVzOiB7CiAgICBjYXJ0OiB7CiAgICAgIG1ldGE6IHsgJ0BzdGF0ZWx5YWkuY29sb3InOiAncHVycGxlJyB9LAogICAgICBvbjogeyBjaGVja291dDogeyB0YXJnZXQ6ICdvcmRlcicgfSB9CiAgICB9LAogICAgb3JkZXI6IHsKICAgICAgaW5pdGlhbDogJ2FkZHJlc3MnLAogICAgICBzdGF0ZXM6IHsKICAgICAgICBhZGRyZXNzOiB7CiAgICAgICAgICBtZXRhOiB7ICdAc3RhdGVseWFpLmNvbG9yJzogJ2JsdWUnIH0sCiAgICAgICAgICBvbjogeyBuZXh0OiB7IHRhcmdldDogJ3BheW1lbnQnIH0gfQogICAgICAgIH0sCiAgICAgICAgcGF5bWVudDogewogICAgICAgICAgbWV0YTogeyAnQHN0YXRlbHlhaS5jb2xvcic6ICd5ZWxsb3cnIH0sCiAgICAgICAgICBvbjogewogICAgICAgICAgICBiYWNrOiB7IHRhcmdldDogJ2FkZHJlc3MnIH0sCiAgICAgICAgICAgIHN1Ym1pdDogeyB0YXJnZXQ6ICcjY2hlY2tvdXQucGxhY2VkJyB9CiAgICAgICAgICB9CiAgICAgICAgfQogICAgICB9LAogICAgICBvbjogeyBjYW5jZWw6IHsgdGFyZ2V0OiAnY2FydCcgfSB9CiAgICB9LAogICAgcGxhY2VkOiB7CiAgICAgIG1ldGE6IHsgJ0BzdGF0ZWx5YWkuY29sb3InOiAnZ3JlZW4nIH0sCiAgICAgIHR5cGU6ICdmaW5hbCcKICAgIH0KICB9Cn0pOw&amp;format=xstate&amp;mode=Simulate&amp;expanded=1">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/readme/checkout-dark.png">
    <img src=".github/readme/checkout-light.png" width="378" alt="Checkout is at payment. Cancel returns to the cart and submit places the order.">
  </picture>
</a>

[Simulate checkout][checkout]. Send `checkout`, then `next`. Compare `cancel` with `submit`.

```ts
import { createMachine, types } from 'xstate';

const checkoutMachine = createMachine({
  id: 'checkout',
  schemas: {
    meta: types<{ '@statelyai.color': string }>(),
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
    cart: {
      meta: { '@statelyai.color': 'purple' },
      on: { checkout: { target: 'order' } }
    },
    order: {
      initial: 'address',
      states: {
        address: {
          meta: { '@statelyai.color': 'blue' },
          on: { next: { target: 'payment' } }
        },
        payment: {
          meta: { '@statelyai.color': 'yellow' },
          on: {
            back: { target: 'address' },
            submit: { target: '#checkout.placed' }
          }
        }
      },
      on: { cancel: { target: 'cart' } }
    },
    placed: {
      meta: { '@statelyai.color': 'green' },
      type: 'final'
    }
  }
});
```

</details>

<details>
<summary>Resume playback after reconnecting with a history state</summary>

The [history state](https://stately.ai/docs/xstate/v6/history-states) remembers which child of `player` was active before the connection dropped. On the first connection, the player starts in `stopped`.

<a href="https://editor.stately.ai/viz#machine=Ly8geHN0YXRlLXZlcnNpb246IDYKaW1wb3J0IHsgY3JlYXRlTWFjaGluZSwgdHlwZXMgfSBmcm9tICd4c3RhdGUnOwoKY29uc3QgY29ubmVjdGlvbk1hY2hpbmUgPSBjcmVhdGVNYWNoaW5lKHsKICBpZDogJ2Nvbm5lY3Rpb24nLAogIHNjaGVtYXM6IHsKICAgIG1ldGE6IHR5cGVzPHsgJ0BzdGF0ZWx5YWkuY29sb3InOiBzdHJpbmcgfT4oKSwKICAgIGV2ZW50czogewogICAgICBjb25uZWN0OiB0eXBlczx7fT4oKSwKICAgICAgZGlzY29ubmVjdDogdHlwZXM8e30-KCksCiAgICAgIHBsYXk6IHR5cGVzPHt9PigpLAogICAgICBzdG9wOiB0eXBlczx7fT4oKQogICAgfQogIH0sCiAgaW5pdGlhbDogJ29mZmxpbmUnLAogIHN0YXRlczogewogICAgb2ZmbGluZTogewogICAgICBtZXRhOiB7ICdAc3RhdGVseWFpLmNvbG9yJzogJ29yYW5nZScgfSwKICAgICAgb246IHsgY29ubmVjdDogeyB0YXJnZXQ6ICdwbGF5ZXIuaGlzdCcgfSB9CiAgICB9LAogICAgcGxheWVyOiB7CiAgICAgIGluaXRpYWw6ICdzdG9wcGVkJywKICAgICAgc3RhdGVzOiB7CiAgICAgICAgc3RvcHBlZDogewogICAgICAgICAgbWV0YTogeyAnQHN0YXRlbHlhaS5jb2xvcic6ICdwdXJwbGUnIH0sCiAgICAgICAgICBvbjogeyBwbGF5OiB7IHRhcmdldDogJ3BsYXlpbmcnIH0gfQogICAgICAgIH0sCiAgICAgICAgcGxheWluZzogewogICAgICAgICAgbWV0YTogeyAnQHN0YXRlbHlhaS5jb2xvcic6ICdncmVlbicgfSwKICAgICAgICAgIG9uOiB7IHN0b3A6IHsgdGFyZ2V0OiAnc3RvcHBlZCcgfSB9CiAgICAgICAgfSwKICAgICAgICBoaXN0OiB7IHR5cGU6ICdoaXN0b3J5JywgdGFyZ2V0OiAnc3RvcHBlZCcgfQogICAgICB9LAogICAgICBvbjogeyBkaXNjb25uZWN0OiB7IHRhcmdldDogJ29mZmxpbmUnIH0gfQogICAgfQogIH0KfSk7&amp;format=xstate&amp;mode=Simulate&amp;expanded=1">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/readme/connection-dark.png">
    <img src=".github/readme/connection-light.png" width="490" alt="After reconnecting, the player resumes in playing instead of starting over.">
  </picture>
</a>

[Simulate a lost connection][connection]. Send `connect`, `play`, `disconnect`, then `connect` again.

```ts
import { createMachine, types } from 'xstate';

const connectionMachine = createMachine({
  id: 'connection',
  schemas: {
    meta: types<{ '@statelyai.color': string }>(),
    events: {
      connect: types<{}>(),
      disconnect: types<{}>(),
      play: types<{}>(),
      stop: types<{}>()
    }
  },
  initial: 'offline',
  states: {
    offline: {
      meta: { '@statelyai.color': 'orange' },
      on: { connect: { target: 'player.hist' } }
    },
    player: {
      initial: 'stopped',
      states: {
        stopped: {
          meta: { '@statelyai.color': 'purple' },
          on: { play: { target: 'playing' } }
        },
        playing: {
          meta: { '@statelyai.color': 'green' },
          on: { stop: { target: 'stopped' } }
        },
        hist: { type: 'history', target: 'stopped' }
      },
      on: { disconnect: { target: 'offline' } }
    }
  }
});
```

</details>

## Edit a machine in Stately Studio

[Open the publishing machine][publish] and select **Edit a copy**. Sign in if prompted. Open **Code** to see the TypeScript beside your diagram.

<a href="https://editor.stately.ai/viz#machine=Ly8geHN0YXRlLXZlcnNpb246IDYKaW1wb3J0IHsgY3JlYXRlQWN0b3IsIGNyZWF0ZU1hY2hpbmUsIHR5cGVzIH0gZnJvbSAneHN0YXRlJzsKCmNvbnN0IHB1Ymxpc2hNYWNoaW5lID0gY3JlYXRlTWFjaGluZSh7CiAgaWQ6ICdwdWJsaXNoJywKICBzY2hlbWFzOiB7CiAgICBtZXRhOiB0eXBlczx7ICdAc3RhdGVseWFpLmNvbG9yJzogc3RyaW5nIH0-KCksCiAgICBldmVudHM6IHsKICAgICAgZmFpbDogdHlwZXM8e30-KCksCiAgICAgIHJldHJ5OiB0eXBlczx7fT4oKSwKICAgICAgZmluaXNoOiB0eXBlczx7fT4oKSwKICAgICAgYXBwcm92ZTogdHlwZXM8e30-KCksCiAgICAgIHJlamVjdDogdHlwZXM8e30-KCksCiAgICAgIHJldmlzZTogdHlwZXM8e30-KCkKICAgIH0KICB9LAogIGluaXRpYWw6ICdwcmVwYXJpbmcnLAogIHN0YXRlczogewogICAgcHJlcGFyaW5nOiB7CiAgICAgIHR5cGU6ICdwYXJhbGxlbCcsCiAgICAgIHN0YXRlczogewogICAgICAgIHVwbG9hZDogewogICAgICAgICAgaW5pdGlhbDogJ3VwbG9hZGluZycsCiAgICAgICAgICBzdGF0ZXM6IHsKICAgICAgICAgICAgdXBsb2FkaW5nOiB7CiAgICAgICAgICAgICAgbWV0YTogeyAnQHN0YXRlbHlhaS5jb2xvcic6ICdibHVlJyB9LAogICAgICAgICAgICAgIG9uOiB7CiAgICAgICAgICAgICAgICBmYWlsOiB7IHRhcmdldDogJ2ZhaWxlZCcgfSwKICAgICAgICAgICAgICAgIGZpbmlzaDogeyB0YXJnZXQ6ICd1cGxvYWRlZCcgfQogICAgICAgICAgICAgIH0KICAgICAgICAgICAgfSwKICAgICAgICAgICAgZmFpbGVkOiB7CiAgICAgICAgICAgICAgbWV0YTogeyAnQHN0YXRlbHlhaS5jb2xvcic6ICdyZWQnIH0sCiAgICAgICAgICAgICAgb246IHsgcmV0cnk6IHsgdGFyZ2V0OiAndXBsb2FkaW5nJyB9IH0KICAgICAgICAgICAgfSwKICAgICAgICAgICAgdXBsb2FkZWQ6IHsKICAgICAgICAgICAgICBtZXRhOiB7ICdAc3RhdGVseWFpLmNvbG9yJzogJ2dyZWVuJyB9LAogICAgICAgICAgICAgIHR5cGU6ICdmaW5hbCcKICAgICAgICAgICAgfQogICAgICAgICAgfQogICAgICAgIH0sCiAgICAgICAgcmV2aWV3OiB7CiAgICAgICAgICBpbml0aWFsOiAncGVuZGluZycsCiAgICAgICAgICBzdGF0ZXM6IHsKICAgICAgICAgICAgcGVuZGluZzogewogICAgICAgICAgICAgIG1ldGE6IHsgJ0BzdGF0ZWx5YWkuY29sb3InOiAneWVsbG93JyB9LAogICAgICAgICAgICAgIG9uOiB7CiAgICAgICAgICAgICAgICBhcHByb3ZlOiB7IHRhcmdldDogJ2FwcHJvdmVkJyB9LAogICAgICAgICAgICAgICAgcmVqZWN0OiB7IHRhcmdldDogJ2NoYW5nZXMnIH0KICAgICAgICAgICAgICB9CiAgICAgICAgICAgIH0sCiAgICAgICAgICAgIGNoYW5nZXM6IHsKICAgICAgICAgICAgICBtZXRhOiB7ICdAc3RhdGVseWFpLmNvbG9yJzogJ29yYW5nZScgfSwKICAgICAgICAgICAgICBvbjogeyByZXZpc2U6IHsgdGFyZ2V0OiAncGVuZGluZycgfSB9CiAgICAgICAgICAgIH0sCiAgICAgICAgICAgIGFwcHJvdmVkOiB7CiAgICAgICAgICAgICAgbWV0YTogeyAnQHN0YXRlbHlhaS5jb2xvcic6ICd0ZWFsJyB9LAogICAgICAgICAgICAgIHR5cGU6ICdmaW5hbCcKICAgICAgICAgICAgfQogICAgICAgICAgfQogICAgICAgIH0KICAgICAgfSwKICAgICAgb25Eb25lOiB7IHRhcmdldDogJ3B1Ymxpc2hlZCcgfQogICAgfSwKICAgIHB1Ymxpc2hlZDogewogICAgICBtZXRhOiB7ICdAc3RhdGVseWFpLmNvbG9yJzogJ3B1cnBsZScgfSwKICAgICAgdHlwZTogJ2ZpbmFsJwogICAgfQogIH0KfSk7&amp;format=xstate&amp;mode=Simulate&amp;expanded=1">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/readme/studio-dark.png">
    <img src=".github/readme/studio-light.png" width="960" alt="Stately Studio showing the TypeScript for the publishing machine beside the editable upload and review states.">
  </picture>
</a>

In the `review` state, change `initial: 'pending'` to `initial: 'changes'` in **Code**. Select **Simulate**. The review now starts in `changes`, so you need to send `revise` before you can approve the video.

You can also paste your own machine into **New machine** or open it with the [Stately VS Code extension](https://marketplace.visualstudio.com/items?itemName=statelyai.stately-vscode).

## Type safety and durable execution

<!-- Public APIs and experimental contracts from packages/core/src/index.ts, docs/typescript.md, docs/configuration.md, docs/transitions.md and docs/durable-execution.md. -->

Define event payloads and context with [`schemas`](https://stately.ai/docs/xstate/v6/typescript). Use `types<T>()` for TypeScript inference. For [runtime validation](https://stately.ai/docs/xstate/v6/typescript#runtime-validation), use a Standard Schema library such as Zod and enable `standardSchemaValidator()`.

[Invariants](https://stately.ai/docs/xstate/v6/configuration#machine-invariants) check rules after the machine settles. [`ensures`](https://stately.ai/docs/xstate/v6/transitions#postconditions) checks the result of a specific transition.

[XState Durable](https://stately.ai/docs/xstate/v6/durable-execution) runs machines on a workflow host that persists progress, manages timers, and resumes work after a restart.

Runtime validation, invariants, `ensures`, and `xstate/durable` are experimental.

[Configuration](https://stately.ai/docs/xstate/v6/configuration) · [Inspect actors](https://stately.ai/docs/xstate/v6/inspect-actor-systems) · [More examples](https://github.com/statelyai/xstate/tree/next/examples) · [Discord](https://discord.gg/xstate)

## Frameworks

<!-- Actor and Store bindings from packages/*/package.json, docs/frameworks.md and packages/xstate-store/docs/frameworks.md. -->

Use an [actor binding](https://stately.ai/docs/xstate/v6/frameworks) to run a machine in a component. Use a [Store binding](https://stately.ai/docs/xstate/v6/store/frameworks) to subscribe to an `@xstate/store` instance.

| Framework | XState actors | XState Store |
| --- | --- | --- |
| React | [`@xstate/react`](https://stately.ai/docs/xstate/v6/react/use-machine) | [`@xstate/store-react`](https://github.com/statelyai/xstate/tree/next/packages/xstate-store-react) |
| Vue | [`@xstate/vue`](https://stately.ai/docs/xstate/v6/vue/use-machine) | [`@xstate/store-vue`](https://github.com/statelyai/xstate/tree/next/packages/xstate-store-vue) |
| Svelte | [`@xstate/svelte`](https://stately.ai/docs/xstate/v6/svelte/use-machine) | [`@xstate/store-svelte`](https://github.com/statelyai/xstate/tree/next/packages/xstate-store-svelte) |
| Solid | [`@xstate/solid`](https://stately.ai/docs/xstate/v6/solid/use-machine) | [`@xstate/store-solid`](https://github.com/statelyai/xstate/tree/next/packages/xstate-store-solid) |
| Angular | Use [`subscribe`](https://stately.ai/docs/xstate/v6/listen-and-subscribe) | [`@xstate/store-angular`](https://github.com/statelyai/xstate/tree/next/packages/xstate-store-angular) |
| Preact | Use [`subscribe`](https://stately.ai/docs/xstate/v6/listen-and-subscribe) | [`@xstate/store-preact`](https://github.com/statelyai/xstate/tree/next/packages/xstate-store-preact) |

## Packages

<!-- Companion packages from packages/*/package.json. Model-based testing from docs/model-based-testing.md. -->

| Package | Use it for |
| --- | --- |
| [`xstate`](#quick-start) | Statecharts, actors, and orchestration |
| [`xstate/fsm`](https://stately.ai/docs/xstate/v6/fsm) | Flat finite state machines with pure transitions |
| [`@xstate/store`](https://stately.ai/docs/xstate/v6/store/quick-start) | Standalone event-based stores and reactive atoms |
| [`@xstate/effect`](https://github.com/statelyai/xstate/tree/next/packages/xstate-effect) | Effect 4 integration for actors, schemas, and streams |
| [`@xstate/webmcp`](https://github.com/statelyai/xstate/tree/next/packages/xstate-webmcp) | Exposing actors and stores as WebMCP tools |
| [`@xstate/scxml`](https://stately.ai/docs/xstate/v6/scxml) | Creating machines from SCXML documents |
| [`@statelyai/sdk/inspect`](https://stately.ai/docs/xstate/v6/migrate-inspector) | Observing actor events and snapshots |
| [`@statelyai/test`](https://github.com/statelyai/test) | [Model-based testing](https://stately.ai/docs/xstate/v6/model-based-testing) of an app against a machine |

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

[publish]: https://editor.stately.ai/viz#machine=Ly8geHN0YXRlLXZlcnNpb246IDYKaW1wb3J0IHsgY3JlYXRlQWN0b3IsIGNyZWF0ZU1hY2hpbmUsIHR5cGVzIH0gZnJvbSAneHN0YXRlJzsKCmNvbnN0IHB1Ymxpc2hNYWNoaW5lID0gY3JlYXRlTWFjaGluZSh7CiAgaWQ6ICdwdWJsaXNoJywKICBzY2hlbWFzOiB7CiAgICBtZXRhOiB0eXBlczx7ICdAc3RhdGVseWFpLmNvbG9yJzogc3RyaW5nIH0-KCksCiAgICBldmVudHM6IHsKICAgICAgZmFpbDogdHlwZXM8e30-KCksCiAgICAgIHJldHJ5OiB0eXBlczx7fT4oKSwKICAgICAgZmluaXNoOiB0eXBlczx7fT4oKSwKICAgICAgYXBwcm92ZTogdHlwZXM8e30-KCksCiAgICAgIHJlamVjdDogdHlwZXM8e30-KCksCiAgICAgIHJldmlzZTogdHlwZXM8e30-KCkKICAgIH0KICB9LAogIGluaXRpYWw6ICdwcmVwYXJpbmcnLAogIHN0YXRlczogewogICAgcHJlcGFyaW5nOiB7CiAgICAgIHR5cGU6ICdwYXJhbGxlbCcsCiAgICAgIHN0YXRlczogewogICAgICAgIHVwbG9hZDogewogICAgICAgICAgaW5pdGlhbDogJ3VwbG9hZGluZycsCiAgICAgICAgICBzdGF0ZXM6IHsKICAgICAgICAgICAgdXBsb2FkaW5nOiB7CiAgICAgICAgICAgICAgbWV0YTogeyAnQHN0YXRlbHlhaS5jb2xvcic6ICdibHVlJyB9LAogICAgICAgICAgICAgIG9uOiB7CiAgICAgICAgICAgICAgICBmYWlsOiB7IHRhcmdldDogJ2ZhaWxlZCcgfSwKICAgICAgICAgICAgICAgIGZpbmlzaDogeyB0YXJnZXQ6ICd1cGxvYWRlZCcgfQogICAgICAgICAgICAgIH0KICAgICAgICAgICAgfSwKICAgICAgICAgICAgZmFpbGVkOiB7CiAgICAgICAgICAgICAgbWV0YTogeyAnQHN0YXRlbHlhaS5jb2xvcic6ICdyZWQnIH0sCiAgICAgICAgICAgICAgb246IHsgcmV0cnk6IHsgdGFyZ2V0OiAndXBsb2FkaW5nJyB9IH0KICAgICAgICAgICAgfSwKICAgICAgICAgICAgdXBsb2FkZWQ6IHsKICAgICAgICAgICAgICBtZXRhOiB7ICdAc3RhdGVseWFpLmNvbG9yJzogJ2dyZWVuJyB9LAogICAgICAgICAgICAgIHR5cGU6ICdmaW5hbCcKICAgICAgICAgICAgfQogICAgICAgICAgfQogICAgICAgIH0sCiAgICAgICAgcmV2aWV3OiB7CiAgICAgICAgICBpbml0aWFsOiAncGVuZGluZycsCiAgICAgICAgICBzdGF0ZXM6IHsKICAgICAgICAgICAgcGVuZGluZzogewogICAgICAgICAgICAgIG1ldGE6IHsgJ0BzdGF0ZWx5YWkuY29sb3InOiAneWVsbG93JyB9LAogICAgICAgICAgICAgIG9uOiB7CiAgICAgICAgICAgICAgICBhcHByb3ZlOiB7IHRhcmdldDogJ2FwcHJvdmVkJyB9LAogICAgICAgICAgICAgICAgcmVqZWN0OiB7IHRhcmdldDogJ2NoYW5nZXMnIH0KICAgICAgICAgICAgICB9CiAgICAgICAgICAgIH0sCiAgICAgICAgICAgIGNoYW5nZXM6IHsKICAgICAgICAgICAgICBtZXRhOiB7ICdAc3RhdGVseWFpLmNvbG9yJzogJ29yYW5nZScgfSwKICAgICAgICAgICAgICBvbjogeyByZXZpc2U6IHsgdGFyZ2V0OiAncGVuZGluZycgfSB9CiAgICAgICAgICAgIH0sCiAgICAgICAgICAgIGFwcHJvdmVkOiB7CiAgICAgICAgICAgICAgbWV0YTogeyAnQHN0YXRlbHlhaS5jb2xvcic6ICd0ZWFsJyB9LAogICAgICAgICAgICAgIHR5cGU6ICdmaW5hbCcKICAgICAgICAgICAgfQogICAgICAgICAgfQogICAgICAgIH0KICAgICAgfSwKICAgICAgb25Eb25lOiB7IHRhcmdldDogJ3B1Ymxpc2hlZCcgfQogICAgfSwKICAgIHB1Ymxpc2hlZDogewogICAgICBtZXRhOiB7ICdAc3RhdGVseWFpLmNvbG9yJzogJ3B1cnBsZScgfSwKICAgICAgdHlwZTogJ2ZpbmFsJwogICAgfQogIH0KfSk7&format=xstate&mode=Simulate&expanded=1
[player]: https://editor.stately.ai/viz#machine=Ly8geHN0YXRlLXZlcnNpb246IDYKaW1wb3J0IHsgY3JlYXRlQWN0b3IsIGNyZWF0ZU1hY2hpbmUsIHR5cGVzIH0gZnJvbSAneHN0YXRlJzsKCmNvbnN0IHBsYXllck1hY2hpbmUgPSBjcmVhdGVNYWNoaW5lKHsKICBpZDogJ3BsYXllcicsCiAgc2NoZW1hczogewogICAgZXZlbnRzOiB7CiAgICAgIHBsYXk6IHR5cGVzPHt9PigpLAogICAgICBwYXVzZTogdHlwZXM8e30-KCksCiAgICAgIHN0b3A6IHR5cGVzPHt9PigpCiAgICB9CiAgfSwKICBpbml0aWFsOiAnc3RvcHBlZCcsCiAgc3RhdGVzOiB7CiAgICBzdG9wcGVkOiB7CiAgICAgIG9uOiB7IHBsYXk6IHsgdGFyZ2V0OiAncGxheWluZycgfSB9CiAgICB9LAogICAgcGxheWluZzogewogICAgICBvbjogewogICAgICAgIHBhdXNlOiB7IHRhcmdldDogJ3BhdXNlZCcgfSwKICAgICAgICBzdG9wOiB7IHRhcmdldDogJ3N0b3BwZWQnIH0KICAgICAgfQogICAgfSwKICAgIHBhdXNlZDogewogICAgICBvbjogewogICAgICAgIHBsYXk6IHsgdGFyZ2V0OiAncGxheWluZycgfSwKICAgICAgICBzdG9wOiB7IHRhcmdldDogJ3N0b3BwZWQnIH0KICAgICAgfQogICAgfQogIH0KfSk7&format=xstate&mode=Simulate&expanded=1
[upload]: https://editor.stately.ai/viz#machine=Ly8geHN0YXRlLXZlcnNpb246IDYKaW1wb3J0IHsgY3JlYXRlQXN5bmNMb2dpYywgY3JlYXRlTWFjaGluZSwgdHlwZXMgfSBmcm9tICd4c3RhdGUnOwoKY29uc3QgdXBsb2FkID0gY3JlYXRlQXN5bmNMb2dpYyh7CiAgcnVuOiBhc3luYyAoeyBzaWduYWwgfSkgPT4gewogICAgY29uc3QgcmVzcG9uc2UgPSBhd2FpdCBmZXRjaCgnL3VwbG9hZCcsIHsKICAgICAgbWV0aG9kOiAnUE9TVCcsCiAgICAgIGJvZHk6IG5ldyBCbG9iKFsnSGVsbG8nXSksCiAgICAgIHNpZ25hbAogICAgfSk7CiAgICBpZiAoIXJlc3BvbnNlLm9rKSB0aHJvdyBuZXcgRXJyb3IoJ1VwbG9hZCBmYWlsZWQnKTsKICB9Cn0pOwoKY29uc3QgdXBsb2FkTWFjaGluZSA9IGNyZWF0ZU1hY2hpbmUoewogIGlkOiAndXBsb2FkJywKICBzY2hlbWFzOiB7CiAgICBtZXRhOiB0eXBlczx7ICdAc3RhdGVseWFpLmNvbG9yJzogc3RyaW5nIH0-KCksCiAgICBjb250ZXh0OiB0eXBlczx7IHJldHJpZXM6IG51bWJlciB9PigpLAogICAgZXZlbnRzOiB7CiAgICAgIGNhbmNlbDogdHlwZXM8e30-KCksCiAgICAgIHJldHJ5OiB0eXBlczx7fT4oKQogICAgfQogIH0sCiAgY29udGV4dDogeyByZXRyaWVzOiAwIH0sCiAgaW5pdGlhbDogJ3VwbG9hZGluZycsCiAgc3RhdGVzOiB7CiAgICB1cGxvYWRpbmc6IHsKICAgICAgbWV0YTogeyAnQHN0YXRlbHlhaS5jb2xvcic6ICdibHVlJyB9LAogICAgICBpbnZva2U6IHsKICAgICAgICBpZDogJ3VwbG9hZEZpbGUnLAogICAgICAgIHNyYzogdXBsb2FkLAogICAgICAgIG9uRG9uZTogeyB0YXJnZXQ6ICdjb21wbGV0ZScgfSwKICAgICAgICBvbkVycm9yOiB7IHRhcmdldDogJ2ZhaWxlZCcgfQogICAgICB9LAogICAgICBvbjogeyBjYW5jZWw6IHsgdGFyZ2V0OiAnY2FuY2VsbGVkJyB9IH0KICAgIH0sCiAgICBjYW5jZWxsZWQ6IHsKICAgICAgbWV0YTogeyAnQHN0YXRlbHlhaS5jb2xvcic6ICdvcmFuZ2UnIH0sCiAgICAgIHR5cGU6ICdmaW5hbCcKICAgIH0sCiAgICBmYWlsZWQ6IHsKICAgICAgbWV0YTogeyAnQHN0YXRlbHlhaS5jb2xvcic6ICdyZWQnIH0sCiAgICAgIG9uOiB7CiAgICAgICAgcmV0cnk6ICh7IGNvbnRleHQgfSkgPT4gKHsKICAgICAgICAgIHRhcmdldDogJ3VwbG9hZGluZycsCiAgICAgICAgICBjb250ZXh0OiB7IHJldHJpZXM6IGNvbnRleHQucmV0cmllcyArIDEgfSwKICAgICAgICAgIGVuc3VyZXM6IHsKICAgICAgICAgICAgY291bnRlZE9uY2U6ICh7IGJlZm9yZSwgYWZ0ZXIgfSkgPT4KICAgICAgICAgICAgICBhZnRlci5jb250ZXh0LnJldHJpZXMgPT09IGJlZm9yZS5jb250ZXh0LnJldHJpZXMgKyAxCiAgICAgICAgICB9CiAgICAgICAgfSkKICAgICAgfQogICAgfSwKICAgIGNvbXBsZXRlOiB7CiAgICAgIG1ldGE6IHsgJ0BzdGF0ZWx5YWkuY29sb3InOiAnZ3JlZW4nIH0sCiAgICAgIHR5cGU6ICdmaW5hbCcKICAgIH0KICB9Cn0pOw&format=xstate&mode=Simulate&expanded=1
[call]: https://editor.stately.ai/viz#machine=Ly8geHN0YXRlLXZlcnNpb246IDYKaW1wb3J0IHsgY3JlYXRlTWFjaGluZSwgdHlwZXMgfSBmcm9tICd4c3RhdGUnOwoKY29uc3QgY2FsbE1hY2hpbmUgPSBjcmVhdGVNYWNoaW5lKHsKICBpZDogJ2NhbGwnLAogIHNjaGVtYXM6IHsKICAgIG1ldGE6IHR5cGVzPHsgJ0BzdGF0ZWx5YWkuY29sb3InOiBzdHJpbmcgfT4oKSwKICAgIGV2ZW50czogewogICAgICBtdXRlOiB0eXBlczx7fT4oKSwKICAgICAgdW5tdXRlOiB0eXBlczx7fT4oKSwKICAgICAgZW5hYmxlOiB0eXBlczx7fT4oKSwKICAgICAgZGlzYWJsZTogdHlwZXM8e30-KCkKICAgIH0KICB9LAogIHR5cGU6ICdwYXJhbGxlbCcsCiAgc3RhdGVzOiB7CiAgICBtaWNyb3Bob25lOiB7CiAgICAgIGluaXRpYWw6ICdsaXZlJywKICAgICAgc3RhdGVzOiB7CiAgICAgICAgbGl2ZTogewogICAgICAgICAgbWV0YTogeyAnQHN0YXRlbHlhaS5jb2xvcic6ICd0ZWFsJyB9LAogICAgICAgICAgb246IHsgbXV0ZTogeyB0YXJnZXQ6ICdtdXRlZCcgfSB9CiAgICAgICAgfSwKICAgICAgICBtdXRlZDogewogICAgICAgICAgbWV0YTogeyAnQHN0YXRlbHlhaS5jb2xvcic6ICdvcmFuZ2UnIH0sCiAgICAgICAgICBvbjogeyB1bm11dGU6IHsgdGFyZ2V0OiAnbGl2ZScgfSB9CiAgICAgICAgfQogICAgICB9CiAgICB9LAogICAgY2FtZXJhOiB7CiAgICAgIGluaXRpYWw6ICdvZmYnLAogICAgICBzdGF0ZXM6IHsKICAgICAgICBvZmY6IHsKICAgICAgICAgIG1ldGE6IHsgJ0BzdGF0ZWx5YWkuY29sb3InOiAncHVycGxlJyB9LAogICAgICAgICAgb246IHsgZW5hYmxlOiB7IHRhcmdldDogJ29uJyB9IH0KICAgICAgICB9LAogICAgICAgIG9uOiB7CiAgICAgICAgICBtZXRhOiB7ICdAc3RhdGVseWFpLmNvbG9yJzogJ2dyZWVuJyB9LAogICAgICAgICAgb246IHsgZGlzYWJsZTogeyB0YXJnZXQ6ICdvZmYnIH0gfQogICAgICAgIH0KICAgICAgfQogICAgfQogIH0KfSk7&format=xstate&mode=Simulate&expanded=1
[checkout]: https://editor.stately.ai/viz#machine=Ly8geHN0YXRlLXZlcnNpb246IDYKaW1wb3J0IHsgY3JlYXRlTWFjaGluZSwgdHlwZXMgfSBmcm9tICd4c3RhdGUnOwoKY29uc3QgY2hlY2tvdXRNYWNoaW5lID0gY3JlYXRlTWFjaGluZSh7CiAgaWQ6ICdjaGVja291dCcsCiAgc2NoZW1hczogewogICAgbWV0YTogdHlwZXM8eyAnQHN0YXRlbHlhaS5jb2xvcic6IHN0cmluZyB9PigpLAogICAgZXZlbnRzOiB7CiAgICAgIGNoZWNrb3V0OiB0eXBlczx7fT4oKSwKICAgICAgbmV4dDogdHlwZXM8e30-KCksCiAgICAgIGJhY2s6IHR5cGVzPHt9PigpLAogICAgICBzdWJtaXQ6IHR5cGVzPHt9PigpLAogICAgICBjYW5jZWw6IHR5cGVzPHt9PigpCiAgICB9CiAgfSwKICBpbml0aWFsOiAnY2FydCcsCiAgc3RhdGVzOiB7CiAgICBjYXJ0OiB7CiAgICAgIG1ldGE6IHsgJ0BzdGF0ZWx5YWkuY29sb3InOiAncHVycGxlJyB9LAogICAgICBvbjogeyBjaGVja291dDogeyB0YXJnZXQ6ICdvcmRlcicgfSB9CiAgICB9LAogICAgb3JkZXI6IHsKICAgICAgaW5pdGlhbDogJ2FkZHJlc3MnLAogICAgICBzdGF0ZXM6IHsKICAgICAgICBhZGRyZXNzOiB7CiAgICAgICAgICBtZXRhOiB7ICdAc3RhdGVseWFpLmNvbG9yJzogJ2JsdWUnIH0sCiAgICAgICAgICBvbjogeyBuZXh0OiB7IHRhcmdldDogJ3BheW1lbnQnIH0gfQogICAgICAgIH0sCiAgICAgICAgcGF5bWVudDogewogICAgICAgICAgbWV0YTogeyAnQHN0YXRlbHlhaS5jb2xvcic6ICd5ZWxsb3cnIH0sCiAgICAgICAgICBvbjogewogICAgICAgICAgICBiYWNrOiB7IHRhcmdldDogJ2FkZHJlc3MnIH0sCiAgICAgICAgICAgIHN1Ym1pdDogeyB0YXJnZXQ6ICcjY2hlY2tvdXQucGxhY2VkJyB9CiAgICAgICAgICB9CiAgICAgICAgfQogICAgICB9LAogICAgICBvbjogeyBjYW5jZWw6IHsgdGFyZ2V0OiAnY2FydCcgfSB9CiAgICB9LAogICAgcGxhY2VkOiB7CiAgICAgIG1ldGE6IHsgJ0BzdGF0ZWx5YWkuY29sb3InOiAnZ3JlZW4nIH0sCiAgICAgIHR5cGU6ICdmaW5hbCcKICAgIH0KICB9Cn0pOw&format=xstate&mode=Simulate&expanded=1
[connection]: https://editor.stately.ai/viz#machine=Ly8geHN0YXRlLXZlcnNpb246IDYKaW1wb3J0IHsgY3JlYXRlTWFjaGluZSwgdHlwZXMgfSBmcm9tICd4c3RhdGUnOwoKY29uc3QgY29ubmVjdGlvbk1hY2hpbmUgPSBjcmVhdGVNYWNoaW5lKHsKICBpZDogJ2Nvbm5lY3Rpb24nLAogIHNjaGVtYXM6IHsKICAgIG1ldGE6IHR5cGVzPHsgJ0BzdGF0ZWx5YWkuY29sb3InOiBzdHJpbmcgfT4oKSwKICAgIGV2ZW50czogewogICAgICBjb25uZWN0OiB0eXBlczx7fT4oKSwKICAgICAgZGlzY29ubmVjdDogdHlwZXM8e30-KCksCiAgICAgIHBsYXk6IHR5cGVzPHt9PigpLAogICAgICBzdG9wOiB0eXBlczx7fT4oKQogICAgfQogIH0sCiAgaW5pdGlhbDogJ29mZmxpbmUnLAogIHN0YXRlczogewogICAgb2ZmbGluZTogewogICAgICBtZXRhOiB7ICdAc3RhdGVseWFpLmNvbG9yJzogJ29yYW5nZScgfSwKICAgICAgb246IHsgY29ubmVjdDogeyB0YXJnZXQ6ICdwbGF5ZXIuaGlzdCcgfSB9CiAgICB9LAogICAgcGxheWVyOiB7CiAgICAgIGluaXRpYWw6ICdzdG9wcGVkJywKICAgICAgc3RhdGVzOiB7CiAgICAgICAgc3RvcHBlZDogewogICAgICAgICAgbWV0YTogeyAnQHN0YXRlbHlhaS5jb2xvcic6ICdwdXJwbGUnIH0sCiAgICAgICAgICBvbjogeyBwbGF5OiB7IHRhcmdldDogJ3BsYXlpbmcnIH0gfQogICAgICAgIH0sCiAgICAgICAgcGxheWluZzogewogICAgICAgICAgbWV0YTogeyAnQHN0YXRlbHlhaS5jb2xvcic6ICdncmVlbicgfSwKICAgICAgICAgIG9uOiB7IHN0b3A6IHsgdGFyZ2V0OiAnc3RvcHBlZCcgfSB9CiAgICAgICAgfSwKICAgICAgICBoaXN0OiB7IHR5cGU6ICdoaXN0b3J5JywgdGFyZ2V0OiAnc3RvcHBlZCcgfQogICAgICB9LAogICAgICBvbjogeyBkaXNjb25uZWN0OiB7IHRhcmdldDogJ29mZmxpbmUnIH0gfQogICAgfQogIH0KfSk7&format=xstate&mode=Simulate&expanded=1
