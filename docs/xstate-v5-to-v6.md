---
title: Migrate from XState v5 to v6
description: Every API change from v5 to v6, organized by area, with before-and-after examples.
---


XState v6 is currently in beta (`npm install xstate@beta`). It is a major release that simplifies the authoring experience and unifies actions, guards, and transitions under a single **inline function** model. Most v5 concepts still exist - they are expressed differently.

This guide is organized by area. Skim the **Quick reference** below and read [§30](#30-runtime-behavior-changes), which lists changes that run without a type error or a thrown error, then jump to the sections relevant to your codebase. Upgrade one machine at a time and run its tests after each change. To install v6 next to v5 and to automate part of the migration, see [§27](#27-codemod-and-side-by-side-installs).

---

## Quick reference

| v5                                                      | v6                                                                                                                                  |
| ------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `assign({ count: 1 })`                                  | inline fn returning a shallow `{ context: { count: 1 } }` patch                                                                     |
| `raise({ type: 'NEXT' })`                               | `enq.raise({ type: 'NEXT' })`                                                                                                       |
| `sendTo(ref, ev)` / `sendParent(ev)` / `forwardTo(ref)` | `enq.sendTo(ref, ev)`                                                                                                               |
| `emit({ type: 'x' })`                                   | `enq.emit({ type: 'x' })`                                                                                                           |
| `log(...)`                                              | `enq.log(...)`                                                                                                                      |
| `cancel(id)`                                            | `enq.cancel(id)`                                                                                                                    |
| `spawnChild(logic, opts)`                               | `enq.spawn(logic, opts)`                                                                                                            |
| `stopChild(idOrRef)`                                    | `enq.stop(ref)`                                                                                                                     |
| `enqueueActions(({ enqueue }) => {...})`                | regular inline `(args, enq) => { ... }` function                                                                                    |
| `and([...])`, `or([...])`, `not(...)`                   | plain JS `&&`, `\|\|`, `!` inside the guard/inline fn                                                                               |
| `stateIn('foo')`, `stateIn('#id')`                      | `matchesState('foo', value)`; for an id, use the state's full path in `value`                                                            |
| `interpret(machine)`, `Interpreter`                     | `createActor(machine)` (already in v5; legacy alias gone)                                                                           |
| `fromPromise(async ({ input }) => ...)`                 | `createAsyncLogic({ run: async ({ input }, enq) => ... })`                                                                          |
| `fromCallback(cb)`                                      | `createCallbackLogic(cb)` (same signature, renamed)                                                                                 |
| `fromObservable(fn)`                                    | `createObservableLogic(fn)` (same signature, renamed)                                                                               |
| `fromEventObservable(fn)`                               | `createEventObservableLogic(fn)` (same signature, renamed)                                                                          |
| `fromTransition(reducer, initial)`                      | `createStepLogic({ context: initial, run: ({ context, event }) => ({ context: reducer(context, event) }) })`                            |
| `types: {} as { context: ..., events: ...}`             | `schemas: { context, events, ... }` (Zod / Standard Schema, or `types<T>()` for type-only)                                          |
| `actor.send({ type: 'INC' })`                           | `actor.send(...)` keeps working; new typed `actor.trigger.INC()`                                                                    |
| `@xstate/immer`                                         | removed - return updated `context` patches directly                                                                                 |
| `@xstate/inspect`                                       | removed - use `inspect` option on `createActor`, `actor.subscribe`, or [`@statelyai/sdk/inspect`](migrate-inspector.md) |
| `sendTo('child', ev)` with no running `child`           | dead letter with reason `'missingTarget'`; the sender stays `active` (§26)                                                          |
| `tsTypes` (typegen)                                     | removed; declare types with `schemas` (§3)                                                                                          |
| `machine.implementations`                               | `machine.sources`                                                                                                                   |
| `snapshot._nodes`                                       | `snapshot.nodes`                                                                                                                    |
| `systemId` (`createActor`, `invoke`, spawn options)     | `registryKey`; look up with `system.get(registryKey)`                                                                               |
| `spawn('name')` in a `context` factory                  | `spawn(actors.name)`                                                                                                                |
| `createMachine(config, implementations)`                | `setup({ ... })` or `machine.provide({ ... })`; a second argument is ignored at runtime (§4)                                        |
| `on: { 'xstate.done.actor.job': ... }`                  | `on: { 'xstate.done.actor': { matches: { actorId: 'job' }, ... } }`; suffixed types never match ([Internal lifecycle events](#internal-lifecycle-events)) |
| `(machine).checkout` state ids, `0.(machine).checkout` invoke ids | `checkout` (or `shop.checkout` with `id: 'shop'`), `checkout:0` ([Renamed members](#renamed-members-and-identifiers))     |
| `@xstate.event`, `@xstate.snapshot`, `@xstate.action`, `@xstate.microstep` inspection events | `@xstate.actor` and `@xstate.transition` ([`@xstate/inspect` removed](#xstateinspect---removed)) |
| React hooks recreate the actor when the machine changes | the first machine is used for the component's lifetime (§18)                                                                        |

---

## What's new in v6

Beyond simplifying the action/guard surface, v6 introduces a number of features with no v5 equivalent. Each links to its detailed section below.

| Feature                                                                           | What it gives you                                                                                                                                                                                 |
| --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Inline function transitions](#1-inline-functions-replace-action-creators)        | Transitions and actions are plain functions; `enq` queues side effects.                                                                                                                           |
| [Standard Schema definitions](#3-createmachine-schemas-replace-types)             | `schemas.context`/`events`/`internalEvents`/`input`/`output`/`emitted`/`meta`/`tags` accept Zod (or any [Standard Schema](https://standardschema.dev)) for TypeScript inference and runtime-readable metadata.     |
| [Setup state contracts](#4-setup-and-providing-sources)                           | `setup({ states })` can type state schemas and declare structural defaults such as state type, initial target, history target, ID, and route behavior.                                             |
| [State input](#5-state-input)                                                     | State nodes may declare a typed `input` payload that callers must provide on transition.                                                                                                          |
| [`actor.trigger.X()`](#6-typed-actortrigger)                                      | Type-safe event dispatcher generated from `schemas.events` - no event-object boilerplate.                                                                                                         |
| [`createAsyncLogic`](#7-async-actors-frompromise--createasynclogic)               | `fromPromise` rebuilt with `id`, `timeout`, `AbortSignal`, durable `enq.step()`, and event emission.                                                                                              |
| [`createStepLogic`](#8-createsteplogic-stateful-actor-logic)                              | New stateful actor logic creator - like a small state machine defined as a single transition function with `enq`.                                                                                 |
| [`enq.listen` / `enq.subscribeTo`](#9-enqlisten-and-enqsubscribeto)               | Declaratively wire child-actor emitted events or snapshot streams back to the parent.                                                                                                             |
| [Internal events](#12-internal-events)                                            | `schemas.internalEvents: { tick, 'change.*' }` - events that can be raised inside the machine but rejected by the public actor protocol.                                                          |
| [Choice states](#13-choice-states)                                                | First-class `type: 'choice'` for declarative branch routing (replaces transient `always` chains).                                                                                                 |
| [State timeouts](#14-state-and-async-timeouts)                                    | `timeout` + `onTimeout` per state - independent of `after`; auto-cancelled on exit.                                                                                                               |
| [Duration strings](#14-state-and-async-timeouts)                                  | `'250ms'`, `'5s'` / `'1.5s'`, and ISO 8601 (`'PT1M30S'`, `'P1DT12H'`) accepted by state timeouts and async-logic timeouts.                                                                        |
| [`actor.select`](#22-actorselect)                                                 | Derive a subscribable, memoized selection from an actor's snapshot - `actor.select(s => s.context.x)`.                                                                                            |
| [Route states](#23-route-states)                                                  | A state with `route` can be navigated to directly via `actor.send({ type: 'xstate.route', to: '#id' })`, gated by an inline route guard/resolver.                                                 |
| [Actor registry](#24-actor-registry)                                              | `actor.system.get(registryKey)` / `system.get(registryKey)` look up actors by `registryKey` without passing refs. The root actor can be named via `system.createActor(machine, { registryKey })`. |
| [Snapshot versioning](#20-persistence--rehydration)                               | `version` on the machine is stamped onto persisted snapshots; `machineVersions()` migrates older snapshots. Snapshots restore leniently, with no format version field.                            |
| [Serialization](#21-machine-as-data-serialization-json-configs-scxml)             | `machineToJSON` / `machineConfigToJSON` / `machineFromJSON` are now public - round-trip a machine to/from a plain JSON config.                                                         |
| [`machineFromJSON`](#21-machine-as-data-serialization-json-configs-scxml) | Build a machine from a plain JSON config with serialized actions - useful for SCXML round-trip, persistence, or storing machines as data.                                                         |
| [`initial: { target, input }`](#5-state-input)                                    | Object form for `initial` lets you provide state input on initialization.                                                                                                                         |

---

## 1. Inline functions replace action creators

This is the largest change. Action creators (`assign`, `raise`, `sendTo`, `emit`, `log`, `cancel`, `enqueueActions`, `spawnChild`, `stopChild`, `forwardTo`, `sendParent`) are no longer exported.

In v6, every `entry`, `exit`, and transition handler is a **single function** that receives `(args, enq)` where `enq` is a queue of side effects. The function can also return an object that the engine applies after it runs:

- **Transition handlers** (`on`, `always`, `after`, `onTimeout`, `onDone`, `onError`) - may return a target, a new `context`, `reenter`, or `meta`.
- **Entry / exit actions** - may return a new `context` (or `children`). They cannot return a `target`; entry/exit cannot transition.

Returned `context` values are patches. XState merges a patch into the current context at the top level (`{ ...context, ...patch }`): omitted keys keep their current values, and a nested object in the patch replaces the current value of that key. If a transition targets a state with a narrower `schemas.context`, the patch type requires the keys needed to satisfy that state's context.

### Entry / exit actions

```ts
// v5
import { createMachine, assign } from 'xstate';

const machine = createMachine({
  context: { count: 0 },
  entry: assign({ count: 1 }),
  exit: () => console.log('bye')
});
```

```ts
// v6
import { createMachine } from 'xstate';

const machine = createMachine({
  context: { count: 0 },
  entry: () => ({ context: { count: 1 } }),
  exit: (_, enq) => {
    enq(() => console.log('bye'));
  }
});
```

### Inline-function arguments

The first argument is an object. The keys differ slightly between **transition handlers** (`on`, `always`, `after`, `onTimeout`, `onDone`, `onError`) and **entry/exit actions**:

| Key        | Transition handler | Entry/exit action | Description                                                          |
| ---------- | :----------------: | :---------------: | -------------------------------------------------------------------- |
| `context`  |         ✓          |         ✓         | Current context                                                      |
| `event`    |         ✓          |         ✓         | The event that triggered this transition / state entry / state exit  |
| `self`     |         ✓          |         ✓         | This actor's `ActorRef` - call `self.getSnapshot()` for the snapshot |
| `parent`   |         ✓          |         ✓         | Parent actor's `ActorRef`, or `undefined` for the root               |
| `children` |         ✓          |         ✓         | Record of currently-spawned/invoked child refs                       |
| `actions`  |         ✓          |         ✓         | Named-action map from `createMachine`/`provide` (for referencing)    |
| `actors`   |         ✓          |         ✓         | Named actor source map                                               |
| `guards`   |         ✓          |         ✓         | Named-guard map                                                      |
| `delays`   |         ✓          |         ✓         | Named-delay map                                                      |
| `value`    |         ✓          |         -         | Current `StateValue`                                                 |
| `system`   |         ✓          |         ✓         | The actor system                                                     |
| `input`    |         ✓          |         ✓         | Input of the state that owns the function                            |
| `stateNode` |        -          |         ✓         | State node being entered or exited                                  |

### Transitions

```ts
// v5
on: {
  INC: {
    actions: assign(({ context }) => ({ count: context.count + 1 }))
  },
  TOGGLE: {
    target: 'inactive',
    actions: () => console.log('toggling')
  }
}
```

```ts
// v6
on: {
  INC: ({ context }) => ({
    context: { count: context.count + 1 }
  }),
  TOGGLE: (_, enq) => {
    enq(() => console.log('toggling'));
    return { target: 'inactive' };
  }
}
```

### Internal lifecycle events

Generated actor, state-completion, delayed, and timeout events now use stable
category types. Identity moved from the event type into payload fields:

| v5 event type                  | v6 event type           | Identity fields                 |
| ------------------------------ | ----------------------- | ------------------------------- |
| `xstate.done.actor.<id>`       | `xstate.done.actor`     | `actorId`, `sessionId`          |
| `xstate.error.actor.<id>`      | `xstate.error.actor`    | `actorId`, `sessionId`          |
| `xstate.snapshot.<id>`         | `xstate.snapshot.actor` | `actorId`, `sessionId`          |
| `xstate.done.state.<id>`       | `xstate.done.state`     | `stateId`                       |
| `xstate.after.<delay>.<id>`    | `xstate.after`          | `stateId`, `delay`              |
| (new)                          | `xstate.timeout.state`  | `stateId`                       |
| (new)                          | `xstate.timeout.actor`  | `actorId`, optional `sessionId` |

Suffixed event types are not matched. Transitions keyed by
`xstate.done.actor.<id>` and similar descriptors never fire; key them by the
category type and select the payload with `matches`.

Use `matches` to select a specific payload without encoding identity in the
event key:

```ts
on: {
  'xstate.done.actor': {
    matches: { actorId: 'job' },
    target: 'complete'
  }
}
```

### The `enq` enqueuer

The second argument is the action queue. It buffers side effects so the transition function stays pure.

<!-- members of EnqueueObject in packages/core/src/types.ts -->

| Method                          | Purpose                                                                            |
| ------------------------------- | ---------------------------------------------------------------------------------- |
| `enq(fn, ...args)`              | Enqueue a plain side-effect function (replaces ad-hoc inline `() => ...` actions)  |
| `enq.raise(event, opts?)`       | Raise an internal event (`opts.delay`, `opts.id`)                                  |
| `enq.cancel(id)`                | Cancel a previously raised/sent event by its `id` (replaces v5 `cancel`)           |
| `enq.emit(event)`               | Emit an event observable via `actor.on(...)`                                       |
| `enq.log(...args)`              | Log via the configured logger (replaces v5 `log`)                                  |
| `enq.sendTo(ref, event, opts?)` | Send an event to another actor (replaces v5 `sendTo` / `sendParent` / `forwardTo`) |
| `enq.spawn(source, opts?)`      | Spawn from actor logic or a typed registered name; `opts.registryKey` registers it in a typed system registry |
| `enq.stop(ref?)`                | Stop a spawned child or listener (replaces v5 `stopChild`)                         |
| `enq.listen(ref, type, mapper)` | Subscribe to a child's emitted events; remap → parent (returns a stoppable ref)    |
| `enq.subscribeTo(ref, mappers)` | Subscribe to a child's snapshot stream (returns a stoppable ref)                   |

```ts
// v6
on: {
  CLICK: (_, enq) => {
    enq.raise({ type: 'TICK' });
    enq.emit({ type: 'clicked' });
    enq.raise({ type: 'LATE' }, { delay: 500, id: 'lateId' });
  };
}
```

### What inline functions return

A **transition handler** may return:

| Field     | Meaning                                                          |
| --------- | ---------------------------------------------------------------- |
| `target`  | next state (`string` or `string[]`)                              |
| `context` | shallow context patch (treat as immutable - return a new object) |
| `reenter` | force re-entry even if `target` resolves to the current state    |
| `meta`    | per-transition meta info                                         |

An **entry / exit action** may return:

| Field      | Meaning                     |
| ---------- | --------------------------- |
| `context`  | shallow context patch       |
| `children` | replacement children record |

Returning nothing (`undefined`) means "no changes". For transition handlers specifically, returning nothing without calling `enq` also means the event is treated as unhandled at this state - useful for inline guarding. A handler that calls `enq` is taken even when it returns nothing, so check the condition first:

```ts
// v6 - guard inline by returning undefined
on: {
  toggle: ({ context }) => {
    if (context.count > 0) return { target: 'inactive' };
    // no return ⇒ event unhandled, machine stays in current state
  };
}
```

### Context is frozen in development

Development builds now deep-freeze the plain objects and arrays in machine snapshot context. In strict mode, an in-place write in a transition, entry, or exit function throws a `TypeError` and errors the actor. Production builds do not freeze context, but an in-place write can corrupt previous snapshots.

Return a new context patch instead of mutating the current context:

```ts
// v6
entry: ({ context }) => ({
  context: { count: context.count + 1 }
})
```

See [context](context.md) for freezing behavior and exceptions.

### `enqueueActions` is gone

`enqueueActions(({ enqueue }) => ...)` was a way to mix imperative side effects with conditional logic. v6 absorbs this into the regular inline function:

```ts
// v5
actions: enqueueActions(({ context, enqueue }) => {
  if (context.x) {
    enqueue.assign({ y: 1 });
    enqueue.raise({ type: 'GO' });
  }
});
```

```ts
// v6
on: {
  EV: ({ context }, enq) => {
    if (context.x) {
      enq.raise({ type: 'GO' });
      return { context: { y: 1 } };
    }
  };
}
```

### Transitions inside parallel regions

A transition whose targets stay inside one region of a parallel state exits
and reenters that region only. In v5 the same transition, when it reentered
its source or targeted a child state, exited the whole parallel state and
reset every sibling region to its initial state. v6 leaves the siblings where
they are. A transition declared on a sibling region for the same event still
runs, because the two exit sets no longer overlap.

```ts
// Parallel state `p` with regions `a` and `b`.
// Event `t`: `a` reenters itself; `b.b1` moves to `b.b2`.
// v5 after `t`: { a: 'a1', b: 'b1' }: `b` was reset when `p` was exited.
// v6 after `t`: { a: 'a1', b: 'b2' }: only `a` was exited.
```

Reset the sibling regions explicitly if the v5 behavior was intended: target
the parallel state itself, or list a target in every region.
`@xstate/scxml` keeps the SCXML exit semantics for SCXML sources.

---

## 2. Guards

The combinators `and`, `or`, `not`, plus `stateIn`, and the types `GuardPredicate` and `GuardArgs`, are no longer exported.

```ts
// v5
import { and, not, stateIn } from 'xstate';
on: {
  EV: {
    target: 'next',
    guard: and([
      ({ context }) => context.isAdmin,
      not(stateIn('blocked'))
    ])
  }
}
```

```ts
// v6
import { matchesState } from 'xstate';
on: {
  EV: ({ context, value }) => {
    if (context.isAdmin && !matchesState('blocked', value)) {
      return { target: 'next' };
    }
  };
}
```

`matchesState(pattern, value)` checks the transition's current state value. `pattern` accepts a state path such as `'parent.child'` or a nested state-value object. It does not resolve `#id`: replace an id with the state's full path or state-value pattern. For example, a state with `id: 'blocked'` nested under `security` is checked with `matchesState({ security: 'blocked' }, value)`.

Use `value` when migrating v5 `stateIn`, including checks on raised events and eventless transitions. `self.getSnapshot()` reads the snapshot committed before the current event, so `self.getSnapshot().matches(...)` can miss earlier transitions within that event. See [checking other states](guards.md#checking-other-states).

Named `guards` on `setup` or `createMachine` are available as typed functions
in transition (and `choice`) function args:

```ts
// v6
choice: ({ context, guards }) => {
  if (guards.isVip(context.isVip)) {
    return { target: 'vipFlow' };
  }
  return { target: 'defaultFlow' };
},
guards: {
  isVip: (isVip) => isVip
}
```

---

## 3. `createMachine`: schemas replace `types`

The `types: {} as { context: ..., events: ... }` shim is replaced by **Standard Schema**-compatible runtime schemas. Zod is the canonical choice.

A leftover `types` key is a compile error in v6 rather than dead configuration, so the compiler finds every one of them for you. `xstate-codemod migrate --transform types-to-schemas` rewrites them.

If you want types without a runtime schema library (the closest equivalent to v5's type-only `types`), use `types<T>()`:

```ts
import { createMachine, types } from 'xstate';

createMachine({
  schemas: {
    context: types<{ count: number }>(),
    events: { inc: types<{ by: number }>() }
  },
  context: { count: 0 }
  // ...
});
```

```ts
// v5
const m = createMachine({
  types: {} as {
    context: { count: number };
    events: { type: 'INC'; by: number };
  },
  context: { count: 0 },
  on: {
    INC: {
      actions: assign(({ context, event }) => ({
        count: context.count + event.by
      }))
    }
  }
});
```

```ts
// v6
import { z } from 'zod';

const m = createMachine({
  schemas: {
    context: z.object({ count: z.number() }),
    events: {
      INC: z.object({ by: z.number() })
    }
  },
  context: { count: 0 },
  on: {
    INC: ({ context, event }) => ({
      context: { count: context.count + event.by }
    })
  }
});
```

### Full schema surface

<!-- keys of SetupSchemas in packages/core/src/setup.ts / MachineSchemas in types.v6.ts -->

```ts
schemas: {
  context:  ZodSchema,
  events:   { [eventType: string]: ZodSchema },        // map, not union
  internalEvents: { [eventType: string]: ZodSchema },  // private event map
  actions:  { [actionType: string]: { params: ZodSchema } },
  guards:   { [guardType: string]: { params: ZodSchema } },
  emitted:  { [eventType: string]: ZodSchema },
  input:    ZodSchema,                                  // machine input
  output:   ZodSchema,                                  // machine output
  meta:     ZodSchema,                                  // per-state meta
  transitionMeta: ZodSchema,                            // per-transition meta
  tags:     z.enum([...]),                              // tag values
  children: { [childId: string]: ZodSchema }            // invoked/spawned child schemas
}
```

`events` and `emitted` are now **maps keyed by event type**, not unions. Each value is the schema for the event payload (excluding `type`).

> **Note:** `schemas` drive TypeScript inference. Runtime validation is opt-in
> through `standardSchemaValidator()` or the machine's event schema; ordinary
> `actor.send(...)` calls do not automatically validate payloads. Internal
> schemas also define the private event protocol.

### Machine output

`snapshot.output` is set when a machine completes. You can define output on the
root machine, on top-level final states, or both:

```ts
createMachine({
  schemas: {
    output: z.object({ status: z.literal('ok') })
  },
  initial: 'working',
  states: {
    working: {
      on: { done: { target: 'success' } }
    },
    success: {
      type: 'final',
      output: { status: 'ok' }
    }
  }
});
```

If a top-level final state has `output` and the root machine does not, the final
state output becomes `snapshot.output`. If both are present, the final state
output is resolved first and passed to the root `output` mapper as `output`.
The root mapper result becomes `snapshot.output`.

For a parallel root, all regions must complete before the machine is done.
Because there is no single reached top-level final state, define root `output`
to produce machine output. The root mapper receives the aggregate region output
as `output`.

### Machine input

In v5, machine input was typed via `types: {} as { input: ... }`. In v6 it moves to `schemas.input`:

```ts
// v5
createMachine({
  types: {} as { input: { id: string } },
  context: ({ input }) => ({ id: input.id })
});

// v6
createMachine({
  schemas: {
    input: z.object({ id: z.string() })
  },
  context: ({ input }) => ({ id: input.id })
});
```

### Inferred context (no schema)

If you omit `schemas.context`, the context type is inferred from the literal `context` value or from the `({ input }) => ...` factory.

### Typegen removed

`tsTypes` and generated `*.typegen.ts` files are not supported in v6. Declare types with `schemas`. `createMachine(...)` throws on a leftover `tsTypes` key with the message ``"tsTypes" (typegen) was removed. Declare contracts under `schemas` (or `setup({ schemas })`).``

### Per-state context types

v6 supports typestates through inferred state-level context schemas, rather than v4's manually declared `Typestate` generic. To type context per state, declare a `schemas.context` for that state in `setup({ states })`. The state schema refines the root context schema, so it declares only the fields that the state narrows:

```ts
import { assertEvent, createActor, setup } from 'xstate';
import { z } from 'zod';

const machine = setup({
  schemas: {
    context: z.object({ user: z.string().nullable() }),
    events: { LOAD: z.object({ name: z.string() }) }
  },
  states: {
    idle: { schemas: { context: z.object({ user: z.null() }) } },
    success: { schemas: { context: z.object({ user: z.string() }) } }
  }
}).createMachine({
  initial: 'idle',
  context: { user: null },
  states: {
    idle: {
      on: {
        LOAD: ({ event }) => ({
          target: 'success',
          context: { user: event.name }
        })
      }
    },
    success: {
      entry: ({ context, event }) => {
        context.user; // string
        assertEvent(event, 'LOAD');
        event.name; // string
      }
    }
  }
});

const snapshot = createActor(machine).start().getSnapshot();
snapshot.context.user; // string | null
if (snapshot.matches('success')) {
  snapshot.context.user; // string
}
```

These inferred typestates work as follows. See [Typestates](typestates.md) for the full guide:

- Actions and transitions declared on a state see that state's narrowed context. A transition into `success` from a context that does not already satisfy its schema must supply the required fields in a `context` patch.
- `snapshot.context` has the root context type. `snapshot.matches(...)` narrows it. For a parallel state, `matches` narrows context for each region named in the matched value.
- State schemas refine context independently of events. `entry` and `exit` can receive the machine's event union; use `assertEvent` when they need a specific event. An `on.LOAD` transition already receives the narrowed `LOAD` event.
- The schemas are compile-time types. XState validates context against them at runtime only when runtime validation is enabled.

---

## 4. `setup()` and providing sources

<!-- setup state contracts from SetupStateSchema in packages/core/src/setup.ts -->

`setup()` still exists in v6 and still accepts `actions`, `guards`, `actors`, and `delays` (merged into every machine created from it). What changed: `types` is replaced by `schemas`, and `setup()` gains a `states` key for declaring **state contracts**. A contract can provide state-level schemas plus structural metadata and defaults such as `type`, `initial`, `history`, `target`, `id`, and `route`. This types `createMachine` and `createStateConfig`, including the `initial: { target, input }` form and transitions targeting those states. Setups that declare only schemas don't require state contracts, but unknown literal transition targets are still type errors.

```ts
// v6 - setup with root schemas and state-level input schemas
import { setup } from 'xstate';
import { z } from 'zod';

const s = setup({
  schemas: {
    events: {
      LOAD: z.object({})
    }
  },
  states: {
    loading: {
      schemas: { input: z.object({ userId: z.string() }) }
    }
  }
});

const loading = s.createStateConfig({});

const machine = s.createMachine({
  initial: { target: 'loading', input: { userId: 'u1' } },
  states: { loading },
  on: {
    LOAD: { target: '.loading', input: { userId: 'u1' } }
  }
});
```

`actions`, `guards`, `actors`, and `delays` may be declared on `setup()` **or** directly on the `createMachine` config:

```ts
// v6
import { createMachine, createAsyncLogic } from 'xstate';

const machine = createMachine({
  context: { ready: false },
  actions: {
    log: (params: { msg: string }) => console.log(params.msg)
  },
  guards: {
    isReady: (ready: boolean) => ready === true
  },
  actors: {
    fetchUser: createAsyncLogic({ run: ({ input }) => fetch(`/u/${input.id}`) })
  },
  delays: {
    short: 250
  }
  // ... initial / states
});
```

Or attached after the fact via `machine.provide({ actions, guards, actors })`:

```ts
const provided = machine.provide({
  actions: { log: (params) => myLogger(params.msg) }
});
```

`provide()` is typed to accept `actions`, `guards`, `actors`, and `delays`.

For an actor used in one state, keep its config inline with `s.createInvoke(...)`. Pass an actor logic value as `src`, or use `src: async (...) => ...` with `schemas.input`, `schemas.output` and `schemas.error` on the invoke. Completion output infers from the async return when no output schema is supplied. Inline calls retain the enclosing state's narrowed context and input; see [typed inline invokes](invoke.md#typed-inline-invokes).

---

## 5. State input

**New in v6**, with no v5 equivalent. Each state node can declare an input schema in `setup()`. Transitions targeting that state pass `input` alongside `target`; the target state's entry/exit actions read it from args. Unrelated to v5's `params` (which existed only on parameterized **action/guard** objects, not state nodes - the object form remains available in serialized JSON configs; TypeScript authoring calls named actions and guards with their params directly).

```ts
// v6
import { setup, createActor } from 'xstate';
import { z } from 'zod';

const s = setup({
  states: {
    loading: {
      schemas: { input: z.object({ userId: z.string() }) }
    }
  }
});

const machine = s.createMachine({
  initial: 'idle',
  states: {
    idle: {
      on: {
        LOAD: {
          target: 'loading',
          input: { userId: 'u1' } // typed against schemas.input
        }
      }
    },
    loading: {
      entry: ({ input }) => {
        console.log(input.userId); // input typed as { userId: string }
      }
    }
  }
});
```

The `initial` field accepts an **object form** `{ target, input? }` so the initial state can also receive input. Plain string `initial: 'idle'` is still supported when no input is needed:

```ts
s.createMachine({
  initial: { target: 'loading', input: { userId: 'u1' } },
  states: { loading: { entry: ({ input }) => /* ... */ } }
});
```

No migration is required if you didn't use this feature.

---

## 6. Typed `actor.trigger`

**New in v6.** Actors expose a `trigger` namespace - a typed dispatcher generated from `schemas.events` - alongside the existing `actor.send(...)`:

```ts
const actor = createActor(machine).start();

actor.trigger.INC({ by: 5 }); // type-checked: must be { by: number }
actor.trigger.RESET(); // payload-less event - no args
```

`actor.send(...)` keeps working unchanged.

---

## 7. Async actors: `fromPromise` → `createAsyncLogic`

`fromPromise` was renamed to `createAsyncLogic` and now supports `id`, `timeout`, an `AbortSignal`, an event emitter, and **durable steps** via `enq.step(key, exec)`.

```ts
// v5
import { fromPromise } from 'xstate';

const fetchUser = fromPromise(async ({ input }: { input: { id: string } }) => {
  const r = await fetch(`/users/${input.id}`);
  return r.json();
});
```

```ts
// v6
import { createAsyncLogic } from 'xstate';

const fetchUser = createAsyncLogic<
  unknown,
  { id: string },
  { type: 'userLoaded'; user: unknown }
>({
  id: 'fetchUser',
  timeout: '10s', // ms or ISO8601 duration
  run: async ({ input, signal, self }, enq) => {
    const user = await enq.step('fetch', () =>
      fetch(`/users/${input.id}`, { signal }).then((r) => r.json())
    );
    enq.emit({ type: 'userLoaded', user });
    return user;
  }
});
```

`enq.step(key, exec)` records each step's outcome on the snapshot under `effects[key]`, so on rehydration the step is not re-executed - the previous result is replayed. This makes async logic durable across restarts.

When `timeout` elapses, the logic aborts and rejects with `TimeoutError` (also exported):

```ts
import { TimeoutError } from 'xstate';
```

### Other logic helpers

<!-- actor logic creators exported from packages/core/src/actors/index.ts -->

```ts
import {
  createStepLogic, // stateful, transition-style logic with enq (see §8)
  createAsyncLogic, // promise / async with timeout + signal + step
  createCallbackLogic, // typed callback factory
  createObservableLogic,
  createEventObservableLogic,
  createListenerLogic, // listen to streams; map to events
  createSubscriptionLogic // store subscription helpers
} from 'xstate';
```

---

## 8. `createStepLogic`: stateful actor logic

**New in v6.** A lightweight alternative to a full state machine when you want an actor with custom context, events, and effects but no hierarchical states or transitions. The `run` function is invoked for every received event and returns either nothing or a partial snapshot update. Its initial and subsequent transitions return the same executable-effect objects as machines.

```ts
import { createStepLogic, createActor } from 'xstate';

const counterLogic = createStepLogic({
  id: 'counter',
  context: { count: 0 },
  run: ({ context, event }, enq) => {
    if (event.type !== 'inc') return;

    enq.emit({ type: 'counted' });
    return { context: { count: context.count + 1 } };
  }
});

const actor = createActor(counterLogic).start();
actor.send({ type: 'inc' });
actor.getSnapshot().context.count; // 1
```

`context` may be a value or a factory `({ input }) => TContext`.
`createStepLogic` accepts type-only `schemas.input` and `schemas.output` to type `input`, returned `output`, `InputFrom`, and `OutputFrom`.

`enq` for `createStepLogic` (different from `createAsyncLogic`'s) exposes:

| Method                  | Purpose                                                                                                                                                   |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `enq.emit(event)`       | Emit an event observable via `actor.on(...)`                                                                                                              |
| `enq.raise(event)`      | Raise an internal event for this logic's own `run`                                                                                                        |
| `enq.sendBack(event)`   | Send an event back to the parent actor                                                                                                                    |
| `enq.effect(exec)`      | Run a one-shot side effect; the optional return is a cleanup function                                                                                     |
| `enq.effect(key, exec)` | **Keyed effect** - started once and tracked on the snapshot under `effects[key]`; not re-run on subsequent transitions; cleanup runs when the actor stops |

Keyed effects are how durable subscriptions are wired up - `createListenerLogic` and `createSubscriptionLogic` build on this pattern.

The return value (if provided) is a partial update to the snapshot:

```ts
type StepPatch<TContext, TOutput, TInput> = Partial<{
  context: TContext;
  input: TInput | undefined;
  status: 'active' | 'done' | 'error' | 'stopped';
  output: TOutput;
  error: unknown;
  effects: Record<string, StepEffectState>;
}>;
```

---

## 9. `enq.listen` and `enq.subscribeTo`

Two new spawn-companion APIs make wiring up child-to-parent communication declarative.

`enq.listen(ref, eventType, mapper)` subscribes to **emitted events** from a spawned actor, with optional wildcard support, and dispatches a derived event back to the parent:

```ts
entry: (_, enq) => {
  const child = enq.spawn(childLogic, { id: 'child' });

  enq.listen(child, 'data.*', (ev) => ({
    type: 'CHILD_DATA',
    payload: (ev as any).value
  }));
};
```

`enq.subscribeTo(ref, mappers)` subscribes to the child's **snapshot stream** (or to `done`/`error`/`snapshot` lifecycle events):

```ts
entry: (_, enq) => {
  const child = enq.spawn(asyncLogic, { id: 'fetch' });

  enq.subscribeTo(child, {
    done: (output) => ({ type: 'FETCH_DONE', output }),
    error: (err) => ({ type: 'FETCH_ERROR', err })
  });
};
```

Both return an `ActorRef` that can be stopped via `enq.stop(ref)`.

---

## 10. `interpret` and `Interpreter` removed

```ts
// v5
import { interpret, Interpreter } from 'xstate';
const service = interpret(machine).start();

// v6
import { createActor } from 'xstate';
const actor = createActor(machine).start();
```

`createActor` already existed in v5; v6 removes the legacy alias.

---

## 11. `invoke.src` resolves actor logic directly

In v5 you typically referenced an actor by string and registered it via `setup({ actors: { ... } })` or the second arg to `createMachine`. In v6 the named source map is `actors`, and you may pass the logic object directly to `invoke.src`:

```ts
// v5
invoke: {
  src: 'fetchUser',
  input: ({ event }) => ({ id: event.userId })
}

// v6
invoke: {
  src: fetchUserLogic,            // direct reference
  input: ({ event }) => ({ id: event.userId })
}
```

String IDs work for `invoke.src` and transition spawning when the actor is registered on `createMachine({ actors: { ... } })` directly or supplied via `machine.provide({ actors: { ... } })`. `enq.spawn('worker')` is checked against that actor map and retains exactly that source identity. The context initializer's `spawn` continues to accept actor logic.

Invoked children always persist and rehydrate. A child invoked with a registered name persists that key as `src`. A child invoked with inline logic persists without `src` and restores through the invoke definition with the same id among the restored active states. Two limits apply: a `src` function that returns inline logic (rather than a registered name) cannot be restored and throws a named error on restore, and address-only persistence (`getPersistedSnapshot(snapshot, { embedChildren: false })`) rejects inline invokes because they have no source key to restore by address. `spawn(actors.worker)` in a context initializer and both `enq.spawn(actors.worker)` and `enq.spawn('worker')` in a transition retain a registered source key and persist. `provide(...)` may replace the implementation under that key. When multiple keys share a logic value, the string form preserves the selected key; the logic form uses the first registered key. Raw inline logic that is not registered has no reconstructable source identity, so `getPersistedSnapshot()` throws while such a spawned child exists.

`invoke.src` may also be a **function** resolving to logic or to a registered name: `src: ({ actors, context, event, self }) => actors.fetchUser`.

`invoke` requires `input` when the invoked logic requires input (its input type excludes `undefined`, for example when it declares `schemas.input`), whether `src` is a logic value, a registered name, or a function. This matches `createActor(logic, { input })`, `spawn(logic, { input })` and `enq.spawn(logic, { input })`. v5 required it only for string sources registered through `setup({ actors })`.

An `invoke` may declare its own `timeout` / `onTimeout` (independent of state-level `timeout`): when the timeout elapses before the invoked actor completes, the `onTimeout` transition is taken. Exiting the owning state stops the child; a targetless handler leaves it running unless it calls `enq.stop(...)`.

### Sending to the parent

The old `sendParent` action creator is gone. The parent ref is available on `args`:

```ts
// v5
on: {
  FORWARD_DEC: {
    actions: [sendParent({ type: 'DEC' })];
  }
}
```

```ts
// v6
on: {
  FORWARD_DEC: ({ parent }, enq) => {
    enq.sendTo(parent, { type: 'DEC' });
  };
}
```

### Spawning children

```ts
// v5
entry: spawnChild('childMachine', { id: 'child', input: { x: 1 } });

// v6
entry: (_, enq) => {
  const ref = enq.spawn(childMachine, { id: 'child', input: { x: 1 } });
};
```

Access children inside transitions via `({ children })`:

```ts
on: {
  PING_CHILD: ({ children }, enq) => {
    enq.sendTo(children.child, { type: 'PING' });
  };
}
```

---

## 12. Internal events

Events declared in `schemas.internalEvents` can be raised internally but
are rejected by the public actor protocol. Wildcard patterns are supported.

```ts
const machine = createMachine({
  schemas: {
    events: {
      START: z.object({})
    },
    internalEvents: {
      tick: z.object({}),
      'change.*': z.object({ value: z.string() })
    }
  },
  initial: 'idle',
  states: {
    idle: {
      on: {
        START: (_, enq) => {
          enq.raise({ type: 'tick' });
        },
        tick: { target: 'done' }
      }
    },
    done: {}
  }
});

const actor = createActor(machine, {
  onRejectedEvent: (rejection) => {
    rejection.reason; // 'internalEvent'
  }
}).start();
actor.send({ type: 'tick' }); // not delivered; does not throw
```

Sending an internal event from outside the actor does not throw. The event is
rejected as a dead letter with reason `'internalEvent'`: it is reported to
`onRejectedEvent`, and development builds log a warning.

Raised, self-targeted and transition-handler event types include both schema
maps. `actor.send(...)` and `actor.trigger` include only `schemas.events`.
The top-level `internalEvents` descriptor list from the v6 alphas was removed.
Move each listed event's schema from `schemas.events` to
`schemas.internalEvents`. A config with a top-level `internalEvents` key
throws an error naming `schemas.internalEvents`.

---

## 13. Choice states

A new state `type: 'choice'` provides branch routing - equivalent to a transient `always` block but more explicit. A choice state declares a single `choice` function that resolves to a target:

```ts
// v6
states: {
  routing: {
    type: 'choice',
    choice: ({ context }) => {
      if (context.isVip)      return { target: 'vipFlow' };
      if (context.overBudget) return { target: 'review' };
      return { target: 'standardFlow' };
    }
  },
  vipFlow: {},
  review: {},
  standardFlow: {}
}
```

The function must resolve to a target - returning `undefined` throws "must resolve to a target".

Choice states are entered automatically by routing into them. They cannot themselves declare `invoke`, `after`, `on`, or `entry`/`exit` (machine creation rejects these).

---

## 14. State and async timeouts

State nodes accept a `timeout` and an `onTimeout` transition. Unlike `after`, the timer is cancelled if the state is exited by any other means, and the two coexist as independent timers.

```ts
states: {
  waiting: {
    timeout: 5000,                  // or any accepted duration string
    onTimeout: { target: 'escalated' },
    on: { APPROVE: { target: 'approved' } }
  },
  approved: {},
  escalated: {}
}
```

`createAsyncLogic` accepts `timeout` with the same units, and aborts the run on expiry.

### Accepted duration formats

State `timeout` and `createAsyncLogic({ timeout })` accept `number` (ms) or `string` in one of these forms:

| Form              | Example                                                        | Notes                           |
| ----------------- | -------------------------------------------------------------- | ------------------------------- |
| Milliseconds      | `'250ms'`                                                      | integer + `ms` suffix           |
| Seconds           | `'5s'`, `'1.5s'`                                               | integer or decimal + `s` suffix |
| ISO 8601 duration | `'PT5S'`, `'PT1M30S'`, `'PT2H'`, `'P1D'`, `'P1W'`, `'P1DT12H'` | always starts with `P`          |

Plain `'5m'`, `'1h'`, `'1d'`, `'1w'` (without the `P`/`PT` prefix) are not accepted - use the ISO 8601 form for anything beyond seconds and milliseconds.

`after` delays accept the same duration formats. A string delay is resolved against the machine's named `delays` first; only strings that don't match a named delay are parsed as durations.

---

## 15. Always (eventless transitions): function form

`always` accepts the same inline-function shape as event transitions:

```ts
// v5
always: [
  { target: 'morning', guard: ({ context }) => context.hour < 12 },
  { target: 'afternoon', guard: ({ context }) => context.hour < 18 },
  { target: 'evening' }
];
```

```ts
// v6
always: ({ context }) => {
  if (context.hour < 12) return { target: 'morning' };
  if (context.hour < 18) return { target: 'afternoon' };
  return { target: 'evening' };
};
```

Transition arrays are not accepted by the authoring APIs. Use a single
transition function to select among targets. Serialized transition arrays are
still accepted by `machineFromJSON(...)`.

A chain of eventless transitions that never settles ends the actor in v6. The
actor processes at most 1000 microsteps per event and then fails with
`InfiniteTransitionError`, so `snapshot.status` is `'error'`. v5 ran such a
loop until the process ran out of memory.

---

## 16. Removed top-level exports

<!-- exports removed from and added to packages/core/src/index.ts on the v6 branch (relative to main / v5) -->

These exports have been removed from `xstate`:

- Action creators (entire `actions.ts` module): `assign`, `raise`, `sendTo`, `sendParent`, `forwardTo`, `emit`, `log`, `cancel`, `enqueueActions`, `spawnChild`, `stopChild`, `stop`, plus their `*Action`/`*Params` types
- Guard combinators and helpers: `and`, `or`, `not`, `stateIn`
- Guard types: `GuardPredicate`, `GuardArgs`
- Service helpers: `interpret`, `Interpreter`, and the `InterpreterFrom` type
- Promise actor logic surface: `fromPromise`, `PromiseActorLogic`, `PromiseActorRef`, `PromiseSnapshot`
- Transition actor logic surface: `fromTransition`, `TransitionActorLogic`, `TransitionActorRef`, `TransitionSnapshot`
- Inspection-event subtypes: `InspectedActionEvent`, `InspectedActorEvent`, `InspectedEventEvent`, `InspectedMicrostepEvent`, `InspectedSnapshotEvent` are gone. The remaining `InspectionEvent` type was reshaped: its `type` is now only `'@xstate.actor' | '@xstate.transition'` (a discriminated union of `ActorInspectionEvent` and `TransitionInspectionEvent`, both also exported).
- The `state` actor option (v5) and the `snapshot` actor option. Use `restoreActor(machine, persisted)` from `xstate/persist`. Passing either option throws an error naming `restoreActor`.
- `machine.restoreSnapshot(...)`. Use `restoreActor(machine, persisted)` from `xstate/persist`.
- The top-level `internalEvents` machine config key. Use `schemas.internalEvents`; see [Internal events](#12-internal-events).
- The `devTools` actor option and the `xstate/dev`, `xstate/actions`, and `xstate/guards` subpath exports
- v5 definition/config types: `AnyState`, `StateMachineDefinition`, `StateNodeDefinition`, `StatesConfig`, `MachineOptions`, and related internals. The config types `MachineConfig`, `StateNodeConfig`, `InvokeConfig`, and `TransitionConfigOrTarget` are re-exported with their **v6 shapes** - same names, different structure.
- `transition()` / `initialTransition()` now return `ExecutableEffect[]` for effects; hand-written actor logic `transition` and `initialTransition` return `[snapshot, effects]` tuples whose effects each provide `exec(runtime?)`.
- `ActorLogic.executeEffects` has been removed. Actor logic returns executable effects directly.
- Deprecated snapshot helpers: `getInitialSnapshot(logic, input?)` and `getNextSnapshot(logic, snapshot, event)`. Use `initialTransition(logic, input?)` and `transition(logic, snapshot, event)`; the snapshot is the first element of the returned tuple.
- Deprecated type aliases: `NoInfer` (use the built-in `NoInfer`), `AnyInterpreter` (use `AnyActor`), and `ResolvedStateMachineTypes`
- Internal helpers: `toObserver`, `pathToStateValue`, and the `SpecialTargets` enum
- Type-level helpers: `TODO`, `IsAny`, `IsNever`, `Equals`, `Cast`, `Compute`, `Prop`, `HomomorphicOmit`, `LowInfer`, `DoNotInfer`, `SingleOrArray`, `MaybeLazy` and `AnyFunction`. Define equivalents in your own code if you used them. `ConditionalRequired`, `IsNotNever` and `NonReducibleUnknown` stay exported for emitted declarations and are marked experimental.
- The undocumented `parent` actor option. Passing it to `createActor` throws in all builds. Child actors are created through `invoke`, `spawn` and `enq.spawn`.
- `xstate/graph`: `getStateNodes(stateNode)` (all descendant state nodes) is renamed to `getDescendantStateNodes(stateNode)`. The root `getStateNodes(stateNode, stateValue)` export from `xstate` is unchanged.
- `xstate/graph`: `createTestModel`, `TestModel`, and the types used only by them (`TestModelOptions`, `TestParam`, `TestPath`, `TestPathResult`, `TestStepResult`, `TestMeta`, `EventExecutor`), plus `createShortestPathsGen` and `createSimplePathsGen`. `xstate/graph` now only generates paths. Use `testPaths()` from `@xstate/test` to run them; see [Model-based testing](model-based-testing.md).
- The `xstate/scxml` entry point. `createMachineFromSCXML` moved to the separate `@xstate/scxml` package (`npm i @xstate/scxml`).

`SetupReturn`, the type returned by `setup(...)`, is still exported, but its type parameters changed, so a v5 `SetupReturn<TContext, TEvent, ...>` annotation no longer type-checks. Use `typeof yourSetup` to name the type of a specific setup.

These exports have been added:

- `setup` (reshaped - see §4) and `createSystem` for typed system registries
- Setup state contract types: `SetupStateSchema`, `SetupStateSchemas`, `SetupStateType`
- Typed inline invoke types: `CreatedInvoke`, `CreateInvokeConfig`, `CreateAsyncInvokeConfig`, `InvokeInputArgs`
- `createStateConfig`
- `createEmptyActor`, `createStepLogic`, `createAsyncLogic`, `createCallbackLogic`, `createObservableLogic`, `createEventObservableLogic`, `createListenerLogic`, `createSubscriptionLogic`
- `TimeoutError`
- Serialization surface (see §21): `machineFromJSON`, `machineConfigToJSON`, and the `MachineJSON`/`StateNodeJSON`/`TransitionJSON`/`ActionJSON`/`GuardJSON`/`InvokeJSON` types; machines serialize via `machineToJSON(machine)`
- Config types (v6 shapes): `MachineConfig`, `StateNodeConfig`, `InvokeConfig`, `TransitionConfigOrTarget`, `Sources`, `InferEvents`, `WidenLiterals`
- Runtime/effect surface: `executeEffects`, `isBuiltInExecutableEffect`, `describeExecutableEffect`, `deliverEvent`, `runStep`, `stopActor`, `terminateActor`, and the related `ExecutableEffectDescriptor`, `ActorSystemRuntime`, and `ActorTermination` types
- Persistence/versioning surface: `machineVersions` and its related snapshot
  migration and event adaptation types
- Executable effect types: `BaseExecutableEffect`, `CustomExecutableEffect`, `ExecutableEffect`, `ExecutableEffectFrom`, `BuiltInExecutableEffect`, `SpecialExecutableEffect`, `StartExecutableEffect`, `RaiseExecutableEffect`, `SendToExecutableEffect`, `CancelExecutableEffect`, `StopExecutableEffect`, `TerminateExecutableEffect`
- `ActorLogic.start(snapshot, scope, options?)` receives `options.restored` so logic can distinguish restoration from a fresh start.
- `actor.select(selector)` - derived, subscribable views

The `xstate/fsm` subpath (not the root `xstate` entry) exports the pure `createFSM` API and its `FSM*` types, plus a lightweight
`setup`/`types` facade for typed events, context, and state snapshots.
`fsm.transition(snapshot, event)` returns `[nextSnapshot, effects]`, the same
protocol as other actor logic, so `createActor(fsm)` runs an FSM as an actor.
See [compact finite state machines](fsm.md) for its exact supported surface.

### Renamed members and identifiers

- `machine.implementations` is now `machine.sources`, and the `MachineImplementationsFrom` type is now `MachineSourcesFrom`.
- `ActorRefFromLogic<T>` is now `ActorRefFrom<T>`. `ActorRefFrom<T>` accepts actor logic only: `ActorRefFrom<Promise<T>>`, `ActorRefFrom<typeof actorRef>`, and `ActorRefFrom<() => logic>` no longer type-check. Pass the logic type, for example `ActorRefFrom<typeof machine>` or `ActorRefFrom<typeof asyncLogic>`. `ref.getSnapshot()` returns the fully typed snapshot, so `context`, `value` and `matches('#id')` are checked.
- The executable action types are now executable effect types: `ExecutableActionObject` is `ExecutableEffect`, `ExecutableActionsFrom` is `ExecutableEffectFrom`, `SpecialExecutableAction` is `SpecialExecutableEffect`, `ExecutableSpawnAction` is `SpawnExecutableEffect`, and `ToExecutableAction` is `ToExecutableEffect`. The new v6 types and helpers use the same naming, for example `BuiltInExecutableEffect` and `isBuiltInExecutableEffect`.
- `snapshot._nodes` is now `snapshot.nodes`. It lists the active state nodes.
- Implicit state ids no longer use the `(machine)` placeholder. A state's implicit id is its path from the root joined by `.`, prefixed by the machine `id` when the machine has one: `shop.checkout` for `id: 'shop'`, and `checkout` without an id (v5: `(machine).checkout`). `machine.id` and the root's id are `''` for a machine without an `id`, so `#` cannot reference that root; give the machine an `id` to target it. An explicit state `id` that equals another state's id throws.
- Bare string transition values (`on: { GO: 'next' }`, `after: { 1000: 'idle' }`, `always: 'ready'`, `onDone: 'done'`) throw when the machine is created: `Transition for "GO" in state "idle" is the string "next". Use { target: 'next' }.` Write `{ target: 'next' }`; the `string-targets` codemod transform rewrites them. `initial` keeps its string form. `xstate/fsm` also requires object targets for `on` and `always`.
- `#` targets and `matches('#…')` resolve by exact id. v5 split the text after `#` at the first `.` and resolved the rest as a path below that id, so `#flow.review` meant "child `review` of the state with id `flow`". In v6, the whole string after `#` is the id: use the target state's own explicit `id`, or its full implicit id. This also applies to `@xstate.stateIn` guards in JSON. Dots in an explicit id are matched literally (`#checkout.v2` for `id: 'checkout.v2'`); v5 required `#checkout\\.v2`. An unresolvable target throws when the machine is created, and suggests the target's id when the old form resolves:

  ```ts
  // v5
  wizard: { id: 'flow', initial: 'details', states: { details: {}, review: {} } },
  browsing: { on: { review: { target: '#flow.review' } } }

  // v6
  browsing: { on: { review: { target: '#shop.wizard.review' } } }
  // or give the target an id: review: { id: 'review' }, then target '#review'
  ```

  ```
  No state has id "flow.review". Use "#shop.wizard.review", or give that state an id.
  ```

  The `report-id-path-targets` codemod transform lists `#a.b` targets and `matches('#a.b')` arguments it cannot confirm are whole state ids of the enclosing machine config.
- State keys cannot contain an unescaped `.`. v5 accepted a key like `'foo.bar'` and targeted it as `'foo\\.bar'`; in v6, write the key itself escaped (`'foo\\.bar': {}`). The state value, implicit id (`foo\\.bar`) and persisted snapshots use that escaped key.
- Implicit invoke ids are `<stateId>:<index>`, such as `checkout:0` or `shop.checkout:1` (v5: `0.(machine).checkout`). An invoke on the root is `:0`, or `shop:0` with a machine id. These ids key `snapshot.children`, completion events (`event.actorId`) and persisted children.
- The `systemId` option is now `registryKey`, in `createActor(logic, { registryKey })`, `invoke: { registryKey }`, and `enq.spawn(logic, { registryKey })`. `actorRef.systemId` is now `actorRef.registryKey`. `system.get(registryKey)` looks the actor up (see §24). Passing `systemId` throws.
- The `spawn` function passed to a `context` factory accepts actor logic only. Replace `spawn('worker')` with `spawn(actors.worker)`, using the `actors` argument of the same factory.
- The `createMachine` types do not accept transition arrays in `on` or `always`. Select among targets in one transition function (see §15). JSON configs passed to `machineFromJSON(...)` still accept transition arrays.
- Actor `sessionId`s are unique across actor systems and have the form `<executionId>:<n>`, where `executionId` is random. v5 used `x:<n>`. Code that parsed or compared `sessionId`s across systems must not rely on the format.

---

## 17. Removed packages

### `@xstate/immer` - removed

The `immer` action creator no longer exists. Update context immutably from your inline function:

```ts
// v5
import { immerAssign } from '@xstate/immer';
on: {
  ADD: {
    actions: immerAssign((ctx, ev) => {
      ctx.todos.push(ev.todo);
    });
  }
}
```

```ts
// v6
on: {
  ADD: ({ context, event }) => ({
    context: { todos: [...context.todos, event.todo] }
  });
}
```

If you want Immer-style drafts, call Immer's `produce` yourself inside the inline function.

### `@xstate/inspect` - removed

For a visual inspector, use `createInspector` from `@statelyai/sdk/inspect`. See [Migrate to SDK inspection](migrate-inspector.md) for installation and changes from `@statelyai/inspect`.

The standalone inspector package and its `inspect()` entry point are gone. Inspection now flows through:

- `actor.subscribe(observer)` - the snapshot stream
- the `inspect` option on `createActor` - supplied at the system root and called for all transitions and microsteps in the actor tree

```ts
import { createActor } from 'xstate';
import type { InspectionEvent } from 'xstate';

createActor(machine, {
  inspect: (ev: InspectionEvent) => {
    // ev.type is '@xstate.actor' or '@xstate.transition' in v6
    // ev.actorRef is always set; ev.event, ev.snapshot, ev.sourceRef, ev.targetRef are on '@xstate.transition'
  }
}).start();
```

<!-- inspection event types and identity fields from packages/core/src/inspection.ts -->

The granular v5 inspection-event subtypes (`@xstate.event`, `@xstate.snapshot`, `@xstate.action`, `@xstate.microstep`) are gone. v6 emits two kinds: `@xstate.actor` (actor topology: identity and parent) and `@xstate.transition` (every transition facet: event, snapshot, source, target, and the microsteps array). Both carry the root actor's globally unique `sessionId` as `rootId`; actor refs also have globally unique `sessionId`s. Microsteps are carried on the `@xstate.transition` event rather than emitted as a separate event.

---

## 18. Framework bindings

### React (`@xstate/react`)

The hook signatures are unchanged:

```ts
const [snapshot, send, actor] = useActor(machine, options);
```

`useMachine`, `useActor` and `useActorRef` use the machine passed on the first render for the lifetime of the component, like a `useState` initializer. In v5, passing a machine with a different `config` on a later render stopped the actor and started a new one from its persisted snapshot. In v6, the later machine is ignored, and no error or warning is reported. A component that builds its machine from props, or wraps it in `useMemo` with dependencies, keeps running the first machine.

- Pass values the actor needs at creation as `input`. The hooks read `input` once, when the actor is created; changing it on a later render does not update the running actor.
- Pass implementations with `machine.provide({ ... })`. Provided implementations are picked up on every render.
- Send an event to the actor when a prop changes after creation.
- To restart the actor, or to switch to a different machine, change the component's `key`:

```tsx
<Editor key={mode} machine={mode === 'draft' ? draftMachine : reviewMachine} />
```

Creating the machine inside the component no longer resets state, so `useMemo` around `createMachine` is not needed. `useActor` creates a fresh actor when the previous one has stopped. `useMachine` is a deprecated alias of `useActor`.

### Vue / Svelte / Solid

`@xstate/vue` requires Vue 3.2 or later. Actors created by `useActorRef`, `useActor` or `useMachine` stop when their owning effect scope is disposed. With VueUse's `createSharedComposable`, the actor stays active until the last consumer disposes. Startup still occurs when the first consumer mounts, so actors do not start during server rendering.

Bindings updated to track the new `Snapshot` shape and `createActor` return type. No new hook signatures, but consuming components that referenced removed `xstate` exports (like `assign`) need to be migrated.

---

## 19. `assertEvent`

Still exported, and it still type-narrows. It works with schemas-typed events from `createMachine`:

```ts
on: {
  greet: ({ event }, enq) => {
    enq(() => {
      assertEvent(event, 'greet');
      console.log(event.message); // typed as string
    });
  };
}
```

---

## 20. Persistence / rehydration

Persisted snapshots round-trip through `JSON.stringify` and rehydrate via `restoreActor(machine, persisted)` from `xstate/persist`. The internal shape changed, so v5 persisted snapshots are not binary-compatible with v6 - drain or migrate stored state during your rollout.

```ts
import { restoreActor } from 'xstate/persist';

const snapshot = actor.getPersistedSnapshot();
const json = JSON.stringify(snapshot);

// later
const restored = JSON.parse(json);
const actor2 = restoreActor(machine, restored).start();
```

Child actors, async logic with effects, and listener-resume semantics are all part of the rehydrated surface.

### Persisted format

`getPersistedSnapshot()` returns a JSON-shaped object, and `restoreActor(machine, persisted)` restores it leniently: the snapshot has no format version field, and XState reads the fields it recognizes. Snapshots persisted by v6 alphas do not restore unchanged: the beta changed the actor ref marker, the `timers` shape, the timer `startedAt` field (now `scheduledAt`) and several built-in event types. Discard alpha snapshots or convert them before restoring; see [Names changed during the v6 prereleases](#29-names-changed-during-the-v6-prereleases). Changes to your own states, context, and children are versioned with the machine `version` and migrated with `machineVersions()`, described below.

The host serializes the payload. Development builds warn when `context`, `output`, `error`, or state input holds a value that does not survive a JSON round-trip: functions, symbols, `BigInt`, `Map`, `Set`, cycles, `NaN`, and `Infinity`. Persisting a snapshot whose `context` contains a circular reference throws an error that names the actor and the context path. See [Persistence](persistence.md) for the format rules.

Actor refs in persisted `context` are stored as `{ "@actor": "<address>" }`. v5 stored them as `{ "xstate$$type": 1, "id": "<id>" }`; v6 does not read that shape, so convert those entries with [`machineVersions`](persistence.md#migrate-machine-versions) before restoring v5 snapshots.

### Snapshot versioning

A machine may declare a `version`, which requires an `id`: `createMachine({ version: '1' })` is a type error and throws `Machine with version '1' must declare an id.` A versioned machine stamps every
persisted snapshot with `machine: { id, version }` (which survives `JSON.stringify`), so
a rollout can detect and migrate older snapshots instead of feeding them to an
incompatible machine. Persisted snapshots have no top-level `version` field:

```ts
const machine = createMachine({
  id: 'order',
  version: '1',
  initial: 'a',
  states: { a: {} }
});

const persisted = actor.getPersistedSnapshot();
(persisted as any).machine; // { id: 'order', version: '1' }
(persisted as any).version; // undefined
```

Machines without a `version` produce snapshots with no `machine` key.

Pass `{ id, version, snapshotSchema, eventSchema }` to retain Standard Schema
contracts for a historical version without retaining its old executable machine.
Either schema may be omitted when only one kind of historical data exists.
`machineVersions()` infers exact snapshot migration and event adapter inputs from
the corresponding schema. Targets must be backed by actual machines, which also
remain supported directly as entries. A `'*'` handler may asynchronously handle
unknown data.

`eventSchema(machine)` returns a schema for public input validation. It rejects declared
internal events and reserved runtime events, except explicitly configured public
routes. This changes the alpha contract: use actual machines with
`machineVersions().adaptEvents()` for internal/runtime histories, or provide a
historical descriptor with a complete history schema. `actor.send()` remains
unchanged for trusted runtime delivery and replay.

To migrate snapshots created before versioning was adopted, describe the old
snapshot as a version and pass `{ unversioned: '<old-version>' }` to
`machineVersions()`. This fallback applies only to snapshots without version
metadata. `parseSnapshot()` rejects explicit unknown versions;
`migrateSnapshot()` may handle them with `'*'`.

Event history adaptation is a separate operation. Use
`machineVersions().adaptEvents(events, { from, to, adapters })` to transform a
whole source history into target-version events. Exact retained-version
adapters are typed; `'*'` receives unknown events. Adaptation validates target
event schemas when available but does not replay events or create a snapshot.
Descriptors with an `eventSchema` provide exact event adapters. The schema
validates complete event objects rather than machine `schemas.events` payloads.

### Durable timers

<!-- logical timer snapshot and ActorSystemRuntime timer API from packages/core/src/types.ts and packages/core/src/system.ts -->

Pending delayed deliveries are explicit in the `snapshot.timers` list. Each declaration
contains its `id` (or `seq` for a delayed send without one; built-in `after` and
`timeout` timers have neither), delay, delivery type, event, and logical target; it contains no
wall-clock timestamps or native timeout handles. Timer runtimes implement
`scheduleTimer(source, timer, delay)` / `cancelTimer(source, timer)` with a
`TimerKey` (`{ id }`, `{ seq }` or a built-in timer's `{ event }`) and deliver
`{ type: 'xstate.timer', ...timer }` to the source when due. Preserve the
scheduling key's `occurrence` in that input; exclude it from logical cancellation
lookup keys. Consuming that input
removes the declaration and emits the real delivery effect.

Final and explicitly stopped snapshots contain no pending timers; their
transitions emit ordered cancellation effects for any remaining declarations.
Persisted delayed sends preserve `self`, parent, and active-child relationships
without rebinding stopped actors by ID.

A timer persisted from a running actor carries its wall-clock start
(`scheduledAt`), and rehydrating schedules the remaining time toward the original
deadline. Pure-transition snapshots carry no timestamp, so rehydrating one
restarts each timer with its declared delay. Durable executions record accepted
timer starts when `executeEffects()` succeeds, so checkpoints persisted afterward
preserve deadlines. Adapter clocks must use the same time origin across restores.

### Terminal actor effects

<!-- terminal actor effects and ActorSystemRuntime.terminateActor from packages/core/src/actors/logic.ts, packages/core/src/stateUtils.ts, and packages/core/src/system.ts -->

When actor logic first returns a terminal snapshot, it emits a final
`@xstate.terminate` effect. For machines this follows exit actions, child stops,
timer cancellations, and deferred child starts. Runtimes implement
`terminateActor(actor, termination)` to publish the terminal snapshot, close the
actor, and notify its parent; the default actor system preserves the same
ordering.

---

## 21. Machine-as-data: serialization, JSON configs, SCXML

v6 treats the machine definition as **data** with an explicit boundary around
runtime sources:

### Machine → JSON

`machineToJSON(machine)` - a dedicated, tree-shakeable function - returns
the JSON-serializable definition. Inline functions are captured as
`{ "@code": string, "@lang": "ts" }` code expressions (the `CodeExpression`
type). Values that cannot be represented as data - actor logic objects,
runtime schemas, class instances - are omitted. Root-level `actions`,
`guards`, `actors`, and `delays` source maps are omitted when their values are
functions; usage sites (such as `invoke.src: 'worker'` or
`guard: { type: 'canFinish' }`) survive as the contract a revived machine must
fulfill.

```ts
const json = JSON.stringify(machineToJSON(machine)); // never throws
```

### JSON → machine

`machineFromJSON(config)` - **exported from `'xstate'`** - builds a
machine from a plain JSON config using serialized action objects
(`{ type: '@xstate.raise', event: ... }`, `{ type: '@xstate.assign', ... }`,
`{ type: '@xstate.emit', ... }`, custom `{ type, params }` actions) and
`{ type, params }` guard references. Runtime sources are supplied via the
second argument: `machineFromJSON(json, { actions, guards, actors, delays, evaluators })`,
where `evaluators` (keyed by language, e.g. `{ ts: ... }`) revives `@code`
expressions. Data-only machines built this way round-trip losslessly:
`machineFromJSON(JSON.parse(JSON.stringify(machineToJSON(machine))))`.

```ts
import { machineFromJSON, type MachineJSON } from 'xstate';

const def: MachineJSON = {
  initial: 'idle',
  states: {
    idle: { on: { START: { target: 'running' } } },
    running: { entry: [{ type: '@xstate.raise', event: { type: 'go' } }] }
  }
};
const machine = machineFromJSON(def);
```

Note: serialized-action vocabulary does not yet cover every v6 feature -
state `input`, `enq.listen`/`subscribeTo`, and `choice` functions have
no JSON representation.

### SCXML

`createMachineFromSCXML(scxml)` creates an XState machine from an SCXML
document. Install and import it from the separate `@xstate/scxml` package so the
XML parser does not become a dependency of `xstate`.

```ts
import { createMachineFromSCXML } from '@xstate/scxml';

const machine = createMachineFromSCXML(scxml);
```

See [SCXML](scxml.md) for resource resolution and usage.

---

## 22. `actor.select`

**New in v6.** `actor.select(selector, equalityFn?)` returns a subscribable,
memoized `Readable<T>` (`{ get, subscribe }`) that only notifies when the
selected value changes (default comparison `Object.is`).

Use `actor.getSnapshot()` to read the full current snapshot directly.

```ts
const count = actor.select((snapshot) => snapshot.context.count);

count.get(); // current selection
const sub = count.subscribe((c) => console.log(c)); // only fires on change
```

A `noop` event that doesn't change the selected value produces no notification.

---

## 23. Route states

**New in v6.** A state node with an explicit `id` may declare a `route`,
marking it as directly navigable. Sending `{ type: 'xstate.route', to: '#id' }`
transitions straight to that state - without an event-to-target transition
wired up at the source.

```ts
const machine = createMachine({
  id: 'flow',
  initial: 'a',
  states: {
    a: {},
    b: { id: 'b', route: {} }, // always navigable
    c: { id: 'c', route: () => false }, // currently blocked
    d: { id: 'd', route: ({ context }) => context.ready } // conditional
  }
});

const actor = createActor(machine).start();
actor.send({ type: 'xstate.route', to: '#b' }); // -> 'b'
```

The `route` value is either a **config object** or a **transition-style
function** acting as guard _and_ resolver: returning `undefined`/`false` blocks
the route; returning `true` or a config object (optionally with `context`,
`input`, `reenter`, `meta`) allows it. A state without `route` cannot be routed
to.

---

## 24. Actor registry

**New in v6 (public).** Actors can be looked up by `registryKey` from
the shared system, so distant actors can find each other without threading refs
through the tree:

```ts
const system = createSystem({
  registry: {
    receiver: childLogic
  }
});

const machine = system.setup().createMachine({
  invoke: { src: childLogic, registryKey: 'receiver' }
});

const actor = system.createActor(machine, { registryKey: 'root' }).start();

actor.system.get('receiver'); // the invoked child's ActorRef (or undefined)
actor.system.get('root'); // the root actor itself
actor.system.getAll(); // Partial map of all registered actors
```

`registryKey` is assigned via `invoke.src`'s `registryKey`, `spawn`'s
`registryKey` option, or `system.createActor(machine, { registryKey })` for the
root. Entries are removed when their actor stops. With
`createSystem({ registry })`, `registryKey` is checked against the registry and
registered actor logic. Transition functions receive the same typed `system`,
so `system.get('receiver')` is available without casts.

---

## 25. Actor ownership

A child actor has one of two owners.

An **invoked actor** is owned by the state that declares it. XState starts it when the state is entered and stops it when the state is exited. Its result arrives through that state's `onDone` and `onError` transitions.

A **spawned actor** is owned by the actor that spawned it, not by a state. It keeps running after the state that spawned it is exited. It stops when you call `enq.stop(ref)`, when its parent stops, or when its parent errors. The parent receives its completion and failure as `xstate.done.actor` and `xstate.error.actor` events carrying its `actorId`. Use `enq.subscribeTo(ref, mappers)` or `enq.listen(ref, type, mapper)` to map its lifecycle or emitted events to parent events (see §9).

```ts
states: {
  active: {
    invoke: { id: 'poller', src: pollerLogic },
    entry: (_, enq) => {
      enq.spawn(workerLogic, { id: 'worker' });
    },
    on: { NEXT: { target: 'inactive' } }
  },
  inactive: {}
}
```

After `NEXT`, `snapshot.children` contains `worker` and no longer contains `poller`.

---

## 26. Missing send targets and error precedence

### Sending to a missing target

In v5, `sendTo('worker', event)` threw when no child `worker` existed, and `sendParent(event)` threw in a root actor. The throw put the sending actor into an error state.

In v6, `enq.sendTo(...)` to a missing target does not error the sender. A missing target is an `undefined` ref, a child id with no running child, or `parent` in a root actor. The event becomes a dead letter with reason `'missingTarget'`:

- The sender stays `active`, and state `onError` handlers do not run.
- The root actor's `onRejectedEvent` option receives the event with `reason: 'missingTarget'` and the requested `targetId`.
- `system.onRejectedEvent(listener)` listeners receive the same rejection. Inspectors receive no separate event; the inspection protocol is only `@xstate.actor` and `@xstate.transition`.
- Development builds log a warning such as `Actor "sender" sent event "PING" to missing target "worker"; the event was not delivered (missingTarget).`

A machine that sends to an optional child checks for the child before sending:

```ts
// v5
on: {
  PING: {
    guard: ({ self }) => self.getSnapshot().children.worker !== undefined,
    actions: sendTo('worker', { type: 'PING' })
  }
}
```

```ts
// v6
on: {
  PING: ({ children }, enq) => {
    if (children.worker) {
      enq.sendTo(children.worker, { type: 'PING' });
    }
  }
}
```

Without the check, the send is a dead letter and development builds warn. When `worker` is absent, the v6 function enqueues nothing and returns `undefined`, so the event is unhandled; return `{}` to handle it without a transition. If a missing child indicates a bug in your application, drop the check and report `missingTarget` rejections from `onRejectedEvent`.

### Error precedence

An error thrown by a transition function, an effect, or a child actor is resolved by the first step that applies:

1. The `onError` of the nearest active state that handles the error recovers it. The actor stays `active`.
2. Otherwise the actor's status becomes `'error'`, and the actor stops all of its children, invoked and spawned.
3. Subscribers with an `error` observer receive the error.
4. The error is reported once as unhandled (`reportUnhandledError`) if any subscriber lacks an `error` observer, even when another subscriber has one, or if the actor has no subscribers and no parent. Observers installed by runtime integrations (`passive: true`) are not counted. The report runs one macrotask later; subscribing with an `error` observer before then suppresses it.

A failed child reaches its parent as an `xstate.error.actor` event with `actorId` and `error` fields, which the parent resolves by the same steps. Select one child's failure with `matches: { actorId }` (see [Internal lifecycle events](#internal-lifecycle-events)). [Lifecycle and errors](lifecycle-and-errors.md) lists the full rules.

---

## 27. Codemod and side-by-side installs

### Codemod

<!-- CLI and transforms from packages/xstate-codemod/src/cli.ts and src/transforms/index.ts -->

The `@xstate/codemod` package provides the `xstate-codemod` CLI. Review the changes with `--dry`, then run it again without `--dry` to write them:

```bash
npx @xstate/codemod@beta migrate "src/**/*.ts" --dry
npx @xstate/codemod@beta migrate "src/**/*.ts"
```

It runs these transforms in order. `--transform name,name` selects a subset.

| Transform             | Effect                                                                                                                                                                                                                                                                      |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `rename-imports`      | Renames `interpret` to `createActor`, `Interpreter` to `Actor`, and `fromCallback`, `fromObservable`, and `fromEventObservable` to their `create*Logic` names, and the executable action types to their executable effect names, including usages. Import aliases are kept.                                                                  |
| `string-targets`      | Wraps bare string transition values under `on`, `after`, `onDone`, `onError`, and `always` in `{ target: '...' }` inside `createMachine`, `createStateConfig`, and `createFSM` configs.                                                                                                   |
| `types-to-schemas`    | Converts `types: {} as { ... }` and the per-key form `types: { context: {} as C, events: {} as E }` to `schemas` with `types<T>()` entries. Events become a map when they are written as a union of object literals with a string-literal `type`, inline or through type aliases declared in the same file. Other event types become `events: types<E>()`, which loads but does not type-check as a v6 event map, so the entry is reported as a manual site to rewrite as a map by hand. A `types` value in any other shape, such as a variable, is reported as a manual site. |
| `lower-actions`       | Rewrites transition objects that have `actions` or `guard`, and transition arrays, as one transition function `(args, enq) => { ... }`; non-function `entry` and `exit` values as one function; and the action creators and guard combinators inside them (`assign`, `enqueueActions`, `raise`, `sendTo`, `sendParent`, `forwardTo`, `emit`, `log`, `cancel`, `stopChild`, `spawnChild`, `and`, `or`, `not`, `stateIn`) as `enq` calls, context patches and boolean expressions, following named implementations and module-level constants defined in the same file. Named actions and guards keep their v5 signatures; the generated code calls them as `enq(args.actions.name, args, params)` and `args.guards.name(args, params)`. A supported named `assign` is inlined as a context patch at each call site, and its unused definition is removed. Unsupported named assignments remain unchanged and require manual migration. Moves an object-literal second `createMachine` argument into the config, and rewrites `fromPromise(fn)` as `createAsyncLogic({ run: fn })` when `fn` does not read `system` or `emit`. Removes the `'xstate'` imports it leaves unused. A transition, `entry`, or `exit` value that contains anything it cannot rewrite, such as an `enqueueActions` callback that passes `enqueue` as a value or returns early, a guard or action defined in another file, or a named `assign` that `provide()` overrides, is left unchanged and reported by the transforms below. |
| `report-removed-apis` | Reports, without rewriting, uses of `assign`, `raise`, `sendTo`, `sendParent`, `forwardTo`, `emit`, `log`, `cancel`, `spawnChild`, `stop`, `stopChild`, `enqueueActions`, `and`, `or`, `not`, `stateIn`, `fromPromise`, `fromTransition`, `toObserver`, `pathToStateValue`, and `SpecialTargets`, with a suggested replacement. |
| `report-id-path-targets` | Reports, without rewriting, `#a.b` targets and `matches('#a.b')` or `stateIn('#a.b')` arguments that are not whole state ids of the machine config that contains them. References outside a `createMachine` or `createStateConfig` config are always reported. v6 resolves `#` targets by exact id only. |
| `suffixed-lifecycle-events` | Rewrites `on` keys that use suffixed v5 lifecycle event types to the category type with `matches`: `'xstate.done.actor.job': { target: 'done' }` becomes `'xstate.done.actor': { matches: { actorId: 'job' }, target: 'done' }`, and the same for `xstate.error.actor.<id>`, `xstate.snapshot.<id>` and `xstate.done.state.<id>` (with `stateId`). A function transition moves under `to`. Reports `xstate.after.<delay>.<id>` keys, keys whose category type is already handled in the same `on`, transitions that are not object or function literals, and suffixed type strings elsewhere in the file, such as `event.type === 'xstate.done.actor.job'`. See [Internal lifecycle events](#internal-lifecycle-events). |
| `report-inspection-events` | Reports, without rewriting, string literals naming v5 inspection event types: `@xstate.event`, `@xstate.snapshot`, `@xstate.action`, `@xstate.microstep`, and `@xstate.deadletter`. v6 emits only `@xstate.actor` and `@xstate.transition`, so comparisons against the old types never match; TypeScript reports them only when the handler is typed with `InspectionEvent`. Scans every file, including files that do not import `xstate`. |
| `report-action-shapes` | Reports, without rewriting, `entry` and `exit` values that are not functions (strings, arrays, objects, identifiers, or calls such as `assign(...)`), and `actions`, `guard`, and `cond` keys on transition objects under `on`, `after`, `always`, `onDone`, `onError`, `onSnapshot`, or an object `initial`, including each element of a transition array, and the transition arrays themselves. v6 rejects these shapes: `entry` and `exit` take a single function `(args, enq) => { ... }`, and transitions queue effects on `enq` and return `{ target }` or `undefined` instead of listing `actions` and `guard`. |
| `report-implementations` | Reports, without rewriting, a second argument to `createMachine(config, implementations)` that `lower-actions` did not move into the config, such as a variable. v6 ignores the second argument. |
| `report-input-mutations` | Reports, without rewriting, in-place writes to `input` inside `fromPromise`, `fromCallback`, `createAsyncLogic`, and `createCallbackLogic` logic functions: assignments and compound assignments such as `input.note.text = text`, `++` and `--`, `delete`, `Object.assign(input.x, ...)`, and array mutator calls such as `input.list.push(...)`. It follows `args.input`, destructured and renamed `input` bindings, and `const` aliases such as `const note = input.note`. Input built from context shares the objects that v6 development builds freeze, so these writes throw a `TypeError` (see [Context is frozen in development](#context-is-frozen-in-development)). Return a new object instead, or copy the value before passing it to UI that binds to it. |

`string-targets` wraps string elements inside transition arrays but keeps the arrays. `lower-actions` rewrites a transition array as one function when any element has `actions` or `guard`; `report-action-shapes` reports the arrays that remain. The v6 `createMachine` types reject transition arrays in `on` and `always` (for example, `on: { X: [ … ] }`); replace each with one transition function (§15, §16).

`lower-actions` converts the action creators and guard combinators it can resolve in the file. If inlining a named `assign` could change which variable it reads or recreate a value such as an array on each call, the transform leaves the call site unchanged and reports it for manual migration. Rewrite the reported sites as inline functions by hand (§1, §2). The transforms read and write imports from `'xstate'` only.

### Exit codes and JSON output

`migrate` exits with one of these codes:

| Code | Meaning |
| --- | --- |
| `0` | No manual migration is needed. |
| `1` | Usage error, or the transformed output failed the syntax check and was not written. |
| `2` | Manual migration is needed. At least one transform reported a site. |

`--json` prints one JSON report to stdout instead of the text summary. `manualSites` lists each reported site:

```json
{
  "filesChanged": 1,
  "files": [{ "filePath": "...", "changed": true, "transforms": [{ "name": "...", "changed": true, "notes": [] }] }],
  "manualSites": [{ "file": "...", "line": 12, "column": 7, "api": "assign", "hint": "...", "transform": "report-removed-apis" }]
}
```

### Check behavior with `baseline` and `verify`

<!-- commands, flags and report fields from packages/xstate-codemod/src/verify/cli.ts, run.ts, diff.ts and deltas.ts -->

`baseline` and `verify` check that a migrated machine behaves like the v5 original. `baseline` loads the v5 module under XState v5, generates event sequences, and records a trace of each one. `verify` loads the migrated module under XState v6, replays the same sequences, and compares the traces step by step. The codemod package includes both XState versions and resolves `'xstate'` imports in the loaded file to the matching one, so the project can have either version installed.

Record the baseline before `migrate` rewrites the file:

```bash
npx @xstate/codemod baseline src/checkout.ts --out .xstate-migrate/checkout.json
npx @xstate/codemod migrate src/checkout.ts
# fix the reported manual sites
npx @xstate/codemod verify --baseline .xstate-migrate/checkout.json src/checkout.ts
```

When both versions exist as separate files, `verify v5-file v6-file` records the baseline and replays it in one run.

The loaded module must export the machine. `--export name` selects an export. Otherwise the commands use the `default` export, then the first export that is actor logic. When the module exports more than one machine and `--export` is not passed, the baseline's `notes` and the text output name the exports and the one used.

#### Sequences

Sequences come from the v5 machine's shortest paths, its simple paths, and seeded random walks. Random walks also advance a simulated clock to the next pending timer, so they cover delayed transitions. `--walks` (default `25`), `--steps` (default `12`), and `--seed` (default `1`) control the walks. `--max-sequences` (default `200`) caps the total. Simple paths grow quickly with payload cases and parallel states; when `baseline` fails with `CHILD_TIMEOUT`, pass `--no-simple-paths` to skip them. The baseline stores the setting as `simplePaths: false` in `options`.

While an actor runs, in both versions, `Date.now()` returns `1700000000000` plus the simulated clock's time, `performance.now()` returns the simulated clock's time, and `Math.random()` returns values from a generator seeded by `--seed` and the sequence index. A machine that stores these values in `context` records the same values under v5 and v6. `new Date()` without arguments still reads the real clock.

Events are sent as `{ type }` unless an events file supplies payloads. Pass `--events events.json`, an object that maps each event type to a list of payloads:

```json
{ "ADD_ITEM": [{ "type": "ADD_ITEM", "sku": "A1" }, { "type": "ADD_ITEM", "sku": "B2" }] }
```

Event types without cases are listed in the report under `eventsWithoutCases`. When a guard throws because an event has no payload, the graph traversal that hit it is dropped and the event is left out of the random walks that reach it; each such case is listed under `generationErrors`. Add payload cases for those events to cover the transitions behind them. A graph traversal that hits its limit, usually because `context` changes on every step, is also listed there; random walks still cover those paths.

#### Trace

The baseline records, for the state after start and after each step:

- `value`, `context`, `status`, `output`, and `error`
- `processed`: every event the root actor processed during the step, in order, including raised, delayed, and done events
- `children`: the live child actors, by id and source
- `sent`: events sent to other actors, with the target id and delay
- `emitted`: events emitted with `emit`
- `actions`: custom actions run, by type and params

Before comparison, events are normalized: suffixed v5 lifecycle event types such as `xstate.done.actor.<id>` become the v6 category types with their `actorId`, `stateId`, or `delay` fields, `xstate.init` is dropped, `sessionId` fields are removed, and generated child ids are replaced by `(anon)`. Functions and symbols in `context` and `output` are replaced by markers and counted under `nonSerializable`.

`verify` compares every field except `actions` by default. `--compare +actions` adds it. Inline v6 actions have no stable type, so `actions` differ after most migrations. When both versions end a step with `status: 'error'`, only `status` and `error` are compared for that step, because a v6 errored snapshot has no `value`. For each sequence, the first mismatching field at a step is reported as one diff. An unclassified diff ends that sequence. A classified diff is recorded and the comparison continues, so an intentional difference cannot hide a later one.

#### Stubs

Invoked and spawned actors that are referenced by name are replaced by stubs. A stub defaults to `"pending"`, a promise that never settles. Pass `--stubs stubs.json` to script outcomes and delays:

```json
{
  "actors": { "fetchUser": { "done": { "id": 1 } }, "saveOrder": { "error": "boom" }, "poll": "pending" },
  "delays": { "RETRY": 100 }
}
```

`done` resolves with the given output, and `error` rejects with the given value. `{}` resolves with `undefined`, and `{ "done": null }` resolves with `null`. `delays` sets named delays on both versions.

A baseline records one outcome per actor. To cover both the `onDone` and `onError` paths, record a second baseline with a different `--stubs` file.

#### Input

Pass `--input input.json` when the machine reads `input`. The file's JSON value is passed as `createActor(logic, { input })` in both versions. `baseline` stores the input in the baseline file, and `verify --baseline` uses it unless `--input` is passed.

When the machine errors at start, `baseline` and `verify` print `start: machine errored at start: <error>`, and `baseline --json` reports the message as `startError`. A machine that builds `context` from `input` errors this way when no input is passed.

#### Results

`verify` exits with one of these codes:

| Code | Meaning |
| --- | --- |
| `0` | Equivalent. Every diff, if any, matched an intentional delta. |
| `1` | Usage error. |
| `3` | Diverged. At least one diff is `unclassified`. |
| `4` | A module failed to load or run. `error` has the phase (`baseline` or `replay`), a code such as `EXPORT_NOT_FOUND`, and the message. |

The default output is a summary and the first five unclassified diffs. `--json` prints the full report. Each entry in `diffs` has the sequence id, the step, the `field`, the v5 value as `expected`, the v6 value as `actual`, a `witness` (the events and clock advances that reproduce the step), and a `classification`. A `status` diff where either side errored also has a `detail` with the error message of each errored side.

A diff that matches a known v6 change is classified with a rule instead of `unclassified`:

| Rule | Diff |
| --- | --- |
| `anonymous-child-id` | Child or send-target ids that differ only by a generated suffix. |
| `error-string-shape` | Error strings with the same message after the prefix is removed. |
| `context-reference` | `context` that is equal after removing actor-reference keys (`@actor`). |
| `done-event-session` | Processed events that are equal after dropping `sessionId`. |
| `final-state-output` | `output` that is undefined in v5 and set in v6, because v6 uses a top-level final state's `output` when the root has none (see [Machine output](#machine-output)). |
| `root-send-parent` | `status` and `error` where v5 errored with `Unable to send event to actor '#_parent'` and v6 did not, because v6 makes a send to a missing parent a dead letter (see [Sending to a missing target](#sending-to-a-missing-target)). Later fields of that step, such as `value`, can still differ. |

Fix the v6 code for each unclassified diff. Do not edit the baseline.

#### Limits

- Actor logic written inline in `invoke.src` or `spawn` cannot be stubbed. It runs for real in both versions, and its source is listed under `unstubbed`.
- Actions run for real. Side effects inside them, such as network requests or writes, happen during `baseline` and `verify`.
- `actions` are not compared unless `--compare +actions` is passed. v6 records an `emit` as an action named after the emitted event, so `+actions` reports a diff on every emitting step.
- Random walks advance the simulated clock to the next pending timer only. The v6 clock also fires timers scheduled during a jump and the v5 clock does not, so a longer jump would diverge on clock behavior alone.
- An equivalent result covers the generated sequences only. Behavior that needs an event payload or actor outcome missing from the events and stubs files is not exercised.
- A transition that reenters its own parallel region reports a `value` diff that is not classified. v5 reset the sibling regions and v6 leaves them in place (see "Transitions inside parallel regions"). Confirm that the v6 value is the intended one, or add explicit targets for the siblings.
- A machine whose eventless transitions never settle makes `baseline` fail with `CHILD_CRASH` and an out-of-memory message, because v5 has no microstep limit. v6 ends the actor with `InfiniteTransitionError` instead. Fix the loop in the v5 machine before recording a baseline.

### Running v5 and v6 side by side

Install v6 under an npm alias next to v5:

```bash
npm install xstate-v6@npm:xstate@beta
```

`package.json` then lists `"xstate-v6": "npm:xstate@^6.0.0-beta.<n>"` next to `"xstate"`. Import each version by its package name:

```ts
import { createMachine as createV5Machine } from 'xstate';
import { createMachine } from 'xstate-v6';
```

Migrate one file at a time: run the codemod on it, finish the manual changes, then change its `'xstate'` imports to `'xstate-v6'`. `verify` resolves `'xstate'`, `'xstate/*'`, `'xstate-v6'`, and `'xstate-v6/*'` imports in the migrated file to its own XState v6, so it works before or after the import change. When no v5 imports remain, remove the alias and install `xstate@beta` as `xstate`.

---

## 28. Leftover v5 keys

`createMachine(...)` and `setup(...).createMachine(...)` check hand-written configs for v5 keys that v6 would otherwise ignore or misread, and `createActor(...)` checks its options. The checks run in every build. Machines built with `machineFromJSON(...)` or `createMachineFromSCXML(...)` are not checked.

These keys throw an error:

| v5 key | Where | v6 replacement |
| --- | --- | --- |
| `cond` | transition object | inline transition function; return `undefined` to reject the event |
| `guard` | transition object | inline transition function; call named guards with `guards.name(...)` |
| `actions` | transition object | inline transition function `(args, enq) => { ... }`; call named actions with `enq(actions.name, params)` |
| string or array `entry` / `exit` | state node | a single inline function `(args, enq) => { ... }` |
| `types` | machine config | `schemas` (or `setup({ schemas })`) |
| `tsTypes` | machine config | `schemas` (typegen was removed) |
| `schema` | machine config | `schemas` |
| `services` | machine config | `actors` (or `setup({ actors })`) |
| `activities` | machine config or state node | `invoke` |
| `devTools` | machine config | the `inspect` option on `createActor(...)` |
| second argument | `createMachine(config, implementations)` | `setup({ actions, guards, actors, delays })` or `machine.provide({ ... })` |
| `systemId` | `createActor` options | `registryKey` |
| `state` | `createActor` options | `restoreActor(logic, snapshot)` from `xstate/persist` |
| `devTools` | `createActor` options | `inspect` |
| `parent` | `createActor` options | `invoke`, `spawn` or `enq.spawn` |
| `deferEvents`, `execute` | `createActor` options | removed |

`createActor(...)` also throws on any option it does not read, and the message lists the supported options:

```
Unknown actor option "inptu". Supported options: clock, logger, syncSnapshot, id, registryKey, input, simulate, src, inspect, onRejectedEvent, onUnhandledEvent.
```

These keys change nothing in v6. Development builds log a warning:

| v5 key | v6 replacement |
| --- | --- |
| `predictableActionArguments` | removed; effects always run in order |
| `preserveActionOrder` | removed; effects always run in order |
| `strict` | removed |

## 29. Names changed during the v6 prereleases

Code written against a v6 alpha uses names that changed before the beta. The old names are not kept as aliases.

| v6 alpha                                                     | v6 beta                                                  |
| ------------------------------------------------------------ | -------------------------------------------------------- |
| `@xstate.init` event                                         | `xstate.init`                                            |
| `(machine).x` implicit state ids, `0.(machine).x` invoke ids | `x` (or `<machineId>.x`), `x:0`; see [Renamed members](#renamed-members-and-identifiers) |
| `@xstate.stop` event                                         | `xstate.stop` (the stop-child effect stays `@xstate.stop`) |
| `xstate.timeout` event                                       | `xstate.timeout.state`                                   |
| `xstate.system.cancelEffect`, `xstate.logic.cleanup` effects | `@xstate.cancelEffect`, `@xstate.cleanup`                |
| `xstate.logic.effect`, `xstate.log` system effects           | `@xstate.effect`, `@xstate.log`                          |
| suffixed `xstate.done.actor.<id>` etc. descriptors           | category types with `matches` (see [Internal lifecycle events](#internal-lifecycle-events)) |
| `{ xstate$type: 'actorRef', id, address, src }`              | `{ '@actor': address }` (`SerializedActorRef`; `$actor` in 6.0.0-beta.1) |
| persisted timer `startedAt`                                  | `scheduledAt`                                            |
| `snapshot.timers` record keyed by generated ids (`xstate.after.<delay>.<stateId>`, `xstate.timeout.state.<stateId>`, `xstate.timer.auto.<n>`) | list; built-in timers have no `id`, delayed sends without an `id` carry `seq` |
| `scheduleTimer(source, id, delay)`, `cancelTimer(source, id)`, `{ type: 'xstate.timer', id }` | `scheduleTimer(source, timer, delay)`, `cancelTimer(source, timer)`, `{ type: 'xstate.timer', ...timer }` (`TimerKey`) |
| system snapshot `timers` record, `SystemTimer.id` | list; `SystemTimer.event` is the firing input |
| persisted top-level `version`                                | `machine.version`                                        |
| system snapshot numeric `incarnation`, `SystemActorState.logic` | string `incarnation`, `src`                           |
| `serializeMachine`, `createMachineFromConfig`                | `machineToJSON`, `machineFromJSON`                       |
| `createLogic`, `Logic*` types                                | `createStepLogic`, `Step*` types                         |
| `EffectDescriptor`, `getEffectDescriptor`                    | `ExecutableEffectDescriptor`, `describeExecutableEffect` |
| `checkStateIn(snapshot, '#id')`                              | `snapshot.matches('#id')`                                |
| state node `contextSchema`                                   | state node `schemas: { context }`                        |
| `listenerLogic`, `subscriptionLogic`                         | `createListenerLogic()`, `createSubscriptionLogic()`     |
| `@xstate/effect` `fromEffect`, `fromEffectStream`, `fromEffectEventStream` | `createEffectLogic`, `createEffectStreamLogic`, `createEffectEventStreamLogic` |
| `@xstate/test` `createFailureDatabase`, `FailureDatabaseOptions` | `createTestFailureStore`, `TestFailureStoreOptions`  |
| `@xstate/test` `serializeTestSuite`, `ModelTestFailure`      | `testSuiteToJSON`, `ModelTestFailureError`               |

The old persisted shapes are not read on restore. Convert or discard alpha snapshots that contain `xstate$type` actor refs or `startedAt` timers before restoring them.

---

## 30. Runtime behavior changes

The changes in this section compile without type errors. Most of them also run without a thrown error or a warning. Check each one against machines that use the feature.

### Promises returned from actions

A function queued with `enq(fn)` that returns a promise now has that promise observed. If it rejects, the error is handled like an error thrown by the action: the nearest state `onError` handles it, or the actor's status becomes `'error'`. In v5, the returned promise was ignored.

An arrow function with an expression body returns its promise:

```ts
on: {
  SAVE: (_, enq) => {
    enq(() => api.track('save')); // returns the promise from api.track
  }
}
```

If `api.track` rejects, the actor errors. To keep a fire-and-forget call, catch the rejection in the action, or use a block body that returns nothing:

```ts
enq(() => {
  api.track('save').catch(() => {});
});
```

To handle the failure in the machine, add `onError` to the state, or run the call in a `createAsyncLogic` actor.

### Parallel regions

Some transitions in parallel states exit fewer states than in v5. Entry and exit actions and the resulting state value can differ for the same events.

- A non-reentering transition defined on the parallel state whose targets all belong to one region limits exits to that region. In v5, sibling regions were also exited and reset to their initial states.
- A transition from one region to a target in another exits and reenters their common parallel state. Untargeted regions restart at their initial states. See the [before-and-after examples](parallel-states.md#transitions-between-regions) for coordinating regions while preserving their active states.
- A `reenter: true` transition defined on one region that targets its descendant reenters that region. Sibling regions stay active.
- A transition from a final state yields to a conflicting transition from a sibling region that is still active.

```ts
const machine = createMachine({
  id: 'p',
  type: 'parallel',
  on: {
    ARCHIVE: { target: '#p.phase.archive' }
  },
  states: {
    phase: { initial: 'inquiry', states: { inquiry: {}, archive: {} } },
    mode: { initial: 'new', states: { new: {}, edit: {} } }
  }
});
// v5: ARCHIVE from { phase: 'inquiry', mode: 'edit' } → { phase: 'archive', mode: 'new' }
// v6: ARCHIVE from { phase: 'inquiry', mode: 'edit' } → { phase: 'archive', mode: 'edit' }
```

### Final states are inert

A state with `type: 'final'` takes no transitions and does not start its invoked actors. This includes final states inside parallel regions. In v5, a final state inside a parallel region still took transitions and started its invoked actors. In development, `createMachine` warns when a final state declares `on`, `after` or `invoke`. Move those to a non-final state.

### Completed children are removed

A child actor is removed from `snapshot.children` after its `xstate.done.actor` or `xstate.error.actor` event is processed. It is also unregistered from the actor system. In v5, the child stayed in `snapshot.children` until the state that invoked it was exited or the child was stopped. Read the child's output or error from the event:

```ts
invoke: {
  id: 'job',
  src: 'job',
  onDone: ({ event }) => ({ context: { result: event.output } })
}
```

### Machine output from a final state

When the root state does not define `output`, reaching a top-level final state sets `snapshot.output` to that final state's `output`. In v5, `snapshot.output` was `undefined` unless the root defined `output`.

### Actor ids

- The root actor's `id` is the machine `id` when the machine has one. In v5, the root actor's `id` was its `sessionId`, such as `x:0`, unless `createActor` received an `id` option.
- A child spawned without an `id` from a registered source gets the id `<sourceKey>:<n>`, counted per parent, such as `worker:0`. A child spawned from inline logic without an `id` gets `x:<n>`.
- Implicit state and invoke ids are listed in [Renamed members and identifiers](#renamed-members-and-identifiers).

Logs, inspection consumers, and code that keys data by actor id see the new values.

### Duplicate child ids

Spawning or invoking a child with an explicit `id` that a running sibling already has errors the parent actor:

```
Cannot spawn child actor with id 'w': the id is already in use by another child of 'checkout'. Stop the existing child before reusing its id.
```

In v5, a second actor started with the same id. Stop the existing child before reusing its id, or give each child a distinct id.

### Actors are single-use

Calling `start()` after `stop()` throws in all builds:

```
Actor checkout was stopped and cannot be restarted. Create a new actor with createActor().
```

In v5, the call did nothing. Calling `start()` on a running, done, or errored actor is still a no-op. Create a new actor with `createActor()` instead of restarting a stopped one. This affects code that creates an actor once, starts it in a React effect, and stops it in the effect's cleanup: React Strict Mode runs the effect, the cleanup, and the effect again. The `@xstate/react` hooks handle this case.

### Microstep limit

The number of microsteps one event may take is unbounded by default, as in v5. In development builds, a macrostep that passes 1000 microsteps logs a warning once per machine. Set `createMachine({ options: { maxIterations } })` to turn a runaway cycle of eventless transitions or raised events into an `InfiniteTransitionError` instead of a hang.

### Delay names

An `after` key that is neither a declared delay name nor a valid duration errors the actor:

```
Invalid delay "retryDelya": not a configured delay name or a valid duration string (e.g. "500ms", "1.5s", "PT1M30S").
```

In v5, an undeclared delay name resolved to `undefined`, and the delayed transition fired immediately. When delays are declared in `setup({ delays })` or `createMachine({ delays })`, an undeclared name is also a type error.

---

## Migration checklist

- [ ] Record a behavior baseline for each machine file with `xstate-codemod baseline` (§27)
- [ ] Run `xstate-codemod migrate --dry`, apply it, and migrate the APIs it reports by hand (§27)
- [ ] Run `xstate-codemod verify --baseline` on each migrated file and fix every unclassified diff (§27)
- [ ] Replace every `assign({...})` with an inline function returning a shallow `{ context: {...} }` patch
- [ ] Replace every `raise`, `sendTo`, `sendParent`, `forwardTo`, `emit`, `log`, `cancel`, `spawnChild`, `stopChild` with the corresponding `enq.*` call
- [ ] Replace `enqueueActions(...)` with a regular inline `(args, enq) => { ... }` function
- [ ] Replace `and`/`or`/`not` guard combinators with plain JS inside the guard or inline transition function
- [ ] Replace `stateIn(pattern)` with `matchesState(pattern, value)` using the transition arguments. Convert `#id` patterns to state paths.
- [ ] Replace `interpret(machine)` with `createActor(machine)`; remove `Interpreter` type imports
- [ ] Replace `fromPromise(...)` with `createAsyncLogic({ run: ... })`
- [ ] Replace `types: {} as { ... }` with `schemas: { ... }` (Zod / Standard Schema)
- [ ] If you used `events` as a **union**, restructure to a **map keyed by type**
- [ ] Move implementations passed as the second argument of `createMachine(config, implementations)` (deprecated in v5) into `setup({ ... })`, the `createMachine({ ... })` config, or `machine.provide({ ... })` (§4). v6's `createMachine` takes one argument and throws when it receives a second one
- [ ] Audit `invoke.src` references - `src` may be a logic object, a registered name, or a resolver function
- [ ] Drop dependencies on `@xstate/immer` and `@xstate/inspect`; update inspection to `actor.subscribe`, the `inspect` option, or `@statelyai/sdk/inspect`
- [ ] Remove imports of `GuardArgs`, `GuardPredicate`, `Inspected*Event`, `PromiseActorLogic`, and `fromPromise` (use `createAsyncLogic`), and update the type arguments of any `SetupReturn<...>` annotation (§16)
- [ ] Drain/migrate any v5 persisted snapshots - the v6 snapshot shape is not binary-compatible
- [ ] Check that persisted `context` holds only JSON values; development builds warn on functions, symbols, `BigInt`, `Map`, `Set`, cycles, `NaN`, and `Infinity`
- [ ] Remove `tsTypes` and generated `*.typegen.ts` files
- [ ] Replace transition arrays in `on` and `always` with one transition function
- [ ] Rename `machine.implementations` to `machine.sources` and `snapshot._nodes` to `snapshot.nodes`; replace `spawn('name')` in `context` factories with `spawn(actors.name)`
- [ ] Check for optional children before `enq.sendTo`, or report `missingTarget` dead letters from `onRejectedEvent`
- [ ] Replace suffixed lifecycle event types (`xstate.done.actor.<id>`, `xstate.after.<delay>.<id>`, `xstate.done.state.<id>`) in `on` keys and `event.type` checks with category types and `matches`
- [ ] Update inspection consumers to `@xstate.actor` and `@xstate.transition`
- [ ] Review React components that pass a different machine on later renders; use `input`, `machine.provide()`, or a `key` (§18)
- [ ] Review each item in [§30](#30-runtime-behavior-changes): promises returned from actions, parallel regions, final states, completed children, final-state output, actor ids, duplicate child ids, restarting stopped actors, and delay names
- [ ] Run `pnpm typecheck` and `pnpm test` to surface remaining issues

---

## Worked example: a small machine

```ts
// v5
import { createMachine, createActor, assign, raise } from 'xstate';

const machine = createMachine({
  types: {} as {
    context: { count: number };
    events: { type: 'INC' } | { type: 'RESET' } | { type: 'DONE' };
  },
  context: { count: 0 },
  initial: 'idle',
  states: {
    idle: {
      on: {
        INC: {
          actions: assign(({ context }) => ({ count: context.count + 1 })),
          target: 'idle'
        },
        RESET: {
          actions: [assign({ count: 0 }), raise({ type: 'DONE' })]
        },
        DONE: 'finished'
      }
    },
    finished: { type: 'final' }
  }
});
```

```ts
// v6
import { z } from 'zod';
import { createMachine, createActor } from 'xstate';

const machine = createMachine({
  schemas: {
    context: z.object({ count: z.number() }),
    events: {
      INC: z.object({}),
      RESET: z.object({}),
      DONE: z.object({})
    }
  },
  context: { count: 0 },
  initial: 'idle',
  states: {
    idle: {
      on: {
        INC: ({ context }) => ({
          context: { count: context.count + 1 }
        }),
        RESET: ({ context }, enq) => {
          enq.raise({ type: 'DONE' });
          return { context: { count: 0 } };
        },
        DONE: { target: 'finished' }
      }
    },
    finished: { type: 'final' }
  }
});

const actor = createActor(machine).start();
actor.trigger.INC();
actor.trigger.RESET();
```
