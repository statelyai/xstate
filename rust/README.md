# XState for Rust

State machines, statecharts and actors for Rust, following [XState v6](https://github.com/statelyai/xstate).

Describe a statechart with a typed context and an event enum. Compute transitions as pure functions, or run the machine as an actor that executes effects, keeps timers and supervises child actors.

> Alpha. The API can still change, and the crate is not on crates.io yet.

## Install

Rust 1.75 or later; the `tokio` feature needs the Rust version Tokio needs. The `json` feature keeps a definition's states in order through `indexmap`, whose newest releases need a newer Rust: on 1.75, pin it with `cargo update -p indexmap --precise 2.9.0`. Until the first release, depend on the repository:

```toml
[dependencies]
xstate = { git = "https://github.com/statelyai/xstate", branch = "next" }
```

## A first machine

```rust
use xstate::{Actor, EventType, Machine, Transition};

#[derive(Clone, Debug)]
struct Player {
    plays: u32,
}

#[derive(Debug, EventType)]
enum Event {
    Play,
    Pause,
    Stop,
}

let machine = Machine::<Player, Event>::builder("player", Player { plays: 0 })
    .initial("stopped")
    .state("stopped", |s| {
        s.on_with(Event::PLAY, |player, _event, _enq| {
            Some(Transition::to("playing").context(Player {
                plays: player.plays + 1,
            }))
        })
    })
    .state("playing", |s| s.on(Event::PAUSE, "paused").on(Event::STOP, "stopped"))
    .state("paused", |s| s.on(Event::PLAY, "playing").on(Event::STOP, "stopped"))
    .build()
    .unwrap();

let actor = Actor::new(machine).start();
actor.send(Event::Play);
actor.send(Event::Pause);

let snapshot = actor.snapshot();
assert!(snapshot.matches("paused"));
assert_eq!(snapshot.context().plays, 1);
assert!(actor.can(&Event::Stop));
```

`build()` checks the machine before it runs. A missing initial state or a target that does not exist is a `BuildError`, not a surprise at run time. A misspelled event does not compile.

## Events

Derive `EventType` for an enum with one variant per event. Each variant gets a key named in capitals: `Event::Deposit(u32)` gets `Event::DEPOSIT`. States listen with the key, so the compiler checks that the event exists, and the handler gets the variant's payload already unpacked:

| Variant | The handler gets |
| --- | --- |
| `Close` | `&()` |
| `Deposit(u32)` | `&u32` |
| `AddItem(Item)` | `&Item` |
| `Resize(u32, u32)`, `Move { x: i32, y: i32 }` | The whole `&Event`. Wrap the fields in a struct to get them unpacked. |

The event type, used in logs and wildcards, is the variant name. Rename a variant with `#[event(rename = "file.added")]`, or all of them with `#[event(rename_all = "camelCase")]`.

A state can also listen with a string: a prefix such as `"pointer.*"`, or `"*"` for any event. The most specific match wins, and the handler gets the whole event.

## State names

State names can be strings, or the variants of an enum that derives `StateKey`. With an enum, a misspelled state does not compile:

```rust
use xstate::{EventType, Machine, StateKey};

#[derive(Clone, Copy, StateKey)]
enum Light {
    Green,
    Yellow,
    Red,
}

#[derive(EventType)]
enum Event {
    Next,
}

let machine = Machine::<(), Event>::builder("light", ())
    .initial(Light::Green)
    .state(Light::Green, |s| s.on(Event::NEXT, Light::Yellow))
    .state(Light::Yellow, |s| s.on(Event::NEXT, Light::Red))
    .state(Light::Red, |s| s.on(Event::NEXT, Light::Green))
    .build()
    .unwrap();

let (snapshot, _) = machine.initial();
let (snapshot, _) = machine.transition(&snapshot, Event::Next);
assert!(snapshot.matches(Light::Yellow));
```

A key names one state. `build()` still checks that the target is where the transition can reach it. For a nested or distant state, write a path or id as a string, as in the table under [Transitions](#transitions).

## Transitions

A transition is a target, a `Transition` value, or a function.

```rust
use xstate::{EventType, Machine, Transition};

#[derive(EventType)]
enum Event {
    Deposit(u32),
    Withdraw(u32),
    Close,
}

let account = Machine::<u32, Event>::builder("account", 0)
    .initial("open")
    .state("open", |s| {
        s.on_with(Event::DEPOSIT, |balance, amount, _enq| {
            Some(Transition::stay().context(balance + amount))
        })
        .on_with(Event::WITHDRAW, |balance, amount, enq| {
            // `None` refuses the event. A parent state may still handle it.
            let rest = balance.checked_sub(*amount)?;
            enq.action(|| println!("dispensing cash"));
            Some(Transition::stay().context(rest))
        })
        .on(Event::CLOSE, "closed")
    })
    .state("closed", |s| s.final_state())
    .build()
    .unwrap();

// A machine is a pure function of a snapshot and an event.
let (snapshot, _effects) = account.initial();
let (snapshot, _effects) = account.transition(&snapshot, Event::Deposit(50));
let (snapshot, effects) = account.transition(&snapshot, Event::Withdraw(20));
assert_eq!(*snapshot.context(), 30);
assert_eq!(effects.len(), 1); // the action, not yet run

assert!(!account.can(&snapshot, &Event::Withdraw(100)));
```

Transition functions decide; they do not act. They get the context and the event and return what should happen. Side effects go on the queue (`enq`) and run after the transition, when an actor is running the machine. Keep the functions deterministic: `can` calls them too.

Targets are resolved from the state that declares the transition:

| Target | Meaning |
| --- | --- |
| `"paused"` | A sibling state. On the machine itself, a top-level state. |
| `"playing.muted"` | A state below a sibling. |
| `".muted"` | A child of this state. |
| `"#checkout"` | The state with the id `checkout`. Ids default to the path from the machine, such as `player.playing`. |

`Transition::to("x").reenter()` exits and enters the source state again. `forbid("Event")` ignores an event and keeps parent states from handling it.

## States

```rust
use std::time::Duration;
use xstate::{EventType, Machine, Transition};

#[derive(EventType)]
enum Event {
    Submit,
    Approve,
    Verify,
    Resume,
    Suspend,
}

let machine = Machine::<u32, Event>::builder("order", 0)
    .initial("draft")
    .state("draft", |s| s.on(Event::SUBMIT, "review"))
    // A parallel state: every region is active at once.
    .state("review", |s| {
        s.parallel()
            .tag("pending")
            .state("approval", |s| {
                s.initial("waiting")
                    .state("waiting", |s| s.on(Event::APPROVE, "approved"))
                    .state("approved", |s| s.final_state())
            })
            .state("identity", |s| {
                s.initial("unverified")
                    .state("unverified", |s| s.on(Event::VERIFY, "verified"))
                    .state("verified", |s| s.final_state())
            })
            // Taken when every region has reached a final state.
            .on_done("routing")
            // A delayed transition. The timer stops when the state is left.
            .after(Duration::from_secs(3600), "expired")
            // A history state goes back to where `review` was.
            .history("previous", "approval")
            .on(Event::SUSPEND, "suspended")
    })
    .state("suspended", |s| s.on(Event::RESUME, "review.previous"))
    // An eventless transition branches on the context.
    .state("routing", |s| {
        s.always_with(|total, _enq| {
            Some(Transition::to(if *total > 1000 { "manual" } else { "shipped" }))
        })
    })
    .state("manual", |s| s)
    .state("shipped", |s| s.final_state())
    .state("expired", |s| s.final_state())
    .build()
    .unwrap();

let (snapshot, _) = machine.initial();
let (snapshot, _) = machine.transition(&snapshot, Event::Submit);
assert!(snapshot.matches("review.approval.waiting"));
assert!(snapshot.has_tag("pending"));

let (snapshot, _) = machine.transition(&snapshot, Event::Approve);
let (snapshot, _) = machine.transition(&snapshot, Event::Verify);
assert!(snapshot.matches("shipped"));
assert!(snapshot.is_done());
```

`entry` and `exit` functions queue effects when a state is entered or left. `build_with_output(|context| ..)` gives the machine an output for when it reaches a top-level final state.

## Effects

A transition, entry or exit function queues effects on its `enq` argument:

| Call | Effect |
| --- | --- |
| `enq.action(\|\| ..)` | Run a side effect after the transition. |
| `enq.raise(event)` | Handle another event in the same step. |
| `enq.raise_after(delay, event)` | Send an event to this machine later. |
| `enq.schedule(id, delay, event)` and `enq.cancel(id)` | The same, replaceable and cancellable by id. Use it to debounce. |
| `enq.emit(value)` | Give a value of any type to `actor.on::<T>(..)` listeners. |
| `enq.send_to(child_id, event)` | Send an event to a child actor. |
| `enq.spawn(child)` and `enq.stop(child_id)` | Start and stop a child actor. |
| `enq.is_in("volume.muted")` | Not an effect: whether another state is active, for a transition that depends on another region. |

`Machine::transition` returns these as `Effect` values and runs none of them, so you can test what a machine would do, or run it on a host of your own.

## Actors

An `Actor` runs a machine. It is `Send + Sync`, clones share the same actor, and events are handled one at a time in the order they arrive.

```rust
use std::time::Duration;
use xstate::{Actor, ActorOptions, EventType, Machine, SimulatedClock};

#[derive(EventType)]
enum Event {
    Reset,
}

let machine = Machine::<(), Event>::builder("light", ())
    .initial("green")
    .state("green", |s| s.after(Duration::from_secs(30), "yellow"))
    .state("yellow", |s| s.after(Duration::from_secs(5), "red"))
    .state("red", |s| s.on(Event::RESET, "green"))
    .build()
    .unwrap();

// In tests, a simulated clock makes delays instant and exact.
let clock = SimulatedClock::new();
let actor = Actor::with_options(machine, ActorOptions::new().clock(clock.clone()));

let subscription = actor.subscribe(|snapshot| println!("now {}", snapshot.value()));
actor.start();

clock.advance(Duration::from_secs(35));
assert!(actor.snapshot().matches("red"));

subscription.unsubscribe();
actor.stop();
```

`actor.wait_for(|snapshot| ..)` returns a future that resolves with the first snapshot that satisfies the predicate. It works on any async runtime.

## Child actors

A state can `invoke` a child actor: the child starts when the state is entered and is stopped when the state is left. A child reports back by turning what it produces into one of the parent's events.

```rust
use xstate::{Actor, Child, EventType, Machine, Transition};

#[derive(Clone)]
struct Profile {
    user_id: u32,
    name: Option<String>,
}

#[derive(EventType)]
enum Event {
    Loaded(Result<String, String>),
    Retry,
}

async fn load_name(user_id: u32) -> Result<String, String> {
    Ok(format!("user {user_id}"))
}

let machine = Machine::<Profile, Event>::builder("profile", Profile { user_id: 7, name: None })
    .initial("loading")
    .state("loading", |s| {
        s.invoke(
            Child::future("load", |profile: &Profile| load_name(profile.user_id))
                .on_done(Event::Loaded),
        )
        .on_with(Event::LOADED, |profile, result, _enq| match result {
            Ok(name) => Some(Transition::to("ready").context(Profile {
                name: Some(name.clone()),
                ..profile.clone()
            })),
            Err(_) => Some(Transition::to("failed")),
        })
    })
    .state("ready", |s| s)
    .state("failed", |s| s.on(Event::RETRY, "loading"))
    .build()
    .unwrap();

let actor = Actor::new(machine).start();
```

There are three kinds of child:

- `Child::future(id, |context| future)` runs a future and reports its output with `on_done`. The future is dropped if the state is left first. There are no separate error events: return a `Result` and match on it.
- `Child::machine(id, |context| machine)` runs another machine. Report with `on_done` (its output), `on_snapshot` (each change) and `listen::<T>` (values it emits). Send it events with `enq.send_to(id, event)`.
- `Child::callback(id, |context, parent| cleanup)` runs your own code, such as a subscription or a thread, with a handle for sending events to the parent.

Write the context type on the closure, as in `|profile: &Profile|`, so that the compiler knows it.

Futures run on one thread each by default, which needs no async runtime. With the `tokio` feature, pass `ActorOptions::new().spawner(TokioSpawner::current())` to run them on Tokio instead. Implement `Spawner` for any other runtime.

## Save and restore

With the `serde` feature, a `Snapshot` serializes to the same shape as an XState snapshot: `{"value":{"paying":"charging"},"context":{..},"status":"active"}`. Pass a saved snapshot to `ActorOptions::snapshot` to continue from it. Entry actions do not run again. Timers and invoked children start over.

## Machines from JSON

With the `json` feature, `Machine::from_json` loads the [JSON format](https://github.com/statelyai/xstate/blob/next/docs/serialization.md) that `machineToJSON` writes in JavaScript. The same definition takes the same steps in every language: the tests compare this crate with the JavaScript package on [shared cases](https://github.com/statelyai/xstate/tree/next/conformance).

A machine loaded from JSON has a `serde_json::Value` context and takes `JsonEvent`s. Guards, actions, actors and delays that the definition names come from `Sources`.

```rust
# #[cfg(feature = "json")]
# fn main() -> Result<(), xstate::json::JsonError> {
use serde_json::json;
use xstate::json::{JsonEvent, JsonMachine, Sources};

let definition = json!({
    "id": "door",
    "initial": "closed",
    "context": { "opened": 0 },
    "states": {
        "closed": {
            "on": {
                "open": [
                    { "guard": { "type": "hasKey" }, "target": "open", "context": { "opened": 1 } },
                    { "reject": [{ "type": "locked" }] }
                ]
            }
        },
        "open": { "on": { "close": { "target": "closed" } } }
    }
});

let sources = Sources::new().guard("hasKey", |_context, event, _params| {
    event.and_then(|event| event.get("key")).is_some()
});
let machine = JsonMachine::from_json(&definition, sources)?;

let (snapshot, _) = machine.initial();
let (snapshot, _) = machine.transition(&snapshot, JsonEvent::new("open"));
assert!(snapshot.matches("closed"));
let (snapshot, _) = machine.transition(&snapshot, JsonEvent::new("open").with("key", "brass"));
assert!(snapshot.matches("open"));
assert_eq!(snapshot.context()["opened"], 1);
# Ok(())
# }
# #[cfg(not(feature = "json"))]
# fn main() {}
```

Loading checks the whole definition and fails with the path of the first problem, such as ``$.states.closed.on.open[0].guard: no guard is named `hasKey` ``.

| In the definition | Supported |
| --- | --- |
| States: atomic, compound, parallel, final with `output`, history, choice, fork, join | Yes |
| `on` with wildcards and `matches`, `always`, `after`, `timeout` and `onTimeout`, `reenter`, `reject` | Yes. A rejection is emitted as the event `xstate.rejection` with its reasons |
| Guards by name, `@xstate.not`, `@xstate.stateIn`, and guards declared in the definition | Yes |
| `@xstate.assign`, `@xstate.raise` with `delay` and `id`, `@xstate.emit`, `@xstate.cancel`, `@xstate.log`, actions by name | Yes |
| `invoke` with `src`, `id`, `input`, `onDone`, `onError` | Yes |
| `@expr` and `@code` expressions, route states, state `input`, `onSnapshot` and `timeout` on an invoke | No. Loading fails and names the path |

## Diagrams

`machine.to_mermaid()` returns the machine as a [Mermaid state diagram](https://mermaid.js.org/syntax/stateDiagram.html), which GitHub and most documentation tools render:

```text
stateDiagram-v2
    state "off" as s1
    state "on" as s2
    [*] --> s1
    s1 --> s2: Toggle
    s2 --> s1: Toggle
```

Nested and parallel states, history states, joins, final states and delayed transitions are drawn. A machine loaded from JSON draws every transition.

In a machine written in Rust, a transition given as a target is an arrow. A transition function picks its target when it runs, so by default it is a note on its state that names the event. Wrap the builder in `machine!` and the functions are read when the program is compiled, as source analysis does for XState in JavaScript:

```rust
use xstate::{machine, EventType, Machine, Transition};

#[derive(EventType)]
enum Event {
    Pay(u32),
}

let checkout = machine!(Machine::<u32, Event>::builder("checkout", 50)
    .initial("cart")
    .state("cart", |s| {
        s.on_with(Event::PAY, |total, amount, _| {
            if amount >= total {
                Some(Transition::to("paid"))
            } else {
                Some(Transition::to("refused"))
            }
        })
    })
    .state("paid", |s| s)
    .state("refused", |s| s)
    .build())?;

assert!(checkout.to_mermaid().contains("s1 --> s3: Pay"));
# Ok::<(), xstate::BuildError>(())
```

The macro changes nothing about how the machine runs. It finds each `Transition::to(..)` and `Transition::to_all([..])` whose argument is a string or a `StateKey`, and tells the machine. Two things follow: the diagram draws those targets as arrows, and `build()` refuses one that does not exist, instead of a panic the first time the function returns it. A function that makes its transition another way, from a variable or a helper function, still works. The diagram keeps a note for it.

## Features

| Feature | Default | Adds |
| --- | --- | --- |
| `derive` | yes | `#[derive(EventType)]` |
| `serde` | no | `Serialize` and `Deserialize` for `Snapshot`, `StateValue` and `Status` |
| `json` | no | `Machine::from_json`, `JsonEvent`, `Sources` |
| `tokio` | no | `TokioSpawner` |

## Differences from XState for JavaScript

The semantics follow XState v6: transition functions with an effect queue, no `guard` or `actions` properties, one transition per event, and SCXML ordering of exit, transition and entry effects. The API is shaped for Rust:

| JavaScript | Rust |
| --- | --- |
| `{ type: 'submit', ... }` objects | An enum, one variant per event |
| `on: { submit: ... }` | `.on(Event::SUBMIT, ..)`, a typed key |
| `return { target, context }`, or `undefined` | `Some(Transition::to(..).context(..))`, or `None` |
| Shallow context patch | The function returns the whole new context |
| `input` | A function that takes the input and returns the machine |
| `onDone` and `onError` on an invoke | `on_done` maps the child's output, often a `Result`, to a parent event |
| `enq.emit({ type })` and `actor.on(type, ..)` | `enq.emit(value)` and `actor.on::<T>(..)`, keyed by Rust type |
| Errors thrown in transition functions | Transition functions cannot fail; a panic unwinds through `send` |
| `createActor(machine, { clock })` | `Actor::with_options(machine, ActorOptions::new().clock(..))` |

When several parallel regions handle the same event, each transition function sees the context returned by the ones before it.

Not in this version: exporting a machine to JSON (a diagram can be exported, see [Diagrams](#diagrams)), expressions in JSON definitions, route states, state input, the ask pattern, inspection, persisting child actors, and an SCXML import. Choice, fork and join states, `timeout` and `onTimeout` exist for machines loaded from JSON; in Rust code, write an `always` or `after` transition, and target several regions in one transition.

## Without the standard library

Turn the default features off and the crate is `no_std`. It needs a heap (`alloc`) and atomics, as `Arc` does:

```toml
xstate = { git = "https://github.com/statelyai/xstate", branch = "next", default-features = false, features = ["derive"] }
```

What remains is everything that is a pure function: building a machine, the derives and `machine!`, `initial`, `transition`, `can`, snapshots (with `serde` too) and `to_mermaid`. `transition` returns the timers to set and cancel as `Effect` values, so the firmware's own timer runs them and hands each `Signal` back when it is due.

Actors, clocks, child actors and JSON import need the `std` feature. Without it a machine also does not remember its steps, so each one is worked out. CI builds the crate and [a small program](https://github.com/statelyai/xstate/tree/next/rust/no-std) for `thumbv7em-none-eabihf`, a Cortex-M processor with no operating system.

## Conformance and speed

This crate follows the repository's [guide for language implementations](https://github.com/statelyai/xstate/blob/next/IMPLEMENTATIONS.md).

| Level | Result |
| --- | --- |
| 1. Transition tables from `packages/core/test` | 110 of 110 (`xstate/tests/upstream.rs`) |
| 2. Step-by-step comparison with the JavaScript package | 6,625 of 6,625 steps over 59 machines, effects included, match `xstate@6.0.0-beta.16` (`xstate/tests/reference.rs`) |
| 3. SCXML (W3C tests) | 316 of 316 SCION charts pass, 189 of them the W3C ECMAScript tests: the same pinned set Python runs. A test runner in `scxml/` builds the machines; there is no SCXML import for applications yet |

`cargo run --release --example bench` measures a pure transition. On a shared cloud Linux container it took about 0.25 µs for a two-state toggle, 0.95 µs for an event that four parallel regions each handle, and about 0.37 µs per event through an actor. A transition does no I/O. Its sets of states live on the stack for machines of up to 128 states, and its cost depends on the active states, not on how many states the machine has. A machine remembers which states each step leaves and enters, so a step it has taken before is not worked out again, and snapshots in the same states share one state value instead of each allocating their own.

What the compiler checks, and what `build()` checks:

| | Checked by |
| --- | --- |
| Context, event payloads, output, emitted values | The compiler |
| That an event exists, and the payload a handler gets | The compiler, with event keys |
| That a state name exists | The compiler, with `StateKey` enums |
| That a target is reachable from the transition, paths and ids written as strings, initial states | `build()` |
| A target written in a transition function, inside `machine!` | `build()` |
| Any other target returned from a transition function | The first time that function runs; it panics |
| The event type of `enq.send_to(child, event)` | Nothing: an event of the wrong type is dropped |

## Other Rust state machine libraries

Rust has several well-used state machine crates, and they make a different trade from this one. [statig](https://crates.io/crates/statig), [smlang](https://crates.io/crates/smlang) and [rust-fsm](https://crates.io/crates/rust-fsm) generate the machine with a macro, so the compiler sees every state and transition. This crate builds the machine when the program runs, so the same machine can come from Rust code or from a JSON file shared with JavaScript, Python and C#.

The table reads each crate's own documentation, at the versions named, in December 2026. It lists what a crate provides itself: anything can be written by hand around a small machine.

| | `xstate` 1.0.0-alpha | `statig` 0.4 | `smlang` 0.8 | `rust-fsm` 0.8 |
| --- | --- | --- | --- | --- |
| A machine is written as | A builder, or XState JSON | Functions in an `impl` block, with attributes | A transition table in a macro | A transition table in a macro, or a trait |
| Invalid transitions are found | By `build()`, when the program starts | By the compiler | By the compiler | By the compiler |
| Nested states | Yes | Yes, as superstates | No | No |
| Parallel states, history states | Yes | No | No | No |
| Entry and exit actions | Yes | Yes | Yes | No |
| Guards | A transition function returns `None` | In the handler's code | Yes, with `&&`, `\|\|` and `!` | No |
| Data | One context value | Shared storage, and storage local to a state | A context, and data on states and events | Outputs. States carry no data in the macro |
| Delayed transitions | Yes, on a clock that tests can drive | No | No | No |
| Async work | Child actors: futures, callbacks and other machines | Async handlers and actions | Async guards and actions | No |
| Machines loaded at run time | Yes, XState JSON | No | No | No |
| Diagrams | Mermaid, from a built machine | No | Graphviz, from the macro | Mermaid, in the generated docs |
| `no_std` | Yes, with a heap (`alloc`): machines and pure transitions. Actors need `std` | Yes, without the heap | Yes | Yes |
| A transition between two states costs | About 0.25 µs | About a nanosecond | About a nanosecond | About a nanosecond |

The last row was measured on one cloud Linux machine with each crate's two-state toggle. The three macro crates compile a transition into a `match`, which is as fast as a state machine gets. This crate walks a statechart that exists only at run time, and that is what lets it load JSON.

A different crate is the better fit in these cases:

- **A target without a heap.** statig, smlang and rust-fsm need no allocator. This crate runs under `no_std` but needs one.
- **A transition on a hot path, millions of times a second.** A generated `match` costs a small fraction of what this crate does.
- **Every transition checked by the compiler.** The macro crates refuse an unknown state or event when the program is compiled. Here `build()` refuses it when the program starts, see the table under [Conformance and speed](#conformance-and-speed).
- **Data that exists only in one state.** statig gives a state its own fields. Here the context is one value for the whole machine.
- **An API where a wrong call does not compile.** That is the typestate pattern, with crates such as [statum](https://crates.io/crates/statum) and [typestate](https://crates.io/crates/typestate). It suits a builder or a protocol whose order is known when the code is written. statig's README explains the difference well.
- **Checking a model of a distributed system.** [stateright](https://crates.io/crates/stateright) explores every interleaving of a system of actors. This crate runs one machine.

This crate fits when the machine is a statechart: parallel regions, history, timers and child actors. It also fits when the definition is shared with another language, edited in a visual tool, or stored as data, because every implementation in this repository runs the same JSON through the same tests.

## Develop

See [CONTRIBUTING.md](https://github.com/statelyai/xstate/blob/next/rust/CONTRIBUTING.md).
