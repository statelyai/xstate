---
title: Choose where data lives
description: Decide between context, typestates, state input and an invoked child machine.
---

A machine can hold data in several places. Choose one by asking which states need the data, and whether it changes while a state is active.

| The data | Where to keep it | When the state exits |
| --- | --- | --- |
| Is used across states | [Context](#context) | It stays until a transition changes it |
| Is used across states, but certain states guarantee its type | [Context with typestates](#typestates) | It stays until a transition changes it |
| Belongs to one state and is fixed on entry | [State input](#state-input) | XState removes it |
| Belongs to one state and changes while that state is active | [An invoked child machine](#invoked-child-machine) | XState stops the child, and its context goes with it |

Start with context. Move data out of it when you find yourself resetting fields on exit, or checking for `null` in a state where the value always exists.

If a value determines which events are allowed, [model it as a state](modeling.md) instead. If you can compute a value from other data, compute it in a [selector](selectors.md) rather than storing it.

## One machine, four kinds of data

This profile page loads a profile, shows it and lets the user edit it:

```ts
import { createActor, setup, types, waitFor } from 'xstate';

type Profile = { name: string; bio: string };

const draftMachine = setup({
  schemas: {
    input: types<{ profile: Profile }>(),
    context: types<{ draft: Profile }>(),
    events: {
      changeBio: types<{ bio: string }>(),
      save: types<{}>()
    },
    output: types<Profile>()
  }
}).createMachine({
  context: ({ input }) => ({ draft: input.profile }),
  initial: 'editing',
  states: {
    editing: {
      on: {
        changeBio: ({ context, event }) => ({
          context: { draft: { ...context.draft, bio: event.bio } }
        }),
        save: { target: 'saved' }
      }
    },
    saved: { type: 'final' }
  },
  output: ({ context }) => context.draft
});

const s = setup({
  schemas: {
    input: types<{ userId: string }>(),
    context: types<{ userId: string; profile: Profile | null }>(),
    events: {
      edit: types<{}>(),
      cancel: types<{}>(),
      retry: types<{}>(),
      signOut: types<{}>()
    }
  },
  states: {
    loading: {},
    viewing: { schemas: { context: types<{ profile: Profile }>() } },
    editing: { schemas: { context: types<{ profile: Profile }>() } },
    failed: { schemas: { input: types<{ message: string }>() } },
    signedOut: { schemas: { context: types<{ profile: null }>() } }
  }
});

const profileMachine = s.createMachine({
  context: ({ input }) => ({ userId: input.userId, profile: null }),
  initial: 'loading',
  states: {
    loading: {
      invoke: s.createInvoke({
        schemas: {
          input: types<{ userId: string }>(),
          output: types<Profile>()
        },
        input: ({ context }) => ({ userId: context.userId }),
        src: async ({ input, signal }) => {
          const response = await fetch(`/api/users/${input.userId}`, {
            signal
          });
          if (!response.ok) throw new Error('Could not load the profile');
          return response.json();
        },
        onDone: ({ event }) => ({
          target: 'viewing',
          context: { profile: event.output }
        }),
        onError: ({ event }) => ({
          target: 'failed',
          input: { message: String(event.error) }
        })
      })
    },
    viewing: {
      on: {
        edit: { target: 'editing' },
        signOut: { target: 'signedOut', context: { profile: null } }
      }
    },
    editing: {
      invoke: s.createInvoke({
        id: 'draft',
        src: draftMachine,
        input: ({ context }) => ({ profile: context.profile }),
        onDone: ({ event }) => ({
          target: 'viewing',
          context: { profile: event.output }
        })
      }),
      on: { cancel: { target: 'viewing' } }
    },
    failed: {
      entry: ({ input }, enq) => {
        enq(() => console.error(input.message));
      },
      on: { retry: { target: 'loading' } }
    },
    signedOut: {}
  }
});
```

- `userId` is needed throughout, so it is in context.
- `profile` is shared by `viewing` and `editing`. It is in context, and typestates make it non-null in both states.
- `message` only matters in `failed` and never changes there, so it is state input.
- `draft` only matters in `editing` and changes with every edit, so it is the context of an invoked child machine.

Start the actor and wait for the profile to load. The snippets below use this `actor`:

```ts
const actor = createActor(profileMachine, { input: { userId: '1' } }).start();
await waitFor(actor, (snapshot) => snapshot.matches('viewing'));
```

## Context

Use [context](context.md) for data that outlives any one state. Every state can read it, and any transition can update it.

Context is not tied to a state, so XState never clears a field for you. If you store an error message in context, a later state can still read it until some transition resets it.

## Typestates

Use [typestates](typestates.md) when data is shared but only some states can rely on it. The value still lives in context. A state-level `schemas.context` narrows its type:

```ts
const snapshot = actor.getSnapshot();
snapshot.context.profile; // Profile | null

if (snapshot.matches('viewing')) {
  snapshot.context.profile; // Profile
}
```

TypeScript checks the transitions too. Entering `viewing` from `loading` without a `profile` is a type error. Going from `viewing` to `editing` needs no patch, because `viewing` already guarantees the profile.

Typestates don't remove data on exit, but they can make you clear it. `signedOut` declares `profile: null`, so leaving out the `profile: null` patch in `signOut` is a type error.

## State input

Use [state input](state-input.md) for data that one state receives on entry. The transition that enters the state supplies it, and TypeScript requires it when the state declares `schemas.input`.

```ts
actor.getSnapshot().getInputs().failed?.message; // string | undefined
```

XState removes the input when the state exits. After `retry`, there is no old `message` to reset. This also means that entering the state again needs new input, and a [history state](history-states.md) does not bring the old input back. Avoid required input in a state that history can restore, because its functions then receive `undefined`.

State input is fixed while its state is active. To replace it, you must exit and enter the state again with `reenter: true`, which also restarts the state's invoked actors and timers. If the data changes often, use a child machine or context.

Only the state's own functions receive its input. Child states do not inherit it as their `input`. If they need the value, pass it on or keep it in context.

## Invoked child machine

[Invoke](invoke.md) a machine when a state needs data of its own that changes. The child starts with the state, keeps the data in its own context, and stops when the state exits.

The child exists only while `editing` is active. Send updates to it, and read the data from its snapshot:

```ts
actor.send({ type: 'edit' });
const draft = actor.getSnapshot().children.draft;

draft?.send({ type: 'changeBio', bio: 'Mathematician' });
draft?.getSnapshot().context.draft.bio; // 'Mathematician'
```

The parent's `profile` does not change while the user edits. On `save`, the child completes and `onDone` copies its output into the parent's context. On `cancel`, the child stops and the draft is gone, with no fields to reset.

The parent's functions do not get the child's data in their `context`. If other states need each change as it happens, or the draft must survive leaving the state, keep it in the parent's context. A [multi-step form](forms-and-wizards.md) that lets users move between steps is one example.

A child machine adds a second machine and a boundary to send events across. For one small value, such as a retry count, a context field that you reset on entry is often simpler.

## Persistence

By default, a [persisted snapshot](persistence.md) includes the machine's context, the inputs of active states and the snapshots of invoked children. XState does not check typestates when it restores a snapshot, so [validate stored data](typestates.md#runtime-validation) first.
