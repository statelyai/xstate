//! Machines loaded from XState's JSON format: sources, effects and errors.
//! The behavior shared with JavaScript is checked in `reference.rs`.
#![cfg(feature = "json")]

use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{json, Value};
use xstate::json::{JsonError, JsonEvent, JsonMachine, Sources};
use xstate::{Actor, ActorOptions, SimulatedClock};

fn load(definition: Value) -> Result<JsonMachine, JsonError> {
    JsonMachine::from_json(&definition, Sources::new())
}

fn error(definition: Value) -> String {
    load(definition).unwrap_err().to_string()
}

#[test]
fn guards_and_actions_come_from_sources() {
    let seen: Arc<Mutex<Vec<Value>>> = Arc::default();
    let log = seen.clone();
    let sources = Sources::new()
        .guard("atLeast", |context, event, params| {
            let amount = event.and_then(|e| e.get("amount")).and_then(Value::as_i64);
            context["balance"].as_i64().unwrap() + amount.unwrap_or(0)
                >= params["min"].as_i64().unwrap()
        })
        .action("track", move |params| {
            log.lock().unwrap().push(params.clone())
        });
    let machine = JsonMachine::from_json(
        &json!({
            "initial": "open",
            "context": { "balance": 5 },
            "states": {
                "open": {
                    "on": {
                        "deposit": [
                            {
                                "guard": { "type": "atLeast", "params": { "min": 10 } },
                                "target": "rich",
                                "actions": [{ "type": "notify" }]
                            },
                            { "actions": [{ "type": "track", "params": { "name": "small" } }] }
                        ]
                    }
                },
                "rich": {}
            },
            // A named action that stands for a list.
            "actions": {
                "notify": [
                    { "type": "track", "params": { "name": "rich" } },
                    { "type": "@xstate.assign", "context": { "notified": true } }
                ]
            }
        }),
        sources,
    )
    .unwrap();

    let actor = Actor::new(machine).start();
    actor.send(JsonEvent::new("deposit").with("amount", 1));
    assert!(actor.snapshot().matches("open"));
    actor.send(JsonEvent::new("deposit").with("amount", 5));
    assert!(actor.snapshot().matches("rich"));
    assert_eq!(
        actor.snapshot().context(),
        &json!({ "balance": 5, "notified": true })
    );
    assert_eq!(
        *seen.lock().unwrap(),
        [json!({ "name": "small" }), json!({ "name": "rich" })]
    );
}

#[test]
fn delays_follow_the_clock() {
    let machine = load(json!({
        "initial": "waiting",
        "delays": { "patience": { "duration": 500 } },
        "states": {
            "waiting": {
                "after": { "patience": { "target": "bored" } },
                "on": {
                    "poke": {
                        "actions": [{
                            "type": "@xstate.raise",
                            "event": { "type": "late" },
                            "delay": 100,
                            "id": "poke"
                        }]
                    },
                    "calm": { "actions": [{ "type": "@xstate.cancel", "id": "poke" }] },
                    "late": { "target": "poked" }
                }
            },
            "bored": { "timeout": 1000, "onTimeout": { "target": "waiting" } },
            "poked": {}
        }
    }))
    .unwrap();

    let clock = Arc::new(SimulatedClock::new());
    let actor = Actor::with_options(machine, ActorOptions::new().clock(clock.clone())).start();
    actor.send(JsonEvent::new("poke"));
    actor.send(JsonEvent::new("calm"));
    clock.advance(Duration::from_millis(499));
    assert!(actor.snapshot().matches("waiting"));
    clock.advance(Duration::from_millis(1));
    assert!(actor.snapshot().matches("bored"));
    clock.advance(Duration::from_secs(1));
    assert!(actor.snapshot().matches("waiting"));
    actor.send(JsonEvent::new("poke"));
    clock.advance(Duration::from_millis(100));
    assert!(actor.snapshot().matches("poked"));
}

#[tokio::test]
async fn an_invoked_actor_reports_to_on_done_and_on_error() {
    let sources = Sources::new().actor("double", |input: Value| async move {
        match input.as_i64() {
            Some(number) => Ok(json!(number * 2)),
            None => Err(json!("not a number")),
        }
    });
    let definition = |input: Value| {
        json!({
            "initial": "working",
            "states": {
                "working": {
                    "invoke": {
                        "src": "double",
                        "input": input,
                        "onDone": { "target": "done" },
                        "onError": { "target": "failed" }
                    }
                },
                "done": { "type": "final" },
                "failed": {}
            }
        })
    };

    let machine = JsonMachine::from_json(&definition(json!(21)), sources.clone()).unwrap();
    let actor = Actor::new(machine).start();
    actor.wait_for(|s| s.matches("done")).await.unwrap();

    let machine = JsonMachine::from_json(&definition(json!("x")), sources.clone()).unwrap();
    let actor = Actor::new(machine).start();
    actor.wait_for(|s| s.matches("failed")).await.unwrap();

    // The event is `xstate.done.actor` with the invoke's id in `actorId`,
    // as in JavaScript, so a state can also listen for it directly. Two
    // invokes in one state each get their own `onDone`.
    let machine = JsonMachine::from_json(
        &json!({
            "initial": "working",
            "context": {},
            "states": {
                "working": {
                    "invoke": [
                        { "id": "slow", "src": "never", "onDone": { "target": "wrong" } },
                        { "id": "job", "src": "double", "input": 4 }
                    ],
                    "on": {
                        "xstate.done.actor": [
                            { "matches": { "actorId": "other" }, "target": "wrong" },
                            { "matches": { "actorId": "job" }, "target": "done" }
                        ]
                    }
                },
                "done": { "type": "final" },
                "wrong": {}
            }
        }),
        sources.actor("never", |_: Value| std::future::pending()),
    )
    .unwrap();
    let actor = Actor::new(machine).start();
    actor.wait_for(|s| s.matches("done")).await.unwrap();
}

#[test]
fn a_huge_delay_loads() {
    let machine = load(json!({
        "initial": "a",
        "states": { "a": { "after": { "1e300": { "target": "b" } } }, "b": {} }
    }))
    .unwrap();
    let (snapshot, effects) = machine.initial();
    assert!(snapshot.matches("a"));
    assert_eq!(effects.len(), 1);
}

#[test]
fn emitted_events_reach_listeners() {
    let machine = load(json!({
        "initial": "a",
        "states": {
            "a": {
                "on": {
                    "go": {
                        "actions": [{ "type": "@xstate.emit", "event": { "type": "went", "to": "b" } }]
                    }
                }
            }
        }
    }))
    .unwrap();
    let heard: Arc<Mutex<Vec<Value>>> = Arc::default();
    let actor = Actor::new(machine).start();
    let log = heard.clone();
    actor.on::<JsonEvent>(move |event| log.lock().unwrap().push(event.to_value()));
    actor.send(JsonEvent::new("go"));
    assert_eq!(
        *heard.lock().unwrap(),
        [json!({ "type": "went", "to": "b" })]
    );
}

#[test]
fn a_machine_without_an_id_can_have_any_state_key() {
    let machine = load(json!({
        "initial": "(machine)",
        "states": { "(machine)": { "on": { "go": { "target": "#done" } } }, "done": {} }
    }))
    .unwrap();
    let (snapshot, _) = machine.initial();
    let (snapshot, _) = machine.transition(&snapshot, JsonEvent::new("go"));
    assert!(snapshot.matches("done"));

    // An empty id is the same as no id.
    let machine = load(json!({
        "initial": "a",
        "states": { "a": { "id": "", "on": { "go": { "target": "#b" } } }, "b": {} }
    }))
    .unwrap();
    let (snapshot, _) = machine.initial();
    assert!(machine
        .transition(&snapshot, JsonEvent::new("go"))
        .0
        .matches("b"));
}

#[test]
fn a_definition_that_is_wrong_says_where() {
    assert_eq!(
        error(json!({ "initial": "a", "states": { "a": { "onDone": {} } } })),
        "$.states.a: unknown key `onDone`"
    );
    assert_eq!(
        error(json!({ "initial": "a", "states": { "a": { "on": { "go": "b" } }, "b": {} } })),
        "$.states.a.on.go: a transition is an object such as { \"target\": \"done\" }"
    );
    assert_eq!(
        error(
            json!({ "initial": "a", "states": { "a": { "on": { "go": { "target": "nowhere" } } } } })
        ),
        "a transition on state `a` targets `nowhere`: state `(machine)` has no child `nowhere`"
    );
    assert_eq!(
        error(json!({
            "initial": "a",
            "states": { "a": { "on": { "go": { "guard": { "type": "missing" } } } } }
        })),
        "$.states.a.on.go.guard: no guard is named `missing`"
    );
    assert_eq!(
        error(json!({ "states": { "a": {} } })),
        "state `(machine)` has child states but no initial state"
    );
    assert_eq!(
        error(json!({
            "initial": "a",
            "states": { "a": { "always": { "guard": { "type": "loop" } } } },
            "guards": { "loop": { "when": { "type": "loop" } } }
        })),
        "$.guards.loop.when: guard `loop` refers to itself"
    );
    assert_eq!(
        error(json!({
            "initial": "a",
            "states": {
                "a": {
                    "on": {
                        "go": {
                            "guard": { "type": "@xstate.stateIn", "params": { "stateId": "#gone" } }
                        }
                    }
                }
            }
        })),
        "$.states.a.on.go.guard.params.stateId: `#gone` is not `#` and the id of a state"
    );
}

#[test]
fn what_is_not_run_yet_is_refused_by_name() {
    assert_eq!(
        error(json!({
            "initial": "a",
            "states": { "a": { "on": { "go": { "guard": { "@expr": "context.ok" } } } } }
        })),
        "$.states.a.on.go.guard: an `@expr` or `@code` expression is not supported by XState for Rust yet"
    );
    assert_eq!(
        error(json!({ "initial": "a", "states": { "a": { "route": {} } } })),
        "$.states.a.route: a route state is not supported by XState for Rust yet"
    );
}

fn joined(change: impl FnOnce(&mut Value)) -> Value {
    let mut definition = json!({
        "initial": "p",
        "states": {
            "p": {
                "type": "parallel",
                "states": {
                    "l": { "initial": "a", "states": { "a": { "on": { "L": { "target": "#j" } } } } },
                    "r": {
                        "initial": "a",
                        "states": {
                            "a": { "on": { "R": { "target": "b" } } },
                            "b": { "always": { "target": "#j" }, "on": { "R": { "target": "a" } } }
                        }
                    }
                }
            },
            "j": { "id": "j", "type": "join", "target": "end" },
            "end": {}
        }
    });
    change(&mut definition);
    definition
}

#[test]
fn a_join_is_taken_once_every_region_is_ready() {
    let machine = JsonMachine::from_json(&joined(|_| {}), Sources::new()).unwrap();
    let (start, _) = machine.initial();
    let send = |snapshot: &xstate::Snapshot<Value>, event: &str| {
        machine.transition(snapshot, JsonEvent::new(event)).0
    };

    // An event leaves the state: the region waits at the join.
    let waiting = send(&start, "L");
    assert_eq!(
        json!(waiting.value()),
        json!({ "p": { "l": "j", "r": "a" } })
    );
    assert_eq!(json!(send(&waiting, "R").value()), json!("end"));

    // `always` holds the region in its state, where it still handles events.
    let held = send(&start, "R");
    assert_eq!(json!(held.value()), json!({ "p": { "l": "a", "r": "b" } }));
    assert_eq!(
        json!(send(&send(&held, "R"), "L").value()),
        json!({ "p": { "l": "j", "r": "a" } })
    );
    assert_eq!(json!(send(&held, "L").value()), json!("end"));

    // A waiting region is part of the value, so a snapshot keeps it.
    let saved = serde_json::to_string(&waiting).unwrap();
    let restored: xstate::Snapshot<Value> = serde_json::from_str(&saved).unwrap();
    assert_eq!(json!(send(&restored, "R").value()), json!("end"));
}

#[test]
fn join_rules() {
    assert_eq!(
        error(joined(|d| d["states"]["j"] = json!({ "type": "join" }))),
        "$.states.j: a join state needs one `target`"
    );
    assert_eq!(
        error(joined(|d| d["states"]["j"]["entry"] = json!([]))),
        "$.states.j: a join cannot declare `entry`"
    );
    for change in [
        // One region is not enough.
        (|d: &mut Value| d["states"]["p"]["states"]["r"]["states"]["b"] = json!({}))
            as fn(&mut Value),
        // Only a region of the parallel state beside the join leads to it.
        |d| d["states"]["end"] = json!({ "on": { "X": { "target": "#j" } } }),
        // A transition to a join has no other target.
        |d| {
            d["states"]["p"]["states"]["l"]["states"]["a"]["on"]["L"]["target"] =
                json!(["#j", "#end"])
        },
        // A region cannot have a child with the join's key.
        |d| d["states"]["p"]["states"]["l"]["states"]["j"] = json!({}),
    ] {
        let error = error(joined(change));
        assert!(error.contains("is a join, and"), "{error}");
    }
}

#[test]
fn text_that_is_not_json_is_an_error() {
    let error = JsonMachine::from_json_str("{", Sources::new()).unwrap_err();
    assert!(matches!(error, JsonError::Parse(_)));
}

#[test]
fn a_machine_from_json_draws_every_transition() {
    let mut definition = joined(|_| {});
    definition["states"]["end"] = json!({ "type": "final" });
    definition["states"]["p"]["after"] = json!({ "500": { "target": "end" } });
    definition["states"]["p"]["states"]["l"]["states"]["h"] =
        json!({ "type": "history", "target": "a" });
    let machine = load(definition).unwrap();
    // The states where regions wait at the join are not drawn, and a
    // transition to the join points at the join.
    assert_eq!(
        machine.to_mermaid(),
        r#"stateDiagram-v2
    state "p" as s1 {
        state "l" as s2 {
            state "a" as s4
            state "H" as s5
            [*] --> s4
        }
        --
        state "r" as s6 {
            state "a" as s8
            state "b" as s9
            [*] --> s8
        }
    }
    state s10 <<join>>
    state "end" as s11
    [*] --> s1
    s11 --> [*]
    s1 --> s11: after 500ms
    s4 --> s10: L
    s5 --> s4
    s8 --> s9: R
    s9 --> s8: R
    s9 --> s10
    s10 --> s11
"#
    );
}
