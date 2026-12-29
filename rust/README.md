# XState for Rust

State machines, statecharts and actors for Rust, following [XState v6](https://github.com/statelyai/xstate).

Describe a statechart with a typed context and an event enum. Compute transitions as pure functions, or run the machine as an actor that executes effects, keeps timers and supervises child actors.

> Alpha. The API can still change, and the crate is not on crates.io yet.

## Install

Rust 1.75 or later; the `tokio` feature needs the Rust version Tokio needs. Until the first release, depend on the repository:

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
        s.on_with("Play", |player, _event, _enq| {
            Some(Transition::to("playing").context(Player {
                plays: player.plays + 1,
            }))
        })
    })
    .state("playing", |s| s.on("Pause", "paused").on("Stop", "stopped"))
    .state("paused", |s| s.on("Play", "playing").on("Stop", "stopped"))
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

`build()` checks the machine before it runs. A missing initial state, a target that does not exist, or a misspelled event type is a `BuildError`, not a surprise at run time.

## Events

Derive `EventType` for an enum with one variant per event. The event type is the variant name. Rename a variant with `#[event(rename = "file.added")]`, or all of them with `#[event(rename_all = "camelCase")]`.

A state listens for an event type, for a prefix such as `"pointer.*"`, or for `"*"`. The most specific match wins.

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
        s.on_with("Deposit", |balance, event, _enq| {
            let Event::Deposit(amount) = event else { return None };
            Some(Transition::stay().context(balance + amount))
        })
        .on_with("Withdraw", |balance, event, enq| {
            let Event::Withdraw(amount) = event else { return None };
            // `None` refuses the event. A parent state may still handle it.
            let rest = balance.checked_sub(*amount)?;
            enq.action(|| println!("dispensing cash"));
            Some(Transition::stay().context(rest))
        })
        .on("Close", "closed")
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
    .state("draft", |s| s.on("Submit", "review"))
    // A parallel state: every region is active at once.
    .state("review", |s| {
        s.parallel()
            .tag("pending")
            .state("approval", |s| {
                s.initial("waiting")
                    .state("waiting", |s| s.on("Approve", "approved"))
                    .state("approved", |s| s.final_state())
            })
            .state("identity", |s| {
                s.initial("unverified")
                    .state("unverified", |s| s.on("Verify", "verified"))
                    .state("verified", |s| s.final_state())
            })
            // Taken when every region has reached a final state.
            .on_done("routing")
            // A delayed transition. The timer stops when the state is left.
            .after(Duration::from_secs(3600), "expired")
            // A history state goes back to where `review` was.
            .history("previous", "approval")
            .on("Suspend", "suspended")
    })
    .state("suspended", |s| s.on("Resume", "review.previous"))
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
    .state("red", |s| s.on("Reset", "green"))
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
        .on_with("Loaded", |profile, event, _enq| match event {
            Event::Loaded(Ok(name)) => Some(Transition::to("ready").context(Profile {
                name: Some(name.clone()),
                ..profile.clone()
            })),
            _ => Some(Transition::to("failed")),
        })
    })
    .state("ready", |s| s)
    .state("failed", |s| s.on("Retry", "loading"))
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

## Features

| Feature | Default | Adds |
| --- | --- | --- |
| `derive` | yes | `#[derive(EventType)]` |
| `serde` | no | `Serialize` and `Deserialize` for `Snapshot`, `StateValue` and `Status` |
| `tokio` | no | `TokioSpawner` |

## Differences from XState for JavaScript

The semantics follow XState v6: transition functions with an effect queue, no `guard` or `actions` properties, one transition per event, and SCXML ordering of exit, transition and entry effects. The API is shaped for Rust:

| JavaScript | Rust |
| --- | --- |
| `{ type: 'submit', ... }` objects | An enum, one variant per event |
| `return { target, context }`, or `undefined` | `Some(Transition::to(..).context(..))`, or `None` |
| Shallow context patch | The function returns the whole new context |
| `input` | A function that takes the input and returns the machine |
| `onDone` and `onError` on an invoke | `on_done` maps the child's output, often a `Result`, to a parent event |
| `enq.emit({ type })` and `actor.on(type, ..)` | `enq.emit(value)` and `actor.on::<T>(..)`, keyed by Rust type |
| Errors thrown in transition functions | Transition functions cannot fail; a panic unwinds through `send` |
| `createActor(machine, { clock })` | `Actor::with_options(machine, ActorOptions::new().clock(..))` |

When several parallel regions handle the same event, each transition function sees the context returned by the ones before it.

Not in this version: importing machines from XState JSON, choice, fork, join and route states, state input, `timeout` and `onTimeout`, rejections, the ask pattern, inspection, persisting child actors, and SCXML.

## Conformance and speed

This crate follows the repository's [guide for language implementations](https://github.com/statelyai/xstate/blob/next/IMPLEMENTATIONS.md).

| Level | Result |
| --- | --- |
| 1. Transition tables from `packages/core/test` | 110 of 110 (`xstate/tests/upstream.rs`) |
| 2. Step-by-step comparison with the JavaScript package | Not yet |
| 3. SCXML (W3C tests) | Not yet. There is no SCXML import |

`cargo run --release --example bench` measures a pure transition. On a shared cloud Linux container it took about 1 µs for a two-state toggle and 5 µs for a parallel state with four nested regions, and about 1 µs per event through an actor. The engine allocates on every transition and has not been tuned.

Type safety stops at two places. Event types and state names are strings, checked when the machine is built, not by the compiler. A transition function gets the whole event enum and matches the variant itself.

## Develop

See [CONTRIBUTING.md](https://github.com/statelyai/xstate/blob/next/rust/CONTRIBUTING.md).
