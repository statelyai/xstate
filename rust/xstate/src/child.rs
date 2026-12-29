use std::any::Any;
use std::future::Future;
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::task::{Context, Poll, Waker};

use crate::actor::{Actor, ActorOptions, ActorRef};
use crate::clock::Clock;
use crate::event::EventType;
use crate::machine::Machine;
use crate::snapshot::Snapshot;
use crate::spawner::Spawner;

/// What a child gets from the actor that starts it.
pub(crate) struct ChildEnv<E> {
    pub id: String,
    pub parent: ActorRef<E>,
    pub clock: Arc<dyn Clock>,
    pub spawner: Arc<dyn Spawner>,
}

/// A child that is running.
pub(crate) trait RunningChild: Send + Sync {
    fn stop(&self);
    /// Delivers an event if it is of the type the child takes.
    fn send_any(&self, event: Box<dyn Any + Send>) -> bool;
}

type StartFn<C, E> = Arc<dyn Fn(&C, ChildEnv<E>) -> Arc<dyn RunningChild> + Send + Sync>;

/// A child actor for a state to [`invoke`](crate::StateBuilder::invoke) or a
/// transition to [`spawn`](crate::Enqueue::spawn).
///
/// A child reports back by turning what it produces into one of the parent's
/// events, which the parent then handles like any other:
///
/// ```
/// use xstate::{Child, EventType, Machine};
///
/// #[derive(EventType)]
/// enum Event {
///     Loaded(Result<String, String>),
/// }
///
/// async fn load_user(id: u32) -> Result<String, String> {
///     Ok(format!("user {id}"))
/// }
///
/// let machine = Machine::<u32, Event>::builder("profile", 7)
///     .initial("loading")
///     .state("loading", |s| {
///         s.invoke(Child::future("load", |id| load_user(*id)).on_done(Event::Loaded))
///             .on(Event::LOADED, "ready")
///     })
///     .state("ready", |s| s)
///     .build()?;
/// # Ok::<(), xstate::BuildError>(())
/// ```
pub struct Child<C, E> {
    pub(crate) id: String,
    start: StartFn<C, E>,
}

impl<C, E> Clone for Child<C, E> {
    fn clone(&self) -> Self {
        Self {
            id: self.id.clone(),
            start: self.start.clone(),
        }
    }
}

/// A child actor that is about to be started. Part of [`Effect::Spawn`].
///
/// [`Effect::Spawn`]: crate::Effect::Spawn
pub struct Spawn<E> {
    id: String,
    pub(crate) start: Box<dyn FnOnce(ChildEnv<E>) -> Arc<dyn RunningChild> + Send>,
}

impl<E> Spawn<E> {
    /// The id the child will have.
    pub fn id(&self) -> &str {
        &self.id
    }
}

impl<C, E> Child<C, E> {
    pub(crate) fn instantiate(&self, context: &C) -> Spawn<E>
    where
        C: Clone + Send + 'static,
        E: 'static,
    {
        let context = context.clone();
        let start = self.start.clone();
        Spawn {
            id: self.id.clone(),
            start: Box::new(move |env| start(&context, env)),
        }
    }
}

impl<C: 'static, E: Send + 'static> Child<C, E> {
    /// A child that runs another machine. `machine` gets the parent's
    /// context and returns the machine to run.
    pub fn machine<C2, E2, O2>(
        id: impl Into<String>,
        machine: impl Fn(&C) -> Machine<C2, E2, O2> + Send + Sync + 'static,
    ) -> MachineChild<C, E, C2, E2, O2> {
        MachineChild {
            id: id.into(),
            machine: Arc::new(machine),
            on_done: None,
            on_snapshot: None,
            hooks: Vec::new(),
        }
    }

    /// A child that runs a future. `future` gets the parent's context and
    /// returns the future to run. The future is dropped if the child is
    /// stopped first.
    pub fn future<Fut>(
        id: impl Into<String>,
        future: impl Fn(&C) -> Fut + Send + Sync + 'static,
    ) -> FutureChild<C, E, Fut::Output>
    where
        Fut: Future + Send + 'static,
    {
        FutureChild {
            id: id.into(),
            future: Arc::new(move |context| Box::pin(future(context))),
            on_done: None,
        }
    }

    /// A child that runs your own code, such as a subscription or a thread.
    ///
    /// `start` is called when the child starts. It gets the parent's context
    /// and an [`ActorRef`] for sending events to the parent, and returns the
    /// cleanup to run when the child is stopped.
    pub fn callback<Cleanup>(
        id: impl Into<String>,
        start: impl Fn(&C, ActorRef<E>) -> Cleanup + Send + Sync + 'static,
    ) -> Self
    where
        Cleanup: FnOnce() + Send + 'static,
    {
        Self {
            id: id.into(),
            start: Arc::new(move |context, env| {
                let cleanup = start(context, env.parent);
                Arc::new(CallbackHandle(Mutex::new(Some(Box::new(cleanup)))))
            }),
        }
    }
}

struct CallbackHandle(Mutex<Option<Box<dyn FnOnce() + Send>>>);

impl RunningChild for CallbackHandle {
    fn stop(&self) {
        let cleanup = self.0.lock().unwrap_or_else(|p| p.into_inner()).take();
        if let Some(cleanup) = cleanup {
            cleanup();
        }
    }

    fn send_any(&self, _event: Box<dyn Any + Send>) -> bool {
        false
    }
}

type Hook<C2, E2, O2, E> = Arc<dyn Fn(&Actor<C2, E2, O2>, &ActorRef<E>) + Send + Sync>;

/// A child that runs a machine. Made with [`Child::machine`].
pub struct MachineChild<C, E, C2, E2, O2> {
    id: String,
    machine: Arc<dyn Fn(&C) -> Machine<C2, E2, O2> + Send + Sync>,
    on_done: Option<Arc<dyn Fn(O2) -> E + Send + Sync>>,
    on_snapshot: Option<Arc<dyn Fn(&Snapshot<C2>) -> Option<E> + Send + Sync>>,
    hooks: Vec<Hook<C2, E2, O2, E>>,
}

impl<C, E, C2, E2, O2> MachineChild<C, E, C2, E2, O2>
where
    C2: Clone + Send + Sync + 'static,
    E2: EventType + Send + 'static,
    O2: Send + 'static,
    E: Send + 'static,
{
    /// When the child machine finishes, sends the parent the event `event`
    /// makes from its output.
    pub fn on_done(mut self, event: impl Fn(O2) -> E + Send + Sync + 'static) -> Self {
        self.on_done = Some(Arc::new(event));
        self
    }

    /// Whenever the child's snapshot changes, sends the parent the event
    /// `event` makes from it, if any.
    pub fn on_snapshot(
        mut self,
        event: impl Fn(&Snapshot<C2>) -> Option<E> + Send + Sync + 'static,
    ) -> Self {
        self.on_snapshot = Some(Arc::new(event));
        self
    }

    /// Whenever the child emits a `T`, sends the parent the event `event`
    /// makes from it, if any.
    pub fn listen<T: Any>(
        mut self,
        event: impl Fn(&T) -> Option<E> + Send + Sync + 'static,
    ) -> Self {
        let event = Arc::new(event);
        self.hooks.push(Arc::new(move |actor, parent| {
            let event = event.clone();
            let parent = parent.clone();
            actor.on::<T>(move |emitted| {
                if let Some(event) = event(emitted) {
                    parent.send(event);
                }
            });
        }));
        self
    }
}

impl<C, E, C2, E2, O2> From<MachineChild<C, E, C2, E2, O2>> for Child<C, E>
where
    C: 'static,
    E: Send + 'static,
    C2: Clone + Send + Sync + 'static,
    E2: EventType + Send + 'static,
    O2: Send + 'static,
{
    fn from(child: MachineChild<C, E, C2, E2, O2>) -> Self {
        let MachineChild {
            id,
            machine,
            on_done,
            on_snapshot,
            hooks,
        } = child;
        Child {
            id,
            start: Arc::new(move |context, env| {
                let machine = machine(context);
                let actor = Actor::with_options(
                    machine.clone(),
                    ActorOptions::new()
                        .id(env.id)
                        .clock(env.clock)
                        .spawner(env.spawner),
                );
                for hook in &hooks {
                    hook(&actor, &env.parent);
                }
                if on_done.is_some() || on_snapshot.is_some() {
                    let on_done = on_done.clone();
                    let on_snapshot = on_snapshot.clone();
                    let parent = env.parent;
                    actor.subscribe(move |snapshot| {
                        if let Some(event) = on_snapshot.as_ref().and_then(|f| f(snapshot)) {
                            parent.send(event);
                        }
                        if let (Some(on_done), Some(output)) = (&on_done, machine.output(snapshot))
                        {
                            parent.send(on_done(output));
                        }
                    });
                }
                actor.start();
                Arc::new(actor)
            }),
        }
    }
}

type FutureFn<C, T> = Arc<dyn Fn(&C) -> Pin<Box<dyn Future<Output = T> + Send>> + Send + Sync>;

/// A child that runs a future. Made with [`Child::future`].
pub struct FutureChild<C, E, T> {
    id: String,
    future: FutureFn<C, T>,
    on_done: Option<Arc<dyn Fn(T) -> E + Send + Sync>>,
}

impl<C, E, T> FutureChild<C, E, T> {
    /// When the future completes, sends the parent the event `event` makes
    /// from its output. An enum variant that holds the output works:
    /// `.on_done(Event::Loaded)`.
    pub fn on_done(mut self, event: impl Fn(T) -> E + Send + Sync + 'static) -> Self {
        self.on_done = Some(Arc::new(event));
        self
    }
}

impl<C, E, T> From<FutureChild<C, E, T>> for Child<C, E>
where
    C: 'static,
    E: Send + 'static,
    T: Send + 'static,
{
    fn from(child: FutureChild<C, E, T>) -> Self {
        let FutureChild {
            id,
            future,
            on_done,
        } = child;
        Child {
            id,
            start: Arc::new(move |context, env| {
                let future = future(context);
                let on_done = on_done.clone();
                let parent = env.parent;
                let abort = Arc::new(Abort::default());
                let flag = abort.clone();
                env.spawner.spawn(Box::pin(Abortable {
                    future: Box::pin(async move {
                        let output = future.await;
                        if let Some(on_done) = on_done {
                            if !flag.aborted.load(Ordering::SeqCst) {
                                parent.send(on_done(output));
                            }
                        }
                    }),
                    abort: abort.clone(),
                }));
                Arc::new(FutureHandle(abort))
            }),
        }
    }
}

#[derive(Default)]
struct Abort {
    aborted: AtomicBool,
    waker: Mutex<Option<Waker>>,
}

/// Completes early, dropping the inner future, once it is aborted.
struct Abortable {
    future: Pin<Box<dyn Future<Output = ()> + Send>>,
    abort: Arc<Abort>,
}

impl Future for Abortable {
    type Output = ();

    fn poll(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<()> {
        *self.abort.waker.lock().unwrap_or_else(|p| p.into_inner()) = Some(cx.waker().clone());
        if self.abort.aborted.load(Ordering::SeqCst) {
            return Poll::Ready(());
        }
        self.future.as_mut().poll(cx)
    }
}

struct FutureHandle(Arc<Abort>);

impl RunningChild for FutureHandle {
    fn stop(&self) {
        self.0.aborted.store(true, Ordering::SeqCst);
        let waker = self
            .0
            .waker
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .take();
        if let Some(waker) = waker {
            waker.wake();
        }
    }

    fn send_any(&self, _event: Box<dyn Any + Send>) -> bool {
        false
    }
}
