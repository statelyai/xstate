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

use crate::Map as HashMap;
use alloc::sync::Arc;
use core::any::Any;
use core::fmt;
use core::time::Duration;

use crate::child::Child;
use crate::effect::Enqueue;

/// What a transition does: which states to enter and what the context
/// becomes.
///
/// ```
/// use xstate::Transition;
///
/// let stay: Transition<u32> = Transition::stay().context(1);
/// let go: Transition<u32> = Transition::to("loading");
/// let both: Transition<u32> = Transition::to_all(["playback.stopped", "volume.muted"]);
/// ```
///
/// A target is resolved from the state that declares the transition:
///
/// - `"loading"` is a sibling of that state, and `"loading.retrying"` a
///   state below that sibling. On the machine itself, it is a top-level state.
/// - `".details"` is a child of that state.
/// - `"#checkout"` is the state whose id is `checkout`.
#[derive(Clone, Debug, PartialEq)]
pub struct Transition<C> {
    pub(crate) targets: Vec<String>,
    pub(crate) context: Option<C>,
    pub(crate) reenter: bool,
    /// A change to the context as it is once the exit actions have run.
    pub(crate) update: Option<Update<C>>,
    /// The event stops here and nothing happens, as with `forbid`. A JSON
    /// transition with `reject` decides this after its guard.
    pub(crate) refused: bool,
}

/// Makes the next context from the current one. Machines loaded from JSON
/// use it, because their exit actions can assign too.
pub(crate) enum Update<C> {
    Plain(Arc<dyn Fn(&C) -> C + Send + Sync>),
    /// A [`Queueing`] for the machine's event type, which a transition does
    /// not know.
    Queueing(Arc<dyn Any + Send + Sync>),
}

/// An update that can also queue effects.
pub(crate) type Queueing<C, E> = Arc<dyn Fn(&C, &mut Enqueue<'_, C, E>) -> C + Send + Sync>;

impl<C> Clone for Update<C> {
    fn clone(&self) -> Self {
        match self {
            Self::Plain(update) => Self::Plain(update.clone()),
            Self::Queueing(update) => Self::Queueing(update.clone()),
        }
    }
}

impl<C> fmt::Debug for Update<C> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Update")
    }
}

impl<C> PartialEq for Update<C> {
    fn eq(&self, other: &Self) -> bool {
        match (self, other) {
            (Self::Plain(a), Self::Plain(b)) => Arc::ptr_eq(a, b),
            (Self::Queueing(a), Self::Queueing(b)) => Arc::ptr_eq(a, b),
            _ => false,
        }
    }
}

impl<C> Transition<C> {
    /// Go to `target`.
    pub fn to(target: impl Into<String>) -> Self {
        Self {
            targets: vec![target.into()],
            context: None,
            reenter: false,
            update: None,
            refused: false,
        }
    }

    /// Go to several states at once, one per region of a parallel state.
    pub fn to_all<S: Into<String>>(targets: impl IntoIterator<Item = S>) -> Self {
        Self {
            targets: targets.into_iter().map(Into::into).collect(),
            context: None,
            reenter: false,
            update: None,
            refused: false,
        }
    }

    /// Handle the event without leaving any state.
    pub fn stay() -> Self {
        Self {
            targets: Vec::new(),
            context: None,
            reenter: false,
            update: None,
            refused: false,
        }
    }

    /// Replace the context.
    pub fn context(mut self, context: C) -> Self {
        self.context = Some(context);
        self
    }

    /// Applies `update` to the context once the exit actions have run. The
    /// SCXML test runner uses it; a typed machine has no need for it, because
    /// its exit actions cannot change the context.
    #[doc(hidden)]
    pub fn after_exit(mut self, update: impl Fn(&C) -> C + Send + Sync + 'static) -> Self {
        self.update = Some(Update::Plain(Arc::new(update)));
        self
    }

    /// Like [`after_exit`](Self::after_exit), for an update that also queues
    /// effects. `E` has to be the machine's event type.
    #[doc(hidden)]
    pub fn after_exit_with<E: 'static>(
        mut self,
        update: impl Fn(&C, &mut Enqueue<'_, C, E>) -> C + Send + Sync + 'static,
    ) -> Self
    where
        C: 'static,
    {
        let update: Queueing<C, E> = Arc::new(update);
        self.update = Some(Update::Queueing(Arc::new(update)));
        self
    }

    /// Exit and enter the source state again, even if the target is that
    /// state or one below it.
    pub fn reenter(mut self) -> Self {
        self.reenter = true;
        self
    }
}

impl<C> From<&str> for Transition<C> {
    fn from(target: &str) -> Self {
        Self::to(target)
    }
}

impl<C> From<String> for Transition<C> {
    fn from(target: String) -> Self {
        Self::to(target)
    }
}

/// A state name as a Rust value, so that a misspelled state does not compile.
///
/// Derive it for an enum with one variant per state, then use the variants
/// wherever a state key or a sibling target is expected:
///
/// ```
/// use xstate::{EventType, Machine, StateKey};
///
/// #[derive(Clone, Copy, StateKey)]
/// enum Light {
///     Green,
///     Red,
/// }
///
/// #[derive(EventType)]
/// enum Event {
///     Change,
/// }
///
/// let machine = Machine::<(), Event>::builder("light", ())
///     .initial(Light::Green)
///     .state(Light::Green, |s| s.on(Event::CHANGE, Light::Red))
///     .state(Light::Red, |s| s.on(Event::CHANGE, Light::Green))
///     .build()?;
///
/// let (snapshot, _) = machine.initial();
/// assert!(snapshot.matches(Light::Green));
/// # Ok::<(), xstate::BuildError>(())
/// ```
///
/// A key names one state. Whether that state is a sibling of the state that
/// targets it is still checked when the machine is built. For a nested or
/// distant state, write the path or id as a string.
pub trait StateKey {
    /// The state's key in its parent.
    fn key(&self) -> &'static str;
}

impl<C, K: StateKey> From<K> for Transition<C> {
    fn from(target: K) -> Self {
        Self::to(target.key())
    }
}

pub(crate) type HandlerFn<C, E> =
    Arc<dyn Fn(&C, Option<&E>, &mut Enqueue<'_, C, E>) -> Option<Transition<C>> + Send + Sync>;
/// An entry or exit action. It may return a new context.
pub(crate) type ActionFn<C, E> = Arc<dyn Fn(&C, &mut Enqueue<'_, C, E>) -> Option<C> + Send + Sync>;
/// Makes the event that tells the machine a state completed, from that
/// state's id and the id of the final state that completed it.
pub(crate) type DoneEventFn<E> = Arc<dyn Fn(&str, Option<&str>) -> E + Send + Sync>;

pub(crate) enum Handler<C, E> {
    /// The event stops here and no ancestor handles it.
    Forbidden,
    Static {
        targets: Vec<usize>,
        context: Option<C>,
        reenter: bool,
        update: Option<Update<C>>,
    },
    Dynamic(HandlerFn<C, E>),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum NodeKind {
    Atomic,
    Compound,
    Parallel,
    Final,
    History {
        deep: bool,
    },
    /// A state beside a parallel state that is taken once every region that
    /// leads to it waits. It is never active: a transition to it leads to
    /// the waiting state of the source's region instead.
    Join,
}

/// A join, and the transition its parallel state takes once every region
/// that leads to the join waits.
pub(crate) struct JoinEdge<C, E> {
    pub join: usize,
    /// The parallel state beside the join.
    pub owner: usize,
    /// Each region that leads to the join, with the state where it waits.
    pub regions: Vec<(usize, usize)>,
    pub handler: Handler<C, E>,
}

pub(crate) struct Node<C, E> {
    pub key: String,
    pub id: String,
    pub parent: Option<usize>,
    /// The index of this state's last descendant, or its own. States are
    /// stored parents first, so its descendants are the indices up to it.
    pub last: usize,
    pub children: Vec<usize>,
    pub kind: NodeKind,
    pub initial: Option<usize>,
    pub on: Vec<(String, Handler<C, E>)>,
    pub always: Vec<Handler<C, E>>,
    pub after: Vec<(Duration, Handler<C, E>)>,
    pub on_done: Option<Handler<C, E>>,
    pub entry: Vec<ActionFn<C, E>>,
    pub exit: Vec<ActionFn<C, E>>,
    pub invoke: Vec<Child<C, E>>,
    pub tags: Vec<String>,
    /// Where a history state goes when it remembers nothing, and where a
    /// join leads.
    pub history_default: Vec<usize>,
    /// On the state where a region waits at a join: that join.
    pub waiting_for: Option<usize>,
    /// What a diagram draws for this state's transition functions: a label
    /// and the targets of one branch.
    pub drawn: Vec<(String, Vec<usize>)>,
    /// The labels of the transition functions that `drawn` covers fully.
    pub read: Vec<String>,
}

pub(crate) struct Inner<C, E, O> {
    pub id: String,
    pub context: C,
    /// In document order, so a parent comes before its children.
    pub nodes: Vec<Node<C, E>>,
    pub ids: HashMap<String, usize>,
    pub output: Arc<dyn Fn(&crate::Snapshot<C>) -> O + Send + Sync>,
    /// When set, a completed state is announced with this event, which
    /// states handle like any other, instead of through `on_done`.
    pub done_event: Option<DoneEventFn<E>>,
    /// Whether any state has an eventless transition.
    pub has_always: bool,
    /// The joins, in document order.
    pub joins: Vec<JoinEdge<C, E>>,
    /// Tells this machine's snapshots from any other machine's.
    pub serial: u64,
    /// The states that have no child that can be active.
    pub childless: crate::set::NodeSet,
    /// Whether any state is a history state.
    pub has_history: bool,
    /// The steps this machine has already worked out.
    pub plans: crate::plan::Plans,
}

/// A statechart: states, the transitions between them, and the starting
/// context.
///
/// `C` is the context, `E` the event type and `O` the output the machine
/// produces when it reaches a top-level final state.
///
/// A machine never changes and is cheap to clone. Compute with it directly
/// through [`initial`](Self::initial) and [`transition`](Self::transition),
/// or run it with an [`Actor`](crate::Actor).
///
/// ```
/// use xstate::{EventType, Machine, Transition};
///
/// #[derive(EventType)]
/// enum Event {
///     Toggle,
/// }
///
/// let machine = Machine::<u32, Event>::builder("toggle", 0)
///     .initial("off")
///     .state("off", |s| s.on(Event::TOGGLE, "on"))
///     .state("on", |s| {
///         s.on_with(Event::TOGGLE, |count, _event, _enq| {
///             Some(Transition::to("off").context(count + 1))
///         })
///     })
///     .build()?;
///
/// let (snapshot, _effects) = machine.initial();
/// let (snapshot, _effects) = machine.transition(&snapshot, Event::Toggle);
/// assert!(snapshot.matches("on"));
/// # Ok::<(), xstate::BuildError>(())
/// ```
pub struct Machine<C, E, O = ()> {
    pub(crate) inner: Arc<Inner<C, E, O>>,
}

impl<C, E, O> Clone for Machine<C, E, O> {
    fn clone(&self) -> Self {
        Self {
            inner: self.inner.clone(),
        }
    }
}

impl<C, E, O> fmt::Debug for Machine<C, E, O> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Machine")
            .field("id", &self.inner.id)
            .field("states", &self.state_ids().collect::<Vec<_>>())
            .finish()
    }
}

impl<C, E, O> Machine<C, E, O> {
    /// The machine's id.
    pub fn id(&self) -> &str {
        &self.inner.id
    }

    /// The id of every state, parents before their children. The first is
    /// the machine itself.
    pub fn state_ids(&self) -> impl Iterator<Item = &str> {
        self.inner.nodes.iter().map(|n| n.id.as_str())
    }
}

/// Splits a path at each `.` that is not written as `\.`. The backslash
/// stays in the segment: a state whose key contains a dot is named with it.
pub(crate) fn segments(path: &str) -> impl Iterator<Item = &str> {
    let mut rest = Some(path);
    core::iter::from_fn(move || {
        let path = rest?;
        let bytes = path.as_bytes();
        let mut at = 0;
        while at < bytes.len() {
            match bytes[at] {
                b'\\' if bytes.get(at + 1) == Some(&b'.') => at += 2,
                b'.' => break,
                _ => at += 1,
            }
        }
        if at < bytes.len() {
            rest = Some(&path[at + 1..]);
            Some(&path[..at])
        } else {
            rest = None;
            Some(path)
        }
    })
}

/// Finds the state a target string refers to, seen from `source`.
pub(crate) fn resolve_target<C, E>(
    nodes: &[Node<C, E>],
    ids: &HashMap<String, usize>,
    source: usize,
    target: &str,
) -> Result<usize, String> {
    let descend = |start: usize, path: &str| -> Result<usize, String> {
        let mut current = start;
        for key in segments(path) {
            current = nodes[current]
                .children
                .iter()
                .copied()
                .find(|&c| nodes[c].key == key)
                .ok_or_else(|| {
                    format!("state `{}` has no child `{key}`", label(&nodes[current].id))
                })?;
        }
        Ok(current)
    };

    if let Some(rest) = target.strip_prefix('#') {
        // An exact lookup, as in JavaScript: the text after `#` is a state's
        // id and is never split into a path.
        return ids
            .get(rest)
            .copied()
            .ok_or_else(|| format!("no state has the id `{rest}`"));
    }
    if let Some(path) = target.strip_prefix('.') {
        return descend(source, path);
    }
    descend(nodes[source].parent.unwrap_or(source), target)
}

/// Why [`StateBuilder::build`](crate::StateBuilder::build) refused a machine.
#[derive(Clone, Debug, PartialEq, Eq)]
#[non_exhaustive]
#[allow(missing_docs)]
pub enum BuildError {
    /// A state with child states names no initial child.
    MissingInitial { state: String },
    /// The initial child is not one of the state's children.
    UnknownInitial { state: String, initial: String },
    /// A transition targets a state that does not exist.
    UnknownTarget {
        state: String,
        target: String,
        reason: String,
    },
    /// A state listens for an event type the event enum cannot produce.
    UnknownEvent { state: String, event: String },
    /// Two states share an id.
    DuplicateId { id: String },
    /// A state key is empty, or contains `#` or a `.` that is not written `\.`.
    InvalidKey { state: String, key: String },
    /// A final or history state has child states, or a parallel state names
    /// an initial child.
    InvalidState { state: String, reason: String },
}

/// The name to print for a state: a machine without an id has a root state
/// whose id is empty.
pub(crate) fn label(id: &str) -> &str {
    if id.is_empty() {
        "(machine)"
    } else {
        id
    }
}

impl fmt::Display for BuildError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let text = Described(self).to_string();
        f.write_str(&text.replace("state ``", "state `(machine)`"))
    }
}

struct Described<'a>(&'a BuildError);

impl fmt::Display for Described<'_> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self.0 {
            BuildError::MissingInitial { state } => {
                write!(f, "state `{state}` has child states but no initial state")
            }
            BuildError::UnknownInitial { state, initial } => {
                write!(f, "state `{state}` has no child `{initial}` to start in")
            }
            BuildError::UnknownTarget {
                state,
                target,
                reason,
            } => write!(
                f,
                "a transition on state `{state}` targets `{target}`: {reason}"
            ),
            BuildError::UnknownEvent { state, event } => write!(
                f,
                "state `{state}` listens for `{event}`, which is not an event type"
            ),
            BuildError::DuplicateId { id } => write!(f, "two states have the id `{id}`"),
            BuildError::InvalidKey { state, key } => write!(
                f,
                "state `{state}` has a child with the key `{key}`; keys cannot be empty or contain `#`, and a `.` in a key is written `\\.`"
            ),
            BuildError::InvalidState { state, reason } => write!(f, "state `{state}` {reason}"),
        }
    }
}

#[cfg(feature = "std")]
impl std::error::Error for BuildError {}
