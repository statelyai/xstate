#[cfg(not(feature = "std"))]
#[allow(unused_imports)]
use alloc::{
    borrow::ToOwned,
    boxed::Box,
    format,
    string::{String, ToString},
    vec,
    vec::Vec,
};

use alloc::sync::Arc;
use core::any::Any;
use core::fmt;
use core::time::Duration;

use crate::child::{Child, Spawn};

/// Something a machine can be given: an event, or a timer or completion the
/// machine asked for earlier.
///
/// Any event converts into a signal, so `machine.transition(&snapshot, event)`
/// works. The other signals come out of [`Effect::Schedule`] and go back in
/// when their delay has passed.
pub struct Signal<E>(pub(crate) Sig<E>);

pub(crate) enum Sig<E> {
    Event(E),
    After { node: usize, index: usize },
    Done(usize),
}

impl<E: Clone> Clone for Signal<E> {
    fn clone(&self) -> Self {
        Self(match &self.0 {
            Sig::Event(event) => Sig::Event(event.clone()),
            Sig::After { node, index } => Sig::After {
                node: *node,
                index: *index,
            },
            Sig::Done(node) => Sig::Done(*node),
        })
    }
}

impl<E> From<E> for Signal<E> {
    fn from(event: E) -> Self {
        Self(Sig::Event(event))
    }
}

impl<E: fmt::Debug> fmt::Debug for Signal<E> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match &self.0 {
            Sig::Event(event) => f.debug_tuple("Event").field(event).finish(),
            Sig::After { node, index } => write!(f, "After({node}, {index})"),
            Sig::Done(node) => write!(f, "Done({node})"),
        }
    }
}

/// A side effect queued with [`Enqueue::action`].
pub struct Action(pub(crate) Box<dyn FnOnce() + Send>);

impl Action {
    /// Runs the effect.
    pub fn run(self) {
        (self.0)()
    }
}

/// A value queued with [`Enqueue::emit`].
#[derive(Clone)]
pub struct Emitted(pub(crate) Arc<dyn Any + Send + Sync>);

impl Emitted {
    /// The emitted value, if it is a `T`.
    pub fn downcast_ref<T: Any>(&self) -> Option<&T> {
        self.0.downcast_ref()
    }
}

/// What a transition asks its host to do.
///
/// [`Machine::transition`](crate::Machine::transition) computes effects
/// without running them. An [`Actor`](crate::Actor) runs them once the
/// transition has settled.
#[non_exhaustive]
#[allow(missing_docs)]
pub enum Effect<E> {
    /// Run a side effect.
    Action(Action),
    /// Give a value to the actor's [`on`](crate::Actor::on) listeners.
    Emit(Emitted),
    /// After `delay`, pass `signal` to the machine. A later schedule with the
    /// same `id` replaces this one. Without an id it cannot be replaced or
    /// cancelled.
    Schedule {
        id: Option<String>,
        delay: Duration,
        signal: Signal<E>,
    },
    /// Forget the schedule with this `id`.
    Cancel { id: String },
    /// Start a child actor.
    Spawn(Spawn<E>),
    /// Stop the child actor with this `id`.
    Stop { id: String },
    /// Send an event to the child actor with this `id`.
    SendTo {
        id: String,
        event: Box<dyn Any + Send>,
    },
}

impl<E> fmt::Debug for Effect<E> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Action(_) => f.write_str("Action"),
            Self::Emit(_) => f.write_str("Emit"),
            Self::Schedule { id, delay, .. } => write!(f, "Schedule({id:?}, {delay:?})"),
            Self::Cancel { id } => write!(f, "Cancel({id:?})"),
            Self::Spawn(spawn) => write!(f, "Spawn({:?})", spawn.id()),
            Self::Stop { id } => write!(f, "Stop({id:?})"),
            Self::SendTo { id, .. } => write!(f, "SendTo({id:?})"),
        }
    }
}

/// Queues effects from inside a transition, entry or exit function.
///
/// Nothing runs while the function does. The machine returns what was queued
/// as [`Effect`]s, and an actor runs them after the transition.
pub struct Enqueue<'a, C, E> {
    context: &'a C,
    active: &'a dyn Fn(&str) -> bool,
    pub(crate) effects: Vec<Effect<E>>,
    pub(crate) raised: Vec<E>,
}

impl<'a, C, E> Enqueue<'a, C, E> {
    pub(crate) fn new(context: &'a C, active: &'a dyn Fn(&str) -> bool) -> Self {
        Self {
            context,
            active,
            effects: Vec::new(),
            raised: Vec::new(),
        }
    }

    pub(crate) fn is_empty(&self) -> bool {
        self.effects.is_empty() && self.raised.is_empty()
    }

    /// Whether a state is active right now, before this transition. `state`
    /// is a path from the machine such as `"volume.muted"`, or an id such as
    /// `"#muted"`. Use it to make a transition depend on another region.
    ///
    /// # Panics
    ///
    /// Panics if the machine has no such state.
    pub fn is_in(&self, state: &str) -> bool {
        (self.active)(state)
    }

    /// Runs `effect` after the transition. Put I/O here, not in the
    /// transition function itself.
    pub fn action(&mut self, effect: impl FnOnce() + Send + 'static) {
        self.effects.push(Effect::Action(Action(Box::new(effect))));
    }

    /// Handles `event` in this same step, before any event sent from outside.
    pub fn raise(&mut self, event: E) {
        self.raised.push(event);
    }

    /// Sends `event` to this machine after `delay`.
    pub fn raise_after(&mut self, delay: Duration, event: E) {
        self.effects.push(Effect::Schedule {
            id: None,
            delay,
            signal: Signal::from(event),
        });
    }

    /// Sends `event` to this machine after `delay`. Scheduling again with the
    /// same `id` replaces the earlier schedule, and [`cancel`](Self::cancel)
    /// drops it.
    pub fn schedule(&mut self, id: impl Into<String>, delay: Duration, event: E) {
        self.effects.push(Effect::Schedule {
            id: Some(id.into()),
            delay,
            signal: Signal::from(event),
        });
    }

    /// Drops the event scheduled under `id`, if it has not been sent yet.
    pub fn cancel(&mut self, id: impl Into<String>) {
        self.effects.push(Effect::Cancel { id: id.into() });
    }

    /// Gives `value` to listeners registered with
    /// [`Actor::on`](crate::Actor::on) for its type, and to a parent that
    /// [`listen`](crate::MachineChild::listen)s for it.
    pub fn emit<T: Any + Send + Sync>(&mut self, value: T) {
        self.effects.push(Effect::Emit(Emitted(Arc::new(value))));
    }

    /// Sends `event` to the child actor with this id. The event is dropped if
    /// there is no such child or the child takes another event type.
    pub fn send_to<T: Any + Send>(&mut self, child_id: impl Into<String>, event: T) {
        self.effects.push(Effect::SendTo {
            id: child_id.into(),
            event: Box::new(event),
        });
    }

    /// Starts a child actor that runs until it is stopped or this actor
    /// stops. Use [`invoke`](crate::StateBuilder::invoke) for a child that
    /// should only live while a state is active.
    ///
    /// The child is given the context from before this transition. Move any
    /// newer value it needs into its closure.
    pub fn spawn(&mut self, child: impl Into<Child<C, E>>)
    where
        C: Clone + Send + 'static,
        E: 'static,
    {
        let child = child.into();
        self.effects
            .push(Effect::Spawn(child.instantiate(self.context)));
    }

    /// Stops the child actor with this id.
    pub fn stop(&mut self, child_id: impl Into<String>) {
        self.effects.push(Effect::Stop {
            id: child_id.into(),
        });
    }
}
