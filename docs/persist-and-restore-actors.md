---
title: Persist and restore actors
description: Save an actor's state as it changes and restore it on the next visit.
---

This guide keeps a checkout actor alive across page reloads. It saves on every change, restores on startup, and discards stored state it cannot use.

## 1. Save the snapshot when it changes

`actor.getPersistedSnapshot()` returns a serializable value that includes persisted child actors. Subscribe to the actor and write it out.

Writing on every snapshot is wasteful, so debounce the write with a timer.

```ts
import { Actor, createActor } from 'xstate';

const STORAGE_KEY = 'checkout';
const VERSION = '2';

function saveOnChange(actor: Actor<typeof checkoutMachine>) {
  let timeout: ReturnType<typeof setTimeout> | undefined;

  const subscription = actor.subscribe(() => {
    clearTimeout(timeout);

    timeout = setTimeout(() => {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          version: VERSION,
          snapshot: actor.getPersistedSnapshot()
        })
      );
    }, 250);
  });

  return () => {
    clearTimeout(timeout);
    subscription.unsubscribe();
  };
}
```

The version stamp is written alongside the snapshot, not inside it. The next step uses it to decide whether the stored data still fits the machine.

## 2. Read and validate what was stored

Stored data is untrusted input. It may be missing, truncated, written by an older build, or edited by hand.

Validate it before restoring: parse inside `try`, then check the version. Return `undefined` when anything does not fit.

```ts
function loadSnapshot() {
  const stored = localStorage.getItem(STORAGE_KEY);

  if (!stored) return undefined;

  try {
    const { version, snapshot } = JSON.parse(stored);

    if (version !== VERSION) {
      localStorage.removeItem(STORAGE_KEY);
      return undefined;
    }

    return snapshot;
  } catch {
    localStorage.removeItem(STORAGE_KEY);
    return undefined;
  }
}
```

> **Note:** A snapshot that cannot represent a state of the machine (not an object, no valid `value`, a `value` naming states the machine does not have, malformed children or timers, or a local child source that cannot be restored) restores to an actor whose snapshot has `status: 'error'` and an `InvalidSnapshotError` as `error`; `restoreActor(...)` does not throw. Unknown fields are ignored. Validating first lets you fall back to the initial state instead.

## 3. Restore on startup

Pass the snapshot to `restoreActor(...)` from `xstate/persist`. When there is nothing to restore, create the actor with `createActor(...)` so it starts from its initial state.

```ts
import { restoreActor } from 'xstate/persist';

const persisted = loadSnapshot();
const checkout = (
  persisted
    ? restoreActor(checkoutMachine, persisted)
    : createActor(checkoutMachine)
).start();

const stopSaving = saveOnChange(checkout);
```

Clear the stored value when the flow finishes, so a completed checkout does not come back on the next visit.

```ts
checkout.subscribe((snapshot) => {
  if (snapshot.status === 'done') {
    localStorage.removeItem(STORAGE_KEY);
  }
});
```

## 4. Keep old snapshots working

Discarding an old snapshot is the right default for a cart or a wizard. When users must not lose their place, migrate instead of discarding: give the machine a `version` and convert stored snapshots to the current one. See [version machines and migrate snapshots](machine-versions.md).

Two rules apply to either choice:

- Bump the version whenever states, context or child actor logic change.
- Keep live resources out of context. Database clients, sockets and DOM nodes do not serialize. Store an ID and look the resource up again after restoring.

## On the server

The same two calls work outside the browser: read a snapshot from your database instead of `localStorage`, and save it back after handling a request. A server actor usually lives for one request, so save once at the end rather than on every change. See [run backend workflows](backend-workflows.md).

## Timers across shutdown

Save a running actor before calling `stop()`. With the default clock, pending timers preserve their original deadlines, including downtime. An overdue timer is scheduled with zero delay after restoration. To exclude downtime, save an explicit paused state with the remaining duration. To restart a full delay, reenter the timed state after restoration. See [Persist timers](persistence.md#persist-timers) for runnable examples and custom clock limitations.

## Next steps

- [Version machines and migrate snapshots](machine-versions.md) to change a machine without losing stored progress.
- [Persistence](persistence.md) for the full API, snapshot migration and event adaptation.
- [Run backend workflows](backend-workflows.md) to resume a workflow per request.
- [Serialization](serialization.md) for what can be stored in context.
