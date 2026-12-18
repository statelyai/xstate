---
title: Version machines and migrate snapshots
description: Change a machine that has persisted snapshots without losing users' progress.
---

A persisted snapshot records the states and context of the machine that wrote it. When you ship a new version of that machine, stored snapshots still describe the old one. This guide changes a checkout machine from version 1 to version 2 and migrates the snapshots version 1 left behind.

Read [persist and restore actors](persist-and-restore-actors.md) first if you do not save snapshots yet.

## 1. Give the machine an `id` and a `version`

A machine that declares `version` must also declare `id`. `getPersistedSnapshot()` stamps both onto every snapshot as `machine: { id, version }`, and `restoreActor()` compares that stamp with the machine it restores into.

Here is version 1. Its context stores a `count`, and paying moves it to the `payment` state:

<!-- tested example: packages/core/test/fixtures/machine-versions/checkout.v1.ts -->

```ts
import { createMachine } from 'xstate';
import { z } from 'zod';

export const checkoutV1 = createMachine({
  id: 'checkout',
  version: '1',
  schemas: {
    context: z.object({ count: z.number() })
  },
  context: { count: 1 },
  initial: 'cart',
  states: {
    cart: { on: { pay: { target: 'payment' } } },
    payment: {}
  }
});
```

Version strings are opaque: XState compares them for equality and never orders them. `'1'`, `'2024-06-01'` and a content hash all work.

If you already persist snapshots from a machine without a `version`, add one now. See [adopt versioning for existing snapshots](#adopt-versioning-for-existing-snapshots).

## 2. Ship the new version

Version 2 renames `count` to `quantity`, adds a `coupon`, and renames the `payment` state to `paying`. Bump `version` with the change:

<!-- tested example: packages/core/test/fixtures/machine-versions/checkout.v2.ts -->

```ts
import { createMachine } from 'xstate';
import { z } from 'zod';

export const checkoutV2 = createMachine({
  id: 'checkout',
  version: '2',
  schemas: {
    context: z.object({ quantity: z.number(), coupon: z.string().nullable() })
  },
  context: { quantity: 1, coupon: null },
  initial: 'cart',
  states: {
    cart: { on: { pay: { target: 'paying' } } },
    paying: {}
  }
});
```

Bump the version whenever a stored snapshot could stop matching the machine: a state is renamed, moved or removed, context changes shape, or a child actor's logic changes. Adding a new state or an optional context field that old snapshots never reach does not need a bump.

From now on, `restoreActor(checkoutV2, storedV1Snapshot)` returns an actor in an `'error'` state, because the stored version `'1'` does not match `'2'`. Pick one of the next two steps to migrate the snapshot instead.

## 3a. Migrate inside the machine with `migrate`

For a small change, give the machine a `migrate(persistedSnapshot, fromVersion)` function. `restoreActor()` calls it whenever the stored version differs from the machine's, and restores the snapshot it returns:

<!-- tested example: packages/core/test/fixtures/machine-versions/migrate-in-config.ts -->

```ts
import { createActor, createMachine } from 'xstate';
import { restoreActor } from 'xstate/persist';
import { z } from 'zod';

const checkout = createMachine({
  id: 'checkout',
  version: '2',
  schemas: {
    context: z.object({ quantity: z.number(), coupon: z.string().nullable() })
  },
  context: { quantity: 1, coupon: null },
  initial: 'cart',
  states: {
    cart: { on: { pay: { target: 'paying' } } },
    paying: {}
  },
  migrate: (persisted, fromVersion) => {
    if (fromVersion === '1') {
      return {
        ...persisted,
        // v1 named the state `payment`; v2 calls it `paying`.
        value: persisted.value === 'payment' ? 'paying' : persisted.value,
        // v1 stored `count`; v2 stores `quantity` and a coupon.
        context: { quantity: persisted.context.count, coupon: null },
        machine: { id: 'checkout', version: '2' }
      };
    }
    throw new Error(`Cannot migrate checkout from version ${fromVersion}`);
  }
});

export function restoreCheckout(stored: string) {
  const actor = restoreActor(checkout, JSON.parse(stored));
  // A snapshot that `migrate` rejects restores into an `'error'` actor.
  if (actor.getSnapshot().status === 'error') {
    return createActor(checkout).start();
  }
  return actor.start();
}
```

`migrate` is synchronous and untyped: `persisted` is whatever was stored, and `fromVersion` is `undefined` for a snapshot with no version. Nothing validates the old snapshot before your function reads it. Return a snapshot the current machine can restore: a state value it can resolve, its context, and the rest of the stored fields. Throw for versions you cannot handle. `restoreActor()` then returns an actor whose snapshot has `status: 'error'`, instead of restoring the wrong state.

## 3b. Migrate with `machineVersions()`

When old snapshots must be validated, migrations must be typed, or a migration needs to `await` something, register the versions with `machineVersions()` and migrate before restoring:

<!-- tested example: packages/core/test/fixtures/machine-versions/migrate-with-versions.ts -->

```ts
import { machineVersions } from 'xstate';
import { restoreActor } from 'xstate/persist';
import { checkoutV1 } from './checkout.v1';
import { checkoutV2 } from './checkout.v2';

const checkoutVersions = machineVersions([checkoutV1, checkoutV2]);

export async function restoreCheckout(stored: string) {
  const snapshot = await checkoutVersions.migrateSnapshot(JSON.parse(stored), {
    to: '2',
    migrations: {
      // `snapshot` is typed and validated as a version 1 snapshot.
      '1': (snapshot) => ({
        ...snapshot,
        value: snapshot.value === 'payment' ? 'paying' : 'cart',
        context: { quantity: snapshot.context.count, coupon: null }
      })
    }
  });

  return restoreActor(checkoutV2, snapshot).start();
}
```

`migrateSnapshot()` reads the stored `machine` stamp, validates the snapshot against that version's snapshot schema, runs the migration for that version, stamps the result with the target version and validates it against the target machine. A snapshot that is already version 2 passes through without a migration. A stored snapshot that fails validation, or a version with no migration, rejects the promise.

Every entry must share the same `id` and have its own `version`. Migrations go straight from each old version to the target, so a version 1 snapshot does not pass through version 2 on its way to version 3. Write one migration per version you still accept.

Use a runtime schema library such as Zod for `schemas.context`. `types<T>()` only provides TypeScript types, so it cannot reject a malformed stored snapshot.

### Stop shipping the old machine

The example above keeps `checkoutV1` in the bundle only to describe its snapshots. Once version 1 is frozen, replace the machine with a descriptor: `{ id, version, snapshotSchema }`, where `snapshotSchema` is a Standard Schema for the whole persisted snapshot. Only the target version must be a real machine. See [migrate machine versions](persistence.md#migrate-machine-versions) for a complete descriptor.

To load an old version's schema only when a stored snapshot needs it, handle that version in the `'*'` migration, which receives the raw snapshot and can `await import(...)` the schema.

## Choose between `migrate` and `machineVersions()`

| | `migrate` option | `machineVersions()` |
| --- | --- | --- |
| Where it runs | Inside `restoreActor()` | Before `restoreActor()` |
| Old snapshot validated | No | Yes, against that version's schema |
| Typed old snapshot | No | Yes, per version |
| Async migrations | No | Yes |
| Event histories | No | `adaptEvents()` |

Use one of them for a given machine, not both. Snapshots that `migrateSnapshot()` returns are already stamped with the current version, so the machine's `migrate` would never run for them.

## Adopt versioning for existing snapshots

Snapshots written before the machine had a `version` carry no version stamp. With the `migrate` option, they arrive with `fromVersion` set to `undefined`.

With `machineVersions()`, describe those snapshots as an explicit version and name it with `unversioned`:

```ts
const checkoutVersions = machineVersions([checkoutV0, checkoutV1], {
  unversioned: '0'
});
```

A snapshot with no version stamp is then read as version `'0'`. A snapshot stamped with a version you did not register still fails, unless a `'*'` migration handles it.

## Roll out a new version

- Deploy the code that can read the new version before anything writes it. With several servers, an old server that reads a version 2 snapshot fails to restore it, so finish the rollout before version 2 snapshots reach old servers, or keep them on separate storage keys until it finishes.
- Plan for rollback before version 2 snapshots are written. A version 1 build cannot read them, so either keep the rollback build able to read version 2, or accept that rolled-back users start fresh.
- Keep a migration for every version still in storage. Remove a version only after no stored snapshot uses it, for example after a data backfill or once short-lived snapshots have expired.
- Decide what happens to snapshots you cannot migrate. For a cart or a wizard, discarding them and starting fresh is often right. `migrateSnapshot()` rejects its promise, so catch that error. `restoreActor()` does not throw when a snapshot fails to restore (a version mismatch or a throwing `migrate`): it returns an actor in an `'error'` state, so check its status before starting it:

  ```ts
  import { createActor } from 'xstate';
  import { restoreActor } from 'xstate/persist';

  let actor = restoreActor(checkout, JSON.parse(stored));
  if (actor.getSnapshot().status === 'error') {
    actor = createActor(checkout);
  }
  actor.start();
  ```
- Test each migration with a real stored snapshot from the old version, as the [tested examples](#2-ship-the-new-version) here do.

## Next steps

- [Persistence](persistence.md#migrate-machine-versions) for descriptors, snapshot schemas, the `'*'` migration and the full snapshot format.
- [Adapt event histories](persistence.md#adapt-event-histories) to move stored events to a new version.
- [Run backend workflows](backend-workflows.md) to version long-running workflows.
- [Migrate from XState v5](xstate-v5-to-v6.md) for snapshots persisted by v5, which are not versions of your machine.
