# Conformance

The tests every implementation of XState runs: [Python](../python/), [C#](../csharp/), [Rust](../rust/) and any language that follows. Nothing in this folder belongs to one language. The files are data, and the expected results come from the JavaScript package, `xstate@6.0.0-beta.16`. See [IMPLEMENTATIONS.md](../IMPLEMENTATIONS.md) for the rules.

A test of how a statechart behaves goes here, so every implementation gets it. A test of one language's API, its actors, its persistence format or its error messages stays in that language's folder.

| Folder | Level | Holds | Run by |
| --- | --- | --- | --- |
| `tables/` | 1 | 110 rows of machine, start state, events and expected state | `python/tests/test_upstream.py`, `csharp/tests/XState.Tests/SharedConformanceTests.cs`, `rust/xstate/tests/upstream.rs` |
| `reference/` | 2 | 59 machines in XState's JSON format and 6,625 recorded steps, with the effects of each step | `python/tests/test_reference.py`, `csharp/tests/XState.Tests/SharedConformanceTests.cs`, `rust/xstate/tests/reference.rs` |
| `scxml/` | 3 | The script that fetches the pinned SCXML charts | `python/tests/test_scxml.py`, `rust/scxml/tests/scion.rs` |

The [Conformance workflow](../.github/workflows/conformance.yml) checks the files against the JavaScript package. A change in this folder also starts every language's workflow.

## `tables/`: transition tables

Each file holds the machine and the transition table of one `packages/core/test/*.test.ts` file. A row is `[source, start, events, expected]`: the start state as the original test wrote it, the complete start value it resolves to, comma-separated event types, and the expected result. A string result is a state the machine must be in (`snapshot.matches`), and an object is the exact state value.

An implementation loads the machine, puts it in the start value, sends the events and compares. `check.cjs` does the same with the JavaScript package:

```sh
XSTATE_JS=/tmp/reference/node_modules/xstate node conformance/tables/check.cjs
```

## `reference/`: the same JSON, the same steps

| File | Holds |
| --- | --- |
| `cases.json` | Machines in [XState's JSON format](../docs/serialization.md), each with a list of event types |
| `expected.json` | What the JavaScript package does with them: state value, context, status, output, tags and effects after every sequence of up to four events |
| `generate.cjs` | Writes `expected.json` from the JavaScript package, or checks it |

An implementation loads each definition through its JSON import, sends every sequence of events, and compares what it gets with `expected.json` after each step. The key of a step is its events joined by commas, and `""` is the initial state. Tags are sorted.

A case may list names under `sources`: `"sources": { "actions": ["log"], "actors": ["worker"] }`. The runner supplies an action that does nothing for each action name and a child that never finishes for each actor name. Effects are never run: what is compared is the request.

### Timers and children

An entry of a case's `events` is one of these. The walk keeps track of the timers that are set and not cancelled and of the children that are running, from the effects of the steps so far.

| Entry | Step | Name in `expected.json` |
| --- | --- | --- |
| `"go"` | The event `{ "type": "go" }` | `go` |
| `{ "type": "go", "n": 1 }` | That event | `go` |
| `"@timer"` | The timer with the shortest delay fires: its event is sent. Between equal delays, the one set first | `@timer` |
| `{ "done": "job", "output": 1 }` | The child `job` finishes with that output | `@done:job` |
| `{ "error": "job", "data": "boom" }` | The child `job` fails with that error | `@error:job` |

A step that cannot happen, because no timer is set or the child is not running, ends the sequence: it is not recorded and no implementation takes it. A timer set with an id replaces the timer with that id, and a cancel removes it. A timer without an id, other than a state's `after` timers, cannot be cancelled.

### Effects

Each step has an `effects` list: what the transition asked its host to do, in order. Every implementation turns its own effects into this form before comparing.

| Effect | Form |
| --- | --- |
| A named action | `{ "type": "action", "name": "log", "params": "enter a" }`, with `params` null when the definition gives none |
| An emitted event | `{ "type": "emit", "event": { "type": "moved", "step": 1 } }`. A rejection is the emitted event `xstate.rejection` |
| A timer: `after` or a delayed raise | `{ "type": "schedule", "delay": 100, "id": null }`. `id` is the id the definition gave the raise, otherwise null |
| A cancelled timer | `{ "type": "cancel", "id": null }`, with the same rule for `id` |
| An invoked child starting | `{ "type": "start", "id": "job" }` |
| An invoked child stopping | `{ "type": "stop", "id": "job" }` |

An event raised without a delay is handled inside the step and is not an effect. Effects only one implementation has are left out: JavaScript and C# create a child before they start it and tell a finished machine's actor to end, and C# reports an event sent to a finished machine.

## `scxml/`: SCXML charts

`fetch.sh` downloads `@scion-scxml/test-framework@2.0.16`, checks its digest and unpacks 316 charts into `.audit/scion` under the folder it is run from. 189 of them are the W3C SCXML tests. C# runs the W3C files vendored in `csharp/tests/XState.Scxml.Tests/w3c` instead.

## Adding a case

A behavior bug found in any implementation becomes a case here, so every implementation is tested for it.

```sh
npm install --prefix /tmp/reference --ignore-scripts xstate@6.0.0-beta.16
# add the machine and its events to conformance/reference/cases.json, then:
XSTATE_JS=/tmp/reference/node_modules/xstate node conformance/reference/generate.cjs
```

Then run each implementation. When one disagrees with `expected.json`, the implementation is wrong: fix it, or add the case to that implementation's list of known differences with the reason.

## Adding an implementation

1. Write one test that reads `tables/*.json` and one that reads `reference/cases.json` and `reference/expected.json`. Read them from this folder. Do not copy them.
2. Keep a list of known differences in that test: case name and reason. A listed case that starts matching must fail the test, so the list cannot go stale. Skip nothing.
3. Add `conformance/**` to the paths of the language's workflow.
4. Add the test to the table above and the numbers to [IMPLEMENTATIONS.md](../IMPLEMENTATIONS.md).

## Where each implementation stands

| | Tables | Reference | Known differences |
| --- | --- | --- | --- |
| Python | 110 of 110 | 59 of 59 machines | None |
| C# | 110 of 110 | 59 of 59 machines | None |
| Rust | 110 of 110 | 59 of 59 machines | None |
