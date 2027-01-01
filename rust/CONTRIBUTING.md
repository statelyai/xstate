# Development

This library lives in the `rust/` folder of the [XState monorepo](https://github.com/statelyai/xstate).
The library builds on Rust 1.75 (`cargo build -p xstate --features serde,json`). The commands below need a current stable Rust, because the `tokio` feature and the tests do. Run them from `rust/`.
CI (`.github/workflows/rust.yml` at the repository root) runs on every PR that touches `rust/`.

```sh
cargo test --all-features
cargo check --no-default-features
cargo clippy --all-targets --all-features -- -D warnings
cargo fmt --check
RUSTDOCFLAGS="-D warnings" cargo doc --no-deps --all-features
```

The code blocks in `README.md` are the crate's front page on docs.rs and run as doc tests, so keep them complete programs.

## Layout

| Path | Holds |
| --- | --- |
| `xstate/src/builder.rs` | `StateBuilder`, and the checks `build()` makes |
| `xstate/src/engine.rs` | The statechart algorithm: selecting transitions, exit and entry sets, settling |
| `xstate/src/set.rs`, `few.rs` | The bit set and short list that keep a transition off the heap |
| `xstate/src/actor.rs` | `Actor`: the mailbox, running effects, timers, subscriptions |
| `scxml/` | The SCXML test runner: charts become machines whose functions call a JavaScript datamodel |
| `no-std/` | A small program built for a bare-metal target, so a `std` path in the crate or in what its macros write fails CI |
| `xstate/src/json.rs` | `Machine::from_json`: XState's JSON format, loaded onto the builder |
| `xstate/src/child.rs` | Invoked and spawned children: futures, machines, callbacks |
| `xstate/src/clock.rs`, `spawner.rs` | `SystemClock`, `SimulatedClock`, `ThreadSpawner`, `TokioSpawner` |
| `xstate-derive/` | `#[derive(EventType)]` |

## Behavior changes

`xstate/tests/machine.rs` covers the pure machine and `xstate/tests/actor.rs` the running actor. Add a test for each behavior you change. Where XState for JavaScript defines the behavior, follow `packages/core` in this repository, and list any difference that remains in the README.

## Shared tests

`xstate/tests/upstream.rs` runs the transition tables in [`conformance/tables`](../conformance/README.md). `xstate/tests/reference.rs` runs the machines in [`conformance/reference`](../conformance/README.md) and compares every step with what JavaScript recorded in `expected.json`. When JavaScript and Rust disagree, fix Rust. To cover a new behavior, add a case to `cases.json` and regenerate `expected.json` as that folder's README describes.

`scxml/` runs the SCION SCXML charts, which include the W3C tests. It is a workspace of its own, because it needs a JavaScript engine for the charts' expressions and a newer compiler than the library does. It is a test runner and is not published:

```sh
sh ../conformance/scxml/fetch.sh   # the pinned charts, into .audit/scion
cd scxml
SCXML_TESTS=../.audit/scion/package/test cargo test -- --nocapture
```

Every chart must pass. If one cannot, list it with the reason in `scxml/tests/known-failures.txt`; the test fails when a listed chart passes, so the list stays exact. `SCXML_ONLY=history` runs only the charts whose name contains that text.

## Releases

The crates are not published yet. Both crates share the version in the workspace `Cargo.toml`, and `xstate` pins `xstate-derive` to exactly that version, so publish `xstate-derive` first.
