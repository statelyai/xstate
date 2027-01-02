//! Delayed transitions, driven by real time.
//!
//! ```sh
//! cargo run --example traffic_light
//! ```

use std::time::Duration;

use xstate::{Actor, EventType, Machine};

#[derive(Debug, EventType)]
enum Event {
    PowerOutage,
    PowerRestored,
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let machine = Machine::<(), Event>::builder("light", ())
        .initial("working")
        .state("working", |s| {
            s.initial("green")
                .state("green", |s| s.after(Duration::from_millis(600), "yellow"))
                .state("yellow", |s| s.after(Duration::from_millis(200), "red"))
                .state("red", |s| s.after(Duration::from_millis(600), "green"))
                .on(Event::POWER_OUTAGE, "flashing")
        })
        .state("flashing", |s| s.on(Event::POWER_RESTORED, "working"))
        .build()?;

    let actor = Actor::new(machine);
    actor.subscribe(|snapshot| println!("{}", snapshot.value()));
    actor.start();

    std::thread::sleep(Duration::from_secs(2));
    actor.send(Event::PowerOutage);
    std::thread::sleep(Duration::from_secs(1));
    actor.send(Event::PowerRestored);
    std::thread::sleep(Duration::from_secs(1));
    actor.stop();
    Ok(())
}
