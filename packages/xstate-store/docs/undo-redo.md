---
title: Undo and redo
description: Add history controls to an XState Store.
---

Use the undo extension from `@xstate/store/undo`.

```ts
import { createStore } from '@xstate/store';
import { undoRedo } from '@xstate/store/undo';

const store = createStore({
  context: { title: 'Draft' },
  on: { rename: (_, event: { title: string }) => ({ title: event.title }) }
});
const historyStore = store.with(undoRedo());

historyStore.trigger.rename({ title: 'Release notes' });
historyStore.trigger.undo();
console.log(historyStore.getSnapshot().context.title); // 'Draft'
historyStore.trigger.redo();
console.log(historyStore.getSnapshot().context.title); // 'Release notes'
```

With the default event strategy, calling `redo()` with no redo history leaves the context unchanged. Use the snapshot strategy below if controls rely on `can.undo()` and `can.redo()` to indicate available history. Send all edits and history events through the returned store. Keep transient UI data outside history when users should not undo it.

The event strategy replays store events. The snapshot strategy restores saved contexts.

```ts
const historyStore = store.with(
  undoRedo({
    strategy: 'snapshot',
    historyLimit: 100,
    getTransactionId: (event) =>
      'transactionId' in event ? String(event.transactionId) : undefined,
    skipEvent: (event) => event.type === 'cursorMoved'
  })
);
```

Use transactions to group several text edits into one undo step. Skip events such as cursor movement, presence and analytics. A skipped event still runs, but it leaves the redo history intact.

Undo and redo fit document editors and drawing tools. They usually should not reverse network responses or another user's changes.

When `undoRedo` is applied after [`persist`](./persistence.md), undo goes back to the state loaded from storage and no further. If `persist` later loads different state, for example after another tab writes, that state becomes the new starting point and the earlier history is cleared. Reordering object keys preserves history, and an object property set to `undefined` is the same as a missing one. Changing the order of array items counts as a change.

## TypeScript

The extension adds typed `undo` and `redo` methods to `trigger` and `can`.

## Undo cheatsheet

```ts
historyStore.trigger.undo();
historyStore.trigger.redo();
```

When `reset()` wraps a persisted store with undo history, resetting clears the undo and redo stacks. Undoing the next edit returns to the reset context. The next persisted edit starts a new event history.
