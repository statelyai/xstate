use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use crate::child::Child;
use crate::effect::Enqueue;
use crate::event::{is_wildcard, Descriptor, EventType};
use crate::machine::{
    resolve_target, ActionFn, BuildError, DoneEventFn, Handler, HandlerFn, Inner, Machine, Node,
    NodeKind, Transition,
};

static NEXT_SERIAL: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);

pub(crate) enum RawHandler<C, E> {
    Forbidden,
    Static(Transition<C>),
    Dynamic(HandlerFn<C, E>),
}

/// Describes one state, or the machine itself.
///
/// [`Machine::builder`] returns the builder for the machine, and
/// [`state`](Self::state) hands a builder for each child state to a closure.
/// Call [`build`](Self::build) on the machine's builder when it is complete.
pub struct StateBuilder<C, E> {
    pub(crate) key: String,
    pub(crate) id: Option<String>,
    pub(crate) kind: Option<NodeKind>,
    pub(crate) initial: Option<String>,
    pub(crate) states: Vec<StateBuilder<C, E>>,
    pub(crate) on: Vec<(String, RawHandler<C, E>)>,
    pub(crate) always: Vec<RawHandler<C, E>>,
    pub(crate) after: Vec<(Duration, RawHandler<C, E>)>,
    pub(crate) on_done: Option<RawHandler<C, E>>,
    pub(crate) entry: Vec<ActionFn<C, E>>,
    pub(crate) exit: Vec<ActionFn<C, E>>,
    pub(crate) invoke: Vec<Child<C, E>>,
    pub(crate) tags: Vec<String>,
    pub(crate) history_default: Vec<String>,
    /// Targets that functions may return, checked when the machine is built.
    pub(crate) declared_targets: Vec<String>,
    /// Only the machine's own builder has a context.
    pub(crate) context: Option<C>,
}

impl<C, E> Machine<C, E> {
    /// Starts describing a machine with this id and starting context.
    ///
    /// Name the context and event types here, so that the closures you pass
    /// to the builder know them: `Machine::<Context, Event>::builder(..)`.
    pub fn builder(id: impl Into<String>, context: C) -> StateBuilder<C, E> {
        let mut root = StateBuilder::new(id.into());
        root.context = Some(context);
        root
    }
}

impl<C, E> StateBuilder<C, E> {
    pub(crate) fn new(key: String) -> Self {
        Self {
            key,
            id: None,
            kind: None,
            initial: None,
            states: Vec::new(),
            on: Vec::new(),
            always: Vec::new(),
            after: Vec::new(),
            on_done: None,
            entry: Vec::new(),
            exit: Vec::new(),
            invoke: Vec::new(),
            tags: Vec::new(),
            history_default: Vec::new(),
            declared_targets: Vec::new(),
            context: None,
        }
    }

    /// Gives the state an id that transitions can target as `"#id"`. Without
    /// one, the id is the path from the machine, such as `player.playing`.
    pub fn id(mut self, id: impl Into<String>) -> Self {
        self.id = Some(id.into());
        self
    }

    /// Names the child state that is entered together with this state.
    pub fn initial(mut self, key: impl Into<String>) -> Self {
        self.initial = Some(key.into());
        self
    }

    /// Adds a child state.
    pub fn state(mut self, key: impl Into<String>, build: impl FnOnce(Self) -> Self) -> Self {
        self.states.push(build(Self::new(key.into())));
        self
    }

    /// Makes this a parallel state: all its child states are active at once.
    pub fn parallel(mut self) -> Self {
        self.kind = Some(NodeKind::Parallel);
        self
    }

    /// Makes this a final state. Entering it completes its parent, and
    /// completes the machine if it is a top-level state.
    pub fn final_state(mut self) -> Self {
        self.kind = Some(NodeKind::Final);
        self
    }

    /// Adds a history state. A transition to it re-enters the child state
    /// that was active when this state was last exited, or `default` the
    /// first time.
    pub fn history(self, key: impl Into<String>, default: impl Into<String>) -> Self {
        self.add_history(key.into(), default.into(), false)
    }

    /// Adds a history state that also remembers the active states nested
    /// below the child state.
    pub fn deep_history(self, key: impl Into<String>, default: impl Into<String>) -> Self {
        self.add_history(key.into(), default.into(), true)
    }

    fn add_history(mut self, key: String, default: String, deep: bool) -> Self {
        let mut history = Self::new(key);
        history.kind = Some(NodeKind::History { deep });
        history.history_default = vec![default];
        self.states.push(history);
        self
    }

    /// On this event, take `transition`. A string is a target:
    /// `.on(Event::SUBMIT, "loading")`.
    ///
    /// `event` is an [`EventKey`](crate::EventKey) such as `Event::SUBMIT`,
    /// which the derive macro makes for each variant. It can also be a
    /// string: an event type, a prefix wildcard such as `"pointer.*"`, or
    /// `"*"` for any event. The most specific one wins.
    pub fn on(mut self, event: impl Descriptor<E>, transition: impl Into<Transition<C>>) -> Self {
        self.on
            .push((event.descriptor(), RawHandler::Static(transition.into())));
        self
    }

    /// On this event, call `transition` to decide what happens. It gets the
    /// context, the event's payload and the effect queue.
    ///
    /// Return `None` to leave the event to a parent state. Queueing something
    /// on `enq` handles the event even when the function returns `None`.
    ///
    /// The function must be deterministic and must not do I/O; queue that
    /// with [`Enqueue::action`]. [`Machine::can`] calls it too.
    pub fn on_with<K, F>(mut self, event: K, transition: F) -> Self
    where
        K: Descriptor<E>,
        K::Payload: 'static,
        E: 'static,
        F: Fn(&C, &K::Payload, &mut Enqueue<'_, C, E>) -> Option<Transition<C>>
            + Send
            + Sync
            + 'static,
    {
        let narrow = event.narrow();
        let handler: HandlerFn<C, E> = Arc::new(move |context, event, enq| {
            let event = event.expect("`on` handlers run for an event");
            // A wildcard matches by name; a key also has to match the variant.
            transition(context, narrow(event)?, enq)
        });
        self.on
            .push((event.descriptor(), RawHandler::Dynamic(handler)));
        self
    }

    /// Ignores this event in this state, and keeps parent states from
    /// handling it.
    pub fn forbid(mut self, event: impl Descriptor<E>) -> Self {
        self.on.push((event.descriptor(), RawHandler::Forbidden));
        self
    }

    /// Takes `transition` as soon as this state is active, without an event.
    pub fn always(mut self, transition: impl Into<Transition<C>>) -> Self {
        self.always.push(RawHandler::Static(transition.into()));
        self
    }

    /// Calls `transition` whenever this state is active and the machine has
    /// just changed. Return `None` to stay. Use it for a branch that depends
    /// on the context.
    pub fn always_with<F>(mut self, transition: F) -> Self
    where
        F: Fn(&C, &mut Enqueue<'_, C, E>) -> Option<Transition<C>> + Send + Sync + 'static,
    {
        let handler: HandlerFn<C, E> = Arc::new(move |context, _, enq| transition(context, enq));
        self.always.push(RawHandler::Dynamic(handler));
        self
    }

    /// Takes `transition` once this state has been active for `delay`. The
    /// timer is dropped when the state is exited.
    pub fn after(mut self, delay: Duration, transition: impl Into<Transition<C>>) -> Self {
        self.after
            .push((delay, RawHandler::Static(transition.into())));
        self
    }

    /// Calls `transition` once this state has been active for `delay`.
    pub fn after_with<F>(mut self, delay: Duration, transition: F) -> Self
    where
        F: Fn(&C, &mut Enqueue<'_, C, E>) -> Option<Transition<C>> + Send + Sync + 'static,
    {
        let handler: HandlerFn<C, E> = Arc::new(move |context, _, enq| transition(context, enq));
        self.after.push((delay, RawHandler::Dynamic(handler)));
        self
    }

    /// Takes `transition` when this state completes: when its active child
    /// is a final state, or for a parallel state when every region is.
    pub fn on_done(mut self, transition: impl Into<Transition<C>>) -> Self {
        self.on_done = Some(RawHandler::Static(transition.into()));
        self
    }

    /// Calls `transition` when this state completes.
    pub fn on_done_with<F>(mut self, transition: F) -> Self
    where
        F: Fn(&C, &mut Enqueue<'_, C, E>) -> Option<Transition<C>> + Send + Sync + 'static,
    {
        let handler: HandlerFn<C, E> = Arc::new(move |context, _, enq| transition(context, enq));
        self.on_done = Some(RawHandler::Dynamic(handler));
        self
    }

    /// Calls `action` when this state is entered.
    pub fn entry<F>(mut self, action: F) -> Self
    where
        F: Fn(&C, &mut Enqueue<'_, C, E>) + Send + Sync + 'static,
    {
        self.entry.push(Arc::new(move |context, enq| {
            action(context, enq);
            None
        }));
        self
    }

    /// Calls `action` when this state is exited.
    /// A machine that finishes exits its active states, so this also runs then.
    pub fn exit<F>(mut self, action: F) -> Self
    where
        F: Fn(&C, &mut Enqueue<'_, C, E>) + Send + Sync + 'static,
    {
        self.exit.push(Arc::new(move |context, enq| {
            action(context, enq);
            None
        }));
        self
    }

    /// Runs a child actor while this state is active. It starts when the
    /// state is entered and is stopped when the state is exited.
    pub fn invoke(mut self, child: impl Into<Child<C, E>>) -> Self {
        self.invoke.push(child.into());
        self
    }

    /// Adds a tag. [`Snapshot::has_tag`](crate::Snapshot::has_tag) is true
    /// while this state is active.
    pub fn tag(mut self, tag: impl Into<String>) -> Self {
        self.tags.push(tag.into());
        self
    }
}

impl<C, E: EventType> StateBuilder<C, E> {
    /// Checks the machine and builds it.
    ///
    /// Every initial state and every target written as a string or a
    /// [`Transition`] value must exist. A target returned from a function is
    /// only checked when that function runs.
    pub fn build(self) -> Result<Machine<C, E>, BuildError> {
        self.build_with_output(|_| ())
    }

    /// Builds a machine that produces `output(context)` when it reaches a
    /// top-level final state.
    pub fn build_with_output<O>(
        self,
        output: impl Fn(&C) -> O + Send + Sync + 'static,
    ) -> Result<Machine<C, E, O>, BuildError> {
        self.build_inner(Arc::new(move |snapshot| output(&snapshot.context)), None)
    }

    /// Builds a machine that tells itself about each completed state with
    /// the event `done_event` makes from that state's id and the id of the
    /// final state that completed it, in place of `on_done`. The SCXML test
    /// runner uses it for `done.state.*` events.
    #[doc(hidden)]
    pub fn build_announcing_done<O>(
        self,
        output: impl Fn(&crate::Snapshot<C>) -> O + Send + Sync + 'static,
        done_event: impl Fn(&str, Option<&str>) -> E + Send + Sync + 'static,
    ) -> Result<Machine<C, E, O>, BuildError> {
        self.build_inner(Arc::new(output), Some(Arc::new(done_event)))
    }

    pub(crate) fn build_inner<O>(
        mut self,
        output: Arc<dyn Fn(&crate::Snapshot<C>) -> O + Send + Sync>,
        done_event: Option<DoneEventFn<E>>,
    ) -> Result<Machine<C, E, O>, BuildError> {
        let context = self
            .context
            .take()
            .expect("`build` is called on the builder from `Machine::builder`");
        let id = self.key.clone();

        let mut nodes: Vec<Node<C, E>> = Vec::new();
        let mut raw: Vec<Raw<C, E>> = Vec::new();
        flatten(self, None, None, &mut nodes, &mut raw)?;

        let mut ids = HashMap::new();
        for (index, node) in nodes.iter().enumerate() {
            if ids.insert(node.id.clone(), index).is_some() {
                return Err(BuildError::DuplicateId {
                    id: node.id.clone(),
                });
            }
        }

        for (index, raw) in raw.into_iter().enumerate() {
            let state = nodes[index].id.clone();
            let resolve_one = |target: &str| {
                resolve_target(&nodes, &ids, index, target).map_err(|reason| {
                    BuildError::UnknownTarget {
                        state: state.clone(),
                        target: target.to_owned(),
                        reason,
                    }
                })
            };
            let resolve = |handler: RawHandler<C, E>| -> Result<Handler<C, E>, BuildError> {
                Ok(match handler {
                    RawHandler::Forbidden => Handler::Forbidden,
                    RawHandler::Dynamic(f) => Handler::Dynamic(f),
                    RawHandler::Static(t) => Handler::Static {
                        targets: {
                            let mut targets = t
                                .targets
                                .iter()
                                .map(|target| resolve_one(target))
                                .collect::<Result<Vec<_>, _>>()?;
                            if let Some((a, b)) = exclusive_pair(&nodes, &targets) {
                                return Err(BuildError::InvalidState {
                                    state: state.clone(),
                                    reason: format!(
                                        "has a transition to both `{}` and `{}`, which cannot be active together",
                                        nodes[a].id, nodes[b].id
                                    ),
                                });
                            }
                            targets.sort_unstable_by(|a, b| b.cmp(a));
                            targets
                        },
                        context: t.context,
                        reenter: t.reenter,
                        update: t.update,
                    },
                })
            };

            let initial = match (&raw.initial, nodes[index].kind) {
                (Some(key), NodeKind::Compound) => Some(
                    nodes[index]
                        .children
                        .iter()
                        .copied()
                        .find(|&c| nodes[c].key == *key)
                        .ok_or_else(|| BuildError::UnknownInitial {
                            state: state.clone(),
                            initial: key.clone(),
                        })?,
                ),
                (None, NodeKind::Compound) => {
                    return Err(BuildError::MissingInitial { state });
                }
                (Some(_), kind) => {
                    return Err(BuildError::InvalidState {
                        state,
                        reason: format!(
                            "names an initial state but is {}",
                            match kind {
                                NodeKind::Parallel => "a parallel state, which enters every child",
                                _ => "not a state with children",
                            }
                        ),
                    });
                }
                (None, _) => None,
            };

            let mut on = Vec::new();
            for (event, handler) in raw.on {
                if !E::TYPES.is_empty() && !is_wildcard(&event) && !E::TYPES.contains(&&*event) {
                    return Err(BuildError::UnknownEvent { state, event });
                }
                on.push((event, resolve(handler)?));
            }
            let always = raw
                .always
                .into_iter()
                .map(&resolve)
                .collect::<Result<_, _>>()?;
            let after = raw
                .after
                .into_iter()
                .map(|(delay, handler)| Ok((delay, resolve(handler)?)))
                .collect::<Result<_, BuildError>>()?;
            let on_done = raw.on_done.map(resolve).transpose()?;
            let mut history_default = raw
                .history_default
                .iter()
                .map(|target| resolve_one(target))
                .collect::<Result<Vec<_>, _>>()?;
            if let Some((a, b)) = exclusive_pair(&nodes, &history_default) {
                return Err(BuildError::InvalidState {
                    state: state.clone(),
                    reason: format!(
                        "defaults to both `{}` and `{}`, which cannot be active together",
                        nodes[a].id, nodes[b].id
                    ),
                });
            }
            if matches!(nodes[index].kind, NodeKind::History { .. }) && history_default.is_empty() {
                // Without a default, a history state goes where its parent
                // starts. Parents are resolved before their children.
                let parent = nodes[index].parent.expect("a history state has a parent");
                history_default.extend(nodes[parent].initial);
            }
            for target in &raw.declared_targets {
                resolve_one(target)?;
            }

            let node = &mut nodes[index];
            node.initial = initial;
            node.on = on;
            node.always = always;
            node.after = after;
            node.on_done = on_done;
            node.history_default = history_default;
        }

        // A history state's default may be another history state, but the
        // chain has to end at a state that can be entered.
        for start in 0..nodes.len() {
            if !matches!(nodes[start].kind, NodeKind::History { .. }) {
                continue;
            }
            let mut seen = vec![start];
            let mut next = nodes[start].history_default.clone();
            while let Some(node) = next.pop() {
                if !matches!(nodes[node].kind, NodeKind::History { .. }) {
                    continue;
                }
                if seen.contains(&node) {
                    return Err(BuildError::InvalidState {
                        state: nodes[start].id.clone(),
                        reason: "is a history state whose default leads back to itself".into(),
                    });
                }
                seen.push(node);
                next.extend(&nodes[node].history_default);
            }
        }

        Ok(Machine {
            inner: Arc::new(Inner {
                id,
                context,
                has_always: nodes.iter().any(|node| !node.always.is_empty()),
                serial: NEXT_SERIAL.fetch_add(1, std::sync::atomic::Ordering::Relaxed),
                nodes,
                ids,
                output,
                done_event,
            }),
        })
    }
}

/// The parts of a state that can only be resolved once every state is known.
struct Raw<C, E> {
    initial: Option<String>,
    on: Vec<(String, RawHandler<C, E>)>,
    always: Vec<RawHandler<C, E>>,
    after: Vec<(Duration, RawHandler<C, E>)>,
    on_done: Option<RawHandler<C, E>>,
    history_default: Vec<String>,
    declared_targets: Vec<String>,
}

/// Two of `targets` that cannot be active together: neither holds the
/// other, and the closest state that holds both is not a parallel state.
pub(crate) fn exclusive_pair<C, E>(
    nodes: &[Node<C, E>],
    targets: &[usize],
) -> Option<(usize, usize)> {
    let within = |node: usize, ancestor: usize| ancestor < node && node <= nodes[ancestor].last;
    for (i, &a) in targets.iter().enumerate() {
        for &b in &targets[i + 1..] {
            if a == b || within(a, b) || within(b, a) {
                continue;
            }
            let mut holder = nodes[a].parent;
            while let Some(node) = holder {
                if within(b, node) {
                    break;
                }
                holder = nodes[node].parent;
            }
            if holder.map(|node| nodes[node].kind) != Some(NodeKind::Parallel) {
                return Some((a, b));
            }
        }
    }
    None
}

/// `path` is the parent's place in the tree: the machine id and the keys
/// down to it. A state without an id of its own is named by its place, as in
/// JavaScript, whatever ids the states above it were given.
fn flatten<C, E>(
    state: StateBuilder<C, E>,
    parent: Option<usize>,
    path: Option<&str>,
    nodes: &mut Vec<Node<C, E>>,
    raw: &mut Vec<Raw<C, E>>,
) -> Result<usize, BuildError> {
    let place = match path {
        // A machine with an empty id names its states by their keys alone.
        Some("") => state.key.clone(),
        Some(path) => format!("{path}.{}", state.key),
        None => state.id.clone().unwrap_or_else(|| state.key.clone()),
    };
    let id = state.id.clone().unwrap_or_else(|| place.clone());
    if let Some(parent) = parent {
        if state.key.is_empty()
            || state.key.contains('#')
            || crate::machine::segments(&state.key).count() != 1
        {
            return Err(BuildError::InvalidKey {
                state: nodes[parent].id.clone(),
                key: state.key,
            });
        }
    }
    let kind = match state.kind {
        Some(kind @ (NodeKind::Final | NodeKind::History { .. })) => {
            if !state.states.is_empty() {
                return Err(BuildError::InvalidState {
                    state: id,
                    reason: "is a final or history state, which cannot have child states".into(),
                });
            }
            kind
        }
        Some(kind) => kind,
        None if state.states.is_empty() => NodeKind::Atomic,
        None => NodeKind::Compound,
    };

    let index = nodes.len();
    nodes.push(Node {
        key: state.key,
        id,
        parent,
        last: index,
        children: Vec::new(),
        kind,
        initial: None,
        on: Vec::new(),
        always: Vec::new(),
        after: Vec::new(),
        on_done: None,
        entry: state.entry,
        exit: state.exit,
        invoke: state.invoke,
        tags: state.tags,
        history_default: Vec::new(),
    });
    raw.push(Raw {
        initial: state.initial,
        on: state.on,
        always: state.always,
        after: state.after,
        on_done: state.on_done,
        history_default: state.history_default,
        declared_targets: state.declared_targets,
    });
    for child in state.states {
        let child = flatten(child, Some(index), Some(&place), nodes, raw)?;
        nodes[index].children.push(child);
    }
    nodes[index].last = nodes.len() - 1;
    Ok(index)
}
