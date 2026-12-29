//! The transition tables that XState for JavaScript and Python also run.
//!
//! Each file in `python/tests/upstream` holds a data-only machine and rows of
//! start state, events and expected state, taken from `packages/core/test`.
//! See `python/tests/upstream/README.md`.

use std::collections::BTreeMap;
use std::path::Path;

use serde_json::Value;
use xstate::{Machine, StateBuilder, StateValue, Transition};

type Builder = StateBuilder<(), String>;

fn state(mut builder: Builder, config: &Value) -> Builder {
    let config = config.as_object().expect("a state is an object");
    for (key, value) in config {
        builder = match key.as_str() {
            "id" => builder.id(value.as_str().unwrap()),
            "initial" => builder.initial(value.as_str().unwrap()),
            "type" => match value.as_str().unwrap() {
                "parallel" => builder.parallel(),
                "final" => builder.final_state(),
                other => panic!("unsupported state type `{other}`"),
            },
            "states" => {
                let mut builder = builder;
                for (child, child_config) in value.as_object().unwrap() {
                    builder = match child_config.get("history") {
                        None => builder.state(child, |s| state(s, child_config)),
                        Some(kind) => {
                            let default = child_config["target"].as_str().unwrap();
                            if kind == "deep" {
                                builder.deep_history(child, default)
                            } else {
                                builder.history(child, default)
                            }
                        }
                    };
                }
                builder
            }
            "on" => {
                let mut builder = builder;
                for (event, transition) in value.as_object().unwrap() {
                    let target = transition["target"].as_str().unwrap().to_owned();
                    builder = match transition.get("guard") {
                        None => builder.on(event.as_str(), target),
                        Some(guard) => {
                            assert_eq!(guard["type"], "@xstate.stateIn");
                            let required = guard["params"]["stateId"].as_str().unwrap().to_owned();
                            builder.on_with(event.as_str(), move |_, _, enq| {
                                enq.is_in(&required).then(|| Transition::to(target.clone()))
                            })
                        }
                    };
                }
                builder
            }
            other => panic!("unsupported state key `{other}`"),
        };
    }
    builder
}

fn value(json: &Value) -> StateValue {
    match json {
        Value::String(key) => StateValue::Atomic(key.clone()),
        Value::Object(map) => StateValue::Compound(
            map.iter()
                .map(|(key, child)| (key.clone(), value(child)))
                .collect::<BTreeMap<_, _>>(),
        ),
        other => panic!("not a state value: {other}"),
    }
}

#[test]
fn upstream_transition_tables() {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../python/tests/upstream");
    let mut rows = 0;
    let mut files: Vec<_> = std::fs::read_dir(&dir)
        .expect("run from a checkout of the XState repository")
        .map(|entry| entry.unwrap().path())
        .filter(|path| path.extension().is_some_and(|e| e == "json"))
        .collect();
    files.sort();

    for file in files {
        let name = file.file_name().unwrap().to_string_lossy().into_owned();
        let table: Value = serde_json::from_str(&std::fs::read_to_string(&file).unwrap()).unwrap();
        // The tables' machines have no id, so their states are named by
        // their keys alone: `#B.dot` is the state `dot` in `B`.
        let machine = state(Machine::builder("", ()), &table["machine"])
            .build()
            .unwrap_or_else(|e| panic!("{name}: {e}"));

        for case in table["cases"].as_array().unwrap() {
            let (from, start, events, expected) = (&case[0], &case[1], &case[2], &case[3]);
            let label = format!("{name} {from} {events}");

            // The first column is the state as the JavaScript test wrote it,
            // which may leave out default states. The second is resolved.
            let written = from.as_str().unwrap();
            let written = if written.starts_with('{') {
                value(&serde_json::from_str(written).unwrap())
            } else {
                // A dotted path such as `A.B` names nested states.
                written
                    .rsplit('.')
                    .fold(None, |inner, key| {
                        Some(match inner {
                            None => StateValue::Atomic(key.to_owned()),
                            Some(inner) => {
                                StateValue::Compound(BTreeMap::from([(key.to_owned(), inner)]))
                            }
                        })
                    })
                    .unwrap()
            };
            let mut snapshot = machine
                .resolve_state(written, ())
                .unwrap_or_else(|e| panic!("{label}: {e}"));
            assert_eq!(snapshot.value(), &value(start), "{label}: start state");

            for event in events.as_str().unwrap().split(',') {
                snapshot = machine.transition(&snapshot, event.trim().to_owned()).0;
            }
            match expected {
                Value::String(path) => assert!(
                    snapshot.matches(path),
                    "{label}: expected {path}, got {}",
                    snapshot.value()
                ),
                other => assert_eq!(snapshot.value(), &value(other), "{label}"),
            }
            rows += 1;
        }
    }
    assert_eq!(rows, 110);
}
