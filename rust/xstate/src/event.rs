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

/// An event a machine can receive.
///
/// Derive it for an enum with one variant per event:
///
/// ```
/// use xstate::EventType;
///
/// #[derive(EventType)]
/// enum Event {
///     Toggle,
///     #[event(rename = "volume.set")]
///     SetVolume(u8),
/// }
///
/// assert_eq!(Event::Toggle.event_type(), "Toggle");
/// assert_eq!(Event::SetVolume(3).event_type(), "volume.set");
/// assert_eq!(Event::TYPES, ["Toggle", "volume.set"]);
/// // One key per variant, for `StateBuilder::on`.
/// assert_eq!(Event::SET_VOLUME.event_type(), "volume.set");
/// ```
pub trait EventType {
    /// Every event type this Rust type can produce.
    ///
    /// When this list is not empty, building a machine fails if a state
    /// listens for an event type that is not in it. The derive macro fills it
    /// in. Leave it empty to skip that check.
    const TYPES: &'static [&'static str] = &[];

    /// The name states use to listen for this event, such as `"submit"`.
    fn event_type(&self) -> &str;
}

impl EventType for &'static str {
    fn event_type(&self) -> &str {
        self
    }
}

impl EventType for String {
    fn event_type(&self) -> &str {
        self
    }
}

/// One event of the event type `E`, as a value a state can listen for.
///
/// `#[derive(EventType)]` makes one for each variant, named in capitals:
/// `Event::Deposit(u32)` gets `Event::DEPOSIT`. A handler registered with a
/// key is checked by the compiler and gets the variant's payload `P`:
///
/// | Variant | Payload |
/// | --- | --- |
/// | `Close` | `()` |
/// | `Deposit(u32)` | `u32` |
/// | `Resize(u32, u32)`, `Move { x: i32, y: i32 }` | The whole event |
///
/// ```
/// use xstate::{EventType, Machine, Transition};
///
/// #[derive(EventType)]
/// enum Event {
///     Deposit(u32),
///     Close,
/// }
///
/// let machine = Machine::<u32, Event>::builder("account", 0)
///     .initial("open")
///     .state("open", |s| {
///         s.on_with(Event::DEPOSIT, |balance, amount, _enq| {
///             Some(Transition::stay().context(balance + amount))
///         })
///         .on(Event::CLOSE, "closed")
///     })
///     .state("closed", |s| s)
///     .build()?;
/// # Ok::<(), xstate::BuildError>(())
/// ```
///
/// An event that does not exist, or a handler that expects the wrong
/// payload, does not compile:
///
/// ```compile_fail
/// # use xstate::{EventType, Machine, Transition};
/// # #[derive(EventType)]
/// # enum Event { Deposit(u32), Close }
/// Machine::<u32, Event>::builder("account", 0)
///     .on_with(Event::DEPOSIT, |balance, amount: &String, _enq| None);
/// ```
///
/// ```compile_fail
/// # use xstate::{EventType, Machine, Transition};
/// # #[derive(EventType)]
/// # enum Event { Deposit(u32), Close }
/// Machine::<u32, Event>::builder("account", 0).on(Event::CLOSED, "closed");
/// ```
pub struct EventKey<E, P: ?Sized = E> {
    event_type: &'static str,
    narrow: fn(&E) -> Option<&P>,
}

impl<E, P: ?Sized> EventKey<E, P> {
    /// A key for the events of type `event_type`. `narrow` returns the
    /// payload of such an event, and `None` for any other event.
    pub const fn new(event_type: &'static str, narrow: fn(&E) -> Option<&P>) -> Self {
        Self { event_type, narrow }
    }

    /// The event type this key stands for.
    pub const fn event_type(&self) -> &'static str {
        self.event_type
    }
}

impl<E, P: ?Sized> Clone for EventKey<E, P> {
    fn clone(&self) -> Self {
        *self
    }
}

impl<E, P: ?Sized> Copy for EventKey<E, P> {}

/// What a state can listen for: an [`EventKey`], or a string.
///
/// A string is an event type, a prefix wildcard such as `"pointer.*"`, or
/// `"*"` for any event. Its handlers get the whole event.
pub trait Descriptor<E> {
    /// What a handler for this descriptor is given.
    type Payload: ?Sized;

    /// The event type or wildcard.
    fn descriptor(&self) -> String;

    /// Gets the payload out of a matching event.
    fn narrow(&self) -> fn(&E) -> Option<&Self::Payload>;
}

impl<E, P: ?Sized> Descriptor<E> for EventKey<E, P> {
    type Payload = P;

    fn descriptor(&self) -> String {
        self.event_type.to_owned()
    }

    fn narrow(&self) -> fn(&E) -> Option<&P> {
        self.narrow
    }
}

impl<E> Descriptor<E> for &str {
    type Payload = E;

    fn descriptor(&self) -> String {
        (*self).to_owned()
    }

    fn narrow(&self) -> fn(&E) -> Option<&E> {
        |event| Some(event)
    }
}

impl<E> Descriptor<E> for String {
    type Payload = E;

    fn descriptor(&self) -> String {
        self.clone()
    }

    fn narrow(&self) -> fn(&E) -> Option<&E> {
        |event| Some(event)
    }
}

/// How well an event descriptor such as `"pointer.*"` matches an event type.
/// `None` means no match. A higher number is a more specific match.
pub(crate) fn descriptor_score(descriptor: &str, event_type: &str) -> Option<usize> {
    if descriptor == event_type {
        return Some(usize::MAX);
    }
    if descriptor == "*" {
        return Some(0);
    }
    let prefix = descriptor.strip_suffix(".*")?;
    let rest = event_type.strip_prefix(prefix)?;
    (rest.is_empty() || rest.starts_with('.')).then_some(prefix.len() + 1)
}

pub(crate) fn is_wildcard(descriptor: &str) -> bool {
    descriptor == "*" || descriptor.ends_with(".*")
}
