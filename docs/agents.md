---
title: Agent guide
description: Author, inspect and test XState with the installed version's contracts.
---

Read this page from the installed package, usually `node_modules/xstate/docs/agents.md`.
`docs/index.md` identifies the exact version. `docs/api-stability.json` classifies
exports from that source tree. Prefer these files over examples for another major
version. Install framework and integration packages from the same release family.

## Author v6 machines

- Declare contracts under `schemas`, using `types<T>()` for TypeScript-only
  inference. To check values at runtime, supply Standard Schemas and
  enable `standardSchemaValidator()` from `xstate/validation`. See [runtime validation](typescript.md#runtime-validation).
- Use `{ target: 'next' }` for a static transition. Use one synchronous function
  for a conditional transition; return `undefined` before any enqueue call to
  refuse the event. String transitions and transition arrays are not v6 authoring
  syntax. See [transitions](transitions.md).
- List the supported event keys under `on`. When several events share an
  update, call a shared helper inside each handler. Keep the event names
  and target literals in the machine definition.
- Return a shallow `{ context: { field: value } }` patch. Keep I/O, time reads,
  randomness and external mutation outside transition calculation. Queue effects
  with `enq`, or invoke actor logic for asynchronous work.
- Put transient data in [state input](state-input.md) when it belongs to the
  active state. Use [typestates](typestates.md) to refine root context. State input
  is removed on exit; root context survives state changes.
- Invoke for work owned by a state's lifetime; spawn for actors with an explicit
  longer lifetime. Stop, cancellation and service failure need tests.
- Keep target literals visible when visual inspection matters. A graph is not
  complete when `analysis.transitionTargetsComplete` is false. Read its
  diagnostics rather than guessing the missing destinations.
- Before exporting code-authored definitions, inspect
  `getMachineSerializationDiagnostics(machine)`. Serialization can omit inline
  actors and runtime schemas. Code expressions need explicit evaluators and
  dependencies; JSON conversion does not preserve arbitrary closures.

Use `machineToJSON`, `machineConfigToJSON` and `machineFromJSON` for definitions.
Use `getPersistedSnapshot` and the [persistence guide](persistence.md) for running
state. A definition and a checkpoint are different artifacts. Do not restore old
snapshots without checking their version and migration requirements.

## Choose a verification method

| Question | What to run | What to check |
| --- | --- | --- |
| Does a guard refuse this payload? | [Pure transition](testing.md#pure-transitions) | Compare the resulting state, context, and effects for allowed and refused events. |
| Does leaving a state cancel its request? | [Actor test](cancellation.md) | Send the exit event while the child is active. Check its abort signal and the parent state. |
| Can a user reach a state in a JSON definition? | `xstate test machine.json checks.json` | Supply the event payloads and the target state ID under `reachable`. |
| Will a checkpoint resume correctly? | [Persistence round-trip](testing.md#persistence-round-trips) | Save, restore into a new actor, send the next event, and check the result. |

## Local JSON operations

The core CLI's agent commands return one JSON object with `schemaVersion`,
`xstateVersion`, `command`, `ok` and either `result` or `error`. Failures exit with
status 1. `--json` is accepted; JSON is also the default for these commands.
No command installs packages, imports application modules, executes code
expressions or runs external effects. `migrate` remains a separate source
transformation command that delegates to the codemod package.

To migrate a v5 machine file, use the `@xstate/codemod` loop. Run
`xstate-codemod baseline <file>` before editing, then
`xstate-codemod migrate <file> --json`. Exit code 2 means the report's
`manualSites` need manual changes. Then run
`xstate-codemod verify --baseline <baseline.json> <file> --json`. It exits with
0 when the v6 behavior matches the v5 trace, 3 when a diff is unclassified, 4 when
a module fails to load or run, and 1 on a usage error. See
[the migration guide](xstate-v5-to-v6.md#27-codemod-and-side-by-side-installs).

| Command | Contract |
| --- | --- |
| `xstate docs` | Locate installed documentation and read export stability. |
| `xstate inspect machine.json` | Inspect a data-only definition and static graph completeness. |
| `xstate validate machine.json` | Check definition structure. This does not validate runtime event payloads. |
| `xstate simulate machine.json events.json` | Calculate stable snapshots and describe effects without executing them. |
| `xstate test machine.json checks.json` | Explore supplied or schema-generated event representatives and check stable-state safety and reachability assertions. |
| `xstate replay machine.json fixture.json` | Replay a counterexample against the same definition and XState version. |
| `xstate diff before.json after.json` | Report structural JSON changes. Compatibility is explicitly `notChecked`. |

These commands accept JSON definitions, not TypeScript source files. Definitions
with `@code` expressions return `EVALUATOR_REQUIRED` and their JSON Pointer paths.
Definitions requiring custom runtime implementations must use the library with
explicit sources instead. The CLI never fills missing implementations with stubs.

For example, save this as `machine.json`:

```json
{
  "id": "review",
  "initial": "pending",
  "states": {
    "pending": {
      "on": {
        "APPROVE": { "target": "approved" },
        "REJECT": { "target": "rejected" }
      }
    },
    "approved": { "type": "final" },
    "rejected": { "type": "final" }
  }
}
```

An events file is an array such as `[{ "type": "APPROVE" }]`, or an object
`{ "events": [...], "input": ... }` when startup input is required.

A checks file supplies event representatives and at least one assertion:

```json
{
  "events": [{ "type": "APPROVE" }],
  "never": ["#review.rejected"],
  "reachable": ["#review.approved"],
  "limit": 1000
}
```

`never` and `reachable` use existing state IDs prefixed with `#`. Coverage is
relative to the supplied event representatives and stable macrostep snapshots.
The example's event array excludes `REJECT`; it makes no assertion about runs
that send it. An event map instead augments the machine's default cases,
including unconfigured payload-free events and synthetic actor/timer events;
see [event cases](model-based-testing.md).
The default traversal limit is 10,000. Exceeding a bound fails instead of reporting
success. A reachability failure means no supplied representative witnessed the
state, not that the state is proven unreachable.

### Generate examples from schemas

Add `generate` to the checks file to sample the JSON Schemas in
`machine.json`. The CLI uses `@statelyai/test/effect-schema` to generate the
examples. If your export omitted runtime schemas, add their JSON Schema
forms to the definition. Install the matching `@statelyai/test` beta, Effect 4, and fast-check 4
in the project where you run the CLI. The other modes need no generator
packages.

For example, add this event schema to the `review` definition.

```json
{
  "schemas": {
    "events": {
      "APPROVE": {
        "type": "object",
        "properties": { "level": { "type": "integer", "minimum": 1, "maximum": 3 } },
        "required": ["level"],
        "additionalProperties": false
      }
    }
  }
}
```

Save these checks and run `xstate test machine.json checks.json`.

```json
{
  "generate": { "seed": 42, "samplesPerEvent": 5 },
  "reachable": ["#review.approved"]
}
```

Event generation reads `schemas.events`. A wildcard schema supplies cases for
matching concrete event types in the machine. The graph also keeps its default
cases for concrete types without generated or explicit cases. To exercise a
wildcard transition, provide a matching concrete event type. Use an `events` map to
replace examples for individual types. To supply an explicit event array,
omit `generate`.

If `schemas.input` exists, the CLI samples one startup input. Set `input`
in the checks file to use a specific input instead. A successful result
includes `generation`, `representativeEvents`, and the input if present.
The seed defaults to 0 and must be a signed 32-bit integer.
`samplesPerEvent` defaults to 3 and accepts 1 through 100. Duplicate cases
are removed. The results cover the sampled examples and remain bounded by
the traversal limit.

The generator supports the JSON Schema constraints that Effect's importer
and the Effect Schema generator can translate, including common object,
array, literal, and numeric range schemas. The CLI uses Draft 7 by default
and recognizes a Draft 2020-12 `$schema`. It reports unsupported constraints
such as regular expression patterns. Supply explicit examples for those
event types. Type-only schemas cannot supply payload examples.

### Replay a failure

A forbidden-state failure contains `error.details.fixture`. Save that object and
pass it to `replay`. It includes the concrete events and input, so replay needs
no schema generator. Its definition hash and XState version prevent accidental
replay against another model. Replay reports a property violation again while the
same assertion still fails. These CLI fixtures are separate from `@statelyai/test`
fixtures. Use [model-based testing](model-based-testing.md) for PBT, payload
shrinking, service outcomes, concurrency testing and comparison with an actual
system under test.

## Repair and verify

Preserve the failing event sequence before editing. Reproduce it, make the
smallest behavior change, then replay it and run relevant tests. Check forbidden
behavior and resource cleanup as well as successful outcomes. A corrected type
error must also compile without suppressions or broad casts.

For a running agent, expose public event schemas and descriptions through a
host adapter. Type-only schemas do not describe runtime parameters. Recheck state
revision and host authorization when accepting a command. `snapshot.can(event)`
is advisory, and sending an event does not establish durable commit or completion.
Actor completion capability is distinct from idleness or waiting for input.

Keep sampled tests, bounded exploration and proof distinct. State the event
representatives, state abstraction, time and schedule assumptions, and limits
with the result. Experimental APIs may still change independently of the public
beta surface.
