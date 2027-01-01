#![doc = include_str!("../../README.md")]
#![warn(missing_docs)]
#![allow(clippy::type_complexity)]
#![cfg_attr(not(feature = "std"), no_std)]

extern crate alloc;

#[cfg(feature = "std")]
mod actor;
mod builder;
#[cfg(feature = "std")]
mod child;
/// Child actors need the standard library. Without it this stands in for
/// them, so that a machine has the same shape: no child can be made.
#[cfg(not(feature = "std"))]
mod child {
    use alloc::string::String;
    use core::convert::Infallible;
    use core::marker::PhantomData;

    pub struct Child<C, E> {
        pub(crate) id: String,
        never: Infallible,
        types: PhantomData<fn(C, E)>,
    }

    impl<C, E> Child<C, E> {
        pub(crate) fn instantiate(&self, _: &C) -> Spawn<E> {
            match self.never {}
        }
    }

    pub struct Spawn<E> {
        never: Infallible,
        types: PhantomData<fn(E)>,
    }

    impl<E> Spawn<E> {
        pub fn id(&self) -> &str {
            match self.never {}
        }
    }
}
#[cfg(feature = "std")]
mod clock;
mod diagram;
mod effect;
mod engine;
mod event;
mod few;
#[cfg(feature = "json")]
pub mod json;
mod machine;
mod plan;
mod set;
mod snapshot;
#[cfg(feature = "std")]
mod spawner;

/// The map from a state's id to the state. Without the standard library
/// it is an ordered map, which needs no source of randomness.
#[cfg(feature = "std")]
pub(crate) type Map<K, V> = std::collections::HashMap<K, V>;
#[cfg(not(feature = "std"))]
pub(crate) type Map<K, V> = alloc::collections::BTreeMap<K, V>;

/// What the macros name, so that their output does not depend on the
/// standard library.
#[doc(hidden)]
pub mod __private {
    pub use alloc::string::String;
    pub use alloc::vec;
}

#[cfg(feature = "std")]
pub use actor::{Actor, ActorOptions, ActorRef, ActorStopped, Subscription, WaitFor};
pub use builder::StateBuilder;
#[cfg(feature = "std")]
pub use child::{Child, FutureChild, MachineChild, Spawn};
#[cfg(feature = "std")]
pub use clock::{Clock, SimulatedClock, SystemClock, TimerId};
pub use effect::{Action, Effect, Emitted, Enqueue, Signal};
pub use engine::RestoreError;
pub use event::{Descriptor, EventKey, EventType};
pub use machine::{BuildError, Machine, StateKey, Transition};
pub use snapshot::{Snapshot, StateValue, Status};
#[cfg(feature = "tokio")]
pub use spawner::TokioSpawner;
#[cfg(feature = "std")]
pub use spawner::{BoxFuture, Spawner, ThreadSpawner};

#[cfg(feature = "derive")]
pub use xstate_derive::{machine, EventType, StateKey};
