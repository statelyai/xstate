//! The statechart algorithm: selecting transitions, exiting and entering
//! states, and settling eventless transitions and raised events.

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

use alloc::collections::{BTreeMap, VecDeque};
use alloc::sync::Arc;
use core::fmt;

use crate::effect::{Effect, Enqueue, Sig, Signal};
use crate::event::{descriptor_score, EventType};
use crate::few::Few;
use crate::machine::{resolve_target, Handler, Inner, Machine, NodeKind, Queueing, Update};
use crate::plan::{self, Key, Plan, Shape};
use crate::set::NodeSet;
use crate::snapshot::{Cache, Cached, Snapshot, StateValue, Status};

/// More steps than this without waiting for an event means the machine is
/// looping.
const MAX_MICROSTEPS: usize = 10_000;

/// A snapshot that does not fit the machine it was given to.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RestoreError(String);

impl fmt::Display for RestoreError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "snapshot does not fit this machine: {}", self.0)
    }
}

#[cfg(feature = "std")]
impl std::error::Error for RestoreError {}

/// The mutable state of one macrostep.
struct Work<C, E> {
    config: NodeSet,
    context: C,
    history: BTreeMap<usize, Vec<usize>>,
    effects: Vec<Effect<E>>,
    internal: VecDeque<Sig<E>>,
    done: bool,
    /// How the active states look in a snapshot, when the last step knew.
    shape: Option<Arc<Shape>>,
}

enum Trigger<'a, E> {
    Event(&'a E),
    Always,
    After(usize, usize),
    Done(usize),
}

#[derive(Clone, Copy)]
struct Domain {
    node: usize,
    with_self: bool,
}

enum Targets<'a> {
    /// The targets of a transition written as data.
    Fixed(&'a [usize]),
    /// What a transition function returned.
    Returned(Few<usize>),
}

impl core::ops::Deref for Targets<'_> {
    type Target = [usize];

    fn deref(&self) -> &[usize] {
        match self {
            Self::Fixed(targets) => targets,
            Self::Returned(targets) => targets,
        }
    }
}

/// What a state answers when it is asked for a transition.
enum Offer<'a, C, E> {
    /// The event stops here.
    Forbidden,
    Taken(&'a Handler<C, E>, Taken<'a, C, E>),
    Nothing,
}

/// A transition that was selected, with what its function returned.
struct Taken<'a, C, E> {
    source: usize,
    /// Highest index first, so that a target below another comes before it.
    targets: Targets<'a>,
    reenter: bool,
    context: Option<C>,
    update: Option<Update<C>>,
    refused: bool,
    effects: Vec<Effect<E>>,
    raised: Vec<E>,
    /// The join this transition takes, for the transition of a parallel
    /// state whose regions all wait at it.
    join: Option<usize>,
}

impl<C, E, O> Machine<C, E, O>
where
    C: Clone + Send + 'static,
    E: EventType + 'static,
{
    /// The snapshot the machine starts in, and the effects of entering it.
    pub fn initial(&self) -> (Snapshot<C>, Vec<Effect<E>>) {
        let inner = &*self.inner;
        let mut work = Work {
            config: NodeSet::new(),
            context: inner.context.clone(),
            history: BTreeMap::new(),
            effects: Vec::new(),
            internal: VecDeque::new(),
            done: false,
            shape: None,
        };
        let mut enter = NodeSet::new();
        inner.add_descendants(&work, 0, &mut enter, false);
        inner.enter_states(&mut work, enter);
        if work.done {
            inner.leave_when_done(&mut work);
        }
        inner.settle(&mut work);
        inner.finish(work)
    }

    /// The snapshot after `signal`, and the effects of getting there.
    ///
    /// Nothing runs: effects come back as data. If no state handles the
    /// event, the snapshot comes back unchanged with no effects.
    ///
    /// # Panics
    ///
    /// Panics if the snapshot is from a different machine, if a transition
    /// function returns a target that does not exist, or if eventless
    /// transitions and raised events never settle.
    pub fn transition(
        &self,
        snapshot: &Snapshot<C>,
        signal: impl Into<Signal<E>>,
    ) -> (Snapshot<C>, Vec<Effect<E>>) {
        self.step(snapshot, signal.into())
            .unwrap_or_else(|| (snapshot.clone(), Vec::new()))
    }

    /// Like `transition`, but `None` when nothing handled the signal.
    pub(crate) fn step(
        &self,
        snapshot: &Snapshot<C>,
        signal: Signal<E>,
    ) -> Option<(Snapshot<C>, Vec<Effect<E>>)> {
        if snapshot.status != Status::Active {
            return None;
        }
        let inner = &*self.inner;
        let mut work = inner.work_from(snapshot).unwrap_or_else(|e| panic!("{e}"));
        let taken = inner.select_signal(&work, &signal.0);
        if taken.is_empty() {
            return None;
        }
        inner.microstep(&mut work, taken);
        inner.settle(&mut work);
        Some(inner.finish(work))
    }

    /// Whether `event` would be handled in this snapshot.
    ///
    /// This calls the transition functions for the event, so they must be
    /// safe to call more than once.
    pub fn can(&self, snapshot: &Snapshot<C>, event: &E) -> bool {
        if snapshot.status != Status::Active {
            return false;
        }
        let inner = &*self.inner;
        let work = inner.work_from(snapshot).unwrap_or_else(|e| panic!("{e}"));
        inner
            .select(&work, &Trigger::Event(event))
            .iter()
            .any(|taken| !taken.refused)
    }

    /// The machine's output, once the snapshot is done.
    pub fn output(&self, snapshot: &Snapshot<C>) -> Option<O> {
        snapshot.is_done().then(|| (self.inner.output)(snapshot))
    }

    /// A snapshot in the given states with the given context, without
    /// running anything. `value` may leave out states that are entered by
    /// default: `"playing"` stands for `{ "playing": "normal" }`.
    pub fn resolve_state(
        &self,
        value: StateValue,
        context: C,
    ) -> Result<Snapshot<C>, RestoreError> {
        let inner = &*self.inner;
        let partial = Snapshot {
            value: Arc::new(value),
            context,
            status: Status::Active,
            tags: Default::default(),
            history: Default::default(),
            cache: Default::default(),
        };
        let mut work = inner.work_from(&partial)?;
        work.done = inner.is_complete(&work.config, 0);
        Ok(inner.finish(work).0)
    }

    /// Checks that a saved snapshot fits this machine, and returns the
    /// effects that bring its timers and invoked actors back.
    ///
    /// Entry actions do not run again. Delays start over.
    pub fn restore(&self, snapshot: &Snapshot<C>) -> Result<Vec<Effect<E>>, RestoreError> {
        let inner = &*self.inner;
        let work = inner.work_from(snapshot)?;
        let mut effects = Vec::new();
        if snapshot.status == Status::Active {
            for node in work.config.iter() {
                inner.start_activities(node, &work.context, &mut effects);
            }
        }
        Ok(effects)
    }
}

impl<C, E, O> Inner<C, E, O>
where
    C: Clone + Send + 'static,
    E: EventType + 'static,
{
    // ----- tree helpers -----

    fn parent(&self, node: usize) -> Option<usize> {
        self.nodes[node].parent
    }

    /// Whether `node` is strictly below `ancestor`.
    fn is_descendant(&self, node: usize, ancestor: usize) -> bool {
        ancestor < node && node <= self.nodes[ancestor].last
    }

    fn is_history(&self, node: usize) -> bool {
        matches!(self.nodes[node].kind, NodeKind::History { .. })
    }

    /// Child states that can be active, which leaves out history states.
    fn regions(&self, node: usize) -> impl Iterator<Item = usize> + '_ {
        self.nodes[node]
            .children
            .iter()
            .copied()
            .filter(|&c| !self.is_history(c) && self.nodes[c].kind != NodeKind::Join)
    }

    /// The active child of an active compound state. States are numbered
    /// parents first, so it is the first active state after `node`.
    fn active_child(&self, config: &NodeSet, node: usize) -> Option<usize> {
        config.first_in(node + 1, self.nodes[node].last)
    }

    /// The active states that have no active child. The cost depends on
    /// the number of active states, not on how many children they have.
    fn active_leaves(&self, config: &NodeSet) -> NodeSet {
        // An active state with a child that can be active has one active.
        config.intersection(&self.childless)
    }

    /// Whether a state has completed: it is an active final state, its
    /// active child is final, or all the regions of a parallel state have
    /// completed.
    fn is_complete(&self, config: &NodeSet, node: usize) -> bool {
        match self.nodes[node].kind {
            NodeKind::Compound => self
                .active_child(config, node)
                .is_some_and(|c| self.nodes[c].kind == NodeKind::Final),
            NodeKind::Parallel => self.regions(node).all(|c| self.is_complete(config, c)),
            NodeKind::Final => config.contains(&node),
            _ => false,
        }
    }

    /// The check behind [`Enqueue::is_in`].
    fn active_check<'a>(&'a self, config: &'a NodeSet) -> impl Fn(&str) -> bool + 'a {
        move |state| {
            // From the root, a plain path names a top-level state.
            let node = resolve_target(&self.nodes, &self.ids, 0, state).unwrap_or_else(|reason| {
                panic!(
                    "machine `{}` was asked whether `{state}` is active: {reason}",
                    self.id
                )
            });
            config.contains(&node)
        }
    }

    // ----- snapshots -----

    fn work_from(&self, snapshot: &Snapshot<C>) -> Result<Work<C, E>, RestoreError> {
        if let Some(cached) = &snapshot.cache.0 {
            if cached.machine == self.serial {
                return Ok(Work {
                    config: cached.config.clone(),
                    context: snapshot.context.clone(),
                    history: cached.history.clone(),
                    effects: Vec::new(),
                    internal: VecDeque::new(),
                    done: false,
                    shape: None,
                });
            }
        }
        let mut config = NodeSet::new();
        self.add_value(0, &snapshot.value, &mut config)
            .map_err(RestoreError)?;
        let mut history = BTreeMap::new();
        for (id, remembered) in &snapshot.history {
            let lookup = |id: &String| {
                self.ids
                    .get(id)
                    .copied()
                    .ok_or_else(|| RestoreError(format!("no state has the id `{id}`")))
            };
            let node = lookup(id)?;
            let Some(parent) = self.parent(node).filter(|_| self.is_history(node)) else {
                return Err(RestoreError(format!("`{id}` is not a history state")));
            };
            let remembered: Vec<usize> = remembered.iter().map(lookup).collect::<Result<_, _>>()?;
            let shallow = self.nodes[node].kind == (NodeKind::History { deep: false });
            for &state in &remembered {
                // A shallow history state remembers children of its parent,
                // a deep one any states below it.
                let placed = if shallow {
                    self.parent(state) == Some(parent)
                } else {
                    self.is_descendant(state, parent)
                };
                if self.is_history(state) || !placed {
                    return Err(RestoreError(format!(
                        "history state `{id}` cannot remember `{}`",
                        self.nodes[state].id
                    )));
                }
            }
            if let Some((a, b)) = crate::builder::exclusive_pair(&self.nodes, &remembered) {
                return Err(RestoreError(format!(
                    "history state `{id}` cannot remember both `{}` and `{}`",
                    self.nodes[a].id, self.nodes[b].id
                )));
            }
            history.insert(node, remembered.into_iter().collect());
        }
        Ok(Work {
            config,
            context: snapshot.context.clone(),
            history,
            effects: Vec::new(),
            internal: VecDeque::new(),
            done: false,
            shape: None,
        })
    }

    fn add_value(
        &self,
        node: usize,
        value: &StateValue,
        config: &mut NodeSet,
    ) -> Result<(), String> {
        config.insert(node);
        let child = |key: &str| {
            self.regions(node)
                .find(|&c| self.nodes[c].key == key)
                .ok_or_else(|| {
                    format!(
                        "state `{}` has no child `{key}`",
                        crate::machine::label(&self.nodes[node].id)
                    )
                })
        };
        match value {
            StateValue::Atomic(key) => {
                self.add_default(child(key)?, config);
                if self.nodes[node].kind == NodeKind::Parallel {
                    for region in self.regions(node).collect::<Vec<_>>() {
                        if !config.contains(&region) {
                            self.add_default(region, config);
                        }
                    }
                }
            }
            StateValue::Compound(map) => {
                if matches!(self.nodes[node].kind, NodeKind::Compound) && map.len() > 1 {
                    return Err(format!(
                        "state `{}` can only have one active child",
                        self.nodes[node].id
                    ));
                }
                for (key, value) in map {
                    self.add_value(child(key)?, value, config)?;
                }
                // Fill in whatever the value left out.
                match self.nodes[node].kind {
                    NodeKind::Compound if map.is_empty() => self
                        .add_default(self.nodes[node].initial.expect("checked at build"), config),
                    NodeKind::Parallel => {
                        for region in self.regions(node).collect::<Vec<_>>() {
                            if !config.contains(&region) {
                                self.add_default(region, config);
                            }
                        }
                    }
                    _ => {}
                }
            }
        }
        Ok(())
    }

    /// Activates a state and the states it enters by default.
    fn add_default(&self, node: usize, config: &mut NodeSet) {
        if self.is_history(node) {
            // A history state that is the initial state stands for its
            // default target.
            let parent = self.parent(node).expect("a history state has a parent");
            let mut between = Vec::new();
            for &target in &self.nodes[node].history_default {
                let mut above = self.parent(target);
                while let Some(state) = above.filter(|&s| s != parent) {
                    config.insert(state);
                    between.push(state);
                    above = self.parent(state);
                }
                self.add_default(target, config);
            }
            // A parallel state on the way to a target also enters the
            // regions that no target names.
            for state in between {
                if self.nodes[state].kind == NodeKind::Parallel {
                    for region in self.regions(state).collect::<Vec<_>>() {
                        if !config.contains(&region) {
                            self.add_default(region, config);
                        }
                    }
                }
            }
            return;
        }
        config.insert(node);
        match self.nodes[node].kind {
            NodeKind::Compound => {
                self.add_default(self.nodes[node].initial.expect("checked at build"), config)
            }
            NodeKind::Parallel => {
                for region in self.regions(node).collect::<Vec<_>>() {
                    self.add_default(region, config);
                }
            }
            _ => {}
        }
    }

    fn value_of(&self, node: usize, config: &NodeSet) -> StateValue {
        match self.nodes[node].kind {
            NodeKind::Compound => {
                let child = self
                    .active_child(config, node)
                    .expect("an active compound state has an active child");
                let key = self.nodes[child].key.clone();
                match self.nodes[child].kind {
                    NodeKind::Compound | NodeKind::Parallel => {
                        StateValue::Compound(BTreeMap::from([(key, self.value_of(child, config))]))
                    }
                    _ => StateValue::Atomic(key),
                }
            }
            NodeKind::Parallel => StateValue::Compound(
                self.regions(node)
                    .map(|c| (self.nodes[c].key.clone(), self.value_of(c, config)))
                    .collect(),
            ),
            _ => StateValue::Compound(BTreeMap::new()),
        }
    }

    /// How a set of active states looks in a snapshot.
    fn shape_of(&self, config: &NodeSet) -> Shape {
        Shape {
            value: Arc::new(self.value_of(0, config)),
            tags: Arc::new(
                config
                    .iter()
                    .flat_map(|n| self.nodes[n].tags.iter().cloned())
                    .collect(),
            ),
            config: config.clone(),
        }
    }

    fn finish(&self, work: Work<C, E>) -> (Snapshot<C>, Vec<Effect<E>>) {
        let id = |n: &usize| self.nodes[*n].id.clone();
        let (value, tags) = match &work.shape {
            Some(shape) if shape.config == work.config => (shape.value.clone(), shape.tags.clone()),
            _ => {
                let shape = self.shape_of(&work.config);
                (shape.value, shape.tags)
            }
        };
        let snapshot = Snapshot {
            value,
            status: if work.done {
                Status::Done
            } else {
                Status::Active
            },
            tags,
            history: if work.history.is_empty() {
                BTreeMap::new()
            } else {
                work.history
                    .iter()
                    .map(|(h, remembered)| (id(h), remembered.iter().map(id).collect()))
                    .collect()
            },
            context: work.context,
            cache: Cache(Some(Cached {
                machine: self.serial,
                config: work.config,
                history: work.history,
            })),
        };
        (snapshot, work.effects)
    }

    // ----- selection -----

    /// Calls a handler. `None` means the transition is not taken.
    fn eval<'a>(
        &self,
        source: usize,
        handler: &'a Handler<C, E>,
        config: &NodeSet,
        context: &C,
        event: Option<&E>,
        eventless: bool,
    ) -> Option<Taken<'a, C, E>> {
        match handler {
            Handler::Forbidden => None,
            Handler::Static {
                targets,
                context,
                reenter,
                update,
            } => Some(Taken {
                source,
                targets: Targets::Fixed(targets),
                reenter: *reenter,
                context: context.clone(),
                update: update.clone(),
                refused: false,
                effects: Vec::new(),
                raised: Vec::new(),
                join: None,
            }),
            Handler::Dynamic(f) => {
                let active = self.active_check(config);
                let mut enq = Enqueue::new(context, &active);
                let result = f(context, event, &mut enq);
                // An event, a delay or a completion is handled once something
                // was queued for it. An eventless transition has to say so,
                // or it would never stop.
                let handled = result.is_some() || (!eventless && !enq.is_empty());
                if !handled {
                    return None;
                }
                let transition = result.unwrap_or_else(crate::Transition::stay);
                let mut targets: Few<usize> = transition
                    .targets
                    .iter()
                    .map(|target| {
                        let node = resolve_target(&self.nodes, &self.ids, source, target).unwrap_or_else(
                            |reason| {
                                panic!(
                                    "a transition function on state `{}` returned the target `{target}`: {reason}",
                                    self.nodes[source].id
                                )
                            },
                        );
                        if self.nodes[node].kind != NodeKind::Join {
                            return node;
                        }
                        // A transition to a join leads to the waiting state
                        // of its region.
                        crate::builder::waiting_state(&self.nodes, source, node).unwrap_or_else(|| {
                            panic!(
                                "a transition function on state `{}` returned the join `{target}`, which only a transition declared in one of its regions can lead to",
                                self.nodes[source].id
                            )
                        })
                    })
                    .collect();
                if let Some((a, b)) = crate::builder::exclusive_pair(&self.nodes, &targets) {
                    panic!(
                        "a transition function on state `{}` returned the targets `{}` and `{}`, which cannot be active together",
                        self.nodes[source].id, self.nodes[a].id, self.nodes[b].id
                    );
                }
                targets.sort_unstable_by(|a, b| b.cmp(a));
                Some(Taken {
                    source,
                    targets: Targets::Returned(targets),
                    reenter: transition.reenter,
                    context: transition.context,
                    update: transition.update,
                    refused: transition.refused,
                    effects: enq.effects,
                    raised: enq.raised,
                    join: None,
                })
            }
        }
    }

    fn select_signal(&self, work: &Work<C, E>, signal: &Sig<E>) -> Few<Taken<'_, C, E>> {
        match signal {
            Sig::Event(event) => self.select(work, &Trigger::Event(event)),
            Sig::After { node, index } => self.select(work, &Trigger::After(*node, *index)),
            Sig::Done(node) => self.select(work, &Trigger::Done(*node)),
        }
    }

    /// The first transition a state takes for a trigger, trying its
    /// handlers from the most specific event descriptor down.
    fn first_enabled<'a>(
        &'a self,
        node: usize,
        trigger: &Trigger<'_, E>,
        work: &Work<C, E>,
    ) -> Offer<'a, C, E> {
        let attempt = |handler: &'a Handler<C, E>, event: Option<&E>| {
            if matches!(handler, Handler::Forbidden) {
                return Some(Offer::Forbidden);
            }
            let eventless = matches!(trigger, Trigger::Always);
            self.eval(node, handler, &work.config, &work.context, event, eventless)
                .map(|taken| match taken.refused && taken.effects.is_empty() {
                    true => Offer::Forbidden,
                    // A refusal that says why is kept for its effects. It has
                    // no target, so it changes nothing else.
                    false => Offer::Taken(handler, taken),
                })
        };
        let state = &self.nodes[node];
        match trigger {
            Trigger::Event(event) => {
                if state.on.is_empty() {
                    return Offer::Nothing;
                }
                let event_type = event.event_type();
                let mut matched = state.on.iter().filter_map(|(descriptor, handler)| {
                    descriptor_score(descriptor, event_type).map(|score| (score, handler))
                });
                let Some(first) = matched.next() else {
                    return Offer::Nothing;
                };
                let Some(second) = matched.next() else {
                    // The usual case: one handler for this event.
                    return attempt(first.1, Some(event)).unwrap_or(Offer::Nothing);
                };
                // The most specific descriptor first; equals in the order
                // they were declared.
                let mut all: Vec<_> = [first, second].into_iter().chain(matched).collect();
                all.sort_by_key(|(score, _)| core::cmp::Reverse(*score));
                all.into_iter()
                    .find_map(|(_, handler)| attempt(handler, Some(event)))
                    .unwrap_or(Offer::Nothing)
            }
            Trigger::Always => state
                .always
                .iter()
                .find_map(|handler| attempt(handler, None))
                .unwrap_or(Offer::Nothing),
            Trigger::After(..) | Trigger::Done(..) => Offer::Nothing,
        }
    }

    // ----- joins -----

    /// The join that a transition leads to. Its source waits for the other
    /// regions.
    fn awaited(&self, taken: &Taken<'_, C, E>) -> Option<usize> {
        match (taken.join, &*taken.targets) {
            (None, [target]) => self.nodes[*target].waiting_for,
            _ => None,
        }
    }

    fn all_wait(&self, config: &NodeSet, edge: &crate::machine::JoinEdge<C, E>) -> bool {
        edge.regions
            .iter()
            .all(|(_, waiting)| config.contains(waiting))
    }

    /// The eventless transitions of a state that apply, in order: first
    /// those of the joins beside it whose regions all wait. `None` ends
    /// them: the state refuses.
    #[allow(clippy::type_complexity)]
    fn always_offers<'a: 'w, 'w>(
        &'a self,
        node: usize,
        work: &'w Work<C, E>,
    ) -> Box<dyn Iterator<Item = Option<(&'a Handler<C, E>, Taken<'a, C, E>)>> + 'w> {
        let joins = self
            .joins
            .iter()
            .filter(move |edge| edge.owner == node && self.all_wait(&work.config, edge))
            .filter_map(move |edge| {
                let mut taken =
                    self.eval(node, &edge.handler, &work.config, &work.context, None, true)?;
                taken.join = Some(edge.join);
                Some(Some((&edge.handler, taken)))
            });
        let own = self.nodes[node].always.iter().filter_map(move |handler| {
            if matches!(handler, Handler::Forbidden) {
                return Some(None);
            }
            let taken = self.eval(node, handler, &work.config, &work.context, None, true)?;
            Some(match taken.refused && taken.effects.is_empty() {
                true => None,
                false => Some((handler, taken)),
            })
        });
        Box::new(joins.chain(own))
    }

    /// The joins whose eventless transitions can be taken now: every region
    /// that leads to the join waits at it or has such a transition. At most
    /// one per parallel state, so that its regions never leave for
    /// different joins.
    fn ready_joins(&self, work: &Work<C, E>, blocked: &[usize]) -> Vec<usize> {
        let mut arrivals: BTreeMap<usize, Vec<usize>> = BTreeMap::new();
        let mut arrive = |join: usize, node: usize| {
            let edge = self.join_edge(join);
            for &(region, waiting) in &edge.regions {
                if node == waiting || node == region || self.is_descendant(node, region) {
                    let regions = arrivals.entry(join).or_default();
                    if !regions.contains(&region) {
                        regions.push(region);
                    }
                }
            }
        };
        for leaf in self.active_leaves(&work.config).iter() {
            if let Some(join) = self.nodes[leaf].waiting_for {
                arrive(join, leaf);
                continue;
            }
            let mut current = Some(leaf);
            'up: while let Some(node) = current {
                current = self.parent(node);
                for offer in self.always_offers(node, work) {
                    match offer.and_then(|(_, taken)| self.awaited(&taken)) {
                        Some(join) => arrive(join, node),
                        None => break 'up,
                    }
                }
            }
        }
        let mut ready = Vec::new();
        let mut owners = Vec::new();
        for (join, regions) in arrivals {
            let edge = self.join_edge(join);
            if !blocked.contains(&join)
                && regions.len() == edge.regions.len()
                && !owners.contains(&edge.owner)
            {
                ready.push(join);
                owners.push(edge.owner);
            }
        }
        ready
    }

    fn join_edge(&self, join: usize) -> &crate::machine::JoinEdge<C, E> {
        self.joins
            .iter()
            .find(|edge| edge.join == join)
            .expect("a join has an edge")
    }

    /// Eventless transitions in a machine that has joins.
    fn select_with_joins<'a>(&'a self, work: &Work<C, E>) -> Few<Taken<'a, C, E>> {
        // A selected transition can remove an arrival that a join needs, by
        // conflicting with it or by leaving the waiting state. That join is
        // then blocked for this step, so that its other regions stay.
        let mut blocked = Vec::new();
        loop {
            let ready = self.ready_joins(work, &blocked);
            let taken = self.select_ready(work, &ready);
            let incomplete = ready.iter().copied().find(|&join| {
                let edge = self.join_edge(join);
                let arrived: Vec<usize> = taken
                    .iter()
                    .filter(|t| self.awaited(t) == Some(join))
                    .filter_map(|t| crate::builder::join_region(&self.nodes, t.source, join))
                    .collect();
                !arrived.is_empty()
                    && edge.regions.iter().any(|(region, waiting)| {
                        if work.config.contains(waiting) {
                            taken
                                .iter()
                                .any(|t| self.exit_set(work, t).contains(waiting))
                        } else {
                            !arrived.contains(region)
                        }
                    })
            });
            match incomplete {
                Some(join) => blocked.push(join),
                None => return taken,
            }
        }
    }

    fn select_ready<'a>(&'a self, work: &Work<C, E>, ready: &[usize]) -> Few<Taken<'a, C, E>> {
        let mut chosen: Few<(&Handler<C, E>, Taken<'a, C, E>)> = Few::new();
        for leaf in self.active_leaves(&work.config).iter() {
            // Once every region of a join waits, nothing inside the parallel
            // state can come before it: the effects of the arrivals already ran.
            let mut start = leaf;
            let mut above = self.parent(leaf);
            while let Some(node) = above {
                if self
                    .joins
                    .iter()
                    .any(|edge| edge.owner == node && self.all_wait(&work.config, edge))
                {
                    start = node;
                }
                above = self.parent(node);
            }
            let waits = self.nodes[leaf].waiting_for.is_some();
            let mut current = Some(start);
            'up: while let Some(node) = current {
                current = self.parent(node);
                for offer in self.always_offers(node, work) {
                    let Some((handler, taken)) = offer else {
                        break 'up;
                    };
                    // Until the join can be taken, the source stays active and
                    // its other eventless transitions remain candidates.
                    if let Some(join) = self.awaited(&taken) {
                        if waits || !ready.contains(&join) {
                            continue;
                        }
                    }
                    let known = chosen
                        .iter()
                        .any(|(other, t)| core::ptr::eq(*other, handler) && t.source == node);
                    if !known {
                        chosen.push((handler, taken));
                    }
                    break 'up;
                }
            }
        }
        self.without_conflicts(work, chosen, &Trigger::Always)
    }

    fn select<'a>(&'a self, work: &Work<C, E>, trigger: &Trigger<'_, E>) -> Few<Taken<'a, C, E>> {
        if matches!(trigger, Trigger::Always) && !self.joins.is_empty() {
            return self.select_with_joins(work);
        }
        let mut chosen: Few<(&Handler<C, E>, Taken<'a, C, E>)> = Few::new();

        match *trigger {
            Trigger::After(node, index) => {
                if work.config.contains(&node) {
                    let handler = &self.nodes[node].after[index].1;
                    chosen.extend(
                        self.eval(node, handler, &work.config, &work.context, None, false)
                            .map(|t| (handler, t)),
                    );
                }
            }
            Trigger::Done(node) => {
                if work.config.contains(&node) {
                    if let Some(handler) = &self.nodes[node].on_done {
                        chosen.extend(
                            self.eval(node, handler, &work.config, &work.context, None, false)
                                .map(|t| (handler, t)),
                        );
                    }
                }
            }
            Trigger::Event(_) | Trigger::Always => {
                // Each active leaf state gets the first enabled transition
                // on the way up to the root. A state is asked once.
                let mut took = NodeSet::new();
                let mut declined = NodeSet::new();
                for leaf in self.active_leaves(&work.config).iter() {
                    let mut current = Some(leaf);
                    while let Some(node) = current {
                        current = self.parent(node);
                        if took.contains(&node) {
                            break;
                        }
                        if declined.contains(&node) {
                            continue;
                        }
                        match self.first_enabled(node, trigger, work) {
                            Offer::Forbidden => break,
                            Offer::Taken(handler, taken) => {
                                took.insert(node);
                                chosen.push((handler, taken));
                                break;
                            }
                            Offer::Nothing => {
                                declined.insert(node);
                            }
                        }
                    }
                }
            }
        }

        self.without_conflicts(work, chosen, trigger)
    }

    /// Drops the transitions that cannot run together with an earlier or
    /// deeper one.
    fn without_conflicts<'a>(
        &'a self,
        work: &Work<C, E>,
        chosen: Few<(&'a Handler<C, E>, Taken<'a, C, E>)>,
        trigger: &Trigger<'_, E>,
    ) -> Few<Taken<'a, C, E>> {
        let event = match trigger {
            Trigger::Event(event) => Some(*event),
            _ => None,
        };
        // One transition has nothing to conflict with.
        let chosen = match chosen {
            Few::None => return Few::None,
            Few::One((_, taken)) => return Few::One(taken),
            many => many,
        };

        // Two transitions that exit the same state cannot both run. The one
        // declared deeper in the tree wins, otherwise the earlier one.
        let mut kept: Vec<(&Handler<C, E>, Taken<'a, C, E>, NodeSet)> = Vec::new();
        for (handler, taken) in chosen {
            let exits = self.conflict_set(work, &taken);
            let mut preempted = false;
            let mut replaced = Vec::new();
            for (i, (_, other, other_exits)) in kept.iter().enumerate() {
                if !other_exits.is_disjoint(&exits) {
                    if self.is_descendant(taken.source, other.source) {
                        replaced.push(i);
                    } else {
                        preempted = true;
                        break;
                    }
                }
            }
            if !preempted {
                for i in replaced.into_iter().rev() {
                    kept.remove(i);
                }
                kept.push((handler, taken, exits));
            }
        }

        // When several regions handle one event, each function sees the
        // context the earlier ones produced, so no update is lost.
        // A function that now returns a different target is checked again:
        // if it would exit a state an earlier transition exits, it is dropped.
        let mut result = Few::new();
        let mut context: Option<C> = None;
        let mut exited: NodeSet = NodeSet::new();
        for (handler, taken, exits) in kept {
            let (taken, exits) = match (&context, handler) {
                (Some(updated), Handler::Dynamic(_)) => {
                    let eventless = matches!(trigger, Trigger::Always);
                    match self.eval(
                        taken.source,
                        handler,
                        &work.config,
                        updated,
                        event,
                        eventless,
                    ) {
                        Some(taken) => {
                            let exits = self.conflict_set(work, &taken);
                            if !exits.is_disjoint(&exited) {
                                continue;
                            }
                            (taken, exits)
                        }
                        None => continue,
                    }
                }
                _ => (taken, exits),
            };
            exited.extend(&exits);
            if let Some(next) = &taken.context {
                context = Some(next.clone());
            }
            result.push(taken);
        }
        result
    }

    // ----- exiting and entering -----

    /// Narrows a parallel domain to the one region that holds every target,
    /// so that a transition inside one region leaves the others alone.
    fn narrow(&self, mut domain: usize, targets: &[usize]) -> usize {
        while self.nodes[domain].kind == NodeKind::Parallel {
            let region = self.regions(domain).find(|&region| {
                targets
                    .iter()
                    .all(|&t| t == region || self.is_descendant(t, region))
            });
            match region {
                Some(region) => domain = region,
                None => break,
            }
        }
        domain
    }

    /// The state whose descendants a transition exits, and whether that
    /// state exits too. `None` when the transition has no target and so
    /// exits nothing.
    fn domain(&self, taken: &Taken<'_, C, E>) -> Option<Domain> {
        let targets = &taken.targets;
        let &head = targets.first()?;
        let source = taken.source;
        let within = |node: usize, ancestor: usize| self.is_descendant(node, ancestor);

        if targets.iter().all(|&t| t == source || within(t, source)) {
            return Some(if taken.reenter {
                Domain {
                    node: source,
                    with_self: true,
                }
            } else {
                Domain {
                    node: self.narrow(source, targets),
                    with_self: false,
                }
            });
        }

        // The closest ancestor that holds the source and every target.
        let mut current = self.parent(head);
        while let Some(ancestor) = current {
            if within(source, ancestor) && targets[1..].iter().all(|&t| within(t, ancestor)) {
                if self.nodes[ancestor].kind == NodeKind::Parallel {
                    let mut all = targets.to_vec();
                    all.push(source);
                    if self.narrow(ancestor, &all) == ancestor {
                        // The transition crosses regions, so the parallel
                        // state itself exits: the domain is the closest
                        // compound state above it.
                        let mut above = self.parent(ancestor);
                        while let Some(node) = above {
                            if self.nodes[node].kind == NodeKind::Compound {
                                return Some(Domain {
                                    node,
                                    with_self: false,
                                });
                            }
                            above = self.parent(node);
                        }
                        return Some(Domain {
                            node: 0,
                            with_self: true,
                        });
                    }
                }
                return Some(Domain {
                    node: if taken.reenter {
                        ancestor
                    } else {
                        self.narrow(ancestor, targets)
                    },
                    with_self: false,
                });
            }
            current = self.parent(ancestor);
        }

        // Only a transition that targets the machine itself gets here.
        Some(Domain {
            node: 0,
            with_self: taken.reenter,
        })
    }

    fn exit_set(&self, work: &Work<C, E>, taken: &Taken<'_, C, E>) -> NodeSet {
        match self.domain(taken) {
            None => NodeSet::new(),
            Some(domain) => self.exits_of(work, &domain),
        }
    }

    fn exits_of(&self, work: &Work<C, E>, domain: &Domain) -> NodeSet {
        // States are numbered parents first, so the states below the
        // domain are the ones up to its last descendant.
        let first = domain.node + usize::from(!domain.with_self);
        work.config.between(first, self.nodes[domain.node].last)
    }

    /// The states a transition needs to itself: the ones it exits, and the
    /// state it stays inside. Two transitions that share one cannot both
    /// run, or one would exit what the other keeps.
    fn conflict_set(&self, work: &Work<C, E>, taken: &Taken<'_, C, E>) -> NodeSet {
        let Some(domain) = self.domain(taken) else {
            return NodeSet::new();
        };
        let mut set = self.exits_of(work, &domain);
        if domain.node != taken.source {
            set.insert(domain.node);
        }
        set
    }

    fn has_member_in(&self, set: &NodeSet, node: usize) -> bool {
        set.iter().any(|s| s == node || self.is_descendant(s, node))
    }

    /// Adds a state and the states entered with it. For a history state,
    /// adds what it remembers instead.
    fn add_descendants(&self, work: &Work<C, E>, node: usize, set: &mut NodeSet, skip_self: bool) {
        if self.is_history(node) {
            let parent = self.parent(node).expect("a history state has a parent");
            let targets = match work.history.get(&node) {
                Some(remembered) => remembered.clone(),
                // Without a default of its own, the builder gave it the
                // parent's initial state.
                None => self.nodes[node].history_default.clone(),
            };
            for &target in &targets {
                self.add_descendants(work, target, set, false);
            }
            for &target in &targets {
                self.add_ancestors(work, target, parent, set);
            }
            return;
        }
        if !skip_self {
            set.insert(node);
        }
        match self.nodes[node].kind {
            NodeKind::Compound => {
                // A descendant that is already going to be entered, such as
                // a deeper target, decides which child is entered.
                if self.active_child(set, node).is_none() {
                    let initial = self.nodes[node].initial.expect("checked at build");
                    self.add_descendants(work, initial, set, false);
                }
            }
            NodeKind::Parallel => {
                for region in self.regions(node).collect::<Vec<_>>() {
                    if !self.has_member_in(set, region) {
                        self.add_descendants(work, region, set, false);
                    }
                }
            }
            _ => {}
        }
    }

    /// Adds the states between `node` and `stop`, and the other regions of
    /// any parallel state on the way.
    fn add_ancestors(&self, work: &Work<C, E>, node: usize, stop: usize, set: &mut NodeSet) {
        if node == stop {
            return;
        }
        let mut current = self.parent(node);
        while let Some(ancestor) = current {
            let at_stop = ancestor == stop;
            if !at_stop {
                set.insert(ancestor);
            }
            if self.nodes[ancestor].kind == NodeKind::Parallel {
                for region in self.regions(ancestor).collect::<Vec<_>>() {
                    if !self.has_member_in(set, region) {
                        self.add_descendants(work, region, set, false);
                    }
                }
            }
            if at_stop {
                break;
            }
            current = self.parent(ancestor);
        }
    }

    fn entry_set(&self, work: &Work<C, E>, taken: &[Taken<'_, C, E>]) -> NodeSet {
        let mut set = NodeSet::new();
        for t in taken {
            let Some(domain) = self.domain(t) else {
                continue;
            };
            // Targets come deepest first, so that entering a parent does not
            // pick its initial child over an explicit target below it.
            let targets: &[usize] = &t.targets;
            if domain.with_self {
                set.insert(domain.node);
            }
            for &target in targets {
                let internal_self = target == t.source && !domain.with_self;
                self.add_descendants(work, target, &mut set, internal_self);
            }
            for &target in targets {
                self.add_ancestors(work, target, domain.node, &mut set);
            }
        }
        set
    }

    fn run_actions(&self, work: &mut Work<C, E>, actions: &[crate::machine::ActionFn<C, E>]) {
        for action in actions {
            let active = self.active_check(&work.config);
            let mut enq = Enqueue::new(&work.context, &active);
            let context = action(&work.context, &mut enq);
            let Enqueue {
                effects, raised, ..
            } = enq;
            if let Some(context) = context {
                work.context = context;
            }
            work.effects.extend(effects);
            work.internal.extend(raised.into_iter().map(Sig::Event));
        }
    }

    fn timer_id(&self, node: usize, index: usize) -> String {
        format!("xstate.after.{}.{index}", self.nodes[node].id)
    }

    /// Queues the timers and invoked actors of a state that became active.
    fn start_activities(&self, node: usize, context: &C, effects: &mut Vec<Effect<E>>) {
        for (index, (delay, _)) in self.nodes[node].after.iter().enumerate() {
            effects.push(Effect::Schedule {
                id: Some(self.timer_id(node, index)),
                delay: *delay,
                signal: Signal(Sig::After { node, index }),
            });
        }
        for child in &self.nodes[node].invoke {
            effects.push(Effect::Spawn(child.instantiate(context)));
        }
    }

    fn enter_states(&self, work: &mut Work<C, E>, enter: NodeSet) {
        let mut entered = NodeSet::new();
        for node in enter.iter() {
            if !work.config.insert(node) {
                continue;
            }
            self.run_actions(work, &self.nodes[node].entry);
            self.start_activities(node, &work.context, &mut work.effects);
            entered.insert(node);
        }
        // A final state completes its parent, and a parallel state completes
        // once every region has. Each state is reported once.
        let mut completed: Vec<usize> = Vec::new();
        for node in entered.iter() {
            if self.nodes[node].kind != NodeKind::Final {
                continue;
            }
            let Some(parent) = self.parent(node) else {
                // The machine itself is final: it is done as it starts.
                work.done = true;
                continue;
            };
            let mut marker = if self.nodes[parent].kind == NodeKind::Parallel {
                Some(parent)
            } else {
                if parent == 0 {
                    work.done = true;
                }
                self.announce_done(work, parent, Some(node));
                self.parent(parent)
            };
            while let Some(state) = marker {
                if self.nodes[state].kind != NodeKind::Parallel
                    || completed.contains(&state)
                    || !self.is_complete(&work.config, state)
                {
                    break;
                }
                completed.push(state);
                if state == 0 {
                    work.done = true;
                }
                self.announce_done(work, state, None);
                marker = self.parent(state);
            }
        }
    }

    /// A finished machine runs the exit actions of its active states,
    /// children first, and stops their timers and invoked actors. The states
    /// stay in the snapshot.
    fn leave_when_done(&self, work: &mut Work<C, E>) {
        let active: Vec<usize> = work.config.iter().collect();
        for &state in active.iter().rev() {
            // As in JavaScript: timers first, then exit actions, then children.
            for index in 0..self.nodes[state].after.len() {
                work.effects.push(Effect::Cancel {
                    id: self.timer_id(state, index),
                });
            }
            self.run_actions(work, &self.nodes[state].exit);
            for child in &self.nodes[state].invoke {
                work.effects.push(Effect::Stop {
                    id: child.id.clone(),
                });
            }
        }
    }

    fn announce_done(&self, work: &mut Work<C, E>, state: usize, by: Option<usize>) {
        match &self.done_event {
            Some(event) => {
                let event = event(&self.nodes[state].id, by.map(|n| &*self.nodes[n].id));
                work.internal.push_back(Sig::Event(event));
            }
            None if state != 0 => work.internal.push_back(Sig::Done(state)),
            None => {}
        }
    }

    /// The key of a step in the machine's plans, when it keeps plans for
    /// steps like this one. A history state makes what is entered depend
    /// on more than the active states, so such a machine keeps none.
    fn plan_key(&self, work: &Work<C, E>, taken: &[Taken<'_, C, E>]) -> Option<Key> {
        if self.has_history || taken.len() > plan::EDGES {
            return None;
        }
        let mut key = Key {
            config: work.config.small()?,
            count: taken.len() as u8,
            edges: [(0, [0; plan::TARGETS], 0, false); plan::EDGES],
        };
        for (edge, t) in key.edges.iter_mut().zip(taken) {
            if t.targets.len() > plan::TARGETS {
                return None;
            }
            edge.0 = t.source as u32;
            for (slot, &target) in edge.1.iter_mut().zip(t.targets.iter()) {
                *slot = target as u32;
            }
            edge.2 = t.targets.len() as u8;
            edge.3 = t.reenter;
        }
        Some(key)
    }

    /// Which states a step exits and enters, looked up or worked out.
    fn plan(&self, work: &Work<C, E>, taken: &[Taken<'_, C, E>]) -> (NodeSet, Option<Arc<Plan>>) {
        let key = self.plan_key(work, taken);
        if let Some(plan) = key.as_ref().and_then(|key| self.plans.get(key)) {
            return (plan.exits.clone(), Some(plan));
        }
        let mut exits = NodeSet::new();
        for t in taken.iter() {
            exits.extend(&self.exit_set(work, t));
        }
        let Some(key) = key else {
            return (exits, None);
        };
        let enter = self.entry_set(work, taken);
        let mut after = work.config.clone();
        for state in exits.iter() {
            after.remove(&state);
        }
        after.extend(&enter);
        let plan = Arc::new(Plan {
            exits: exits.clone(),
            enter,
            shape: Arc::new(self.shape_of(&after)),
        });
        self.plans.keep(key, plan.clone());
        (exits, Some(plan))
    }

    fn microstep(&self, work: &mut Work<C, E>, mut taken: Few<Taken<'_, C, E>>) {
        work.shape = None;
        let (exits, plan) = self.plan(work, &taken);

        // History states remember what was active before anything exits.
        let leaves = if self.has_history {
            self.active_leaves(&work.config)
        } else {
            NodeSet::new()
        };
        for state in exits.iter().filter(|_| self.has_history) {
            for &child in &self.nodes[state].children {
                let NodeKind::History { deep } = self.nodes[child].kind else {
                    continue;
                };
                let remembered = work
                    .config
                    .iter()
                    .filter(|&n| {
                        if deep {
                            self.is_descendant(n, state) && leaves.contains(&n)
                        } else {
                            self.parent(n) == Some(state)
                        }
                    })
                    // A region that waited at the join being taken is
                    // remembered as the region itself: its waiting state
                    // would take the join again.
                    .map(|n| match (self.nodes[n].waiting_for, self.parent(n)) {
                        (Some(join), Some(region))
                            if taken.iter().any(|t| {
                                t.join == Some(join) && Some(t.source) == self.parent(region)
                            }) =>
                        {
                            region
                        }
                        _ => n,
                    })
                    .collect();
                work.history.insert(child, remembered);
            }
        }

        for state in exits.iter_rev() {
            // As in JavaScript: timers first, then exit actions, then children.
            for index in 0..self.nodes[state].after.len() {
                work.effects.push(Effect::Cancel {
                    id: self.timer_id(state, index),
                });
            }
            self.run_actions(work, &self.nodes[state].exit);
            for child in &self.nodes[state].invoke {
                work.effects.push(Effect::Stop {
                    id: child.id.clone(),
                });
            }
            work.config.remove(&state);
        }

        for t in taken.iter_mut() {
            work.effects.append(&mut t.effects);
            work.internal.extend(t.raised.drain(..).map(Sig::Event));
            if let Some(context) = t.context.take() {
                work.context = context;
            }
            // Applied to the context the exit actions left behind.
            match t.update.take() {
                Some(Update::Plain(update)) => work.context = update(&work.context),
                Some(Update::Queueing(update)) => {
                    let update = update
                        .downcast_ref::<Queueing<C, E>>()
                        .expect("the update was made for this machine's event type");
                    let active = self.active_check(&work.config);
                    let mut enq = Enqueue::new(&work.context, &active);
                    let context = update(&work.context, &mut enq);
                    let Enqueue {
                        effects, raised, ..
                    } = enq;
                    work.context = context;
                    work.effects.extend(effects);
                    work.internal.extend(raised.into_iter().map(Sig::Event));
                }
                None => {}
            }
        }

        let enter = match &plan {
            Some(plan) => plan.enter.clone(),
            None => self.entry_set(work, &taken),
        };
        self.enter_states(work, enter);
        work.shape = plan.map(|plan| plan.shape.clone());
        if work.done {
            self.leave_when_done(work);
        }
    }

    /// Runs eventless transitions and raised events until none are left.
    fn settle(&self, work: &mut Work<C, E>) {
        let mut steps = 0;
        while !work.done {
            steps += 1;
            assert!(
                steps <= MAX_MICROSTEPS,
                "machine `{}` did not settle after {MAX_MICROSTEPS} steps; an `always` transition or a raised event is looping",
                self.id
            );
            if self.has_always {
                let taken = self.select(work, &Trigger::Always);
                if !taken.is_empty() {
                    self.microstep(work, taken);
                    continue;
                }
            }
            let Some(signal) = work.internal.pop_front() else {
                break;
            };
            let taken = self.select_signal(work, &signal);
            if !taken.is_empty() {
                self.microstep(work, taken);
            }
        }
    }
}
