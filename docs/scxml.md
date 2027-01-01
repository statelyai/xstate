---
title: SCXML
description: Create XState machines from SCXML documents.
---

> **Experimental:** `createMachineFromSCXML(...)` and `SCXMLConversionOptions` may change in a minor release.

Use `createMachineFromSCXML(...)` to create an XState machine from an [SCXML](https://www.w3.org/TR/scxml/) document.

Install the `@xstate/scxml` package alongside `xstate`. The XML parser is kept out of the `xstate` package.

```bash
npm i xstate@beta @xstate/scxml@beta
```

```ts
import { createActor } from 'xstate';
import { createMachineFromSCXML } from '@xstate/scxml';

const machine = createMachineFromSCXML(`
  <scxml xmlns="http://www.w3.org/2005/07/scxml"
    version="1.0"
    initial="idle">
    <state id="idle">
      <transition event="START" target="running" />
    </state>
    <state id="running" />
  </scxml>
`);

const actor = createActor(machine).start();
actor.send({ type: 'START' });
```

The returned value is an XState machine and can be passed to `createActor(...)`, `initialTransition(...)`, and other machine utilities.

> Only create machines from trusted SCXML. ECMAScript expressions and `<script>` elements execute JavaScript in the current environment.

## Compatibility with native XState

`@xstate/scxml` is experimental. `createMachineFromSCXML(...)` preserves SCXML transition rules that differ from native XState v6 machines.

| Behavior | Native `createMachine(...)` | `createMachineFromSCXML(...)` |
| --- | --- | --- |
| Reentry | Defaults to `reenter: false`. A transition to the source or its descendants generally preserves the source. | Targeted transitions default to `type="external"`. `type="internal"` preserves a compound source when all targets are its descendants. |
| Event descriptors | `"foo"` matches exactly. `"foo.*"` matches names such as `"foo.bar"`. | `event="foo"` matches both `foo` and `foo.bar`. |
| Competing handlers in one state | Exact handlers precede wildcards. More specific wildcard descriptors precede shorter ones. | The first enabled matching transition in document order wins, including prefix and wildcard matches. |
| Initial state | Compound states require an explicit `initial`. | Without `initial` or an `<initial>` element, a compound state enters its first child state in document order. |
| Execution errors | The nearest active `onError` can recover a failure. An unhandled failure errors the actor and stops its children. | Executable-content failures queue `error.execution` and stop the remaining content in that block. A failing `cond` evaluates to false and queues `error.execution`. |
| Undeliverable sends | Missing or stopped targets produce dead letters through `onRejectedEvent`. The sender stays active. | Invalid send targets or unsupported processor types raise `error.execution`. An unreachable SCXML session address raises `error.communication`. |

In both, a [transition between regions](parallel-states.md#transitions-between-regions) exits and reenters the common parallel state. Untargeted regions restart at their initial states.

Both use XState's macrostep bound, which is unbounded unless the machine sets `options.maxIterations`. Exceeding a set bound throws `InfiniteTransitionError`. SCXML does not prescribe a bound.

Imported machines finish all state exits before running selected transition content in document order, then enter states. Transition content sees context changes from exit handlers. The `In(...)` condition during transition content reflects the active states after exits and before entry. Initial and history-default transition content runs during entry, after the parent state's entry content.

A parallel state’s `done.state.<id>` event has no data payload. A compound state’s completion event carries its final state’s `<donedata>` in `_event.data`.

ECMAScript `<assign>` locations can use dot notation, bracket notation, or both. For example, if `scores` is `[0, 0]` and `index` is `1`, the first assignment updates `scores` to `[0, 5]`. The second reads that updated value.

```xml
<assign location="scores[index]" expr="5"/>
<assign location="user['score']" expr="scores[index]"/>
```

Declare the root data and create intermediate objects before assigning nested fields. Missing intermediate objects, inherited paths, getters that return an object the importer cannot copy, class instances with a custom `Symbol.toStringTag`, and writes to SCXML system variables raise `error.execution`. Use side-effect-free expressions in `<finalize>` because the importer evaluates assignments when checking guards and again when running the selected transition. The second evaluation runs after exit handlers, so a finalizer location or expression must not read data that those handlers change.

Assignments keep earlier XState snapshots unchanged for arrays and plain objects in the data model. This includes operators such as `++` and array methods such as `push()` in the location or expression. It does not include changes that a called function makes to its arguments, or changes to objects reached through `_event`. Make those changes in a `<script>`.

Do not change an array or object that a function or getter returns from its closure, as in `lookup().pop()`. The importer cannot copy it first. If an earlier snapshot contains that object, production builds change the earlier snapshot. Development builds [freeze snapshot context](./context.md), so array methods raise `error.execution` and operators such as `++` have no effect.

An expression that contains such an operator or array method runs on copies of the arrays and plain objects in every variable it mentions. Those objects are no longer `===` to references held outside the data model, by a class instance, or by a `Map`.

Store arrays and plain objects in the data model rather than class instances. An expression that changes a class instance or a built-in object such as a `Map` also changes it in earlier snapshots. A location that goes through a class instance, such as `box.x`, replaces the instance with a copy that has no private fields, so methods that read private fields then raise `error.execution`.

ECMAScript `<script>` elements can mutate declared arrays and plain objects. Those mutations preserve earlier XState snapshots, including shared references and cycles within the data model.

Both process enabled eventless transitions before queued internal events and finish the macrostep before the next external event. Leaving a state stops its invoked actors. Restoring history recreates those actors rather than resuming the stopped instances.

The [parallel states guide](parallel-states.md) describes native region preservation. The [lifecycle and errors guide](lifecycle-and-errors.md) describes native error recovery and dead letters.

## Supported execution profile

The importer evaluates ECMAScript expressions and `<script>` elements as JavaScript. It also handles null data model documents, including the `In(...)` condition. It does not provide an XPath data model engine.

The supported event processor is the SCXML Event I/O Processor, with nested SCXML invocations. The optional [Basic HTTP Event I/O Processor](https://www.w3.org/TR/scxml/#BasicHTTPEventProcessor) is not implemented. External data, scripts, and invoked documents require the synchronous resolver described below.

The test suite exercises SCION and W3C fixtures from `@scion-scxml/test-framework`, plus local fixture overrides. Passing that corpus is regression coverage, not a claim of full SCXML conformance. The package does not validate every SCXML document constraint.

## External resources

SCXML can reference external data, scripts, and invoked documents. Provide a synchronous `resolveResource` function to load those resources:

```ts
const machine = createMachineFromSCXML(source, {
  resolveResource: (src, kind) => {
    // kind is "data", "script", or "invoke".
    return resources[src];
  }
});
```

If an SCXML document references an external resource and no resolver is provided, machine creation throws an error identifying the resource kind and source.

## Machine JSON

`MachineJSON` cannot represent all SCXML executable content and transition rules. Use `machineFromJSON(...)` for serialized XState definitions and `createMachineFromSCXML(...)` for SCXML documents.

## Actor isolation and condition errors

Actors created from the same SCXML machine run independently. A failing `cond` raises `error.execution` while processing the event, even when the condition prevents state entry. Checking `snapshot.can(event)` does not queue an error for a later real event.
