use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;
use std::task::{Context, Poll, Wake, Waker};
use std::thread;

/// A future an actor needs to have run.
pub type BoxFuture = Pin<Box<dyn Future<Output = ()> + Send + 'static>>;

/// Runs the futures of invoked children. Implement it to use your own async
/// runtime.
pub trait Spawner: Send + Sync + 'static {
    /// Runs `future` to completion in the background.
    fn spawn(&self, future: BoxFuture);
}

/// Runs each future on a thread of its own.
///
/// It needs no async runtime, which makes it the default. Futures that need
/// one, such as Tokio I/O and timers, need that runtime's spawner instead.
#[derive(Clone, Copy, Debug, Default)]
pub struct ThreadSpawner;

struct Unpark(thread::Thread);

impl Wake for Unpark {
    fn wake(self: Arc<Self>) {
        self.0.unpark();
    }
}

impl Spawner for ThreadSpawner {
    fn spawn(&self, mut future: BoxFuture) {
        thread::Builder::new()
            .name("xstate-future".into())
            .spawn(move || {
                let waker = Waker::from(Arc::new(Unpark(thread::current())));
                let mut cx = Context::from_waker(&waker);
                while future.as_mut().poll(&mut cx) == Poll::Pending {
                    thread::park();
                }
            })
            .expect("failed to start a thread for an xstate future");
    }
}

/// Runs futures on a Tokio runtime.
#[cfg(feature = "tokio")]
#[derive(Clone, Debug)]
pub struct TokioSpawner {
    handle: tokio::runtime::Handle,
}

#[cfg(feature = "tokio")]
impl TokioSpawner {
    /// Uses the runtime this is called from.
    ///
    /// # Panics
    ///
    /// Panics when called outside a Tokio runtime.
    pub fn current() -> Self {
        Self {
            handle: tokio::runtime::Handle::current(),
        }
    }

    /// Uses the runtime behind `handle`.
    pub fn new(handle: tokio::runtime::Handle) -> Self {
        Self { handle }
    }
}

#[cfg(feature = "tokio")]
impl Spawner for TokioSpawner {
    fn spawn(&self, future: BoxFuture) {
        self.handle.spawn(future);
    }
}
