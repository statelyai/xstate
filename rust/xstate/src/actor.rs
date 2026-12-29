use std::any::{Any, TypeId};
use std::collections::{HashMap, VecDeque};
use std::fmt;
use std::future::Future;
use std::panic::{catch_unwind, resume_unwind, AssertUnwindSafe};
use std::pin::Pin;
use std::sync::{Arc, Mutex, MutexGuard};
use std::task::{Context, Poll, Waker};

use crate::child::{ChildEnv, RunningChild};
use crate::clock::{Clock, SystemClock, TimerId};
use crate::effect::{Effect, Signal};
use crate::engine::RestoreError;
use crate::event::EventType;
use crate::machine::Machine;
use crate::snapshot::{Snapshot, Status};
use crate::spawner::{Spawner, ThreadSpawner};

type Listener<C> = Arc<dyn Fn(&Snapshot<C>) + Send + Sync>;
type EmitListener = Arc<dyn Fn(&(dyn Any + Send + Sync)) + Send + Sync>;

/// How an actor runs: its id, clock, future spawner and starting snapshot.
pub struct ActorOptions<C> {
    id: Option<String>,
    clock: Option<Arc<dyn Clock>>,
    spawner: Option<Arc<dyn Spawner>>,
    snapshot: Option<Snapshot<C>>,
}

impl<C> Default for ActorOptions<C> {
    fn default() -> Self {
        Self {
            id: None,
            clock: None,
            spawner: None,
            snapshot: None,
        }
    }
}

impl<C> ActorOptions<C> {
    /// The defaults: the machine's id, real time, and one thread per future.
    pub fn new() -> Self {
        Self::default()
    }

    /// Names the actor.
    pub fn id(mut self, id: impl Into<String>) -> Self {
        self.id = Some(id.into());
        self
    }

    /// Uses this clock for delays. Pass a
    /// [`SimulatedClock`](crate::SimulatedClock) in tests.
    pub fn clock(mut self, clock: impl Clock) -> Self {
        self.clock = Some(Arc::new(clock));
        self
    }

    /// Uses this spawner for the futures of invoked children.
    pub fn spawner(mut self, spawner: impl Spawner) -> Self {
        self.spawner = Some(Arc::new(spawner));
        self
    }

    /// Starts from a saved snapshot instead of the machine's initial state.
    /// Entry actions do not run again; timers and invoked children restart.
    pub fn snapshot(mut self, snapshot: Snapshot<C>) -> Self {
        self.snapshot = Some(snapshot);
        self
    }
}

impl Spawner for Arc<dyn Spawner> {
    fn spawn(&self, future: crate::spawner::BoxFuture) {
        (**self).spawn(future)
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Lifecycle {
    Idle,
    Running,
    Stopped,
}

/// Where a mailbox entry came from. An entry from a timer or a child is
/// dropped if that timer was cancelled, or that child stopped or replaced,
/// while the entry waited.
/// What a pending timer is stored under. A schedule without an id gets a
/// key that no id can equal, so a cancel never reaches it.
#[derive(Clone, PartialEq, Eq, Hash)]
enum TimerKey {
    Named(String),
    Anonymous(u64),
}

enum Origin {
    Outside,
    Timer(TimerKey, u64),
    Child(String, u64),
}

struct State<C, E> {
    snapshot: Arc<Snapshot<C>>,
    lifecycle: Lifecycle,
    mailbox: VecDeque<(Signal<E>, Origin)>,
    /// Effects of the initial transition, held until the actor starts.
    pending: Vec<Effect<E>>,
    /// True while one thread is handling the mailbox.
    processing: bool,
    next_id: u64,
    listeners: Vec<(u64, Listener<C>)>,
    emit_listeners: Vec<(u64, TypeId, EmitListener)>,
    /// Running children by id. The number tells this run of a child from
    /// an earlier one with the same id.
    children: HashMap<String, (u64, Arc<dyn RunningChild>)>,
    /// Scheduled signals by id. The number tells a live timer from one that
    /// was replaced or cancelled while it was firing.
    timers: HashMap<TimerKey, (u64, Option<TimerId>)>,
}

struct Inner<C, E, O> {
    id: String,
    machine: Machine<C, E, O>,
    clock: Arc<dyn Clock>,
    spawner: Arc<dyn Spawner>,
    state: Mutex<State<C, E>>,
}

/// A running machine.
///
/// An actor holds the current [`Snapshot`], takes events with
/// [`send`](Self::send), runs the effects of each transition, and tells
/// subscribers about every change. It can be shared between threads, and
/// clones refer to the same actor.
///
/// Events are handled one at a time, in the order they arrive. `send`
/// handles the event on the calling thread, unless the actor is already busy
/// there or on another thread, in which case the event waits its turn.
///
/// ```
/// use xstate::{Actor, EventType, Machine};
///
/// #[derive(EventType)]
/// enum Event {
///     Toggle,
/// }
///
/// let machine = Machine::<(), Event>::builder("toggle", ())
///     .initial("off")
///     .state("off", |s| s.on(Event::TOGGLE, "on"))
///     .state("on", |s| s.on(Event::TOGGLE, "off"))
///     .build()?;
///
/// let actor = Actor::new(machine).start();
/// actor.send(Event::Toggle);
/// assert!(actor.snapshot().matches("on"));
/// # Ok::<(), xstate::BuildError>(())
/// ```
pub struct Actor<C, E, O = ()> {
    inner: Arc<Inner<C, E, O>>,
}

impl<C, E, O> Clone for Actor<C, E, O> {
    fn clone(&self) -> Self {
        Self {
            inner: self.inner.clone(),
        }
    }
}

impl<C, E, O> fmt::Debug for Actor<C, E, O> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Actor").field("id", &self.inner.id).finish()
    }
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

impl<C, E, O> Actor<C, E, O>
where
    C: Clone + Send + Sync + 'static,
    E: EventType + Send + 'static,
    O: Send + 'static,
{
    /// An actor for `machine` that has not started yet. Subscribe first if
    /// you want to see the effects of entering the initial state, then call
    /// [`start`](Self::start).
    pub fn new(machine: Machine<C, E, O>) -> Self {
        Self::with_options(machine, ActorOptions::new())
    }

    /// An actor with its own id, clock, spawner or starting snapshot.
    ///
    /// # Panics
    ///
    /// Panics if the snapshot in `options` does not fit the machine. Use
    /// [`restore`](Self::restore) to get an error instead.
    pub fn with_options(machine: Machine<C, E, O>, options: ActorOptions<C>) -> Self {
        Self::restore(machine, options).unwrap_or_else(|e| panic!("{e}"))
    }

    /// Like [`with_options`](Self::with_options), but returns an error when
    /// the snapshot in `options` does not fit the machine.
    pub fn restore(
        machine: Machine<C, E, O>,
        options: ActorOptions<C>,
    ) -> Result<Self, RestoreError> {
        let (snapshot, pending) = match options.snapshot {
            Some(snapshot) => {
                let effects = machine.restore(&snapshot)?;
                (snapshot, effects)
            }
            None => machine.initial(),
        };
        Ok(Self {
            inner: Arc::new(Inner {
                id: options.id.unwrap_or_else(|| machine.id().to_owned()),
                machine,
                clock: options.clock.unwrap_or_else(|| SystemClock::shared()),
                spawner: options.spawner.unwrap_or_else(|| Arc::new(ThreadSpawner)),
                state: Mutex::new(State {
                    snapshot: Arc::new(snapshot),
                    lifecycle: Lifecycle::Idle,
                    mailbox: VecDeque::new(),
                    pending,
                    processing: false,
                    next_id: 0,
                    listeners: Vec::new(),
                    emit_listeners: Vec::new(),
                    children: HashMap::new(),
                    timers: HashMap::new(),
                }),
            }),
        })
    }

    /// The actor's id.
    pub fn id(&self) -> &str {
        &self.inner.id
    }

    /// Starts the actor: runs the effects of entering the initial state,
    /// tells subscribers, and handles any events sent before now. Returns
    /// the actor, so `Actor::new(machine).start()` works.
    pub fn start(&self) -> Self {
        let started = {
            let mut state = lock(&self.inner.state);
            if state.lifecycle == Lifecycle::Idle {
                state.lifecycle = Lifecycle::Running;
                state.processing = true;
                Some((state.snapshot.clone(), std::mem::take(&mut state.pending)))
            } else {
                None
            }
        };
        if let Some((snapshot, effects)) = started {
            let guard = Processing(&self.inner);
            self.inner.after_step(&snapshot, effects);
            self.inner.drain();
            std::mem::forget(guard);
        }
        self.clone()
    }

    /// Sends an event to the actor. Events sent before
    /// [`start`](Self::start) wait until then, and events sent after the
    /// actor has stopped are dropped.
    pub fn send(&self, event: E) {
        self.inner.enqueue(Signal::from(event), Origin::Outside);
    }

    /// The current snapshot.
    pub fn snapshot(&self) -> Snapshot<C> {
        (*lock(&self.inner.state).snapshot).clone()
    }

    /// Whether `event` would be handled right now.
    pub fn can(&self, event: &E) -> bool {
        let snapshot = lock(&self.inner.state).snapshot.clone();
        self.inner.machine.can(&snapshot, event)
    }

    /// The machine's output, once it has reached a top-level final state.
    pub fn output(&self) -> Option<O> {
        let snapshot = lock(&self.inner.state).snapshot.clone();
        self.inner.machine.output(&snapshot)
    }

    /// Calls `listener` with the new snapshot after every change, and once
    /// when the actor starts. It stays subscribed until
    /// [`Subscription::unsubscribe`].
    pub fn subscribe(
        &self,
        listener: impl Fn(&Snapshot<C>) + Send + Sync + 'static,
    ) -> Subscription {
        let id = {
            let mut state = lock(&self.inner.state);
            state.next_id += 1;
            let id = state.next_id;
            state.listeners.push((id, Arc::new(listener)));
            id
        };
        let weak = Arc::downgrade(&self.inner);
        Subscription(Some(Box::new(move || {
            if let Some(inner) = weak.upgrade() {
                lock(&inner.state).listeners.retain(|(i, _)| *i != id);
            }
        })))
    }

    /// Calls `listener` whenever the machine emits a value of type `T` with
    /// [`Enqueue::emit`](crate::Enqueue::emit).
    pub fn on<T: Any>(&self, listener: impl Fn(&T) + Send + Sync + 'static) -> Subscription {
        let erased: EmitListener = Arc::new(move |value| {
            if let Some(value) = value.downcast_ref::<T>() {
                listener(value);
            }
        });
        let id = {
            let mut state = lock(&self.inner.state);
            state.next_id += 1;
            let id = state.next_id;
            state.emit_listeners.push((id, TypeId::of::<T>(), erased));
            id
        };
        let weak = Arc::downgrade(&self.inner);
        Subscription(Some(Box::new(move || {
            if let Some(inner) = weak.upgrade() {
                lock(&inner.state)
                    .emit_listeners
                    .retain(|(i, _, _)| *i != id);
            }
        })))
    }

    /// Stops the actor and its children, and drops its timers. Subscribers
    /// get a last snapshot whose status is [`Status::Stopped`]. Does nothing
    /// if the machine already finished.
    pub fn stop(&self) {
        let snapshot = {
            let mut state = lock(&self.inner.state);
            if state.lifecycle == Lifecycle::Stopped {
                return;
            }
            if state.snapshot.status != Status::Active {
                // The machine finished. Keep that snapshot and its output.
                drop(state);
                self.inner.shut_down();
                return;
            }
            let mut snapshot = (*state.snapshot).clone();
            snapshot.status = Status::Stopped;
            state.snapshot = Arc::new(snapshot);
            // In the same lock, so that an event being handled on another
            // thread cannot put its snapshot over this one.
            state.lifecycle = Lifecycle::Stopped;
            state.snapshot.clone()
        };
        self.inner.shut_down();
        self.inner.notify(&snapshot);
    }

    /// A handle that can only send events to this actor. It does not keep
    /// the actor alive.
    pub fn actor_ref(&self) -> ActorRef<E> {
        self.inner.actor_ref()
    }

    /// Waits until a snapshot satisfies `predicate` and returns it. If the
    /// current snapshot already does, the future is ready at once.
    ///
    /// The future fails with [`ActorStopped`] if the actor stops or the
    /// machine finishes first.
    pub fn wait_for(
        &self,
        predicate: impl Fn(&Snapshot<C>) -> bool + Send + Sync + 'static,
    ) -> WaitFor<C> {
        let shared = Arc::new(Mutex::new(Waiting {
            result: None,
            waker: None,
        }));
        let check = Arc::new({
            let shared = shared.clone();
            move |snapshot: &Snapshot<C>| {
                let result = if predicate(snapshot) {
                    Ok(snapshot.clone())
                } else if snapshot.status != Status::Active {
                    Err(ActorStopped)
                } else {
                    return;
                };
                let mut waiting = lock(&shared);
                if waiting.result.is_none() {
                    waiting.result = Some(result);
                }
                if let Some(waker) = waiting.waker.take() {
                    waker.wake();
                }
            }
        });
        // Subscribe before reading the snapshot, so that no change can fall
        // between the two.
        let subscription = self.subscribe({
            let check = check.clone();
            move |snapshot| check(snapshot)
        });
        let current = lock(&self.inner.state).snapshot.clone();
        check(&current);
        WaitFor {
            shared,
            subscription: Some(subscription),
        }
    }
}

/// Clears the busy flag if a transition or effect panics, so that the actor
/// can still take events afterwards.
struct Processing<'a, C, E, O>(&'a Arc<Inner<C, E, O>>);

impl<C, E, O> Drop for Processing<'_, C, E, O> {
    fn drop(&mut self) {
        lock(&self.0.state).processing = false;
    }
}

impl<C, E, O> Inner<C, E, O>
where
    C: Clone + Send + Sync + 'static,
    E: EventType + Send + 'static,
    O: Send + 'static,
{
    fn actor_ref(self: &Arc<Self>) -> ActorRef<E> {
        let weak = Arc::downgrade(self);
        ActorRef::new(move |event| {
            if let Some(inner) = weak.upgrade() {
                inner.enqueue(Signal::from(event), Origin::Outside);
            }
        })
    }

    /// The handle a child gets for its parent. What it sends is dropped
    /// once that run of the child is stopped or replaced.
    fn child_ref(self: &Arc<Self>, id: &str, run: u64) -> ActorRef<E> {
        let weak = Arc::downgrade(self);
        let id = id.to_owned();
        ActorRef::new(move |event| {
            if let Some(inner) = weak.upgrade() {
                inner.enqueue(Signal::from(event), Origin::Child(id.clone(), run));
            }
        })
    }

    fn enqueue(self: &Arc<Self>, signal: Signal<E>, origin: Origin) {
        {
            let mut state = lock(&self.state);
            match state.lifecycle {
                Lifecycle::Stopped => return,
                Lifecycle::Idle => {
                    state.mailbox.push_back((signal, origin));
                    return;
                }
                Lifecycle::Running => {
                    state.mailbox.push_back((signal, origin));
                    if state.processing {
                        return;
                    }
                    state.processing = true;
                }
            }
        }
        let guard = Processing(self);
        self.drain();
        std::mem::forget(guard);
    }

    /// Handles mailbox events until none are left. The caller has set
    /// `processing`; this clears it before returning.
    fn drain(self: &Arc<Self>) {
        loop {
            let (signal, snapshot) = {
                let mut state = lock(&self.state);
                if state.lifecycle != Lifecycle::Running {
                    state.processing = false;
                    return;
                }
                match state.mailbox.pop_front() {
                    Some((signal, origin)) => {
                        let live = match origin {
                            Origin::Outside => true,
                            Origin::Timer(id, token) => {
                                let live =
                                    matches!(state.timers.get(&id), Some((t, _)) if *t == token);
                                if live {
                                    state.timers.remove(&id);
                                }
                                live
                            }
                            Origin::Child(id, run) => {
                                matches!(state.children.get(&id), Some((r, _)) if *r == run)
                            }
                        };
                        if !live {
                            continue;
                        }
                        (signal, state.snapshot.clone())
                    }
                    None => {
                        state.processing = false;
                        return;
                    }
                }
            };
            let Some((next, effects)) = self.machine.step(&snapshot, signal) else {
                continue;
            };
            let next = Arc::new(next);
            {
                let mut state = lock(&self.state);
                if state.lifecycle != Lifecycle::Running {
                    // Stopped while this event was being handled.
                    state.processing = false;
                    return;
                }
                state.snapshot = next.clone();
            }
            self.after_step(&next, effects);
        }
    }

    fn after_step(self: &Arc<Self>, snapshot: &Arc<Snapshot<C>>, effects: Vec<Effect<E>>) {
        // The snapshot is already stored. If an effect or a subscriber
        // panics, the others are still told and a finished actor still shuts
        // down, and then the panic goes on.
        let mut panic = None;
        for effect in effects {
            if let Err(payload) = catch_unwind(AssertUnwindSafe(|| self.execute(effect))) {
                panic = Some(payload);
                break;
            }
        }
        if let Err(payload) = catch_unwind(AssertUnwindSafe(|| self.notify(snapshot))) {
            panic.get_or_insert(payload);
        }
        if snapshot.status != Status::Active {
            self.shut_down();
        }
        if let Some(payload) = panic {
            resume_unwind(payload);
        }
    }

    fn notify(&self, snapshot: &Snapshot<C>) {
        let listeners: Vec<Listener<C>> = lock(&self.state)
            .listeners
            .iter()
            .map(|(_, listener)| listener.clone())
            .collect();
        let mut panic = None;
        for listener in listeners {
            // An effect or an earlier subscriber stopped the actor: the
            // stopped snapshot has been delivered and this one is out of date.
            if snapshot.status == Status::Active
                && lock(&self.state).lifecycle == Lifecycle::Stopped
            {
                break;
            }
            if let Err(payload) = catch_unwind(AssertUnwindSafe(|| listener(snapshot))) {
                panic.get_or_insert(payload);
            }
        }
        if let Some(payload) = panic {
            resume_unwind(payload);
        }
    }

    fn shut_down(&self) {
        let (children, timers) = {
            let mut state = lock(&self.state);
            state.lifecycle = Lifecycle::Stopped;
            state.mailbox.clear();
            state.pending.clear();
            (
                std::mem::take(&mut state.children),
                std::mem::take(&mut state.timers),
            )
        };
        for (_, child) in children.into_values() {
            child.stop();
        }
        for (_, timer) in timers.into_values() {
            if let Some(timer) = timer {
                self.clock.clear_timeout(timer);
            }
        }
    }

    fn execute(self: &Arc<Self>, effect: Effect<E>) {
        match effect {
            Effect::Action(action) => action.run(),
            Effect::Emit(emitted) => {
                let value: &(dyn Any + Send + Sync) = &*emitted.0;
                let type_id = value.type_id();
                let listeners: Vec<EmitListener> = lock(&self.state)
                    .emit_listeners
                    .iter()
                    .filter(|(_, t, _)| *t == type_id)
                    .map(|(_, _, listener)| listener.clone())
                    .collect();
                for listener in listeners {
                    listener(value);
                }
            }
            Effect::Schedule { id, delay, signal } => {
                // Register the timer before setting it, in case it fires
                // before `set_timeout` returns.
                let (token, id, replaced) = {
                    let mut state = lock(&self.state);
                    if state.lifecycle == Lifecycle::Stopped {
                        return;
                    }
                    state.next_id += 1;
                    let token = state.next_id;
                    let id = match id {
                        Some(id) => TimerKey::Named(id),
                        None => TimerKey::Anonymous(token),
                    };
                    let replaced = state.timers.insert(id.clone(), (token, None));
                    (token, id, replaced)
                };
                if let Some((_, Some(timer))) = replaced {
                    self.clock.clear_timeout(timer);
                }
                let weak = Arc::downgrade(self);
                let key = id.clone();
                let timer = self.clock.set_timeout(
                    delay,
                    Box::new(move || {
                        let Some(inner) = weak.upgrade() else {
                            return;
                        };
                        // The mailbox checks the token again when it takes
                        // the signal, in case the timer is cancelled or
                        // replaced while the signal waits.
                        inner.enqueue(signal, Origin::Timer(key, token));
                    }),
                );
                let kept = match lock(&self.state).timers.get_mut(&id) {
                    Some((t, slot)) if *t == token => {
                        *slot = Some(timer);
                        true
                    }
                    _ => false,
                };
                if !kept {
                    // Cancelled, replaced or stopped while it was being set.
                    self.clock.clear_timeout(timer);
                }
            }
            Effect::Cancel { id } => {
                let removed = lock(&self.state).timers.remove(&TimerKey::Named(id));
                if let Some((_, Some(timer))) = removed {
                    self.clock.clear_timeout(timer);
                }
            }
            Effect::Spawn(spawn) => {
                let id = spawn.id().to_owned();
                let run = {
                    let mut state = lock(&self.state);
                    state.next_id += 1;
                    state.next_id
                };
                let child = (spawn.start)(ChildEnv {
                    id: id.clone(),
                    parent: self.child_ref(&id, run),
                    clock: self.clock.clone(),
                    spawner: self.spawner.clone(),
                });
                let (replaced, stopped) = {
                    let mut state = lock(&self.state);
                    if state.lifecycle == Lifecycle::Stopped {
                        (None, true)
                    } else {
                        (state.children.insert(id, (run, child.clone())), false)
                    }
                };
                if stopped {
                    child.stop();
                }
                if let Some((_, replaced)) = replaced {
                    replaced.stop();
                }
            }
            Effect::Stop { id } => {
                let child = lock(&self.state).children.remove(&id);
                if let Some((_, child)) = child {
                    child.stop();
                }
            }
            Effect::SendTo { id, event } => {
                let child = lock(&self.state).children.get(&id).cloned();
                if let Some((_, child)) = child {
                    child.send_any(event);
                }
            }
        }
    }
}

impl<C, E, O> Drop for Inner<C, E, O> {
    fn drop(&mut self) {
        let state = self.state.get_mut().unwrap_or_else(|p| p.into_inner());
        for (_, child) in std::mem::take(&mut state.children).into_values() {
            child.stop();
        }
        for (_, timer) in std::mem::take(&mut state.timers).into_values() {
            if let Some(timer) = timer {
                self.clock.clear_timeout(timer);
            }
        }
    }
}

impl<C, E, O> RunningChild for Actor<C, E, O>
where
    C: Clone + Send + Sync + 'static,
    E: EventType + Send + 'static,
    O: Send + 'static,
{
    fn stop(&self) {
        Actor::stop(self);
    }

    fn send_any(&self, event: Box<dyn Any + Send>) -> bool {
        match event.downcast::<E>() {
            Ok(event) => {
                self.send(*event);
                true
            }
            Err(_) => false,
        }
    }
}

/// Sends events to an actor without keeping it alive. Events sent after the
/// actor is gone are dropped.
pub struct ActorRef<E> {
    send: Arc<dyn Fn(E) + Send + Sync>,
}

impl<E> ActorRef<E> {
    pub(crate) fn new(send: impl Fn(E) + Send + Sync + 'static) -> Self {
        Self {
            send: Arc::new(send),
        }
    }

    /// Sends an event to the actor.
    pub fn send(&self, event: E) {
        (self.send)(event)
    }
}

impl<E> Clone for ActorRef<E> {
    fn clone(&self) -> Self {
        Self {
            send: self.send.clone(),
        }
    }
}

impl<E> fmt::Debug for ActorRef<E> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("ActorRef")
    }
}

/// Keeps a listener registered. Dropping it does not unsubscribe; call
/// [`unsubscribe`](Self::unsubscribe).
pub struct Subscription(Option<Box<dyn FnOnce() + Send + Sync>>);

impl Subscription {
    /// Removes the listener.
    pub fn unsubscribe(mut self) {
        if let Some(remove) = self.0.take() {
            remove();
        }
    }
}

impl fmt::Debug for Subscription {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Subscription")
    }
}

/// The actor stopped, or its machine finished, before
/// [`wait_for`](Actor::wait_for) saw the snapshot it waited for.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ActorStopped;

impl fmt::Display for ActorStopped {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("the actor stopped before the awaited snapshot")
    }
}

impl std::error::Error for ActorStopped {}

struct Waiting<C> {
    result: Option<Result<Snapshot<C>, ActorStopped>>,
    waker: Option<Waker>,
}

/// The future returned by [`Actor::wait_for`].
pub struct WaitFor<C> {
    shared: Arc<Mutex<Waiting<C>>>,
    subscription: Option<Subscription>,
}

impl<C> Future for WaitFor<C> {
    type Output = Result<Snapshot<C>, ActorStopped>;

    fn poll(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Self::Output> {
        let this = self.get_mut();
        let mut waiting = lock(&this.shared);
        match waiting.result.take() {
            Some(result) => {
                drop(waiting);
                if let Some(subscription) = this.subscription.take() {
                    subscription.unsubscribe();
                }
                Poll::Ready(result)
            }
            None => {
                waiting.waker = Some(cx.waker().clone());
                Poll::Pending
            }
        }
    }
}

impl<C> Drop for WaitFor<C> {
    fn drop(&mut self) {
        if let Some(subscription) = self.subscription.take() {
            subscription.unsubscribe();
        }
    }
}
