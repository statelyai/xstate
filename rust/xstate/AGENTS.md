# XState for Rust: authoring guide

This file ships in the crate. `README.md` has the full reference and
`examples/checkout.rs` is a complete, tested machine.

## Define a machine

- Context is one `Clone` struct. Events are one enum that derives `EventType`,
  one variant per event, with at most one field: `Deposit(u32)`,
  `AddItem(Item)`, `Close`.
- Start with `Machine::<Context, Event>::builder("id", context)`. Name both
  types there. Finish with `.build()?`, or `.build_with_output(|context| ..)?`
  for a machine with an output.
- Add states with `.state("name", |s| s...)`. A state with child states needs
  `.initial("child")`. Use `.parallel()`, `.final_state()`,
  `.history("hist", "default")`.
- For state names the compiler checks, derive `StateKey` for an enum and use
  its variants: `.state(Screen::Home, ..)`, `.on(Event::BACK, Screen::Home)`.
- Machine input is a function argument: `fn checkout(user: User) -> Machine<..>`.

## Write transitions

- Fixed target: `.on(Event::CLOSE, "closed")`. Also `.always(..)`,
  `.after(duration, ..)` and `.on_done(..)`.
- Deciding: `.on_with(Event::DEPOSIT, |context, amount, enq| ..)`. The second
  argument is the variant's payload: `&u32` for `Deposit(u32)`, `&()` for
  `Close`.
- Return `Some(Transition::to("state"))` to move, `Some(Transition::stay())`
  to handle the event in place, and `None` to refuse it. Add
  `.context(new_context)` to change the context. Build the whole new value:
  `Context { total, ..context.clone() }`.
- Check a condition before queueing anything, and return `None` if it fails.
- Transition functions must be deterministic. No I/O, time or randomness.
  Queue side effects with `enq.action(move || ..)`.
- Targets: `"sibling"`, `"sibling.child"`, `".child"`, `"#id"`.

## Async work and children

- `s.invoke(Child::future("id", |context: &Context| load(context.id)).on_done(Event::Loaded))`
  runs a future while the state is active. Declare `Loaded(Result<T, E>)` and
  match the result in `.on_with(Event::LOADED, |context, result, enq| ..)`.
- Write the context type on the closure: `|context: &Context|`.
- `Child::machine` runs another machine, `Child::callback` your own code.
- On Tokio, create the actor with
  `ActorOptions::new().spawner(TokioSpawner::current())` (feature `tokio`).

## Load a machine from JSON

- With the `json` feature: `JsonMachine::from_json(&definition, Sources::new())?`
  loads XState's JSON format. Context is a `serde_json::Value`, events are
  `JsonEvent::new("type").with("field", value)`.
- Named guards, actions, actors and delays come from `Sources`:
  `.guard("name", |context, event, params| ..)`, `.action("name", |params| ..)`,
  `.actor("name", |input| async move { Ok(output) })`, `.delay("name", duration)`.
- Use this for definitions that arrive as data. Write machines that live in
  Rust code with the builder, which is typed.

## Run and test

- Pure: `let (snapshot, effects) = machine.initial();` then
  `machine.transition(&snapshot, event)`. Assert on `snapshot.matches("a.b")`,
  `snapshot.context()` and `machine.can(&snapshot, &event)`.
- Running: `let actor = Actor::new(machine).start(); actor.send(event);
  actor.snapshot()`. `actor.subscribe(..)`, `actor.on::<T>(..)` for emitted
  values, `actor.wait_for(|s| s.matches("done")).await`.
- Delays: give the actor a `SimulatedClock` and call `clock.advance(duration)`.
- To show a machine to a person, print `machine.to_mermaid()`: a Mermaid state
  diagram. Wrap the builder in `machine!( .. )` so that the targets written in
  transition functions are drawn and are checked by `build()`.
- Firmware: `default-features = false, features = ["derive"]` makes the crate
  `no_std` (it needs `alloc`). Machines and the pure functions remain; `Actor`,
  clocks, children and JSON import need `std`.

## Mistakes the compiler or `build()` catches

- An event that is not a variant, or a handler with the wrong payload type:
  compile error.
- A state without an initial child, an unknown target, a duplicate id:
  `BuildError` naming the state.
- A target returned from a function that does not exist: panic naming the
  state and the target, the first time the function returns it.
