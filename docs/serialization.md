---
title: Serialization
description: Treat machine definitions as data.
---

A machine definition can be represented as data. Serialize it to JSON, store or send it, and build a running machine from it again.

Call `machineToJSON(machine)` to get the JSON-serializable definition.

```ts
const json = machineToJSON(machine);
localStorage.setItem('checkout-definition', JSON.stringify(json));
```

`machineToJSON()` never throws. Values that cannot be represented as data are handled explicitly: inline functions become code expressions, and runtime-only values are omitted.

Serialize a config that was never passed to `createMachine()` with `machineConfigToJSON(config)`.

Use machine-as-data for cases such as:

- storing machine definitions in a database and loading them per tenant
- editing machines in a visual editor and sending the definition over the wire
- importing definitions produced by another tool or another language

## What survives serialization

Call `getMachineSerializationDiagnostics(machine)` before exporting a code-authored machine when omitted values would matter to a tool. This experimental preflight reports JSON Pointer paths for omitted runtime values, code expressions needing an evaluator, and source implementations that must be supplied again. It does not call function values, prove behavioral equivalence or validate every required runtime binding.

States, transitions, targets, serialized action objects, guard references, string actor `src` names, `after` delays, `onDone`, `timeout`/`onTimeout`, `meta`, `description`, `tags`, `output`, `context` values, internal event names (from `schemas.internalEvents`, as a top-level `internalEvents` array), `version`, `options`, and JSON-safe data within supported config fields all survive.

Inline functions become code expressions:

```ts
{
  "@code": "({ context }) => ({ target: 'done' })",
  "@lang": "ts"
}
```

You can serialize a transition function on its own or in the `to` field of a transition object. Fields such as `matches`, `description` and `meta` stay as data. A transition with `to` cannot also specify `actions` or `reject`.

For both forms, the evaluator receives `value`, `output`, `parent`, `system` and `enq` in `scope`. A transition can return its own `input`. Otherwise, the machine uses the transition object's `input` if present.

A definition is fully portable when it contains no `@code` expressions. A code expression is text, so a revived machine only runs it when you supply an evaluator.

These values are omitted rather than serialized:

- actor logic objects, including inline `invoke.src` logic (the whole `invoke` is dropped when its `src` cannot be named)
- runtime schemas such as Zod schemas in `schemas`
- `schemas.internalEvents` declarations; restore those schemas when reviving if runtime validation is needed
- root `actions`, `guards`, `actors` and `delays` sources that are functions
- `undefined` object properties and array entries; omitted array entries shift later indexes
- class instances, `Date`s, `bigint` and `symbol` values, including inside arrays

> **Warning:** Named source keys are not preserved when their values are functions. The definition records where a source is _used_ (`invoke: { src: 'worker' }`, `guard: { type: 'canFinish' }`), and you supply the implementations when reviving.

## Reviving a machine

`machineFromJSON(json, sources?)` builds a machine from a plain JSON definition.

```ts
import { machineFromJSON, type MachineJSON } from 'xstate';

const definition: MachineJSON = {
  id: 'job',
  initial: 'idle',
  version: '1.0.0',
  states: {
    idle: { on: { START: { target: 'running' } } },
    running: {
      entry: [{ type: '@xstate.raise', event: { type: 'kick' } }],
      invoke: { src: 'worker', onDone: { target: 'done' } },
      on: {
        kick: [
          { target: 'done', guard: { type: 'canFinish', params: { limit: 3 } } }
        ]
      },
      after: { 1000: { target: 'done' } }
    },
    done: { type: 'final', output: { ok: true } }
  }
};

const machine = machineFromJSON(definition, {
  actors: { worker: workerLogic },
  guards: { canFinish: ({ context }, params) => context.retries < params.limit }
});
```

The second argument supplies the runtime sources the definition refers to: `actions`, `guards`, `actors`, `delays`, and `evaluators` for code expressions. Invokes keep their string `src` names, so a machine built this way can be cloned with different actors through [`provide()`](setup-and-provide.md), including when restoring its children. Deserialization still requires an implementation for every referenced actor; provide the initial implementations in the second argument, then override them by name.

Use these object forms for built-in actions in JSON:

| Action type | Fields |
| --- | --- |
| `@xstate.raise` | `event`, optional `id` and `delay` |
| `@xstate.emit` | `event` |
| `@xstate.assign` | `context` |
| `@xstate.cancel` | `id` |
| `@xstate.log` | `args` |

Custom actions use `{ type, params }` and resolve against the `actions` sources. Guards use `{ type, params? }` and resolve against `guards`. The runtime passes the transition arguments first and the declared parameters second. In a code-authored transition, the caller supplies the guard arguments.

The built-in guard `{ type: '@xstate.not', params: { guard } }` negates a guard reference or expression. The built-in guard `{ type: '@xstate.stateIn', params: { stateId: '#id' } }` checks whether that node is active, like `snapshot.matches('#id')`. The prefixes `xstate.` and `@xstate.` are reserved in source names and in JSON action, guard, and delay names.

Machines built from JSON round-trip losslessly. The loader copies the definition, and each serialization returns a fresh copy. Mutating either copy does not change the machine.

```ts
const revived = machineFromJSON(
  JSON.parse(JSON.stringify(machineToJSON(machine)))
);
```

`machineFromJSON()` validates the definition as it builds. Illegal definitions (a history state without a target, a transition whose target set is not a legal configuration) throw with the JSON path of the offending node.

Some v6 features have no JSON representation yet: state `input`, `enq.listen`/`enq.subscribeTo`, and `choice` functions. Definitions that rely on them are not fully portable.

## TypeScript

`MachineJSON` types a machine definition; `StateNodeJSON`, `TransitionJSON`, `ActionJSON`, `GuardJSON` and `InvokeJSON` type its parts. `CodeExpression` types a `@code` object.

`machineFromJSON()` returns `AnyStateMachine`. A definition loaded at runtime has no static context or event types, so validate persisted data and narrow events with schemas where it matters.

## Serialization cheatsheet

```ts
const json = machineToJSON(machine);
const definitionJSON = machineConfigToJSON(config);

const machine = machineFromJSON(JSON.parse(stored), {
  actions: { track },
  guards: { canFinish },
  actors: { worker: workerLogic }
});
```

## Loading and validation

The loader rejects unknown structural keys, string transition shorthand, missing initial states, unresolved nested guard references, and cyclic `@xstate.not` definitions. Use transition objects such as `{ target: 'done' }`. Evaluator errors include the path of the failing expression. Expressions inside nested final output are evaluated recursively.

JSON action lists execute in order. Later expressions observe context assigned by earlier actions. Assignments merge context shallowly; explicitly spread nested objects to preserve their other properties. Custom action implementations receive only their declared `params`, run as effects, and their return values are ignored. Use `@xstate.assign` to update context.

When a JSON transition declares both `context` and `actions`, the actions read the explicit context values before applying their own updates. If an action writes the same key, its value takes precedence.

JSON `schemas` describe data; they do not automatically validate it. Supply runtime Standard Schemas through `sources.schemas` and an actor logic validator through `sources.validator`, as with `setup({ schemas, validator })`. Restored code evaluators receive those runtime sources, including actions, guards, actors, and delays.

## Rejection branches

A transition can use `reject: [{ type: "email.required" }]` as its outcome. A passing `guard` consumes the event with those reasons; a failing guard allows the next branch or parent fallback. Rejection payloads support value expressions. See [rejections](rejections.md#json-definitions).
