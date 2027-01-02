//! Built in CI for a bare-metal target (`thumbv7em-none-eabihf`), where
//! there is no standard library to fall back on. It uses the derives, the
//! `machine!` macro and the pure functions, so a `std` path in the crate or
//! in what its macros write fails the build.
#![no_std]

extern crate alloc;

use alloc::string::String;
use core::time::Duration;

use xstate::{machine, Effect, EventType, Machine, Signal, Snapshot, StateKey, Transition};

/// What a door can be told.
#[derive(Clone, Debug, EventType)]
pub enum Event {
    /// Open it.
    Open,
    /// Close it.
    Close,
    /// Lock it with a code.
    Lock(u16),
}

/// Where a door can be.
#[derive(Clone, Copy, Debug, StateKey)]
pub enum Door {
    /// Shut.
    Closed,
    /// Ajar.
    Opened,
    /// Shut and locked.
    Locked,
}

/// A door that closes itself and remembers the last code.
pub fn door() -> Machine<u16, Event> {
    machine!(Machine::builder("door", 0u16)
        .initial(Door::Closed)
        .state(Door::Closed, |state| {
            state
                .on(Event::OPEN, Door::Opened)
                .on_with(Event::LOCK, |_, code, _| {
                    Some(Transition::to(Door::Locked).context(*code))
                })
        })
        .state(Door::Opened, |state| {
            state
                .tag("open")
                .on(Event::CLOSE, Door::Closed)
                .after(Duration::from_secs(30), Door::Closed)
        })
        .state(Door::Locked, |state| state)
        .build())
    .expect("the door is a valid machine")
}

/// Open the door, then let its timer close it again.
pub fn run() -> (Snapshot<u16>, String) {
    let door = door();
    let (snapshot, _) = door.initial();
    let (snapshot, effects) = door.transition(&snapshot, Event::Open);
    let timer = effects.into_iter().find_map(|effect| match effect {
        Effect::Schedule { signal, .. } => Some(signal),
        _ => None,
    });
    let snapshot = match timer {
        Some(signal) => door.transition(&snapshot, signal).0,
        None => snapshot,
    };
    let _: Signal<Event> = Event::Lock(7).into();
    (snapshot, door.to_mermaid())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_door_runs_without_the_standard_library() {
        let (snapshot, diagram) = run();
        assert!(snapshot.matches(Door::Closed));
        assert!(diagram.contains(": Lock"), "{diagram}");

        let door = door();
        let (snapshot, _) = door.transition(&snapshot, Event::Lock(7));
        assert!(snapshot.matches(Door::Locked));
        assert_eq!(*snapshot.context(), 7);
        assert!(!door.can(&snapshot, &Event::Open));
    }
}
