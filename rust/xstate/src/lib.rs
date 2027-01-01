#![doc = include_str!("../../README.md")]
#![warn(missing_docs)]
#![allow(clippy::type_complexity)]

mod actor;
mod builder;
mod child;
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
mod spawner;

pub use actor::{Actor, ActorOptions, ActorRef, ActorStopped, Subscription, WaitFor};
pub use builder::StateBuilder;
pub use child::{Child, FutureChild, MachineChild, Spawn};
pub use clock::{Clock, SimulatedClock, SystemClock, TimerId};
pub use effect::{Action, Effect, Emitted, Enqueue, Signal};
pub use engine::RestoreError;
pub use event::{Descriptor, EventKey, EventType};
pub use machine::{BuildError, Machine, StateKey, Transition};
pub use snapshot::{Snapshot, StateValue, Status};
#[cfg(feature = "tokio")]
pub use spawner::TokioSpawner;
pub use spawner::{BoxFuture, Spawner, ThreadSpawner};

#[cfg(feature = "derive")]
pub use xstate_derive::{machine, EventType, StateKey};
