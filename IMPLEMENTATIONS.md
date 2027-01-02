# XState in other languages

This guide is for every implementation of XState outside JavaScript: [Python](python/), [C#](csharp/), [Rust](rust/) and any that follow. `packages/core` is the reference. An implementation follows this guide or says, in its README, where it does not.

Status: draft. The [status table](#where-each-implementation-stands) records what each implementation does today, gaps included.

## 1. Where it lives

- One top-level folder named after the language: `python/`, `csharp/`, `rust/`. Call it "XState for Python", not a port.
- The package is named `xstate` in the language's registry, in that registry's casing.
- The folder has `README.md`, `CONTRIBUTING.md`, `AGENTS.md`, `LICENSE`, and nothing from pnpm. No changesets.
- One workflow per language in `.github/workflows/`, filtered to the folder, the workflow file and `conformance/**`, so a change to a shared test runs every implementation.
- The README names the JavaScript version it follows, such as `xstate@6.0.0-beta.16`. The shared tests in `conformance/` pin one version for everyone.

## 2. Same behavior

Given the same machine and the same events, every implementation reaches the same state value, context, status, output and tags as JavaScript, and produces the same effects in the same order. Specifically:

1. **A pure core.** `(machine, snapshot, event) -> (snapshot, effects)` with no side effects. Effects are data. An actor is a separate layer that runs them.
2. **Selection.** Each active atomic state gets the first enabled transition on the way up to the root. The most specific event descriptor wins: exact, then `prefix.*`, then `*`. A transition function that returns nothing declines the event, unless it queued an effect.
3. **Conflicts.** Transitions that exit the same state do not both run. The one declared deeper wins, otherwise the earlier one in document order.
4. **Order.** Exit actions from the deepest state up, then transition effects, then entry actions from the outermost state down. Document order between siblings. A state that is exited cancels its timers, then runs its exit actions, then stops its children. A state that is entered runs its entry actions, then sets its timers, and its children start at the end of the step. A state's `after` delays that are whole numbers are set shortest first, then its named delays as written, which is the order of a JavaScript object.
5. **Settling.** After each step, eventless transitions run before raised events, until neither is left. An external event is only taken once the machine has settled.
6. **Re-entry.** A transition to the source state or a state below it does not exit the source, unless it asks to re-enter.
7. **Completion.** Entering a final state completes its parent. A parallel state completes when every region has. A top-level final state finishes the machine and fixes its output.
8. **History.** A history state records what was active when its parent was last exited, shallow or deep, and falls back to its default target.
9. **Time.** A delay is an effect with an id, cancelled when its state is exited. The core never reads a clock. Actors take a clock, and a simulated clock ships with the library.
10. **Children.** An invoked child starts when its state is entered and stops when it is exited. A late result from a stopped child is dropped.

Where the language makes one of these impossible, the README says so in a table of differences.

## 3. The same JSON

Every implementation imports [XState's JSON format](docs/serialization.md), the one `machineToJSON` writes, and the same definition behaves the same in every language.

- One call loads a definition, with the guards, actions, actors and delays it names supplied by name.
- A definition that is not valid fails to load, with the JSON path of the problem. Unknown keys are errors, as they are in JavaScript.
- A part of the format the implementation does not run yet also fails to load, by name. It is never skipped.
- The README lists which parts of the format are supported.
- Level 2 of [the tests](#6-the-same-tests) proves it: the shared definitions in `conformance/reference` go through this import.

## 4. An API that belongs to the language

Follow the semantics, not the JavaScript spelling. A user of the language should not be able to tell that the library started somewhere else.

- **Types first.** Context, events, input and output are the language's own typed values: records, enums, dataclasses. Reach for strings and dictionaries only for machines loaded from JSON.
- **Wrong machines fail early.** In order of preference: the compiler rejects it, building the machine rejects it, the first transition rejects it. Never a silent no-op. An unknown state, an unknown event type and a missing initial state must fail by the time the machine is built, with the state's id in the message.
- **No stringly-typed payloads.** A handler for one event gets that event's fields, typed, without a cast.
- **Use the language's own tools** for async work, cancellation, time, errors and serialization. Do not ship a runtime the ecosystem already has.
- **Name things the way the language does**, and keep XState's words where they carry meaning: machine, state, transition, context, event, actor, snapshot, invoke, spawn, emit, raise.

## 5. Easy for an agent

An agent with no prior knowledge of the library should be able to write a correct machine from what ships in the package.

- `AGENTS.md` in the folder, short, pointing at the two things below.
- An authoring guide and one complete, tested example ship inside the published package, readable offline.
- Every code block in the README is compiled or run by the test suite.
- Error messages name the state, the event or the target, and say what was expected.
- One obvious way to do each thing. If there are two, the guide says which to use.

## 6. The same tests

The tests of how a statechart behaves are shared. They live in [`conformance/`](conformance/README.md) as data files that belong to no language, and every implementation reads them from there. Tests of a language's own API, actors, persistence format and error messages stay in its folder.

Three levels. An implementation states which it passes, in its README.

| Level | What | Source |
| --- | --- | --- |
| 1. Tables | The transition tables taken from `packages/core/test`: 110 rows of machine, start state, events, expected state. | [`conformance/tables`](conformance/README.md) |
| 2. Reference | Shared JSON definitions, loaded through the implementation's JSON import. Every sequence of up to four events is compared with what the pinned JavaScript package recorded: value, context, status, output and tags after every step, and the effects the step asked for, in order (actions, emitted events, timers set and cancelled, children started and stopped). | [`conformance/reference`](conformance/README.md): 59 machines, 6,625 steps, including steps where a timer fires or a child finishes |
| 3. SCXML | The W3C SCXML 1.0 IRP tests, through the implementation's SCXML import. | `conformance/scxml/fetch.sh` (Python, Rust), `csharp/tests/XState.Scxml.Tests/w3c` |

Rules for all three:

- The implementation reads the shared files in place. It does not copy them or keep its own version of a shared case.
- Failures are an exact list with a reason each. A listed test that starts passing fails the suite, so the list cannot go stale.
- No test is skipped to get green.
- A behavior bug found in one implementation becomes a shared case, so every implementation gets the test.
- A new test of statechart behavior goes in `conformance/` first. It goes in a language's folder only when it cannot be written as data.

## 7. Fast enough to say so

- A benchmark in the folder that anyone can run, on two shared machines: a two-state toggle and a parallel state with four nested regions.
- The README gives the numbers and the machine they were measured on. No claim of speed without them.
- The pure transition does no I/O, takes no lock, and its cost does not grow with the number of states that are not active.

## 8. Feature checklist

An implementation lists each of these as supported, different, or missing:

nested states, parallel states, final states and output, history, eventless transitions, delayed transitions, wildcards, tags, transition functions with an effect queue, raise, delayed raise and cancel, emit, invoke, spawn, send to a child, child machines, async children, callback children, snapshots and `can`, persistence and restore, simulated clock, machine JSON import, machine JSON export, choice states, fork and join, route states, state input, timeouts, rejections, the ask pattern, inspection, SCXML import.

## Where each implementation stands

As of 2026-12-29, from each folder's README and tests.

| | Python | C# | Rust |
| --- | --- | --- | --- |
| Follows | `6.0.0-beta.16` | `6.0.0-beta.16` for the shared tests | `6.0.0-beta.16` |
| Level 1: tables | 110 of 110 | 110 of 110 | 110 of 110 |
| Level 2: reference, effects included | 59 of 59 machines | 59 of 59 machines | 59 of 59 machines, 6,625 steps |
| Level 3: SCXML | 316 SCION fixtures (127 supplemental, 189 W3C), through a test adapter. No import API | 180 of 196 W3C tests, through `XState.Scxml` | The same 316 SCION fixtures as Python, all passing, through a test runner (`rust/scxml`). No import API |
| Machine JSON import | Yes, without expressions | Yes | Yes, without expressions or route states (`json` feature) |
| Persistence | Snapshots, children and timers | Snapshots, `persisted-snapshot/v1` JSON | Snapshots only |
| Typed events and context | Dataclasses, checked by type checkers | Records, `On<Toggle>` | Enums. Event keys give handlers the typed payload; state names can be an enum. Paths, ids and reachability are checked when the machine is built |
| Guide and example in the package | Yes | No | Yes (`AGENTS.md`, `examples/checkout.rs`) |
| Benchmark | No | No | `cargo run --release --example bench`: about 0.4 µs for the toggle and 2.3 µs for the four regions |

## Open questions

- **A child that starts and stops in one step.** JavaScript asks to stop it and then to start it. Python and Rust ask for neither. No shared case covers it, because the start that JavaScript asks for looks like a mistake there.
- **JavaScript on the shared files.** `packages/core` produces the expected results but does not run the tables or cases as part of `pnpm test`. The Conformance workflow checks them against the published package instead.
- **One SCXML suite.** Python and Rust run the SCION fixtures and C# the W3C IRP files. They overlap but are not the same set.
- **Expressions.** `@expr` and `@code` need an evaluator per language. Until one expression language is chosen for all, a definition that uses them is not portable.
