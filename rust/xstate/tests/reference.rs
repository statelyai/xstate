//! Level 2 of `IMPLEMENTATIONS.md`: the shared cases in
//! `conformance/reference`, compared step by step with what the JavaScript
//! reference recorded for them.
#![cfg(all(feature = "json", feature = "serde"))]

use std::path::Path;
use std::sync::{Arc, Mutex};

use serde_json::{json, Value};
use xstate::json::{JsonEvent, JsonMachine, Sources};
use xstate::{Effect, Snapshot};

/// What the named actions of a case were asked to do, in the order they ran.
type Log = Arc<Mutex<Vec<Value>>>;

/// The names a case lists under `sources`. An action records that it ran and
/// an actor never finishes.
fn sources(case: &Value, log: &Log) -> Sources {
    let names = |kind: &str| -> Vec<String> {
        case["sources"][kind]
            .as_array()
            .map(|names| {
                names
                    .iter()
                    .map(|n| n.as_str().unwrap().to_owned())
                    .collect()
            })
            .unwrap_or_default()
    };
    let mut sources = Sources::new();
    for name in names("actions") {
        let log = log.clone();
        sources = sources.action(name.clone(), move |params| {
            log.lock()
                .unwrap()
                .push(json!({ "type": "action", "name": name, "params": params }));
        });
    }
    for name in names("actors") {
        sources = sources.actor(name, |_| std::future::pending());
    }
    sources
}

/// An id is the machine's own only if the definition gave it.
fn named(id: &str) -> Value {
    if id.starts_with("xstate.") {
        Value::Null
    } else {
        json!(id)
    }
}

/// The effects of one step in the shared form of `conformance/README.md`.
/// Actions run, so that they land in the log between the other effects.
fn describe(effects: Vec<Effect<JsonEvent>>, log: &Log) -> Value {
    for effect in effects {
        let entry = match effect {
            Effect::Action(action) => {
                action.run();
                continue;
            }
            Effect::Emit(emitted) => {
                let event = emitted.downcast_ref::<JsonEvent>().expect("a JSON event");
                json!({ "type": "emit", "event": event.to_value() })
            }
            Effect::Schedule { id, delay, .. } => json!({
                "type": "schedule",
                "delay": delay.as_millis() as u64,
                "id": id.as_deref().map_or(Value::Null, named),
            }),
            Effect::Cancel { id } => json!({ "type": "cancel", "id": named(&id) }),
            Effect::Spawn(spawn) => json!({ "type": "start", "id": spawn.id() }),
            Effect::Stop { id } => json!({ "type": "stop", "id": id }),
            other => panic!("no shared form for {other:?}"),
        };
        log.lock().unwrap().push(entry);
    }
    Value::Array(std::mem::take(&mut *log.lock().unwrap()))
}

fn read(file: &str) -> Value {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../conformance/reference")
        .join(file);
    serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
}

fn record(machine: &JsonMachine, snapshot: &Snapshot<Value>, effects: Value) -> Value {
    json!({
        "effects": effects,
        "value": snapshot.value(),
        "context": snapshot.context(),
        "status": snapshot.status(),
        "output": machine.output(snapshot),
        "tags": snapshot.tags().collect::<Vec<_>>(),
    })
}

struct Walk<'a> {
    name: &'a str,
    machine: &'a JsonMachine,
    log: &'a Log,
    events: &'a [String],
    steps: &'a serde_json::Map<String, Value>,
    depth: usize,
    checked: usize,
    failures: Vec<String>,
}

impl Walk<'_> {
    fn visit(
        &mut self,
        snapshot: &Snapshot<Value>,
        effects: Vec<Effect<JsonEvent>>,
        prefix: &mut Vec<String>,
    ) {
        let key = prefix.join(",");
        let expected = &self.steps[&key];
        let actual = record(self.machine, snapshot, describe(effects, self.log));
        self.checked += 1;
        if &actual != expected {
            self.failures.push(format!(
                "{} after [{key}]\n  expected {expected}\n  actual   {actual}",
                self.name
            ));
            return;
        }
        if prefix.len() == self.depth {
            return;
        }
        // A snapshot that went through JSON has to behave the same.
        let saved = serde_json::to_string(snapshot).unwrap();
        let snapshot: Snapshot<Value> = serde_json::from_str(&saved).unwrap();
        for event in self.events {
            let (next, effects) = self
                .machine
                .transition(&snapshot, JsonEvent::new(event.clone()));
            prefix.push(event.clone());
            self.visit(&next, effects, prefix);
            prefix.pop();
        }
    }
}

#[test]
fn matches_the_javascript_reference() {
    let cases = read("cases.json");
    let expected = read("expected.json");
    let depth = expected["depth"].as_u64().unwrap() as usize;
    let mut checked = 0;
    let mut failures = Vec::new();

    // `zip` would stop at the shorter list and skip a case without a word.
    assert_eq!(
        cases.as_array().unwrap().len(),
        expected["cases"].as_array().unwrap().len(),
        "expected.json is out of date"
    );
    for (case, recorded) in cases
        .as_array()
        .unwrap()
        .iter()
        .zip(expected["cases"].as_array().unwrap())
    {
        let name = case["name"].as_str().unwrap();
        assert_eq!(recorded["name"], name, "expected.json is out of date");
        let log = Log::default();
        let machine = match JsonMachine::from_json(&case["definition"], sources(case, &log)) {
            Ok(machine) => machine,
            Err(error) => {
                failures.push(format!("{name}: {error}"));
                continue;
            }
        };
        let events: Vec<String> = case["events"]
            .as_array()
            .unwrap()
            .iter()
            .map(|e| e.as_str().unwrap().to_owned())
            .collect();
        let mut walk = Walk {
            name,
            machine: &machine,
            log: &log,
            events: &events,
            steps: recorded["steps"].as_object().unwrap(),
            depth,
            checked: 0,
            failures: Vec::new(),
        };
        let (snapshot, effects) = machine.initial();
        walk.visit(&snapshot, effects, &mut Vec::new());
        checked += walk.checked;
        failures.extend(walk.failures);
    }

    assert!(
        failures.is_empty(),
        "{} of {checked} steps differ from {}:\n{}",
        failures.len(),
        expected["reference"],
        failures.join("\n")
    );
    // Every recorded step was reached.
    let recorded: usize = expected["cases"]
        .as_array()
        .unwrap()
        .iter()
        .map(|case| case["steps"].as_object().unwrap().len())
        .sum();
    assert_eq!(checked, recorded);
}
