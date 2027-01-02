//! Running machines: effects, timers, children, subscriptions.

use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use xstate::{
    Actor, ActorOptions, ActorRef, ActorStopped, Child, EventType, Machine, SimulatedClock,
    Snapshot, Status, Transition,
};

const SOON: Duration = Duration::from_secs(5);

#[derive(Clone, Debug, PartialEq, EventType)]
enum Event {
    Start,
    Tick,
    Stop,
    Type(String),
    Search(String),
    Loaded(Result<u32, String>),
    ChildDone(u32),
    ChildSaid(String),
    Ping,
}

type Log = Arc<Mutex<Vec<String>>>;

fn take(log: &Log) -> Vec<String> {
    std::mem::take(&mut *log.lock().unwrap())
}

#[test]
fn runs_effects_and_tells_subscribers() {
    let log = Log::default();
    let machine = Machine::<u32, Event>::builder("m", 0)
        .initial("idle")
        .state("idle", |s| {
            let log = log.clone();
            s.on_with(Event::START, move |count, _, enq| {
                let log = log.clone();
                enq.action(move || log.lock().unwrap().push("started".into()));
                Some(Transition::to("running").context(count + 1))
            })
        })
        .state("running", |s| s.on(Event::STOP, "idle"))
        .build()
        .unwrap();

    let actor = Actor::new(machine);
    let seen = log.clone();
    let subscription = actor.subscribe(move |snapshot: &Snapshot<u32>| {
        seen.lock().unwrap().push(format!("{}", snapshot.value()));
    });

    // Events sent before `start` wait for it.
    actor.send(Event::Start);
    assert!(actor.snapshot().matches("idle"));
    actor.start();
    assert_eq!(take(&log), ["idle", "started", "running"]);
    assert_eq!(*actor.snapshot().context(), 1);
    assert!(actor.can(&Event::Stop));
    assert!(!actor.can(&Event::Start));

    // An event nothing handles does not notify.
    actor.send(Event::Tick);
    assert!(take(&log).is_empty());

    subscription.unsubscribe();
    actor.send(Event::Stop);
    assert!(take(&log).is_empty());
    assert!(actor.snapshot().matches("idle"));
}

#[test]
fn delayed_transitions_follow_the_clock() {
    let machine = Machine::<u32, Event>::builder("light", 0)
        .initial("green")
        .state("green", |s| s.after(Duration::from_secs(30), "yellow"))
        .state("yellow", |s| s.after(Duration::from_secs(5), "red"))
        .state("red", |s| s.on(Event::START, "green"))
        .build()
        .unwrap();
    let clock = SimulatedClock::new();
    let actor = Actor::with_options(machine, ActorOptions::new().clock(clock.clone())).start();

    clock.advance(Duration::from_secs(29));
    assert!(actor.snapshot().matches("green"));
    clock.advance(Duration::from_secs(1));
    assert!(actor.snapshot().matches("yellow"));
    clock.advance(Duration::from_secs(60));
    assert!(actor.snapshot().matches("red"));
}

#[test]
fn leaving_a_state_cancels_its_timer() {
    let machine = Machine::<u32, Event>::builder("m", 0)
        .initial("waiting")
        .state("waiting", |s| {
            s.after(Duration::from_secs(1), "late")
                .on(Event::STOP, "idle")
        })
        .state("idle", |s| s)
        .state("late", |s| s)
        .build()
        .unwrap();
    let clock = SimulatedClock::new();
    let actor = Actor::with_options(machine, ActorOptions::new().clock(clock.clone())).start();
    actor.send(Event::Stop);
    clock.advance(Duration::from_secs(10));
    assert!(actor.snapshot().matches("idle"));
}

#[test]
fn scheduled_events_debounce_and_cancel() {
    let machine = Machine::<Vec<String>, Event>::builder("search", Vec::new())
        .on_with(Event::TYPE, |_, text, enq| {
            enq.schedule(
                "debounce",
                Duration::from_millis(300),
                Event::Search(text.clone()),
            );
            None
        })
        .on_with(Event::SEARCH, |queries, query, _| {
            let mut queries = queries.clone();
            queries.push(query.clone());
            Some(Transition::stay().context(queries))
        })
        .on_with(Event::STOP, |_, _, enq| {
            enq.cancel("debounce");
            None
        })
        .on_with(Event::TICK, |_, _, enq| {
            enq.raise_after(Duration::from_millis(100), Event::Search("tick".into()));
            None
        })
        .build()
        .unwrap();
    let clock = SimulatedClock::new();
    let actor = Actor::with_options(machine, ActorOptions::new().clock(clock.clone())).start();

    // Typing again replaces the pending search.
    actor.send(Event::Type("a".into()));
    clock.advance(Duration::from_millis(200));
    actor.send(Event::Type("ab".into()));
    clock.advance(Duration::from_millis(299));
    assert!(actor.snapshot().context().is_empty());
    clock.advance(Duration::from_millis(1));
    assert_eq!(actor.snapshot().context(), &["ab"]);

    actor.send(Event::Type("abc".into()));
    actor.send(Event::Stop);
    clock.advance(Duration::from_secs(1));
    assert_eq!(actor.snapshot().context(), &["ab"]);

    actor.send(Event::Tick);
    clock.advance(Duration::from_millis(100));
    assert_eq!(actor.snapshot().context(), &["ab", "tick"]);
}

#[derive(Debug, PartialEq)]
struct Receipt(u32);

#[test]
fn a_finished_machine_runs_its_exit_actions() {
    let machine = Machine::<(), &'static str>::builder("job", ())
        .initial("working")
        .exit(|_, enq| enq.emit("left job"))
        .state("working", |s| {
            s.on("finish", "finished")
                .exit(|_, enq| enq.emit("left working"))
        })
        .state("finished", |s| {
            s.final_state().exit(|_, enq| enq.emit("left finished"))
        })
        .build()
        .unwrap();
    let seen = Arc::new(Mutex::new(Vec::new()));
    let actor = Actor::new(machine);
    let log = seen.clone();
    let _sub = actor.on::<&'static str>(move |text| log.lock().unwrap().push(*text));
    actor.start();
    actor.send("finish");
    assert!(actor.snapshot().is_done());
    // The final state stays in the snapshot after its exit action ran.
    assert!(actor.snapshot().matches("finished"));
    assert_eq!(
        *seen.lock().unwrap(),
        ["left working", "left finished", "left job"]
    );
}

#[test]
fn emitted_values_reach_typed_listeners() {
    let machine = Machine::<u32, Event>::builder("m", 0)
        .on_with(Event::TICK, |count, _, enq| {
            enq.emit(Receipt(*count));
            enq.emit("text");
            Some(Transition::stay().context(count + 1))
        })
        .build()
        .unwrap();
    let actor = Actor::new(machine).start();
    let receipts = Arc::new(Mutex::new(Vec::new()));
    let seen = receipts.clone();
    actor.on::<Receipt>(move |receipt| seen.lock().unwrap().push(receipt.0));
    actor.send(Event::Tick);
    actor.send(Event::Tick);
    assert_eq!(*receipts.lock().unwrap(), [0, 1]);
}

fn loader(result: Result<u32, String>) -> Machine<u32, Event> {
    Machine::<u32, Event>::builder("loader", 0)
        .initial("idle")
        .state("idle", |s| s.on(Event::START, "loading"))
        .state("loading", |s| {
            let result = result.clone();
            s.invoke(
                Child::future("load", move |_: &u32| {
                    let result = result.clone();
                    async move { result }
                })
                .on_done(Event::Loaded),
            )
            .on_with(Event::LOADED, |_, result, _| match result {
                Ok(n) => Some(Transition::to("ready").context(*n)),
                Err(_) => Some(Transition::to("failed")),
            })
        })
        .state("ready", |s| s)
        .state("failed", |s| s)
        .build()
        .unwrap()
}

fn wait_until<C: Clone + Send + Sync + 'static>(
    actor: &Actor<C, Event>,
    predicate: impl Fn(&Snapshot<C>) -> bool + Send + Sync + 'static,
) -> Snapshot<C> {
    let (tx, rx) = mpsc::channel();
    let tx = Mutex::new(tx);
    let predicate = Arc::new(predicate);
    let check = predicate.clone();
    actor.subscribe(move |snapshot| {
        if check(snapshot) {
            let _ = tx.lock().unwrap().send(snapshot.clone());
        }
    });
    let current = actor.snapshot();
    if predicate(&current) {
        return current;
    }
    rx.recv_timeout(SOON).expect("the actor never got there")
}

#[test]
fn an_invoked_future_reports_back_as_an_event() {
    let actor = Actor::new(loader(Ok(7))).start();
    actor.send(Event::Start);
    let snapshot = wait_until(&actor, |s| s.matches("ready"));
    assert_eq!(*snapshot.context(), 7);

    let actor = Actor::new(loader(Err("offline".into()))).start();
    actor.send(Event::Start);
    wait_until(&actor, |s| s.matches("failed"));
}

#[test]
fn a_future_is_dropped_when_its_state_is_left() {
    struct OnDrop(mpsc::Sender<()>);
    impl Drop for OnDrop {
        fn drop(&mut self) {
            let _ = self.0.send(());
        }
    }
    let (tx, rx) = mpsc::channel();
    let tx = Mutex::new(tx);
    let machine = Machine::<u32, Event>::builder("m", 0)
        .initial("loading")
        .state("loading", |s| {
            s.invoke(
                Child::future("forever", move |_: &u32| {
                    let guard = OnDrop(tx.lock().unwrap().clone());
                    async move {
                        std::future::pending::<()>().await;
                        drop(guard);
                        Ok(0)
                    }
                })
                .on_done(Event::Loaded),
            )
            .on(Event::STOP, "idle")
        })
        .state("idle", |s| s)
        .build()
        .unwrap();
    let actor = Actor::new(machine).start();
    actor.send(Event::Stop);
    rx.recv_timeout(SOON).expect("the future was not dropped");
}

#[derive(Clone, Debug, EventType)]
enum ChildEvent {
    Work(u32),
}

fn worker(start: u32) -> Machine<u32, ChildEvent, u32> {
    Machine::<u32, ChildEvent>::builder("worker", start)
        .initial("working")
        .state("working", |s| {
            s.on_with(ChildEvent::WORK, |total, n, enq| {
                enq.emit(format!("working on {n}"));
                let total = total + n;
                Some(if total >= 10 {
                    Transition::to("done").context(total)
                } else {
                    Transition::stay().context(total)
                })
            })
        })
        .state("done", |s| s.final_state())
        .build_with_output(|total| *total)
        .unwrap()
}

#[test]
fn a_child_machine_talks_to_its_parent() {
    let machine = Machine::<Vec<String>, Event>::builder("parent", Vec::new())
        .initial("supervising")
        .state("supervising", |s| {
            s.invoke(
                Child::machine("worker", |_: &Vec<String>| worker(4))
                    .on_done(Event::ChildDone)
                    .listen::<String>(|said| Some(Event::ChildSaid(said.clone()))),
            )
            .on_with(Event::TICK, |_, _, enq| {
                enq.send_to("worker", ChildEvent::Work(3));
                None
            })
            .on_with(Event::CHILD_SAID, |log, said, _| {
                let mut log = log.clone();
                log.push(said.clone());
                Some(Transition::stay().context(log))
            })
            .on_with(Event::CHILD_DONE, |log, total, _| {
                let mut log = log.clone();
                log.push(format!("total {total}"));
                Some(Transition::to("finished").context(log))
            })
        })
        .state("finished", |s| s.final_state())
        .build()
        .unwrap();

    let actor = Actor::new(machine).start();
    actor.send(Event::Tick);
    assert!(actor.snapshot().matches("supervising"));
    actor.send(Event::Tick);
    let snapshot = actor.snapshot();
    assert_eq!(
        snapshot.context(),
        &["working on 3", "working on 3", "total 10"]
    );
    assert_eq!(snapshot.status(), Status::Done);
    assert_eq!(actor.output(), Some(()));
}

#[test]
fn a_callback_child_sends_events_and_cleans_up() {
    let log = Log::default();
    let handle: Arc<Mutex<Option<ActorRef<Event>>>> = Arc::default();
    let machine = Machine::<u32, Event>::builder("m", 0)
        .initial("listening")
        .state("listening", |s| {
            let log = log.clone();
            let handle = handle.clone();
            s.invoke(Child::callback("source", move |_: &u32, parent| {
                *handle.lock().unwrap() = Some(parent);
                let log = log.clone();
                move || log.lock().unwrap().push("cleaned up".into())
            }))
            .on_with(Event::PING, |count, _, _| {
                Some(Transition::stay().context(count + 1))
            })
            .on(Event::STOP, "idle")
        })
        .state("idle", |s| s)
        .build()
        .unwrap();

    let actor = Actor::new(machine).start();
    let parent = handle.lock().unwrap().clone().unwrap();
    parent.send(Event::Ping);
    parent.send(Event::Ping);
    assert_eq!(*actor.snapshot().context(), 2);
    actor.send(Event::Stop);
    assert_eq!(take(&log), ["cleaned up"]);
}

#[test]
fn spawned_children_live_until_stopped() {
    let log = Log::default();
    let machine = Machine::<u32, Event>::builder("m", 0)
        .on_with(Event::START, {
            let log = log.clone();
            move |_, _, enq| {
                let log = log.clone();
                enq.spawn(Child::callback("job", move |n: &u32, _| {
                    log.lock().unwrap().push(format!("started with {n}"));
                    let log = log.clone();
                    move || log.lock().unwrap().push("stopped".into())
                }));
                Some(Transition::stay().context(5))
            }
        })
        .on_with(Event::STOP, |_, _, enq| {
            enq.stop("job");
            None
        })
        .build()
        .unwrap();
    let actor = Actor::new(machine).start();
    actor.send(Event::Start);
    // The child sees the context from before the transition that spawned it.
    assert_eq!(take(&log), ["started with 0"]);
    actor.send(Event::Stop);
    assert_eq!(take(&log), ["stopped"]);

    actor.send(Event::Start);
    take(&log);
    actor.stop();
    assert_eq!(take(&log), ["stopped"]);
    assert_eq!(actor.snapshot().status(), Status::Stopped);
    actor.send(Event::Start);
    assert!(take(&log).is_empty());
}

#[test]
fn actors_are_shared_between_threads() {
    let machine = Machine::<u32, Event>::builder("m", 0)
        .on_with(Event::TICK, |count, _, _| {
            Some(Transition::stay().context(count + 1))
        })
        .build()
        .unwrap();
    let actor = Actor::new(machine).start();
    let threads: Vec<_> = (0..8)
        .map(|_| {
            let actor = actor.clone();
            std::thread::spawn(move || {
                for _ in 0..500 {
                    actor.send(Event::Tick);
                }
            })
        })
        .collect();
    for thread in threads {
        thread.join().unwrap();
    }
    assert_eq!(*actor.snapshot().context(), 4000);
}

#[tokio::test]
async fn wait_for_resolves_with_the_matching_snapshot() {
    let actor = Actor::new(loader(Ok(3))).start();
    let ready = actor.wait_for(|s| s.matches("ready"));
    actor.send(Event::Start);
    assert_eq!(*ready.await.unwrap().context(), 3);
    // Already true: ready at once.
    actor.wait_for(|s| s.matches("ready")).await.unwrap();

    let waiting = actor.wait_for(|s| s.matches("idle"));
    actor.stop();
    assert_eq!(waiting.await, Err(ActorStopped));
}

#[cfg(feature = "tokio")]
#[tokio::test]
async fn futures_can_run_on_tokio() {
    let machine = Machine::<u32, Event>::builder("m", 0)
        .initial("loading")
        .state("loading", |s| {
            s.invoke(
                Child::future("load", |_: &u32| async {
                    tokio::time::sleep(Duration::from_millis(5)).await;
                    Ok(9)
                })
                .on_done(Event::Loaded),
            )
            .on(Event::LOADED, "ready")
        })
        .state("ready", |s| s)
        .build()
        .unwrap();
    let actor = Actor::with_options(
        machine,
        ActorOptions::new().spawner(xstate::TokioSpawner::current()),
    )
    .start();
    actor.wait_for(|s| s.matches("ready")).await.unwrap();
}

#[cfg(feature = "serde")]
#[test]
fn a_saved_snapshot_restarts_timers_but_not_entry_actions() {
    let log = Log::default();
    let build = || {
        let log = log.clone();
        Machine::<u32, Event>::builder("m", 0)
            .initial("idle")
            .state("idle", |s| {
                s.on_with(Event::START, |_, _, _| {
                    Some(Transition::to("waiting.inner").context(4))
                })
            })
            .state("waiting", |s| {
                s.initial("inner")
                    .entry(move |_, enq| {
                        let log = log.clone();
                        enq.action(move || log.lock().unwrap().push("entered".into()));
                    })
                    .after(Duration::from_secs(10), "late")
                    .state("inner", |s| s)
            })
            .state("late", |s| s)
            .build()
            .unwrap()
    };

    let actor = Actor::new(build()).start();
    actor.send(Event::Start);
    assert_eq!(take(&log), ["entered"]);
    let json = serde_json::to_string(&actor.snapshot()).unwrap();
    assert_eq!(
        json,
        r#"{"value":{"waiting":"inner"},"context":4,"status":"active"}"#
    );

    let clock = SimulatedClock::new();
    let restored = Actor::with_options(
        build(),
        ActorOptions::new()
            .clock(clock.clone())
            .snapshot(serde_json::from_str(&json).unwrap()),
    )
    .start();
    assert!(take(&log).is_empty());
    assert_eq!(*restored.snapshot().context(), 4);
    clock.advance(Duration::from_secs(10));
    assert!(restored.snapshot().matches("late"));

    let wrong: Snapshot<u32> =
        serde_json::from_str(r#"{"value":"nowhere","context":0,"status":"active"}"#).unwrap();
    let error = Actor::restore(build(), ActorOptions::new().snapshot(wrong)).unwrap_err();
    assert_eq!(
        error.to_string(),
        "snapshot does not fit this machine: state `m` has no child `nowhere`"
    );
}

// ----- regressions from review -----

#[test]
fn stopping_a_finished_actor_keeps_its_output() {
    let machine = Machine::<u32, Event>::builder("m", 7)
        .initial("working")
        .state("working", |s| s.on(Event::STOP, "finished"))
        .state("finished", |s| s.final_state())
        .build_with_output(|count| *count)
        .unwrap();

    let actor = Actor::new(machine).start();
    let handle = actor.clone();
    actor.subscribe(move |snapshot| {
        if snapshot.is_done() {
            handle.stop();
        }
    });
    actor.send(Event::Stop);
    assert_eq!(actor.snapshot().status(), Status::Done);
    assert_eq!(actor.output(), Some(7));
    actor.stop();
    assert_eq!(actor.output(), Some(7));
}

#[test]
fn a_timer_that_fired_before_its_state_restarted_is_dropped() {
    let clock = Arc::new(SimulatedClock::new());
    let slot: Arc<Mutex<Option<Actor<u32, Event>>>> = Arc::default();
    let machine = Machine::<u32, Event>::builder("m", 0)
        .initial("waiting")
        .state("waiting", |s| {
            let clock = clock.clone();
            let slot = slot.clone();
            s.after(Duration::from_secs(30), "timed_out")
                .on_with(Event::TICK, move |_, _, enq| {
                    let clock = clock.clone();
                    let slot = slot.clone();
                    // While the actor is busy: a restart is queued, and then
                    // the old timer fires behind it.
                    enq.action(move || {
                        slot.lock().unwrap().as_ref().unwrap().send(Event::Start);
                        clock.advance(Duration::from_secs(30));
                    });
                    Some(Transition::stay())
                })
                .on_with(Event::START, |_, _, _| {
                    Some(Transition::to("waiting").reenter())
                })
        })
        .state("timed_out", |s| s)
        .build()
        .unwrap();

    let actor = Actor::with_options(machine, ActorOptions::new().clock(clock.clone())).start();
    *slot.lock().unwrap() = Some(actor.clone());
    actor.send(Event::Tick);
    assert!(actor.snapshot().matches("waiting"));
    // The new timer still works.
    clock.advance(Duration::from_secs(30));
    assert!(actor.snapshot().matches("timed_out"));
    slot.lock().unwrap().take();
}

#[test]
fn a_stopped_child_cannot_reach_the_run_that_replaced_it() {
    let children: Arc<Mutex<Vec<ActorRef<Event>>>> = Arc::default();
    let slot: Arc<Mutex<Option<Actor<u32, Event>>>> = Arc::default();
    let machine = Machine::<u32, Event>::builder("m", 0)
        .initial("loading")
        .state("loading", |s| {
            let children = children.clone();
            let children2 = children.clone();
            let slot = slot.clone();
            s.invoke(Child::callback("load", move |_: &u32, parent| {
                children.lock().unwrap().push(parent);
                || {}
            }))
            .on_with(Event::TICK, move |_, _, enq| {
                let children = children2.clone();
                let slot = slot.clone();
                // While the actor is busy: a restart is queued, and then the
                // first child's result arrives behind it.
                enq.action(move || {
                    slot.lock().unwrap().as_ref().unwrap().send(Event::Start);
                    children.lock().unwrap()[0].send(Event::Loaded(Ok(1)));
                });
                Some(Transition::stay())
            })
            .on_with(Event::START, |_, _, _| {
                Some(Transition::to("loading").reenter())
            })
            .on_with(Event::LOADED, |_, result, _| {
                Some(Transition::to("ready").context(result.clone().unwrap_or(0)))
            })
        })
        .state("ready", |s| s)
        .build()
        .unwrap();

    let actor = Actor::new(machine).start();
    *slot.lock().unwrap() = Some(actor.clone());
    actor.send(Event::Tick);
    assert!(actor.snapshot().matches("loading"));
    // The second run of the child still reports.
    let second = children.lock().unwrap()[1].clone();
    second.send(Event::Loaded(Ok(2)));
    assert!(actor.snapshot().matches("ready"));
    assert_eq!(*actor.snapshot().context(), 2);
    slot.lock().unwrap().take();
}

#[test]
fn a_panicking_timer_does_not_stop_the_clock() {
    use xstate::{Clock, SystemClock};

    let clock = SystemClock::new();
    let (tx, rx) = mpsc::channel();
    clock.set_timeout(Duration::ZERO, Box::new(|| panic!("expected in this test")));
    clock.set_timeout(
        Duration::from_millis(20),
        Box::new(move || tx.send(()).unwrap()),
    );
    rx.recv_timeout(SOON)
        .expect("the timer after the panic never fired");
}

#[tokio::test(flavor = "multi_thread")]
async fn wait_for_sees_a_change_made_while_it_registers() {
    for _ in 0..300 {
        let machine = Machine::<u32, Event>::builder("m", 0)
            .initial("a")
            .state("a", |s| s.on(Event::START, "b"))
            .state("b", |s| s)
            .build()
            .unwrap();
        let actor = Actor::new(machine).start();
        let sender = actor.clone();
        let thread = std::thread::spawn(move || sender.send(Event::Start));
        let waiting = actor.wait_for(|s| s.matches("b"));
        tokio::time::timeout(SOON, waiting)
            .await
            .expect("wait_for missed the change")
            .unwrap();
        thread.join().unwrap();
    }
}

fn two_states() -> Machine<(), &'static str> {
    Machine::<(), &'static str>::builder("m", ())
        .initial("a")
        .state("a", |s| s.on("go", "b").on("end", "done"))
        .state("b", |s| s)
        .state("done", |s| s.final_state())
        .build()
        .unwrap()
}

#[test]
fn a_panicking_subscriber_does_not_starve_the_others() {
    let actor = Actor::new(two_states()).start();
    let _first = actor.subscribe(|_| panic!("subscriber failed"));
    let seen = Arc::new(Mutex::new(Vec::new()));
    let log = seen.clone();
    let _second = actor.subscribe(move |s: &Snapshot<()>| log.lock().unwrap().push(s.status()));
    let sender = actor.clone();
    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| sender.send("end")));
    assert!(result.is_err(), "the panic still reaches the sender");
    assert_eq!(*seen.lock().unwrap(), [Status::Done]);
}

#[test]
fn a_panicking_effect_still_finishes_the_actor() {
    let machine = Machine::<(), &'static str>::builder("m", ())
        .initial("a")
        .state("a", |s| {
            s.on_with("end", |_, _, enq| {
                enq.action(|| panic!("effect failed"));
                Some(Transition::to("done"))
            })
        })
        .state("done", |s| s.final_state())
        .build()
        .unwrap();
    let actor = Actor::new(machine).start();
    let seen = Arc::new(Mutex::new(Vec::new()));
    let log = seen.clone();
    let _sub = actor.subscribe(move |s: &Snapshot<()>| log.lock().unwrap().push(s.status()));
    let sender = actor.clone();
    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| sender.send("end")));
    assert!(result.is_err());
    assert_eq!(*seen.lock().unwrap(), [Status::Done]);
}

#[test]
fn a_subscriber_that_stops_the_actor_ends_the_older_notification() {
    let actor = Actor::new(two_states()).start();
    let stopper = actor.clone();
    let _first = actor.subscribe(move |s: &Snapshot<()>| {
        if s.matches("b") && s.status() == Status::Active {
            stopper.stop();
        }
    });
    let seen = Arc::new(Mutex::new(Vec::new()));
    let log = seen.clone();
    let _second = actor.subscribe(move |s: &Snapshot<()>| log.lock().unwrap().push(s.status()));
    actor.send("go");
    assert_eq!(*seen.lock().unwrap(), [Status::Stopped]);
    assert_eq!(actor.snapshot().status(), Status::Stopped);
}

#[test]
fn a_timer_set_after_stopping_is_not_kept() {
    #[derive(Clone, Default)]
    struct Counting {
        set: Arc<Mutex<u32>>,
        cleared: Arc<Mutex<u32>>,
    }
    impl xstate::Clock for Counting {
        fn set_timeout(&self, _: Duration, _: Box<dyn FnOnce() + Send>) -> xstate::TimerId {
            *self.set.lock().unwrap() += 1;
            xstate::TimerId(1)
        }
        fn clear_timeout(&self, _: xstate::TimerId) {
            *self.cleared.lock().unwrap() += 1;
        }
    }
    let clock = Counting::default();
    let stopper: Arc<Mutex<Option<Actor<(), &'static str>>>> = Arc::default();
    let handle = stopper.clone();
    let machine = Machine::<(), &'static str>::builder("m", ())
        .initial("a")
        .state("a", |s| {
            s.on_with("go", move |_, _, enq| {
                let handle = handle.clone();
                enq.action(move || {
                    if let Some(actor) = handle.lock().unwrap().take() {
                        actor.stop();
                    }
                });
                enq.raise_after(Duration::from_secs(1), "late");
                Some(Transition::stay())
            })
        })
        .build()
        .unwrap();
    let actor = Actor::with_options(machine, ActorOptions::new().clock(clock.clone())).start();
    *stopper.lock().unwrap() = Some(actor.clone());
    actor.send("go");
    assert_eq!(*clock.set.lock().unwrap(), 0);
}

#[test]
fn simulated_time_never_goes_back() {
    use xstate::Clock;
    let clock = SimulatedClock::new();
    let inner = clock.clone();
    clock.set_timeout(
        Duration::from_secs(5),
        Box::new(move || inner.advance(Duration::from_secs(10))),
    );
    clock.advance(Duration::from_secs(10));
    assert_eq!(clock.now(), Duration::from_secs(15));
}

#[test]
fn no_id_cancels_a_delayed_raise() {
    let clock = SimulatedClock::new();
    let machine = Machine::<(), &'static str>::builder("m", ())
        .initial("a")
        .state("a", |s| {
            s.on_with("go", |_, _, enq| {
                enq.raise_after(Duration::from_secs(1), "late");
                // Keys an actor could plausibly give a timer of its own.
                for token in 0..8 {
                    enq.cancel(format!("xstate.raise.{token}"));
                    enq.cancel(token.to_string());
                }
                Some(Transition::stay())
            })
            .on("late", "b")
        })
        .state("b", |s| s)
        .build()
        .unwrap();
    let actor = Actor::with_options(machine, ActorOptions::new().clock(clock.clone())).start();
    actor.send("go");
    clock.advance(Duration::from_secs(1));
    assert!(actor.snapshot().matches("b"));
}
