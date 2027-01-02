---
title: History states
description: Return a parent state to the child that was active when it was left.
---

A history state is a pseudostate that remembers which child of its parent was active when the parent was exited. Targeting it re-enters that child instead of the parent's `initial` child.

```ts stately="Resume playback after reconnecting"
import { createMachine } from 'xstate';

const connectionMachine = createMachine({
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

Send `reconnect` first. With no recorded history, the player enters `stopped`. Now send `play`, `disconnect`, and `reconnect`. This time the player resumes in `playing`.

## The default target is required

Every history state must declare a non-empty `target`. A machine with a history state and no target throws when it is created:

```
History state "player.hist" must declare a non-empty `target`.
```

> **Warning:** The default target is used whenever nothing has been recorded, including an internal self-transition to `.hist` before the parent has ever been exited. A history state does not keep the currently active child.

The parent's initial transition runs when the parent is entered by default. For example, if its `initial` target is the history state, the initial transition runs before the history default.

## Shallow and deep

History is shallow by default. A shallow history state records only the direct children of its parent that were active; their own descendants restart at their `initial` states.

```ts
form: {
  initial: 'details',
  states: {
    details: { initial: 'name', states: { name: {}, address: {} } },
    payment: {},
    hist: { type: 'history', target: 'details' },
    deepHist: { type: 'history', history: 'deep', target: 'details' }
  }
}
```

After leaving `details.address`, targeting `form.hist` restores the direct child, `details`, and enters its initial child, `name`. Targeting `form.deepHist` restores the recorded leaf, `details.address`.

`history: 'deep'`, `history: 'shallow'` and `history: true` (equivalent to shallow) are all accepted. A node with a `history` property is a history state whether or not `type: 'history'` is also written.

## Targeting a history state

A history state is targeted like any other state: by relative key, by dotted path, by its whole `#id`, or by a leading dot for a transition inside the same parent.

```ts
on: {
  reconnect: { target: 'player.hist' },
  restore: { target: '#playerHistory' },
  restart: { target: '.hist' }
}
```

## What gets recorded

The parent's active configuration is captured during the exit phase, before exit actions run, and stored on the snapshot as `historyValue`, keyed by the history state's full id. Entering the history state replays those nodes.

Re-entering a parent through a history state still runs the parent's `entry` actions and restarts any actors it invokes. Put once-only work on a child state if you need it to run only on the first entry.

## History in parallel states

A history state can live directly on a [parallel](parallel-states.md) state, with a multi-target default that names one state per region:

```ts
active: {
  type: 'parallel',
  states: {
    playback: { initial: 'stopped', states: { stopped: {}, playing: {} } },
    volume: { initial: 'audible', states: { audible: {}, muted: {} } },
    hist: { type: 'history', history: 'deep', target: ['playback.stopped', 'volume.audible'] }
  }
}
```

Shallow history on a parallel state only records each region's root, so every region restarts at its own `initial`. Use `history: 'deep'`, or give each region its own history state and target them together, to restore nested region state.

When a transition from inside a region, or from the parallel state itself, targets a history state that resolves to that region, it behaves like a transition that [targets the region directly](parallel-states.md): with the default `reenter: false`, the region and its invoked actors stay active, and sibling regions keep their current states. A transition from a different region follows the rule in [Transitions between regions](parallel-states.md#transitions-between-regions).

Multi-target defaults must form a legal configuration: the targets must live in different regions of a common parallel ancestor, or machine creation throws.

## Persistence

`historyValue` is part of the persisted snapshot, serialized as state ids.

```ts
import { restoreActor } from 'xstate/persist';

const persisted = actor.getPersistedSnapshot();
// persisted.historyValue === { 'player.hist': [{ id: 'player.playing' }] }

const restored = restoreActor(machine, persisted).start();
restored.send({ type: 'reconnect' }); // back to 'playing'
```

Entries whose ids no longer resolve are dropped with a development warning, and the history state falls back to its default target. Renaming or restructuring states invalidates recorded history. See [persistence](persistence.md).

Use history states when a user leaves a multi-step form and returns to the step they were on, when a media player reconnects to its previous playback mode, or when a settings dialog reopens on its last panel.

## TypeScript

`target` on a history state is `string | string[]` and is checked against the machine's state paths, so an unknown default target is a type error as well as a runtime error. `snapshot.historyValue` is `Record<string, StateNode[]>` on a live snapshot and `Record<string, { id: string }[]>` once persisted.

History defaults can be declared in `setup(...)` when the state topology is
known there. The machine config can then omit `type` and `target`; the setup
contract supplies them to the state node and the same target validation still
applies:

```ts
const playerSetup = setup({
  states: {
    player: {
      type: 'compound',
      initial: 'stopped',
      states: {
        stopped: {},
        hist: { type: 'history', target: 'stopped' }
      }
    }
  }
});

playerSetup.createMachine({
  initial: 'player',
  states: { player: { states: { stopped: {}, hist: {} } } }
});
```

History defaults have no `input` field. A setup history target therefore cannot
be a state with required input. Target a compound or parallel state instead;
its normal initial transitions must provide input for any newly entered child
states. History remembers which states were active, not their
[inputs](state-input.md#input-lifetime). A state restored from history has no
input.

> **Warning:** TypeScript does not catch this. If history restores a state with a
> required `schemas.input`, its functions receive `undefined`, and reading a field
> such as `input.id` throws. Keep that data in context instead.

## History states cheatsheet

```ts
// shallow (default), default target required
hist: { type: 'history', target: 'stopped' }

// deep
deepHist: { type: 'history', history: 'deep', target: 'details' }

// targeting
on: { reconnect: { target: 'player.hist' } }
on: { restore: { target: '#playerHistory' } }

// parallel default across regions
hist: { type: 'history', history: 'deep', target: ['playback.stopped', 'volume.audible'] }
```
