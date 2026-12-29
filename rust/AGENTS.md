# XState Rust

Before writing machine code, read [the README](README.md) and
[the checkout example](xstate/examples/checkout.rs). The API is not a
translation of the JavaScript one: events are enums, transition functions
return `Option<Transition<C>>`, and children report back through `on_done`.

Run `cargo test --all-features` and
`cargo clippy --all-targets --all-features -- -D warnings` before a PR. The
README code blocks run as doc tests. See [development](CONTRIBUTING.md).
