//! The pure machine: `initial`, `transition` and `can`, with no actor.

use std::time::Duration;

use xstate::{BuildError, Effect, EventType, Machine, Snapshot, StateValue, Status, Transition};

#[derive(Clone, Debug, PartialEq, EventType)]
enum Event {
    Toggle,
    Add(u32),
    Next,
    Back,
    Reset,
    Pause,
    Resume,
    Stop,
    #[event(rename = "pointer.down")]
    PointerDown,
    #[event(rename = "pointer.up")]
    PointerUp,
    Other,
}

type M<C = u32> = Machine<C, Event>;

fn send<C: Clone + Send + 'static, O>(
    machine: &Machine<C, Event, O>,
    events: impl IntoIterator<Item = Event>,
) -> Snapshot<C> {
    let (mut snapshot, _) = machine.initial();
    for event in events {
        snapshot = machine.transition(&snapshot, event).0;
    }
    snapshot
}

#[test]
fn moves_between_states() {
    let machine = M::builder("toggle", 0)
        .initial("off")
        .state("off", |s| s.on(Event::TOGGLE, "on"))
        .state("on", |s| s.on(Event::TOGGLE, "off"))
        .build()
        .unwrap();

    let (snapshot, effects) = machine.initial();
    assert_eq!(snapshot.value(), &StateValue::from("off"));
    assert!(effects.is_empty());

    let (snapshot, _) = machine.transition(&snapshot, Event::Toggle);
    assert!(snapshot.matches("on"));
    assert_eq!(snapshot.status(), Status::Active);
}

#[test]
fn an_unhandled_event_changes_nothing() {
    let machine = M::builder("m", 0)
        .initial("a")
        .state("a", |s| s.on(Event::NEXT, "b"))
        .state("b", |s| s)
        .build()
        .unwrap();
    let (initial, _) = machine.initial();
    let (after, effects) = machine.transition(&initial, Event::Toggle);
    assert_eq!(after, initial);
    assert!(effects.is_empty());
    assert!(machine.can(&initial, &Event::Next));
    assert!(!machine.can(&initial, &Event::Toggle));
}

#[test]
fn transition_functions_update_context_and_decline() {
    let machine = M::builder("counter", 0)
        .initial("counting")
        .state("counting", |s| {
            s.on_with(Event::ADD, |count, by, _enq| {
                if *by == 0 {
                    return None;
                }
                let total = count + by;
                Some(if total >= 10 {
                    Transition::to("full").context(total)
                } else {
                    Transition::stay().context(total)
                })
            })
        })
        .state("full", |s| s)
        .build()
        .unwrap();

    let snapshot = send(&machine, [Event::Add(3), Event::Add(0)]);
    assert_eq!(*snapshot.context(), 3);
    assert!(snapshot.matches("counting"));
    assert!(!machine.can(&snapshot, &Event::Add(0)));

    let snapshot = send(&machine, [Event::Add(3), Event::Add(7)]);
    assert_eq!(*snapshot.context(), 10);
    assert!(snapshot.matches("full"));
}

#[test]
fn a_declined_event_goes_to_the_parent() {
    let machine = M::builder("m", 0)
        .initial("parent")
        .state("parent", |s| {
            s.initial("child")
                .on(Event::NEXT, "done")
                .on(Event::RESET, "done")
                .state("child", |s| {
                    s.on_with(Event::NEXT, |count, _, _| {
                        (*count == 0).then(|| Transition::stay().context(1))
                    })
                    .forbid(Event::RESET)
                })
        })
        .state("done", |s| s)
        .build()
        .unwrap();

    let snapshot = send(&machine, [Event::Next]);
    assert!(snapshot.matches("parent.child"));
    let snapshot = send(&machine, [Event::Next, Event::Next]);
    assert!(snapshot.matches("done"));
    // `forbid` keeps the parent from handling the event.
    let snapshot = send(&machine, [Event::Reset]);
    assert!(snapshot.matches("parent.child"));
}

#[test]
fn queueing_an_effect_handles_the_event() {
    let machine = M::builder("m", 0)
        .initial("a")
        .on(Event::NEXT, "b")
        .state("a", |s| {
            s.on_with(Event::NEXT, |_, _, enq| {
                enq.action(|| {});
                None
            })
        })
        .state("b", |s| s)
        .build()
        .unwrap();
    let (snapshot, _) = machine.initial();
    let (snapshot, effects) = machine.transition(&snapshot, Event::Next);
    assert!(snapshot.matches("a"));
    assert_eq!(effects.len(), 1);
}

#[test]
fn nested_states_and_targets() {
    let machine = M::builder("m", 0)
        .initial("a")
        .state("a", |s| {
            s.initial("one")
                .state("one", |s| s.on(Event::NEXT, "two"))
                .state("two", |s| {
                    s.on(Event::NEXT, "#m.b.deep").on(Event::BACK, "#top")
                })
                .on(Event::RESET, ".one")
        })
        .state("b", |s| {
            s.id("top")
                .initial("shallow")
                .state("shallow", |s| s)
                .state("deep", |s| s.on(Event::BACK, "#m.a.two"))
        })
        .build()
        .unwrap();

    assert_eq!(
        machine.state_ids().collect::<Vec<_>>(),
        [
            "m",
            "m.a",
            "m.a.one",
            "m.a.two",
            "top",
            // A state without an id is named by its place in the tree,
            // whatever id a state above it has.
            "m.b.shallow",
            "m.b.deep"
        ]
    );
    assert!(send(&machine, [Event::Next]).matches("a.two"));
    assert!(send(&machine, [Event::Next, Event::Reset]).matches("a.one"));
    assert!(send(&machine, [Event::Next, Event::Next]).matches("b.deep"));
    assert!(send(&machine, [Event::Next, Event::Back]).matches("b.shallow"));
    assert!(send(&machine, [Event::Next, Event::Next, Event::Back]).matches("a.two"));
    assert_eq!(
        send(&machine, [Event::Next]).value().to_string(),
        "{a: two}"
    );
}

fn player() -> M {
    M::builder("player", 0)
        .initial("active")
        .state("active", |s| {
            s.parallel()
                .state("playback", |s| {
                    s.initial("stopped")
                        .state("stopped", |s| s.on(Event::TOGGLE, "playing"))
                        .state("playing", |s| s.on(Event::TOGGLE, "stopped").tag("busy"))
                })
                .state("volume", |s| {
                    s.initial("audible")
                        .state("audible", |s| s.on(Event::PAUSE, "muted"))
                        .state("muted", |s| s.on(Event::RESUME, "audible"))
                })
                .on(
                    Event::RESET,
                    Transition::to_all([".playback.playing", ".volume.muted"]),
                )
                .on(Event::STOP, "off")
        })
        .state("off", |s| s)
        .build()
        .unwrap()
}

#[test]
fn parallel_regions_are_active_together() {
    let machine = player();
    let (snapshot, _) = machine.initial();
    assert!(snapshot.matches("active.playback.stopped"));
    assert!(snapshot.matches("active.volume.audible"));
    assert!(!snapshot.has_tag("busy"));

    let snapshot = send(&machine, [Event::Toggle, Event::Pause]);
    assert!(snapshot.matches("active.playback.playing"));
    assert!(snapshot.matches("active.volume.muted"));
    assert!(snapshot.has_tag("busy"));

    let snapshot = send(&machine, [Event::Reset]);
    assert!(snapshot.matches("active.playback.playing"));
    assert!(snapshot.matches("active.volume.muted"));

    let snapshot = send(&machine, [Event::Toggle, Event::Stop]);
    assert_eq!(snapshot.value(), &StateValue::from("off"));
}

#[test]
fn regions_that_handle_one_event_each_see_the_others_context() {
    let add = |by: u32| {
        move |count: &u32, _: &(), _: &mut xstate::Enqueue<'_, u32, Event>| {
            Some(Transition::stay().context(count + by))
        }
    };
    let machine = M::builder("m", 0)
        .parallel()
        .state("a", |s| s.on_with(Event::NEXT, add(1)))
        .state("b", |s| s.on_with(Event::NEXT, add(10)))
        .state("c", |s| s.on_with(Event::NEXT, add(100)))
        .build()
        .unwrap();
    assert_eq!(*send(&machine, [Event::Next]).context(), 111);
}

#[test]
fn entry_exit_and_transition_effects_run_in_order() {
    use std::sync::{Arc, Mutex};
    let log = Arc::new(Mutex::new(Vec::<String>::new()));
    let note = |text: &str| {
        let log = log.clone();
        let text = text.to_owned();
        move |_: &u32, enq: &mut xstate::Enqueue<'_, u32, Event>| {
            let log = log.clone();
            let text = text.clone();
            enq.action(move || log.lock().unwrap().push(text));
        }
    };
    let machine = M::builder("m", 0)
        .initial("a")
        .entry(note("enter m"))
        .state("a", |s| {
            s.initial("a1")
                .entry(note("enter a"))
                .exit(note("exit a"))
                .state("a1", |s| s.entry(note("enter a1")).exit(note("exit a1")))
                .on_with(Event::NEXT, {
                    let log = log.clone();
                    move |_, _, enq| {
                        let log = log.clone();
                        enq.action(move || log.lock().unwrap().push("transition".into()));
                        Some(Transition::to("b"))
                    }
                })
        })
        .state("b", |s| {
            s.initial("b1")
                .entry(note("enter b"))
                .state("b1", |s| s.entry(note("enter b1")))
        })
        .build()
        .unwrap();

    let run = |effects: Vec<Effect<Event>>| {
        for effect in effects {
            if let Effect::Action(action) = effect {
                action.run();
            }
        }
        std::mem::take(&mut *log.lock().unwrap())
    };

    let (snapshot, effects) = machine.initial();
    assert_eq!(run(effects), ["enter m", "enter a", "enter a1"]);
    let (_, effects) = machine.transition(&snapshot, Event::Next);
    assert_eq!(
        run(effects),
        ["exit a1", "exit a", "transition", "enter b", "enter b1"]
    );
}

#[test]
fn self_transitions_only_reenter_when_asked() {
    use std::sync::atomic::{AtomicU32, Ordering};
    use std::sync::Arc;
    let entries = Arc::new(AtomicU32::new(0));
    let machine = M::builder("m", 0)
        .initial("a")
        .state("a", |s| {
            let entries = entries.clone();
            s.entry(move |_, _| {
                entries.fetch_add(1, Ordering::SeqCst);
            })
            .on(Event::NEXT, "a")
            .on(Event::RESET, Transition::to("a").reenter())
        })
        .build()
        .unwrap();
    let (snapshot, _) = machine.initial();
    assert_eq!(entries.load(Ordering::SeqCst), 1);
    let (snapshot, _) = machine.transition(&snapshot, Event::Next);
    assert_eq!(entries.load(Ordering::SeqCst), 1);
    machine.transition(&snapshot, Event::Reset);
    assert_eq!(entries.load(Ordering::SeqCst), 2);
}

#[test]
fn always_transitions_and_raised_events_settle_in_one_step() {
    let machine = M::builder("m", 0)
        .initial("idle")
        .state("idle", |s| {
            s.on_with(Event::ADD, |_, n, enq| {
                enq.raise(Event::Next);
                Some(Transition::to("checking").context(*n))
            })
        })
        .state("checking", |s| {
            s.always_with(|n, _| (*n > 5).then(|| Transition::to("big")))
                .on(Event::NEXT, "small")
        })
        .state("big", |s| s.on(Event::NEXT, "bigger"))
        .state("bigger", |s| s)
        .state("small", |s| s.always("idle"))
        .build()
        .unwrap();

    assert!(send(&machine, [Event::Add(9)]).matches("bigger"));
    assert!(send(&machine, [Event::Add(2)]).matches("idle"));
}

#[test]
fn final_states_complete_their_parent_and_the_machine() {
    let machine = M::builder("m", 2)
        .initial("work")
        .state("work", |s| {
            s.parallel()
                .state("left", |s| {
                    s.initial("busy")
                        .state("busy", |s| s.on(Event::NEXT, "done"))
                        .state("done", |s| s.final_state())
                })
                .state("right", |s| {
                    s.initial("busy")
                        .state("busy", |s| s.on(Event::BACK, "done"))
                        .state("done", |s| s.final_state())
                })
                .on_done("finished")
        })
        .state("finished", |s| s.final_state())
        .build_with_output(|n| n * 21)
        .unwrap();

    let snapshot = send(&machine, [Event::Next]);
    assert!(snapshot.matches("work.left.done"));
    assert_eq!(machine.output(&snapshot), None);

    let snapshot = send(&machine, [Event::Next, Event::Back]);
    assert!(snapshot.matches("finished"));
    assert!(snapshot.is_done());
    assert_eq!(machine.output(&snapshot), Some(42));
    // A finished machine ignores events.
    assert_eq!(machine.transition(&snapshot, Event::Next).0, snapshot);
}

#[test]
fn history_states_remember_where_a_state_was() {
    let machine = M::builder("m", 0)
        .initial("on")
        .state("on", |s| {
            s.initial("first")
                .history("hist", "first")
                .deep_history("deep", "first")
                .state("first", |s| s.on(Event::NEXT, "second"))
                .state("second", |s| {
                    s.initial("x")
                        .state("x", |s| s.on(Event::NEXT, "y"))
                        .state("y", |s| s)
                })
                .on(Event::PAUSE, "paused")
        })
        .state("paused", |s| {
            s.on(Event::RESUME, "on.hist").on(Event::BACK, "on.deep")
        })
        .build()
        .unwrap();

    // Nothing remembered yet: the default.
    assert!(send(&machine, [Event::Pause, Event::Resume]).matches("on.first"));
    let to_y = [Event::Next, Event::Next, Event::Pause];
    // Shallow history re-enters `second` at its initial state.
    let mut events = to_y.to_vec();
    events.push(Event::Resume);
    assert!(send(&machine, events).matches("on.second.x"));
    // Deep history goes back to `y`.
    let mut events = to_y.to_vec();
    events.push(Event::Back);
    assert!(send(&machine, events).matches("on.second.y"));
}

#[test]
fn wildcards_match_by_specificity() {
    let machine = M::builder("m", 0)
        .initial("a")
        .state("a", |s| {
            s.on("*", "any")
                .on("pointer.*", "pointer")
                .on("pointer.up", "up")
        })
        .state("any", |s| s)
        .state("pointer", |s| s)
        .state("up", |s| s)
        .build()
        .unwrap();
    assert!(send(&machine, [Event::PointerUp]).matches("up"));
    assert!(send(&machine, [Event::PointerDown]).matches("pointer"));
    assert!(send(&machine, [Event::Other]).matches("any"));
}

#[test]
fn delays_are_effects() {
    let machine = M::builder("m", 0)
        .initial("waiting")
        .state("waiting", |s| {
            s.after(Duration::from_secs(5), "late")
                .on(Event::NEXT, "early")
        })
        .state("late", |s| s)
        .state("early", |s| s)
        .build()
        .unwrap();

    let (waiting, effects) = machine.initial();
    let [Effect::Schedule {
        id: Some(id),
        delay,
        signal,
    }] = <[_; 1]>::try_from(effects).unwrap()
    else {
        panic!("expected one schedule");
    };
    assert_eq!(delay, Duration::from_secs(5));

    // Leaving the state cancels the timer.
    let (early, effects) = machine.transition(&waiting, Event::Next);
    assert!(early.matches("early"));
    assert!(matches!(&effects[..], [Effect::Cancel { id: cancelled }] if *cancelled == id));

    // When the delay has passed, the host hands the signal back.
    let (late, _) = machine.transition(&waiting, signal);
    assert!(late.matches("late"));
}

#[test]
fn build_rejects_broken_machines() {
    let missing_initial = M::builder("m", 0).state("a", |s| s).build().unwrap_err();
    assert_eq!(
        missing_initial,
        BuildError::MissingInitial { state: "m".into() }
    );

    let unknown_initial = M::builder("m", 0)
        .initial("b")
        .state("a", |s| s)
        .build()
        .unwrap_err();
    assert!(matches!(unknown_initial, BuildError::UnknownInitial { .. }));

    let unknown_target = M::builder("m", 0)
        .initial("a")
        .state("a", |s| s.on(Event::NEXT, "nowhere"))
        .build()
        .unwrap_err();
    assert_eq!(
        unknown_target.to_string(),
        "a transition on state `m.a` targets `nowhere`: state `m` has no child `nowhere`"
    );

    let unknown_event = M::builder("m", 0)
        .initial("a")
        .state("a", |s| s.on("Nxet", "a"))
        .build()
        .unwrap_err();
    assert_eq!(
        unknown_event,
        BuildError::UnknownEvent {
            state: "m.a".into(),
            event: "Nxet".into()
        }
    );

    let duplicate = M::builder("m", 0)
        .initial("a")
        .state("a", |s| s.id("x"))
        .state("b", |s| s.id("x"))
        .build()
        .unwrap_err();
    assert_eq!(duplicate, BuildError::DuplicateId { id: "x".into() });
}

#[test]
fn an_explicit_id_replaces_the_implicit_one() {
    let build = |target: &'static str| {
        M::builder("m", 0)
            .initial("parent")
            .state("parent", |s| {
                s.initial("child")
                    .state("child", |s| s.id("other"))
                    .state("idle", |s| s)
                    .on(Event::NEXT, target)
            })
            .build()
    };

    let error = build("#m.parent.child").unwrap_err();
    assert!(
        matches!(&error, BuildError::UnknownTarget { target, .. } if target == "#m.parent.child"),
        "{error:?}"
    );
    assert!(build("#other").is_ok());
    assert!(build("#m.parent.idle").is_ok());
}

#[test]
#[should_panic(expected = "returned the target `nowhere`")]
fn a_function_that_returns_an_unknown_target_panics() {
    let machine = M::builder("m", 0)
        .initial("a")
        .state("a", |s| {
            s.on_with(Event::NEXT, |_, _, _| Some(Transition::to("nowhere")))
        })
        .build()
        .unwrap();
    send(&machine, [Event::Next]);
}

#[test]
#[should_panic(expected = "did not settle")]
fn an_endless_always_loop_panics() {
    let machine = M::builder("m", 0)
        .initial("a")
        .state("a", |s| s.always("b"))
        .state("b", |s| s.always("a"))
        .build()
        .unwrap();
    machine.initial();
}

// ----- regressions from review -----

#[test]
fn a_final_region_does_not_finish_a_parallel_state_alone() {
    let machine = M::builder("m", 0)
        .parallel()
        .state("a", |s| s.final_state())
        .state("b", |s| {
            s.initial("b1")
                .state("b1", |s| s.on(Event::NEXT, "b2"))
                .state("b2", |s| s.final_state())
        })
        .build()
        .unwrap();

    let (snapshot, _) = machine.initial();
    assert_eq!(snapshot.status(), Status::Active);
    let (snapshot, _) = machine.transition(&snapshot, Event::Next);
    assert_eq!(snapshot.status(), Status::Done);
}

#[test]
fn nested_parallel_states_finish_from_the_inside_out() {
    let region = |s: xstate::StateBuilder<u32, Event>, event: xstate::EventKey<Event, ()>| {
        s.initial("working")
            .state("working", |s| s.on(event, "finished"))
            .state("finished", |s| s.final_state())
    };
    let machine = M::builder("m", 0)
        .initial("outer")
        .state("outer", |s| {
            s.parallel()
                .state("inner", |s| {
                    s.parallel()
                        .state("x", |s| region(s, Event::NEXT))
                        .state("y", |s| region(s, Event::BACK))
                })
                .state("z", |s| region(s, Event::STOP))
                .on_done("after")
        })
        .state("after", |s| s)
        .build()
        .unwrap();

    let snapshot = send(&machine, [Event::Stop, Event::Next]);
    assert!(snapshot.matches("outer"));
    // The last region finishes `inner`, which finishes `outer`.
    let snapshot = send(&machine, [Event::Stop, Event::Next, Event::Back]);
    assert!(snapshot.matches("after"));
}

#[test]
fn a_parallel_state_reports_done_once() {
    let region = |s: xstate::StateBuilder<u32, Event>| {
        s.initial("working")
            .state("working", |s| s.on(Event::NEXT, "finished"))
            .state("finished", |s| s.final_state())
    };
    let machine = M::builder("m", 0)
        .initial("both")
        .state("both", |s| {
            s.parallel()
                .state("x", region)
                .state("y", region)
                .on_done_with(|count, _| Some(Transition::stay().context(count + 1)))
        })
        .build()
        .unwrap();

    let snapshot = send(&machine, [Event::Next]);
    assert_eq!(*snapshot.context(), 1);
}

#[test]
fn targeting_a_region_keeps_the_other_regions() {
    let machine = M::builder("m", 0)
        .parallel()
        .on(Event::RESET, "#left")
        .state("left", |s| {
            s.id("left")
                .initial("a")
                .state("a", |s| s.on(Event::NEXT, "b"))
                .state("b", |s| s.on(Event::BACK, "#left"))
        })
        .state("right", |s| {
            s.initial("x")
                .state("x", |s| s.on(Event::NEXT, "y"))
                .state("y", |s| s)
        })
        .build()
        .unwrap();

    for reset in [Event::Back, Event::Reset] {
        let snapshot = send(&machine, [Event::Next, reset]);
        assert!(snapshot.matches("left.a"));
        assert!(snapshot.matches("right.y"));
    }
}

#[test]
fn a_region_that_changes_its_mind_cannot_leave_twice() {
    // `left` sets the flag; `right` then sees it and wants to leave `work`,
    // which `left` is moving inside of. The earlier transition wins.
    let machine = Machine::<bool, Event>::builder("m", false)
        .initial("work")
        .state("work", |s| {
            s.parallel()
                .state("left", |s| {
                    s.initial("a")
                        .state("a", |s| {
                            s.on_with(Event::NEXT, |_, _, _| {
                                Some(Transition::to("b").context(true))
                            })
                        })
                        .state("b", |s| s)
                })
                .state("right", |s| {
                    s.initial("x")
                        .state("x", |s| {
                            s.on_with(Event::NEXT, |finished, _, _| {
                                Some(Transition::to(if *finished { "#off" } else { "y" }))
                            })
                        })
                        .state("y", |s| s)
                })
        })
        .state("off", |s| s.id("off"))
        .build()
        .unwrap();

    let snapshot = send(&machine, [Event::Next]);
    assert!(snapshot.matches("work.left.b"));
    assert!(snapshot.matches("work.right.x"));
    assert!(!snapshot.matches("off"));
}

#[test]
fn a_fixed_transition_keeps_its_after_exit_update() {
    let machine = M::builder("m", 0)
        .initial("a")
        .state("a", |s| {
            s.on(
                Event::NEXT,
                Transition::to("b").after_exit(|count| count + 1),
            )
        })
        .state("b", |s| s)
        .build()
        .unwrap();
    assert_eq!(*send(&machine, [Event::Next]).context(), 1);
}

#[test]
fn targets_that_cannot_be_active_together_are_refused() {
    let both = || Transition::to_all(["b", "c"]);
    let Err(error) = M::builder("m", 0)
        .initial("a")
        .state("a", |s| s.on(Event::NEXT, both()))
        .state("b", |s| s)
        .state("c", |s| s)
        .build()
    else {
        panic!("b and c are exclusive");
    };
    assert!(matches!(error, BuildError::InvalidState { .. }), "{error}");

    // Two regions of a parallel state are fine.
    M::builder("m", 0)
        .initial("a")
        .state("a", |s| {
            s.on(Event::NEXT, Transition::to_all(["p.l.two", "p.r.two"]))
        })
        .state("p", |s| {
            s.parallel()
                .state("l", |s| {
                    s.initial("one").state("one", |s| s).state("two", |s| s)
                })
                .state("r", |s| {
                    s.initial("one").state("one", |s| s).state("two", |s| s)
                })
        })
        .build()
        .unwrap();
}

#[test]
fn a_history_default_cannot_lead_back_to_itself() {
    let Err(error) = M::builder("m", 0)
        .initial("off")
        .state("off", |s| s.on(Event::NEXT, "on.h"))
        .state("on", |s| s.initial("a").state("a", |s| s).history("h", "h"))
        .build()
    else {
        panic!("the default is the history state itself");
    };
    assert!(matches!(error, BuildError::InvalidState { .. }), "{error}");
}

#[test]
fn a_history_state_can_be_the_initial_state() {
    let machine = M::builder("m", 0)
        .initial("on")
        .state("on", |s| {
            s.initial("h")
                .history("h", "b")
                .state("a", |s| s.on(Event::NEXT, "b"))
                .state("b", |s| s.on(Event::NEXT, "a"))
                .on(Event::STOP, "off")
        })
        .state("off", |s| s.on(Event::NEXT, "on"))
        .build()
        .unwrap();
    assert!(machine.initial().0.matches("on.b"));
    // Entering `on` again goes through the history state.
    let snapshot = send(&machine, [Event::Next, Event::Stop, Event::Next]);
    assert!(snapshot.matches("on.a"));
    let resolved = machine.resolve_state(StateValue::from("on"), 0).unwrap();
    assert!(resolved.matches("on.b"));
}

#[test]
fn an_initial_history_state_fills_the_other_regions() {
    let machine = M::builder("m", 0)
        .initial("on")
        .state("on", |s| {
            s.initial("h").history("h", "p.left.b").state("p", |s| {
                s.parallel()
                    .state("left", |s| {
                        s.initial("a").state("a", |s| s).state("b", |s| s)
                    })
                    .state("right", |s| s.initial("x").state("x", |s| s))
            })
        })
        .build()
        .unwrap();
    let started = machine.initial().0;
    assert!(started.matches("on.p.left.b") && started.matches("on.p.right.x"));
    let resolved = machine.resolve_state(StateValue::from("on"), 0).unwrap();
    assert_eq!(resolved.value(), started.value());
}

#[test]
fn a_parallel_value_named_by_one_region_fills_the_others() {
    let machine = M::builder("m", 0)
        .parallel()
        .state("left", |s| s.initial("a").state("a", |s| s))
        .state("right", |s| s.initial("x").state("x", |s| s))
        .build()
        .unwrap();
    let snapshot = machine.resolve_state(StateValue::from("left"), 0).unwrap();
    assert!(snapshot.matches("left.a") && snapshot.matches("right.x"));
}

#[test]
fn a_delay_or_completion_function_that_queues_is_handled() {
    let machine = M::builder("m", 0)
        .initial("a")
        .state("a", |s| {
            s.after_with(Duration::from_secs(1), |_, enq| {
                enq.emit("timeout");
                None
            })
        })
        .build()
        .unwrap();
    let (snapshot, effects) = machine.initial();
    let [Effect::Schedule { signal, .. }] = <[_; 1]>::try_from(effects).unwrap() else {
        panic!("expected one schedule");
    };
    let (_, effects) = machine.transition(&snapshot, signal);
    assert!(matches!(&effects[..], [Effect::Emit(_)]), "{effects:?}");
}

#[test]
fn a_delayed_raise_is_the_same_every_time() {
    let machine = M::builder("m", 0)
        .initial("a")
        .state("a", |s| {
            s.on_with(Event::NEXT, |_, _, enq| {
                enq.raise_after(Duration::from_secs(1), Event::Other);
                Some(Transition::stay())
            })
        })
        .build()
        .unwrap();
    let (snapshot, _) = machine.initial();
    let first = format!("{:?}", machine.transition(&snapshot, Event::Next).1);
    assert!(machine.can(&snapshot, &Event::Next));
    let second = format!("{:?}", machine.transition(&snapshot, Event::Next).1);
    assert_eq!(first, second);
}

#[cfg(feature = "serde")]
#[test]
fn a_snapshot_whose_history_remembers_a_history_state_is_refused() {
    let machine = M::builder("m", 0)
        .initial("off")
        .state("off", |s| s.on(Event::NEXT, "on.hist"))
        .state("on", |s| {
            s.initial("first")
                .state("first", |s| s)
                .state("second", |s| s.initial("deep").state("deep", |s| s))
                .history("hist", "first")
        })
        .build()
        .unwrap();
    let saved = |remembered: &[&str]| -> Snapshot<u32> {
        serde_json::from_value(serde_json::json!({
            "value": "off", "context": 0, "status": "active", "tags": [],
            "history": { "m.on.hist": remembered },
        }))
        .unwrap()
    };
    assert!(machine.restore(&saved(&["m.on.first"])).is_ok());
    assert!(machine.restore(&saved(&["m.on.hist"])).is_err());
    assert!(machine.restore(&saved(&["m.off"])).is_err());
    // Two children of one state cannot both have been active, and a
    // shallow history state only remembers children of its parent.
    assert!(machine
        .restore(&saved(&["m.on.first", "m.on.second"]))
        .is_err());
    assert!(machine.restore(&saved(&["m.on.second.deep"])).is_err());
}
