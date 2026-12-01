---
title: Statecharts
description: Model nested, parallel and historical state.
---

Statecharts extend state machines with ways to organize complex states.

## Parent states

```ts stately="Nested playback controls"
import { createMachine } from 'xstate';

const playerMachine = createMachine({
  initial: 'stopped',
  states: {
    stopped: { on: { play: { target: 'playing' } } },
    playing: {
      initial: 'normal',
      states: {
        normal: { on: { mute: { target: 'muted' } } },
        muted: { on: { unmute: { target: 'normal' } } }
      },
      on: { stop: { target: 'stopped' } }
    }
  }
});
```

Send `play`, then `mute`. The state value is now `{ playing: 'muted' }`. The `muted` child has no `stop` handler, so the parent handles `stop` and exits both states. Playing again starts in `normal`.

## Parallel states

```ts
active: {
  type: 'parallel',
  states: {
    playback: { initial: 'playing', states: { playing: {}, paused: {} } },
    volume: { initial: 'audible', states: { audible: {}, muted: {} } }
  }
}
```

## History states

```ts
history: { type: 'history', target: 'normal' }
```

Target the history state when returning to its parent. The default `target` is used when there is no recorded history.

## Real examples

A media player can use parallel regions for playback and volume. Pausing playback does not mute audio, and muting audio does not change the playback state.

A checkout can use a parent `payment` state with `editingCard`, `authorizing` and `declined` children. A `cancel` transition on `payment` applies to every child.

History is useful when a user temporarily leaves a multi-step form or a media player reconnects and should return to its previous mode.

## What next?

- [Final states](final-states.md), [history states](history-states.md), and [parallel states](parallel-states.md) for the full reference on each.
- [How XState runs your machine](how-xstate-runs-machines.md) for how nested and parallel states process events.
