# XState Rust

Before writing machine code, read [the authoring guide](xstate/AGENTS.md)
and [the checkout example](xstate/examples/checkout.rs). Both ship in the
crate. The API is not a translation of the JavaScript one.

Run `cargo test --all-features` and
`cargo clippy --all-targets --all-features -- -D warnings` before a PR. The
README code blocks run as doc tests. This crate follows
[IMPLEMENTATIONS.md](../IMPLEMENTATIONS.md); update its status table when
behavior or coverage changes. See [development](CONTRIBUTING.md).
