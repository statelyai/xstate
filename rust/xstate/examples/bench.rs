//! Transition throughput on the two machines IMPLEMENTATIONS.md names: a
//! two-state toggle and a parallel state with four nested regions.
//!
//! ```sh
//! cargo run --release --example bench
//! ```

use std::time::Instant;

use xstate::{Actor, EventType, Machine, Transition};

#[derive(EventType)]
enum Event {
    Toggle,
}

fn main() {
    let flat = Machine::<u64, Event>::builder("flat", 0)
        .initial("off")
        .state("off", |s| {
            s.on_with(Event::TOGGLE, |n, _, _| {
                Some(Transition::to("on").context(n + 1))
            })
        })
        .state("on", |s| s.on(Event::TOGGLE, "off"))
        .build()
        .unwrap();

    let region = |s: xstate::StateBuilder<u64, Event>| {
        s.initial("a")
            .state("a", |s| {
                s.initial("x").state("x", |s| s).on(Event::TOGGLE, "b")
            })
            .state("b", |s| s.on(Event::TOGGLE, "a"))
    };
    let deep = Machine::<u64, Event>::builder("deep", 0)
        .initial("p")
        .state("p", |s| {
            s.parallel()
                .state("r1", region)
                .state("r2", region)
                .state("r3", region)
                .state("r4", region)
        })
        .state("done", |s| s)
        .build()
        .unwrap();

    const N: u32 = 1_000_000;
    for (name, machine) in [("flat, pure", &flat), ("4 regions, pure", &deep)] {
        let (mut snapshot, _) = machine.initial();
        let start = Instant::now();
        for _ in 0..N {
            snapshot = machine.transition(&snapshot, Event::Toggle).0;
        }
        let per = start.elapsed() / N;
        println!("{name}: {per:?} per transition");
    }
    let actor = Actor::new(flat).start();
    let start = Instant::now();
    for _ in 0..N {
        actor.send(Event::Toggle);
    }
    println!("flat, actor: {:?} per event", start.elapsed() / N);
}
