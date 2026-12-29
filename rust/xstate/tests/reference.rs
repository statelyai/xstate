//! Level 2 of `IMPLEMENTATIONS.md`: the shared cases in
//! `conformance/reference`, compared step by step with what the JavaScript
//! reference recorded for them.
#![cfg(all(feature = "json", feature = "serde"))]

use std::path::Path;

use serde_json::{json, Value};
use xstate::json::{JsonEvent, JsonMachine, Sources};
use xstate::Snapshot;

fn read(file: &str) -> Value {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../conformance/reference")
        .join(file);
    serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
}

fn record(machine: &JsonMachine, snapshot: &Snapshot<Value>) -> Value {
    json!({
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
    events: &'a [String],
    steps: &'a serde_json::Map<String, Value>,
    depth: usize,
    checked: usize,
    failures: Vec<String>,
}

impl Walk<'_> {
    fn visit(&mut self, snapshot: &Snapshot<Value>, prefix: &mut Vec<String>) {
        let key = prefix.join(",");
        let expected = &self.steps[&key];
        let actual = record(self.machine, snapshot);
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
            let (next, _) = self
                .machine
                .transition(&snapshot, JsonEvent::new(event.clone()));
            prefix.push(event.clone());
            self.visit(&next, prefix);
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
        let machine = match JsonMachine::from_json(&case["definition"], Sources::new()) {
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
            events: &events,
            steps: recorded["steps"].as_object().unwrap(),
            depth,
            checked: 0,
            failures: Vec::new(),
        };
        let (snapshot, _) = machine.initial();
        walk.visit(&snapshot, &mut Vec::new());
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
