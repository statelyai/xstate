# Conformance

Tests that every implementation of XState runs: JavaScript, [Python](../python/), [C#](../csharp/) and [Rust](../rust/). See [IMPLEMENTATIONS.md](../IMPLEMENTATIONS.md) for the three levels.

## `reference/`: the same JSON, the same steps

| File | Holds |
| --- | --- |
| `cases.json` | Machines in [XState's JSON format](../docs/serialization.md), each with a list of event types |
| `expected.json` | What `xstate@6.0.0-beta.16` does with them: state value, context, status, output and tags after every sequence of up to four events |
| `generate.cjs` | Writes `expected.json` from the JavaScript package, or checks it |

An implementation loads each definition through its JSON import, sends every sequence of events, and compares what it gets with `expected.json` after each step. The key of a step is its events joined by commas, and `""` is the initial state. Tags are sorted.

The cases use no named guards, actions or actors, so they need nothing but the definition. Effects are never run.

To add a case, add it to `cases.json` and record what JavaScript does:

```sh
npm install --prefix /tmp/reference xstate@6.0.0-beta.16
XSTATE_JS=/tmp/reference/node_modules/xstate node conformance/reference/generate.cjs
```

CI runs `generate.cjs --check`, so `expected.json` cannot drift from the package it names. When an implementation disagrees with `expected.json`, the implementation is wrong.

Rust runs these in `rust/xstate/tests/reference.rs`. The transition tables taken from `packages/core/test` are still in `python/tests/upstream`.
