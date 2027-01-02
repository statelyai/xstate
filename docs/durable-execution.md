---
title: Durable execution
description: Run pure XState transitions on a durable host.
---

> **Experimental:** the `xstate/durable` exports, including `createDurable(...)`, may change in a minor release.

Import the experimental durable execution helper from `xstate/durable` when a
workflow platform owns persistence, retries, timers, messaging and child
execution.

This is for hosts that durably replay or checkpoint the execution loop. If your
application instead restores an actor for each request, processes one event and
saves its snapshot, use the [backend workflow](backend-workflows.md) pattern.

## Write an adapter

An adapter is the runtime operations that execute effects, plus two durable
loop hooks: `executeAction` runs a custom action as a host step, and
`waitForEvent` durably waits for the next event.

```ts
import { createDurable } from 'xstate/durable';

const durable = createDurable(machine, {
  enqueueRootEvent: (_source, event) => host.enqueue(event),
  scheduleTimer: (source, timer, delay) =>
    host.schedule({ address: source.address, timer, delay }),
  cancelTimer: (source, timer) =>
    host.cancelTimer({ address: source.address, timer }),
  executeAction: (action, { id }, runtime) =>
    // Safe only when the action body performs plain external side effects.
    // See "Journaling rules" before journaling `exec` on engines whose
    // journaled step must not start another journaled operation.
    host.runAction(id, () => action.exec(runtime)),
  waitForEvent: ({ id }) => host.waitForEvent(id)
});

const output = await durable.run(input);
```

Runtime operations you omit keep their local behavior. For example, spawned machine
children run in this process.

`enqueueRootEvent` is the narrow hook most co-located hosts need: it receives
events sent to the execution root while the loop is parked, or at any time
when `captureRootEvents` is `false`. Implement
`sendEvent` only when the host owns routing for every target. That override
replaces local delivery completely; call `deliverEvent(source, target, event)`
for co-located targets instead of `target.send(event)`, which re-enters the
runtime.

Pass co-located lifecycle notifications to `deliverEvent` without cloning them. To deliver a verified lifecycle notification from a remote runtime, pass the parent's current remote child handle as the source. If the handle has an incarnation token, the notification's session ID must match it.

The primary durable unit for async work is the actor itself: a developer
writes a normal promise (`fromPromise`, `createAsyncLogic`) and invokes it;
the `runLogic` operation hands the host the whole body as one journal
entry. The actor's identity (`address`, string `src` key and serializable
`input`) crosses any boundary, so a host either wraps the provided `exec`
in its own step primitive, or ignores it entirely and re-runs the
registered logic on a remote executor from `(src, input)` alone; the output
flows back as the actor's ordinary completion event. No step vocabulary
appears in the machine.

```ts
runLogic: (actor, exec) => ctx.run(actor.address, exec)          // in-process journal
runLogic: (actor) => activities.runLogic(actor.src, actor.getSnapshot().input) // remote executor
```

Custom actions follow the same rule: durability crosses a boundary as
declared identity plus serializable data, never as a closure. An action
enqueued as a named function with serializable arguments
(`enq(notifyApprover, context.orderId)`) carries `(type, args)` in its
descriptor, so a remote-executor host can dispatch it worker-side and ignore
`exec`, exactly like `runLogic`. An action enqueued as an inline closure
(`enq(() => …)`) has no portable identity: it runs in this process, journaled
by its effect ID. Work heavy enough to deserve an activity is usually an
actor, not an action.

For finer granularity (several independently-journaled awaits), split into
separate invoked actors: each actor is its own journal entry, and the states
between them make the progress visible. Do not reach for `enq.step` on a
durable host; it is the [hostless durability](actor-logic.md) tool (the
snapshot is its journal), and on a durable host it only duplicates what
`runLogic` already provides. When restored snapshots that carry step results
do run under a durable host, `enq.step` routes through the `runStep`
operation:
implement it to journal steps in the host's journal (a memoized result
replays without re-running the step), and the built-in
snapshot memoization steps aside. Unlike other operations, a step is an
orchestration frame that may itself await runtime operations of the same
execution, so it is never serialized behind them. For the same reason,
`executeEffects` resolves without awaiting it. The `runStep` helper exported
from `xstate` exposes the built-in behavior. `exec` is a closure over live
execution state: run it in this process and journal its result; it cannot be
shipped to a remote executor.

Because logic bodies and steps outlive `executeEffects`, a host whose wait
is durable rather than in-process must account for them before parking:
either race its durable wait against the pending `runLogic`/`runStep`
promises it created (the natural shape when they map to the engine's own
step primitives), or drain them to empty first. An in-flight step ends by
completing its actor, and that completion event cannot satisfy a durable
wait that was already registered with the engine, so the wait remains pending until the host resolves it or enforces a timeout. In the in-process example, any later event resolves the wait. Operations initiated by live child
actors (parent sends, timers, terminations) route to your implementations
with no per-actor wiring. `run()` is convenience over the explicit loop:

```ts
let [state, effects] = durable.initialTransition(input);
await durable.executeEffects(effects);

while (state.status === 'active') {
  [state, effects] = durable.transition(state, await durable.waitForEvent());
  await durable.executeEffects(effects);
}
```

`waitForEvent()` first hands out the root-addressed events prior
`executeEffects` batches captured (an invoked actor completing, a child
reporting up), and only when none are queued defers to the adapter's durable
wait.

Checkpoint with `durable.checkpoint(state)` after `executeEffects` resolves,
and persist the whole result atomically. A checkpoint contains:

- `snapshot`: the persisted snapshot. `checkpoint(state, options)` passes
  `options` to the logic's `getPersistedSnapshot`.
- `nextTransitionIndex`: the index the next transition gets.
- `nextSessionId`: the next session number, included only when the adapter
  pins `executionId`.
- `childSessions`: the session number at each embedded child's logical
  address, including descendants. Pinned executions keep entries for
  finished children while the snapshot still holds them. Their replies
  may still be waiting in the host's mailbox.
- `inbox`: root-addressed events that settled batches captured and
  `waitForEvent()` has not handed out yet, such as a child's
  `xstate.done.actor` or an event a child sent to its parent. Each entry's
  `source` is the sender's address, `{ '@actor': address }`.

Restore with the same `executionId` and root `machineId`. Adding an id to a
previously anonymous root changes its children's addresses. The session
counter keeps future numbers in sync with full replay. If a second job
replaces the first in the same slot, its saved session ID lets it accept
its own result and ignore a late reply from the first job.

When replaying journaled effects or reusing memoized results, reject a
worker whose `machineId` or `machineVersion` differs from the recorded
values. A version upgrade can resume from a checkpoint if the host does
not replay earlier effects or reuse those results across versions. Use
the [`migrate` option](./machine-versions.md) on each machine that changes
version, including embedded machines.

For a pinned checkpoint, add, remove, rename or reset children inside
`migrate` so `restore()` can compare the saved children with the migrated
ones. Keep the original child record's `address` when moving it onto an
occupied id. A missing address at that id means the same child continues.
Only children restored at the same logical address keep their sessions
and queued completions. Renamed, new and reset children and actors created
by restore hooks get fresh sessions. Removing a child does not free its
number for reuse. Resetting a child by omitting its `snapshot` works only
at runtime. TypeScript requires `snapshot` on embedded child records.

You can use `machineVersions().migrateSnapshot()` before
`restore({ ...checkpoint, snapshot })` for state or context changes that
leave embedded children unchanged. That helper migrates only the snapshot,
so changing children can leave `childSessions` inconsistent and cause
`restore()` to throw. You can also pre-migrate a bare snapshot, but
restoring it alone loses the checkpoint's inbox and session numbers.

Older checkpoints and bare snapshots still load. To recover exact session
IDs, replay the full journal if the counter is missing or a child whose
reply you need lacks a saved session number. Older checkpoints that saved
only active children cannot identify a finished child's external reply.

Without the inbox, an event captured in the last batch exists only in memory.
A child that completed during that batch is not restarted on restore, so its
completion would never arrive.

Inbox event payloads are stored as they are and must be serializable data,
like timer events in a persisted snapshot. Child snapshot updates
(`xstate.snapshot.actor`) are not stored: a restored active child reports its
current snapshot when it starts. Completion, error and timeout events for a
child that is no longer in the snapshot, or that a later transition replaced,
are dropped.

Restore the checkpoint on a fresh execution before entering the loop:

<!-- checkpoint restoration contract from packages/core/src/durable/index.ts -->

```ts
await db.save(durable.checkpoint(state));

// later, on any worker
const resumed = createDurable(machine, adapter);
let [state, effects] = resumed.restore(await db.load());
await resumed.executeEffects(effects);

while (state.status === 'active') {
  [state, effects] = resumed.transition(state, await resumed.waitForEvent());
  await resumed.executeEffects(effects);
}
```

The resumed execution continues from the checkpoint's `nextTransitionIndex`,
and `waitForEvent()` hands out the inbox before the adapter's wait. If the
adapter also sets `transitionIndex`, it must equal the checkpoint's
`nextTransitionIndex`. `restore()` also accepts a bare persisted snapshot; pass
`transitionIndex` to `createDurable` in that case.

`restore()` rehydrates the snapshot and attaches the adapter across the actor
tree. It returns effects that start active embedded children and re-arm pending
root timers. Nothing starts until `executeEffects()` runs. Completed children
and address-only remote children are not restarted; entry actions and machine
events are not replayed. Restored descendants also start through `startActor`.

Restoration does not advance `nextTransitionIndex`. Its effect IDs use a separate
`restore:<nextTransitionIndex>:<effectIndex>` namespace, so the next real event
keeps the checkpoint's transition index. Create a fresh execution for each
restore; `run()` starts fresh executions only.

Timers from a pure-transition checkpoint retain their declared delay. The host
must deduplicate scheduling by `(source.address, id)` and preserve any deadline
it already accepted; accepting a restored timer must not extend that deadline.
A checkpoint persisted after durable scheduling succeeds, or taken from a
running wall-clock actor, carries `scheduledAt`. In that case the remaining delay is calculated when the scheduling operation
reaches the adapter, with overdue timers clamped to zero. Waiting to
execute effects or starting children does not extend the deadline. The logical
timer and effect descriptor retain the declared delay, keeping restoration
effect IDs and descriptors stable across retries. Host-owned deadlines remain
the host's responsibility.

Persist `durable.machineId` and `durable.machineVersion` with the execution.
Check both before replaying effects or reusing memoized results. A changed
machine can reorder effect IDs and associate a result with the wrong effect.

## Identity

Every actor has a deterministic logical `address`: the `/`-joined path of
actor ids from the root. The root actor's address is the machine's `id`
(`durable.rootAddress` reports it before any transition runs), and generated
child ids are per-parent counters keyed by their actor source, such as
`order/worker:0`. `/` separates segments, so an id containing one is
percent-encoded (`%2F`) in the address and the path stays unambiguous.
Addresses are stable across persistence and restore.

`sessionId` identifies one incarnation of an address. Completion events carry
the producing incarnation's `sessionId`, and `transition()` drops completions from a previous incarnation
of a local child. Session ids embed a random per-process system id, so a
host that journals the execution's own events (rather than only external
ones) must pin `executionId` on the adapter: session ids become
`<executionId>:<n>`, a deterministic function of actor-creation order, and a
replayed execution re-creates the same ids, so a journaled completion still
matches the child the replay re-creates. Uniqueness across executions is the
host's responsibility. For a remote child the owning runtime is the authority on
staleness by default; a host that stores an opaque `incarnation` token on
the persisted child entry gets the same guard on the referencing side. The
token is the owner's `sessionId` for the child and the restored handle
carries it as its own `sessionId`. A
ref that knows its incarnation compares it; one that does not defers to the
owner. `sendTo` effect descriptors journal the target's token so a send
replayed after the address was reincarnated is detectable.

Correlate actors by address, not object identity. Actor references passed to
runtime operations expose `address`, `id` and (for registered sources) a
string `src` key, and `JSON.stringify` on a reference produces that identity.
To place several executions of the same machine on one transport, namespace
the wire address with a host key outside the logical address.

## Durable timers

<!-- logical timer snapshot and durable adapter timer operations from packages/core/src/types.ts, packages/core/src/system.ts, and packages/core/src/durable/index.ts -->

`scheduleTimer(source, timer, delay)` is the complete host-neutral scheduling
contract. `source.address` and the `timer` key identify the logical timer; both
are stable when the same event journal is replayed. The key (`TimerKey`) is one
of:

- `{ id }` for a delayed `enq.raise(...)` or `enq.sendTo(...)` with an `id`
- `{ seq }` for a delayed raise or send without an `id`: the actor's sequence
  number for it
- `{ event }` for a built-in timer (`after`, state `timeout`, invoke
  `timeout`): its event identity, `{ type, stateId, delay }` for
  `xstate.after`, `{ type, stateId }` for `xstate.timeout.state` and
  `{ type, actorId }` for `xstate.timeout.actor`

Scheduling keys also carry `occurrence`, which identifies one scheduling.
Preserve it in the firing input. A cancelled occurrence cannot consume a later
timer with the same logical key. Inputs without `occurrence` retain legacy
key-only matching.

Built-in timers have no id. Exclude `occurrence` when constructing the logical
key used to replace or cancel host records. Include it in the firing identity
used to deduplicate journal entries. Persist an absolute deadline derived from `delay` when
accepting the operation, then let the host's scheduler wake a new process. The
serializable firing input is `{ type: 'xstate.timer', ...timer }`. Journal that
input before applying it. For a root timer, pass it to
`durable.transition(snapshot, event)` after recreating the execution and
replaying earlier journal entries.

```ts
scheduleTimer: (source, timer, delay) => {
  const { occurrence, ...logicalKey } = timer;
  const key = `${source.address}:${JSON.stringify(logicalKey)}`;
  const firingKey = `${key}:${occurrence}`;
  const event = { type: 'xstate.timer', ...timer };
  if (!journal.hasTimerFiring(firingKey)) {
    host.schedule({ key, firingKey, dueAt: host.now() + delay, event });
  }
}
```

`snapshot.timers` is the public, per-actor list of pending logical timers, in
scheduling order. Each entry contains its `id` or `seq` (built-in timers have
neither), scheduling `occurrence`, declared `delay`, delivery type, event and logical target. Before effects execute, pure snapshots carry no scheduling
time. After `executeEffects()` successfully schedules a timer, persisted
checkpoints carry `scheduledAt`; `restore()` schedules the remaining time toward
that deadline. Await effect execution before saving a checkpoint. Timer starts
are runtime metadata, so the pure snapshot itself remains unchanged.

A synchronous `scheduleTimer` return marks acceptance. An asynchronous adapter
must fulfill its promise when registration accepts the timer and its delay
begins, without waiting for the timer to fire. New timer starts are sampled
through `now()` at that boundary, after successful registration. Retrying or
restoring keeps the original start; hosts must preserve that deadline even if
registration itself takes time.

The adapter can supply `now(): number`, an absolute clock in milliseconds;
the default is `Date.now()`. Checkpoints and resumed executions must share a
time origin. To restore the checkpoint through ordinary `createActor`, use Unix
epoch milliseconds, matching `Date.now()`. Replay hosts should return the
original recorded scheduling time. Hosts still own atomic persistence, scheduler deduplication and delivery. An
older checkpoint without `scheduledAt` restarts the declared delay.
For a child timer, retain `source.address`; after restoring the tree,
`durable.getActorRef(snapshot, address)` resolves the current timer source.

When a state exits before its timer fires, the transition removes the entry
from `snapshot.timers` and emits `cancelTimer(source, timer)`. Stopping an actor
routes `cancelAllTimers(source)` through the same adapter. These operations are
installed across the live actor tree, including restored children, so host-side
alarms can use `(source.address, timer)` consistently. A stale firing input whose
timer is no longer pending is ignored.

### Ordering commands and timers

<!-- selection policy from packages/core/src/durable/selectNextDelivery.ts -->

A host can wake up after a timer is due. Use `selectNextDelivery()` to compare
the times when the host accepted commands with the deadlines of pending timers.

```ts
import { createDurable, selectNextDelivery } from 'xstate/durable';

// Advance this clock to the selected command's acceptance time or timer's deadline.
let logicalNow = startedAt;

const durable = createDurable(machine, {
  ...adapter,
  now: () => logicalNow,
  // Restoring a checkpoint schedules its timers again. If this `occurrence` is
  // already stored, keep its deadline. A new one replaces the timer's old record.
  scheduleTimer: (source, timer, delay) =>
    db.saveTimerOccurrence({
      address: source.address,
      dueAt: logicalNow + delay,
      event: { type: 'xstate.timer', ...timer }
    })
});

// Sample the clock before reading both lists in one transaction on the primary.
// The read must include every pending command accepted through this time.
const now = host.now();
const { commands, timers } = await db.pendingDeliveries();
// commands: { acceptedAt, event }[], timers: { address, dueAt, event }[]

const next = selectNextDelivery({ commands, timers, now });

switch (next.type) {
  case 'command':
    logicalNow = next.command.acceptedAt;
    await deliverAndRemove(next.command);
    break;
  case 'timer':
    logicalNow = next.timer.dueAt;
    await deliverAndRemove(next.timer);
    break;
  case 'wait':
    // `undefined` when nothing is pending
    if (next.wakeAt !== undefined) {
      await host.wakeAt(next.wakeAt);
    }
}
```

- The earliest `acceptedAt` or `dueAt` goes first. A command accepted before a
  timer's deadline is delivered before that timer, even if both are overdue.
- A timer wins an exact tie with a command. Commands with the same acceptance
  time keep their input order. Timers with the same deadline do too.
- An entry later than `now` is not ready. If it is the earliest, the result is
  `wait` with its time.

`acceptedAt`, `dueAt` and `now` are absolute milliseconds from one clock, and
the function throws if any of them is not finite. Record `acceptedAt` when the
host accepts the command, not when a worker reads it.

Pass the current time to `selectNextDelivery()`, but start new timers from the
time of the delivery that scheduled them, as `logicalNow` does above. If a timer
due at 1,000 fires at 5,000 and starts another 1,000 ms timer, the new deadline
is 2,000. Using 5,000 as the start would let a command accepted at 2,500 overtake
it only because the wakeup was late.

The host manages the pending records.

- Sample `now` before reading pending commands and timers. Read both from one
  consistent snapshot that includes all commands accepted through `now`.
- When a restored checkpoint schedules an `occurrence` that is already stored,
  keep its stored deadline. A new `occurrence` replaces the timer's record and
  gets `logicalNow + delay`.
- Remove the delivered command or timer together with saving the resulting
  checkpoint. A timer that fires is not reported through `cancelTimer`.
- Remove a timer when `cancelTimer` runs, and every timer of `source.address`
  when `cancelAllTimers` runs.
- Treat a wakeup only as a signal to select again. A stale wakeup for a replaced
  timer then selects whatever is actually due, or returns the current deadline.

Storing the mailbox, acknowledging deliveries and registering native wakeups
remain the host's responsibility.

## The effect contract

`initialTransition()` and `transition()` remain pure. The helper tags their
ordered effects with stable IDs such as `0:0` and `1:0`, and event waits with
IDs such as `event:0`. Memoize or deduplicate each operation using that ID:
replaying the same events from the beginning reconstructs the same snapshots,
effects, waits and IDs. This means the same effects in the same order, not
only the same resulting snapshot, which is what hosts that match journal entries
positionally (Temporal, Restate) depend on. Each `DurableEffect` also carries a serializable
`descriptor` for journaling, with actor references replaced by `{ '@actor': address, incarnation? }` and actor sources by
source keys; payload fields such as `event` and `input` pass
through by reference and are only as serializable as their values.

Every inter-actor edge is an asynchronous handoff to the runtime.
`executeEffects` hands operations over one at a time, in initiation order,
and resolves only when every transitively initiated operation has been
accepted (a failed operation rejects it, and a failed call discards its
batch), so "effects executed" means "safe to checkpoint and suspend". Hosts
whose step or activity model forbids concurrent entries can rely on that
ordering, including for the operations a stop cascade initiates. Calls to
`executeEffects` themselves must not overlap; starting a new batch before the
previous call settles throws.

Effects execute at least once. A rejected batch may be retried, and a retried
or replayed batch re-runs every operation in it, including local delivery to
co-located children. Every runtime operation must therefore be idempotent,
keyed by the effect ID (`<transitionIndex>:<effectIndex>`). Timers are keyed
by `(source.address, timer)`; see [Durable timers](#durable-timers).

Event delivery between actors is at-most-once per accepted operation, with
pairwise sender-to-receiver ordering: for a given pair of actors, events sent
from the first to the second are enqueued in send order, and an undeliverable
event is dead-lettered rather than retried. This matches the Erlang and Akka
defaults. A dead letter is reported through the `deadLetter` runtime
operation (and the `onRejectedEvent` hook). This is for observability, not
retry. Ordering is not transitive
across intermediaries. The durable path is stronger: the handoff queue serializes
every operation of an execution globally. A host `sendEvent` that routes
remotely is responsible for preserving pairwise ordering on its transport.

Stale inputs are ignored, not errors. A timer firing whose timer is no longer
pending is ignored, and a child completion that carries a different
incarnation (`sessionId`) than the child currently at that id is dropped. Do
not construct completion events yourself: they lack the incarnation and
bypass that check. `transition()` delivers completions for co-located
children. A pinned checkpoint preserves the incarnations of retained
embedded children through `childSessions`. A bare snapshot does not.

Because every handoff queues, a runtime operation must never await another
runtime operation of the same execution through the actor system, because it would
wait behind itself. The `deliverEvent`, `stopActor` and `terminateActor`
helpers exported from `xstate` expose the local behaviors and are always safe
to call directly. An implemented runtime operation replaces the local
behavior entirely, including its bookkeeping. A `stopActor` that only journals
must call the `stopActor` helper for the local stop cascade, and a `sendEvent`
that routes locally must call `deliverEvent`. When a remote runtime can
deliver the same completion more than once (retries, replays), the host is
responsible for deduplicating before handing it to the execution.

By default, events addressed to the root actor do not reach `sendEvent` during
`executeEffects`: the execution captures and retains them, and
`waitForEvent()` hands them out in capture order before deferring to the
adapter. While the loop is parked in the adapter's wait, a root-addressed
event reaches `enqueueRootEvent`, or `sendEvent` when the adapter implements
the broader routing override, and belongs in the host's mailbox. Producing one
without either hook throws, since delivering it locally to the inert root
would silently lose it.

For a live host with a FIFO mailbox, pass `{ captureRootEvents: false }` as
the third argument to `createDurable`. Root events then reach the adapter's
`sendEvent` or `enqueueRootEvent` during effect execution too. Put them in the
same mailbox as external events so a later child event cannot overtake an
earlier queued event. The host owns ordering and handling events from failed
batches in this mode; they are delivered without waiting for batch success.

Lifecycle operations do host bookkeeping and then call the local helper. They
never compute transitions: calling `transition()` or `executeEffects()` inside
`startActor`, `stopActor` or `terminateActor` produces a snapshot the drive
loop never stores, overlaps the running batch, and re-runs initialization.
Change the state of other actors only at the top of the drive loop.

- `startActor(actor)`: record the start, then call `actor.start()`.
- `stopActor(actor)`: clean up host state for `actor.address`, such as its
  alarms, then call the `stopActor` helper.
- `terminateActor(actor, termination)`: record the result, then call the
  `terminateActor` helper, which delivers the completion to the parent.

### Journaling rules

A journaled step's closure must contain only the external side effect:
nothing that re-enters the engine's journal, and nothing that mutates local
actors.

- Run one journaled operation at a time on a given call stack. On engines whose journaled step
  cannot start another journaled operation (Restate's `ctx.run`, a Temporal
  activity), an action body that uses its `runtime` argument from inside a
  journaled closure fails or retries the invocation indefinitely. Journal
  `action.exec(runtime)` only when the body is a plain external side effect;
  otherwise run `exec` outside the journal and journal the host-native calls
  the runtime operations make.
- Apply local actor mutations outside journaled operations. A journaled closure is
  skipped on replay: calling `deliverEvent`, `stopActor`, or starting an
  actor inside one rebuilds a different actor tree than the recorded run,
  silently and with no error. Re-run local mutations unjournaled on every
  replay; journal only work that must not run twice.

A per-effect `runtime(metadata, effect)` factory is available for hosts that
key operations by effect ID; it overrides the adapter's runtime operations
operation-by-operation. With no runtime operations at all, unsupported
operations throw instead of silently running local behavior on a durable
host.

## Determinism constraints

Replay only reconstructs the same effects when every transition is a pure
function of the snapshot and event. Inline `entry` and `exit` callbacks run
during transition calculation too, so a direct side effect there runs again
whenever a durable host folds the event history. Guards, transition functions,
`context` assigners, `input` factories, and inline entry/exit callbacks must
not read the clock, generate random values, mutate external state, or perform
I/O:
`Date.now()`, `Math.random()`, and `crypto.randomUUID()` all produce a
different effect sequence on replay, and nothing detects the divergence.
Perform such work inside journaled operations (the host's `executeAction`,
where the recorded result replays), or derive values deterministically from
what the snapshot already carries. Addresses and effect IDs are stable
across replays and make good seeds and idempotency keys.

```ts
// Wrong: runs during every replay fold.
entry: () => {
  analytics.track('entered');
}

// Right: describes an effect for the durable host to execute or replay.
entry: ({ context }, enq) => {
  enq(notifyApprover, context.orderId);
}
```

## Inspecting a running execution

Pass the `inspect` option to observe initialization, or call `durable.inspect(observer)` to observe a running execution. A subscription receives future inspection events. It does not replay past actor announcements. Call `unsubscribe()` on the returned subscription to detach it.

## Checkpoints and placement

`getPersistedSnapshot(snapshot)` embeds each child's persisted state: the
whole-tree checkpoint of a runtime that co-locates the tree.
`getPersistedSnapshot(snapshot, { embedChildren: false })` instead references
children by logical address, leaving each child's state (including its own
subtree) with the runtime that owns it; the option applies to the whole
tree, not per placement boundary. Restoring an address-only child produces a
location-transparent handle: sends route through the system runtime, its
snapshot exposes lifecycle only (a full snapshot is the last value an actor
published, which only co-located actors observe), `subscribe` and `on` are
inert (observation is co-location), and completion staleness for it is the
owning runtime's responsibility. Persisting a handle from the referencing
side throws, because its state lives with the runtime that owns it. A restored handle keeps its
persisted address verbatim as the owning runtime's identity for the child.

`durable.getActorRef(snapshot)` returns the root actor reference behind a
snapshot this execution produced, for addressing and inspection.
`durable.getActorRef(snapshot, address)` resolves a logical address against
the snapshot's live actor tree instead. Use it in hosts whose mailbox
stores addresses as strings and must deliver to the actor behind one. It returns `undefined` when no live actor has that address (a timer firing
for an actor that already completed).

`createDurable(logic, adapter, { inspect })` observes the execution's
inspection events (the `@xstate.actor` / `@xstate.transition` protocol)
across the whole live actor tree, including transitions computed by the pure
path. This is host observability, not part of the durable contract: use it
for operation logs, tracing and test instrumentation, and keep the adapter
itself pure physics.

## Rejected events

When the machine declares a runtime validator, an external event whose payload
fails its schema is rejected at the boundary: `transition()` returns the
snapshot unchanged together with a `@xstate.deadLetter` effect, and never
throws. Replay stays total: replaying a poisoned queued event produces the
same unchanged snapshot and the same rejection effect every time.

The effect executes through the `deadLetter` runtime operation, so a host
journals rejections by implementing `deadLetter` on the adapter like any other
runtime operation:

```ts
const durable = createDurable(machine, {
  // ...
  deadLetter: (_source, _target, event, reason, detail) =>
    host.journalDeadLetter(event, reason, detail?.issues)
});
```

Without an adapter `deadLetter`, the effect falls back to the local behavior:
the `onRejectedEvent` hook and a development-mode warning.

Events the machine raises to itself are not boundary events. A delayed raised
event that fails its schema throws from `transition()` and errors the
execution; that is a machine bug.

The durable execution observes its inert root's errors internally. An explicit
transition loop receives `status: 'error'` and the snapshot's `error`; no extra
unhandled-error throw is scheduled. The host must handle that outcome. Live
child errors still propagate normally, and adapter failures still reject
`executeEffects()`.

`run()` resolves with the machine output when the machine is done, throws the
machine error when it fails, and throws `DurableExecutionCancelledError` when
it stops. It only starts fresh executions. A nonzero `transitionIndex`, or
calling a lower-level transition method before `run()`, causes
`DurableExecutionResumeError`; resume with the persisted snapshot and the
explicit transition loop instead.

## Driving effects yourself

`createDurable` is sugar over the pure APIs: its `initialTransition` and
`transition` call the exported `initialTransition(logic, input)` and
`transition(logic, snapshot, event)` directly, adding only stable-ID tags on
the effects and the runtime installation. `createActor` is the built-in
in-process runtime over the same pure relations; `createDurable` is the
journaled one.

Effects are plain objects. Each has a serializable `descriptor` and an
`exec(runtime)` method, so a host may take `[snapshot, effects]` from the
pure APIs and execute them entirely its own way. Dropping `executeEffects`
means providing its four services yourself: transitive settlement (an
effect's operations trigger further operations; "executed" must mean the
whole cascade was accepted before checkpointing), root-event capture and
replay into `transition()` (children's sends to the root must surface
instead of queuing on an inert mailbox), ordered handoff to the runtime, and
batch failure discard for retries. Engines with native equivalents for some
of these may prefer their own; everyone else should stay on
`executeEffects`.

## Host adapters

XState does not ship adapters for specific workflow platforms. `createDurable`
defines the contract; writing the adapter for a given host is your
responsibility. A full integration needs host-native mappings for timers,
messaging and child actors. Approximations break subtle semantics: for
example, awaiting a sleep inline cannot implement a cancelable timer while
also receiving intervening events.

The [Effect Cluster workflow example](https://github.com/statelyai/xstate/tree/next/examples/effect-workflows#effect-cluster-workflow)
hosts one machine in a Cluster entity. It commits the request ID together
with the checkpoint. A persisted Cluster request lets a replacement worker
recover automatically. It restarts an interrupted invocation or waits until
the original timer deadline. A store that commits the checkpoint and a delayed
Cluster message in one transaction can also let a long timer wake an evicted
workflow on the current shard owner.

The [approval host example](https://github.com/statelyai/xstate/tree/next/examples/effect-workflows#host-an-approval-machine-on-effect-cluster)
adapts a root machine with typed events and timers. A client can read its
checkpoint or wait for its result directly from storage while the entity is
evicted. The [dispatch example](https://github.com/statelyai/xstate/tree/next/examples/effect-workflows#send-between-cluster-machines)
commits the sender's checkpoint with a Cluster message. The recipient commits
a delivery receipt with its checkpoint so redelivery after a crash can return
the saved revision. The [order example](https://github.com/statelyai/xstate/tree/next/examples/effect-workflows#own-a-child-workflow)
uses that transaction to start a reservation on another shard. The parent
uses `invoke` and receives the result through `onDone` after the host matches
it to the current reservation attempt.

## Next steps

- [Run backend workflows](backend-workflows.md) when your application owns
  snapshot storage and restores an actor per request.
- [Persistence](persistence.md) for snapshot versioning, migration and event
  adaptation.
