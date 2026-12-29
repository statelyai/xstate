use std::collections::BTreeMap;
use std::sync::{Arc, Condvar, Mutex, MutexGuard, OnceLock};
use std::thread;
use std::time::{Duration, Instant};

type Callback = Box<dyn FnOnce() + Send>;

/// Identifies a timeout set on a [`Clock`].
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct TimerId(pub u64);

/// Runs callbacks after a delay. Actors use it for delayed transitions and
/// delayed events.
pub trait Clock: Send + Sync + 'static {
    /// Calls `callback` once, after `delay`.
    fn set_timeout(&self, delay: Duration, callback: Box<dyn FnOnce() + Send>) -> TimerId;

    /// Drops a timeout that has not fired yet.
    fn clear_timeout(&self, id: TimerId);
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// A clock for tests: time only moves when you call
/// [`advance`](Self::advance).
///
/// Clones share the same time, so keep one and give the other to the actor.
///
/// ```
/// use std::time::Duration;
/// use xstate::{Clock, SimulatedClock};
///
/// let clock = SimulatedClock::new();
/// clock.set_timeout(Duration::from_secs(5), Box::new(|| println!("five seconds")));
/// clock.advance(Duration::from_secs(5)); // prints
/// ```
#[derive(Clone, Default)]
pub struct SimulatedClock {
    inner: Arc<Mutex<Simulated>>,
}

#[derive(Default)]
struct Simulated {
    now: Duration,
    next_id: u64,
    timers: BTreeMap<(Duration, u64), Callback>,
}

impl SimulatedClock {
    /// A clock at time zero.
    pub fn new() -> Self {
        Self::default()
    }

    /// How much time has passed on this clock.
    pub fn now(&self) -> Duration {
        lock(&self.inner).now
    }

    /// Moves time forward and runs every timeout that comes due, in order.
    /// A callback runs on the calling thread and may set more timeouts.
    pub fn advance(&self, by: Duration) {
        let until = self.now() + by;
        loop {
            let callback = {
                let mut inner = lock(&self.inner);
                match inner.timers.keys().next().copied() {
                    Some(key) if key.0 <= until => {
                        // A callback may have moved time further already.
                        inner.now = inner.now.max(key.0);
                        inner.timers.remove(&key)
                    }
                    _ => {
                        inner.now = inner.now.max(until);
                        None
                    }
                }
            };
            match callback {
                Some(callback) => callback(),
                None => break,
            }
        }
    }
}

impl Clock for SimulatedClock {
    fn set_timeout(&self, delay: Duration, callback: Callback) -> TimerId {
        let mut inner = lock(&self.inner);
        inner.next_id += 1;
        let id = inner.next_id;
        let due = inner.now + delay;
        inner.timers.insert((due, id), callback);
        TimerId(id)
    }

    fn clear_timeout(&self, id: TimerId) {
        lock(&self.inner).timers.retain(|key, _| key.1 != id.0);
    }
}

/// A clock that uses real time. One background thread serves all its
/// timeouts and runs their callbacks. The thread starts with the first
/// timeout and ends when the clock is dropped.
pub struct SystemClock {
    shared: Arc<Shared>,
}

struct Shared {
    state: Mutex<System>,
    wake: Condvar,
}

#[derive(Default)]
struct System {
    next_id: u64,
    timers: BTreeMap<(Instant, u64), Callback>,
    running: bool,
    shutdown: bool,
}

impl SystemClock {
    /// A clock with its own timer thread.
    pub fn new() -> Self {
        Self {
            shared: Arc::new(Shared {
                state: Mutex::new(System::default()),
                wake: Condvar::new(),
            }),
        }
    }

    /// The clock actors use unless they are given another one.
    pub fn shared() -> Arc<SystemClock> {
        static SHARED: OnceLock<Arc<SystemClock>> = OnceLock::new();
        SHARED.get_or_init(|| Arc::new(SystemClock::new())).clone()
    }

    fn run(shared: &Shared) {
        let mut state = lock(&shared.state);
        while !state.shutdown {
            let now = Instant::now();
            match state.timers.keys().next().copied() {
                Some(key) if key.0 <= now => {
                    let callback = state.timers.remove(&key).expect("key was just read");
                    drop(state);
                    // A panic in one callback must not end the thread that
                    // serves every other timer. The panic hook has already
                    // reported it.
                    let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(callback));
                    state = lock(&shared.state);
                }
                Some(key) => {
                    state = shared
                        .wake
                        .wait_timeout(state, key.0 - now)
                        .unwrap_or_else(|poisoned| poisoned.into_inner())
                        .0;
                }
                None => {
                    state = shared
                        .wake
                        .wait(state)
                        .unwrap_or_else(|poisoned| poisoned.into_inner());
                }
            }
        }
    }
}

impl Default for SystemClock {
    fn default() -> Self {
        Self::new()
    }
}

impl Drop for SystemClock {
    fn drop(&mut self) {
        lock(&self.shared.state).shutdown = true;
        self.shared.wake.notify_all();
    }
}

impl Clock for SystemClock {
    fn set_timeout(&self, delay: Duration, callback: Callback) -> TimerId {
        let mut state = lock(&self.shared.state);
        state.next_id += 1;
        let id = state.next_id;
        state.timers.insert((Instant::now() + delay, id), callback);
        if !state.running {
            state.running = true;
            let shared = self.shared.clone();
            thread::Builder::new()
                .name("xstate-clock".into())
                .spawn(move || SystemClock::run(&shared))
                .expect("failed to start the xstate clock thread");
        }
        drop(state);
        self.shared.wake.notify_all();
        TimerId(id)
    }

    fn clear_timeout(&self, id: TimerId) {
        lock(&self.shared.state)
            .timers
            .retain(|key, _| key.1 != id.0);
    }
}

impl<T: Clock + ?Sized> Clock for Arc<T> {
    fn set_timeout(&self, delay: Duration, callback: Callback) -> TimerId {
        (**self).set_timeout(delay, callback)
    }

    fn clear_timeout(&self, id: TimerId) {
        (**self).clear_timeout(id)
    }
}
