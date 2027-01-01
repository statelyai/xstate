---
title: Persistence
description: Save and restore actor state.
---

Call `getPersistedSnapshot()` to get serializable actor state.

```ts
const persisted = actor.getPersistedSnapshot();
localStorage.setItem('checkout', JSON.stringify(persisted));
```

Do not persist or migrate `actor.getSnapshot()`. A live snapshot carries
runtime-only state, including its producing machine; `getPersistedSnapshot()`
removes those associations and writes the machine's serializable identity.

Restore the actor with `restoreActor(logic, persistedSnapshot, options?)` from `xstate/persist`. It works for any actor logic and accepts the `createActor` options except `input`. Machine snapshots are validated, migrated (with `migrate` in the machine config) and their children restored.

```ts
import { restoreActor } from 'xstate/persist';

const restored = restoreActor(
  machine,
  JSON.parse(localStorage.getItem('checkout')!)
).start();
```

In Vue, keep a machine passed to `restoreActor` out of deep reactive state.
Store it in `shallowRef(machine)` or create it with `markRaw(machine)`. XState
also accepts a reactive Proxy around a machine, but a raw machine avoids
wrapping its state nodes and is the recommended way to hold actor logic in Vue.
See [Vue input and restored snapshots](../packages/xstate-vue/docs/input-and-snapshots.md).

Pass `system` (a `createSystem()` result) to restore the actor into that system.

A restored snapshot is opaque: restoring runs no transitions and re-executes no actions. `always` transitions and choice states in the restored configuration are not re-evaluated until the next event, even if their guards would now pass. Development builds warn when the restored state has eventless transitions.

A restored actor with status `'done'`, `'error'`, or `'stopped'` keeps that status after `start()` and processes no events. For `'error'`, subscribers with an `error` observer receive the persisted error whether they subscribe before or after startup.

If a snapshot is malformed, inspect the snapshot of the actor that owns the invalid data. A child with an unknown state can have status `error` while its parent remains active. An invalid state value, unknown state, or malformed child or timer produces an `InvalidSnapshotError`. Neither `restoreActor(...)` nor `start()` throws synchronously for these structural errors. A root actor without an `error` observer reports the error asynchronously. In Node.js, an unhandled asynchronous error can terminate the process. Subscribe with an `error` observer before calling `start()`.

If the value names a compound state without its active descendants, such as `{ active: {} }`, restoration enters the initial descendants and includes them in the restored value.

To refuse a snapshot that restoration would have to fill in, pass `strict: true`:

```ts
import { restoreActor } from 'xstate/persist';

const restored = restoreActor(
  machine,
  JSON.parse(localStorage.getItem('checkout')!),
  { strict: true }
).start();
```

With `strict: true`, a snapshot is refused with an `InvalidSnapshotError` that names missing parts by their path, such as `'value.checkout.delivery'` or `'children.payment.snapshot.timers'`, when:

- a region of an active parallel state is missing, at any depth;
- a short form such as `{ active: {} }` or `'active'` leaves out the active child state of a compound state;
- a field that `getPersistedSnapshot()` always writes is missing: `status`, `value`, `context`, `children`, `timers`, `historyValue` or `nextTimerId`;
- an embedded child has no `snapshot`.

The same rules apply to the snapshots of embedded machine children. For a child with other logic, only the presence of its `snapshot` is checked. The parts missing from the root are reported before those of its children. A migrated snapshot is checked once, after `migrate`. The check runs before any child, timer or effect starts, and the refusal is reported like any other malformed snapshot. Snapshots written by `getPersistedSnapshot()` are always accepted.

`strict: true` cannot notice a single timer missing from `timers` or a single child missing from `children`: both can be gone for good reasons, such as a cancelled delay or a stopped child.

Persisted snapshots may include child actor state. Keep the actor logic compatible with snapshots already stored by your application.

Persistence is useful for a checkout resumed after a refresh and a backend order workflow resumed by a later request.

Store a machine version with each snapshot. Migrate or discard old snapshots when states, context or child actor logic change. Keep database clients, sockets and other live resources outside context.

Persisted snapshots record current state. Event sourcing records the events that produced it. Use event sourcing only when the event history itself is required.

## Persist children by address

By default a persisted snapshot embeds each child's persisted state, producing a whole-tree checkpoint. Pass `{ embedChildren: false }` to reference children by their logical address instead, leaving each child's state with the runtime that owns it.

```ts
const persisted = actor.getPersistedSnapshot({ embedChildren: false });
```

The option applies to the whole tree, not to a single placement boundary. Persisting by address requires each child to have a registered source key (a string `src`); `spawn(actors.worker)`, `enq.spawn(actors.worker)` and `enq.spawn('worker')` retain that key, while inline actor logic cannot be referenced by address. The string form makes the exact identity explicit when aliases share logic. Restoring an address-only child produces a location-transparent handle: sends to it route through the [system runtime](durable-execution.md), and its snapshot exposes lifecycle only, since a full snapshot is the last value an actor published and only co-located actors observe it. Install the system runtime before sending to a restored handle. Without one, there is no route to the actor it references.

Persisted children changed shape in v6: each entry carries an `address` field and either an embedded `snapshot` or a `remote: true` marker. A remote entry may also carry an opaque `incarnation` token, round-tripped verbatim: XState never stamps one, but a host that does gets stale-completion protection on the referencing side and the token on journaled `sendTo` descriptors. Snapshots persisted by v5 or by v6 alphas use other shapes and are not read on restore; discard them or convert them before restoring. See the [migration guide](xstate-v5-to-v6.md#29-names-changed-during-the-v6-prereleases).

For timer restoration, clock limitations and application policies, see [Persist timers](#persist-timers).

For a host-driven durable loop, use `execution.restore(persistedSnapshot)` from
`xstate/durable`, then `execution.executeEffects(effects)` to resume embedded
children and pending timers. Persist `execution.nextTransitionIndex` with the
checkpoint and pass it to the next execution's adapter. See
[durable checkpoint restoration](durable-execution.md).

An actor's address is the `/`-joined path of actor ids from the root, such as `order/worker:0`. It is stable across persistence and restore, unlike `sessionId`, which identifies one incarnation. Generated child ids are recorded in each snapshot's `nextActorIds`, so restored actors keep numbering where they left off.

## Persist timers

With the default actor clock, a timer persisted from a running actor includes its start time (`scheduledAt`). `restoreActor(...).start()` schedules the remaining duration toward the original deadline, including time while the application was offline. A timer past its deadline is scheduled with a zero delay. Its event is delivered asynchronously by the clock, rather than synchronously during restoration. When several timers of the same actor are overdue, XState schedules them earliest deadline first. Overdue timers of the same actor with equal deadlines keep their snapshot order. Ordering across actors, such as a parent and its children, is not guaranteed. Timer delivery can occur later if the event loop is busy.

If you save the actor again before the overdue timers fire, their saved deadlines become the time of the first restore. The next restore can deliver them in snapshot order because the original deadlines are no longer available.

For a 10-second timer started at t=0, saved and stopped at t=4, and restored at t=7:

| Policy | Wait after restore | Completion time | How to implement |
| --- | --- | --- | --- |
| Preserve the original deadline, including downtime | 3 seconds | t=10 | Default clock restoration |
| Pause while offline, resume saved remaining duration | 6 seconds | t=13 | Explicit pause/resume states and context |
| Restart the full delay | 10 seconds | t=17 | Explicit reentry into the timed state |

There is no restore-policy option. Model pause and restart behavior with states and events. Do not edit snapshot timer fields or private snapshot internals to select a policy.

### Preserve the original deadline

Save before calling `stop()`. Stopping cancels pending timers and produces a stopped actor, which cannot resume when restored. This example uses the default clock and round-trips through JSON. Call `resumeDeadline()` to obtain the restored actor at t=7; it reaches `done` about three seconds later.

<!-- tested example: packages/core/test/fixtures/timer-persistence/deadline.ts -->
```ts
import { createActor, createMachine } from 'xstate';
import { restoreActor } from 'xstate/persist';

const wait = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

const machine = createMachine({
  initial: 'waiting',
  states: {
    waiting: {
      after: { 10_000: { target: 'done' } }
    },
    done: { type: 'final' }
  }
});

export async function resumeDeadline() {
  const actor = createActor(machine).start();
  await wait(4_000);
  const stored = JSON.stringify(actor.getPersistedSnapshot());
  actor.stop();

  await wait(3_000);
  const restored = restoreActor(machine, JSON.parse(stored)).start();
  return restored;
}
```

Restoration does not rerun `entry` functions or immediately reevaluate `always` transitions. Pending timers are resumed separately. An `entry` function that computes a new deadline therefore does not select a restore policy.

### Restart the full delay

After restoration, send an event that targets the timed state with `reenter: true`. Reentry exits the state, cancels its restored timer, runs entry behavior and schedules a new timer. Call `restartDelay()` for the same t=4 save and t=7 restore; it reaches `done` at about t=17.

<!-- tested example: packages/core/test/fixtures/timer-persistence/restart.ts -->
```ts
import { createActor, createMachine } from 'xstate';
import { restoreActor } from 'xstate/persist';

const wait = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

const machine = createMachine({
  initial: 'waiting',
  states: {
    waiting: {
      after: { 10_000: { target: 'done' } },
      on: { restart: { target: 'waiting', reenter: true } }
    },
    done: { type: 'final' }
  }
});

export async function restartDelay() {
  const actor = createActor(machine).start();
  await wait(4_000);
  const stored = JSON.stringify(actor.getPersistedSnapshot());
  actor.stop();

  await wait(3_000);
  const restored = restoreActor(machine, JSON.parse(stored)).start();
  restored.send({ type: 'restart' });
  return restored;
}
```

Send `restart` synchronously after `start()`, before the default clock can deliver an overdue timer. An event sent later may arrive after the timer has already transitioned the actor. Reentry also restarts work invoked by that state.

### Pause elapsed time while offline

Before saving, send `pause`. The transition stores the remaining duration and exits the timed state, canceling its timer. Restore in `paused`, then send `resume` to enter `running` with the saved duration. Call `resumeRemaining()` to resume six seconds of remaining time at t=7; it reaches `done` at about t=13.

<!-- tested example: packages/core/test/fixtures/timer-persistence/pause.ts -->
```ts
import { createActor, setup } from 'xstate';
import { restoreActor } from 'xstate/persist';

const wait = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

const machine = setup({
  delays: { remaining: ({ context }) => context.remainingMs }
}).createMachine({
  context: { remainingMs: 10_000, deadline: 0 },
  initial: 'running',
  states: {
    running: {
      entry: ({ context }) => ({
        context: { deadline: Date.now() + context.remainingMs }
      }),
      after: { remaining: { target: 'done' } },
      on: {
        pause: ({ context }) => ({
          target: 'paused',
          context: { remainingMs: Math.max(0, context.deadline - Date.now()) }
        })
      }
    },
    paused: { on: { resume: { target: 'running' } } },
    done: { type: 'final' }
  }
});

export async function resumeRemaining() {
  const actor = createActor(machine).start();
  await wait(4_000);
  actor.send({ type: 'pause' });
  const stored = JSON.stringify(actor.getPersistedSnapshot());
  actor.stop();

  await wait(3_000);
  const restored = restoreActor(machine, JSON.parse(stored)).start();
  restored.send({ type: 'resume' });
  return restored;
}
```

The `remaining` delay is computed when the timer is scheduled. Updating `remainingMs` later does not change an already scheduled timer. Each resume enters `running` and computes a new deadline. A remaining duration of zero schedules an asynchronous zero-delay timer.

This policy requires a pause checkpoint before shutdown. A crash before that checkpoint restores the last stored state and its original timer policy. Persist the paused snapshot successfully before treating the workflow as paused. The calculation above uses `Date.now()`; clock adjustments can affect the measured elapsed duration.

### Clocks and pure snapshots

Ordinary actors distinguish clocks by whether they expose `now()`. With the default clock, XState compares persisted deadlines with `Date.now()`. A custom clock without `now()` must schedule delays in the same wall-clock time domain for that comparison to be meaningful.

With a clock that exposes `now()`, including `SimulatedClock`, ordinary actor restoration restarts each timer's full declared delay in snapshot order. It does not preserve elapsed time or implement pause/resume, even when both clock instances share a time origin. Results from simulated-clock restoration therefore do not establish default wall-clock behavior. Avoid changing clock domains between saving and restoring. With the default clock, a backward wall-clock adjustment can extend the remaining time, capped at the declared delay.

A snapshot produced only by pure transitions has no timer start timestamp. Restoring it starts each timer with its declared delay. A [durable execution](durable-execution.md#durable-timers) records timer starts when scheduling effects succeed. Await `executeEffects()` before persisting its checkpoint to preserve deadlines. Durable adapter clocks use `now()` for deadline restoration and must share a time origin across executions. This adapter contract differs from ordinary actor clocks.

## Compatibility

A persisted snapshot is a plain JSON-shaped object. Restoring one is lenient: XState reads the fields it knows and does not check a format marker.

These envelope fields are stable across 6.x releases: `status`, `value`, `context`, `output`, `error`, `historyValue`, `stateInputs`, `children`, `timers` and `machine`. The [persisted snapshot JSON Schema](https://github.com/statelyai/xstate/blob/next/packages/core/src/persistedSnapshot.schema.json) (draft 2020-12) describes them. Nested machine children carry their own envelope in `children[id].snapshot`. A child entry's `src` is the registered source key the child restores from. A child invoked with inline logic has no `src`; it restores through the invoke definition with its id among the restored active states, and restoring fails when no active state, or more than one, invokes that id. `nextTimerId` and `nextActorIds` are private. They round-trip verbatim; do not read or write them. No field name in the envelope starts with `$` or `_`, so it can be stored in document databases such as Convex and MongoDB that reserve those prefixes.

Preserve the optional `parallelRegionOutputs` field when storing or migrating a snapshot. It carries outputs from regions that finished before the checkpoint. Older checkpoints without this field cannot recover outputs that depended on the event or context at the time the region completed.

`timers` is a list of pending timers in scheduling order. A delayed `enq.raise(...)` or `enq.sendTo(...)` entry carries its `id`, or a `seq` number when scheduled without one. Built-in `after` and `timeout` timers have neither; their `event` (`xstate.after`, `xstate.timeout.state` or `xstate.timeout.actor`) identifies them.

```json
"timers": [
  { "id": "retry", "delay": 500, "type": "@xstate.raise", "event": { "type": "RETRY" }, "target": "self", "scheduledAt": 1760000000000 },
  { "delay": 1000, "type": "@xstate.raise", "event": { "type": "xstate.after", "stateId": "checkout.waiting", "delay": 1000 }, "target": "self", "scheduledAt": 1760000000000 }
]
```

Later 6.x releases may add new optional fields to the envelope, to `children` entries and to `timers` entries. Code that reads or validates persisted snapshots must ignore fields it does not recognize. The JSON Schema allows unknown fields on these objects.

Changes to your own machine are handled with `machine.version`: migrate stored snapshots with `migrate` or `machineVersions().migrateSnapshot()`. A machine that declares `version` must also declare `id`; persisted snapshots record both as `machine: { id, version }`. See [Migrate machine versions](#migrate-machine-versions), or [version machines and migrate snapshots](machine-versions.md) for a step-by-step guide.

### Payload values

The envelope is JSON-shaped. Serializing it is the host's job: call `JSON.stringify` or another serializer before storing it. `context`, `output`, `error` and state inputs must contain only JSON values. JSON omits properties whose value is `undefined` and writes `NaN` and `Infinity` as `null`; the development warning below covers the latter, not `undefined`.

In development builds, `getPersistedSnapshot()` warns once per call with the path of the first value that does not survive a JSON round-trip:

- functions
- symbols
- `BigInt` values (`JSON.stringify` throws)
- `NaN`, `Infinity` and `-Infinity` (serialize to `null`)
- circular references (`JSON.stringify` throws)
- `Map` and `Set` instances (serialize to `{}`)

`Date` values are not reported. `JSON.stringify` writes them as ISO strings, and `JSON.parse` does not turn them back into `Date` objects. Convert them on restore if your context needs `Date` instances.

Actor refs in `context` persist as `{ '@actor': address }` and are not reported. A ref that names one of the snapshot's children restores to that child.

Active `enq.listen()`, `enq.subscribeTo()`, and `enq.ask()` helpers cannot be persisted because their mapper functions cannot be serialized. Calling `getPersistedSnapshot()` on an actor that owns an active helper throws [error `E84`](errors.md#e84). See [listen and subscribe persistence](listen-and-subscribe.md#persistence).

`@actor` is a reserved key in persisted context. On restore, any object in `context` whose keys are exactly `@actor` (and optionally `incarnation`) is read as a serialized actor ref: without an `incarnation`, it becomes the live child at that address, if there is one. Objects with other keys alongside `@actor` stay plain data. Do not store application data as an object with only an `@actor` key.

### Serialized actor refs

An actor ref serializes with `JSON.stringify` as `{ '@actor': address }` (the `SerializedActorRef` type, which also allows an optional string `incarnation`). This shape appears when a ref travels in an event payload, such as a `replyTo` field, and the event is persisted or crosses a process boundary. A serialized ref in `context` keeps its address across persistence and restore.

For request and response, prefer [`schemas.replies` and `actor.ask(...)`](ask.md): the built-in `event.replyTo` token carries the address and a request id, and `enq.reply(...)` answers it.

A serialized ref is a valid `enq.sendTo(...)` target. The event is delivered to the live actor at the ref's `@actor` address, including an actor restored after the ref was serialized. If no live actor has that address, the event becomes a dead letter with reason `'missingTarget'`.

```ts
const server = createMachine({
  schemas: {
    events: {
      ping: types<{ replyTo: SerializedActorRef; requestId: string }>()
    }
  },
  on: {
    ping: ({ event }, enq) => {
      enq.sendTo(event.replyTo, { type: 'pong', requestId: event.requestId });
    }
  }
});
```

### In-flight children

A restored child with work in flight restarts: an async logic child runs `run` again, and a callback logic child runs its callback again. Record each external call with [`enq.step()`](actor-logic.md) so a restored actor reuses completed outcomes instead of repeating them.

## Migrate machine versions

<!-- snapshot migration and event adaptation APIs from packages/core/src/machineVersions.ts -->

This section is the reference. For a walkthrough that ships a new machine version and migrates its stored snapshots, see [version machines and migrate snapshots](machine-versions.md).

Register lightweight schema descriptors for historical versions and retain an
actual machine for each version that may be a target. Every entry must have the
same stable `id` and its own `version`.

Every lightweight entry satisfies `MachineVersionDescriptor`: `{ id, version }`
plus at least one of `snapshotSchema` or `eventSchema`. For a versioned machine,
`snapshotSchema(machine)` from `xstate/persist` and `eventSchema(machine)` from
`xstate` return both schemas. For event histories, `machineVersions()` uses actual
machines' historical validation; their public input schema has a narrower
contract. Only actual machines may be targets.

```ts
const checkoutVersions = machineVersions([
  {
    id: 'checkout',
    version: '1',
    // This version had no persisted children, history, timers or state inputs.
    snapshotSchema: z.object({
      status: z.enum(['active', 'done', 'error', 'stopped']),
      output: z.unknown().optional(),
      error: z.unknown().optional(),
      value: z.literal('active'),
      context: z.object({ count: z.number() }),
      children: z.object({}),
      historyValue: z.object({}),
      timers: z.tuple([]),
      nextActorIds: z.record(z.string(), z.number()).optional(),
      nextTimerId: z.number(),
      stateInputs: z.undefined().optional(),
      machine: z.object({
        id: z.literal('checkout'),
        version: z.literal('1')
      }),
      version: z.literal('1')
    }),
    eventSchema: z.discriminatedUnion('type', [
      z.object({ type: z.literal('ADD'), value: z.number() }),
      z.object({ type: z.literal('REMOVE'), value: z.number() })
    ])
  },
  checkoutV2
]);
const snapshot = await checkoutVersions.migrateSnapshot(
  JSON.parse(localStorage.getItem('checkout')!),
  {
    to: '2',
    migrations: {
      '1': async (snapshot) => ({
        ...snapshot,
        context: { total: snapshot.context.count }
      })
    }
  }
);

const actor = restoreActor(checkoutV2, snapshot).start();
```

Exact version keys narrow the callback to that historical schema's output type.
Migration is direct to the target machine and may be asynchronous. You do not
need to retain old executable machines or define every intermediate version.

A `snapshotSchema` describes the entire persisted contract, not only context:
status/output/error, state value, context, children, history, timers, state
inputs, counters and version metadata as applicable. Active state nodes are
reconstructed from the state value, so `nodes` itself is not persisted. A
versioned machine's generated `snapshotSchema(machine)` validates this durable shape,
its state value, child entries and local child sources, timer entries and its configured context schema. Local children must name a provided actor source or match an inline invoke in the active states. Child ids may be arbitrary when a provided source is recorded. Remote children require an address and a source key, which may belong to another runtime. Unknown extra fields remain allowed. It normalizes an omitted
`historyValue` to an empty record and omitted `timers` to an empty list,
matching restoration behavior. `snapshotSchema(machine, { strict: true })`
refuses the same incomplete snapshots as `restoreActor(..., { strict: true })`,
including those of embedded children. It checks only snapshots saved with the
machine's own version: a snapshot saved with another version, at the root or in
a child, is checked by the restore after its migration.

Use `'*'` to handle any snapshot that cannot use an exact retained version. The
snapshot is `unknown`, so the migration can inspect its shape or load an old
schema only when needed:

```ts
const checkoutVersions = machineVersions([checkoutV2]);
const snapshot = await checkoutVersions.migrateSnapshot(persisted, {
  to: '2',
  migrations: {
    '*': async (snapshot, source) => {
      const { checkoutV1Snapshot, migrateV1 } = await import(
        './checkout-v1-migration'
      );
      return migrateV1(await checkoutV1Snapshot.parseAsync(snapshot));
    }
  }
});
```

An exact version migration runs before `'*'`. If neither matches, migration
throws. Standard Schema validation may itself be asynchronous. There is no
separate lazy-loader API: use an async Standard Schema or the existing `'*'`
route when schema code must be imported conditionally. The target machine's
snapshot schema validates the stamped result, so a migration must produce a
valid `status`, a state value the target machine can resolve, and `children`.

The `to` version must be backed by an actual machine, because it interprets the
restored state. `machine.version` remains the compatibility stamp written to the
nested machine identity and legacy top-level `version` field.

When adopting versioning for snapshots that were already persisted without a
version, describe the old snapshot contract as an explicit version and configure
it as `unversioned`:

```ts
const checkoutVersions = machineVersions([checkoutV0, checkoutV1], {
  unversioned: '0'
});
```

This policy applies only when version metadata is absent. `parseSnapshot()`
still rejects an explicit unknown version; `migrateSnapshot()` may handle it
with `'*'`.

Use a runtime Standard Schema such as Zod to reject invalid persisted data.
`types<T>()` provides TypeScript inference only and does not validate at runtime.

## Adapt event histories

Event adaptation is separate from snapshot migration. Pass the source identity
once for the stream; events do not need version envelopes or metadata.

```ts
const events = await checkoutVersions.adaptEvents(storedEvents, {
  from: { id: 'checkout', version: '1' },
  to: '2',
  adapters: {
    '1': async (events) => [
      {
        type: 'totalChanged',
        amount: events.reduce(
          (total, event) => total + event.amount,
          0
        )
      }
    ]
  }
});
```

Adapters receive and return whole arrays, so they may insert, drop, combine or
reorder events. Exact retained-version adapters receive typed source events and
must return target events. `'*'` receives `unknown[]` plus the caller-provided
source identity, allowing lazy schema imports or shape-based adaptation.

An exact adapter takes precedence over `'*'`. A matching target version needs no
adapter. Source histories are validated before exact adapters when a source
event schema is available; unrecognized histories may fall through to `'*'`.
Every result, including a same-version history, is validated against available
target event schemas. If no applicable adapter exists, adaptation throws. An
exact adapter's error propagates instead of falling through to `'*'`.

A historical descriptor's `eventSchema` validates complete historical event
objects and infers the exact adapter's event union. A descriptor may provide
`snapshotSchema`, `eventSchema` or both. If the relevant schema is absent, that
operation may use its unknown `'*'` handler instead.

Actual machines work directly as entries. `adaptEvents()` uses their historical
validation, including `schemas.internalEvents` and runtime notifications, and
infers adapter inputs from the full machine event union. This preserves replay
compatibility. A machine's public `eventSchema(machine)` instead validates public input
(see [internal events](internal-events.md#validating-public-input)). Do not copy
it into a historical descriptor whose histories include internal/runtime events;
provide a schema describing that complete history instead.
Without a historical event schema or a `'*'` adapter, adaptation reports the
missing event schema rather than treating the registered version as unknown.

Exact event and snapshot targets require actual machines. A schema descriptor
describes historical data but cannot interpret restored state or receive events.

`adaptEvents()` only adapts a materialized history. It does not store or replay
events and does not produce a snapshot.

## Persistence cheatsheet

```ts
import { restoreActor } from 'xstate/persist';

const persisted = actor.getPersistedSnapshot();
const restored = restoreActor(logic, persisted).start();
```
