//! Machines loaded from XState's JSON format, the one `machineToJSON` writes
//! and `machineFromJSON` reads in JavaScript.
//!
//! A machine loaded from JSON has no Rust types of its own: its context is a
//! [`serde_json::Value`] and its events are [`JsonEvent`]s.
//!
//! ```
//! use serde_json::json;
//! use xstate::json::{JsonEvent, JsonMachine, Sources};
//!
//! let definition = json!({
//!     "id": "job",
//!     "initial": "idle",
//!     "context": { "retries": 0 },
//!     "states": {
//!         "idle": { "on": { "START": { "target": "running" } } },
//!         "running": {
//!             "on": {
//!                 "FINISH": [
//!                     { "guard": { "type": "canFinish", "params": { "limit": 3 } }, "target": "done" },
//!                     { "context": { "retries": 1 } }
//!                 ]
//!             }
//!         },
//!         "done": { "type": "final", "output": { "ok": true } }
//!     }
//! });
//!
//! let sources = Sources::new().guard("canFinish", |context, _event, params| {
//!     context["retries"].as_u64() < params["limit"].as_u64()
//! });
//! let machine = JsonMachine::from_json(&definition, sources)?;
//!
//! let (snapshot, _) = machine.initial();
//! let (snapshot, _) = machine.transition(&snapshot, JsonEvent::new("START"));
//! let (snapshot, _) = machine.transition(&snapshot, JsonEvent::new("FINISH"));
//! assert!(snapshot.is_done());
//! assert_eq!(machine.output(&snapshot), Some(json!({ "ok": true })));
//! # Ok::<(), xstate::json::JsonError>(())
//! ```
//!
//! What the definition refers to by name comes from [`Sources`]: guards,
//! actions, actors and delays. Loading fails, with the path of the offending
//! value, when a name has no source, a target does not exist, or the
//! definition uses a part of the format this crate does not run yet.

use std::collections::HashMap;
use std::fmt;
use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;
use std::time::Duration;

use serde_json::{Map, Value};

use crate::builder::{RawHandler, StateBuilder};
use crate::child::Child;
use crate::effect::Enqueue;
use crate::event::EventType;
use crate::machine::{ActionFn, BuildError, HandlerFn, Machine, NodeKind, Transition, Update};
use crate::snapshot::{Snapshot, StateValue};

/// An event for a machine loaded from JSON: a type and any other fields.
///
/// ```
/// use serde_json::json;
/// use xstate::json::JsonEvent;
///
/// let event = JsonEvent::new("deposit").with("amount", 5);
/// assert_eq!(event.get("amount"), Some(&json!(5)));
/// assert_eq!(event.to_value(), json!({ "type": "deposit", "amount": 5 }));
/// ```
#[derive(Clone, Debug, PartialEq)]
pub struct JsonEvent {
    event_type: String,
    data: Map<String, Value>,
}

impl JsonEvent {
    /// An event of this type with no other fields.
    pub fn new(event_type: impl Into<String>) -> Self {
        Self {
            event_type: event_type.into(),
            data: Map::new(),
        }
    }

    /// Adds a field.
    pub fn with(mut self, key: impl Into<String>, value: impl Into<Value>) -> Self {
        self.data.insert(key.into(), value.into());
        self
    }

    /// Reads an event from `{ "type": "..", .. }`. `None` if the value is
    /// not an object with a string `type`.
    pub fn from_value(value: &Value) -> Option<Self> {
        let mut data = value.as_object()?.clone();
        let Some(Value::String(event_type)) = data.remove("type") else {
            return None;
        };
        Some(Self { event_type, data })
    }

    /// The event as `{ "type": "..", .. }`.
    pub fn to_value(&self) -> Value {
        let mut object = Map::new();
        object.insert("type".into(), Value::String(self.event_type.clone()));
        object.extend(self.data.clone());
        Value::Object(object)
    }

    /// A field other than `type`.
    pub fn get(&self, key: &str) -> Option<&Value> {
        self.data.get(key)
    }
}

impl EventType for JsonEvent {
    fn event_type(&self) -> &str {
        &self.event_type
    }
}

impl From<&str> for JsonEvent {
    fn from(event_type: &str) -> Self {
        Self::new(event_type)
    }
}

/// A machine loaded from JSON. Its output is the `output` of the machine or
/// of the final state it finished in, or `null`.
pub type JsonMachine = Machine<Value, JsonEvent, Value>;

type GuardFn = Arc<dyn Fn(&Value, Option<&JsonEvent>, &Value) -> bool + Send + Sync>;
type EffectFn = Arc<dyn Fn(&Value) + Send + Sync>;
type ActorFuture = Pin<Box<dyn Future<Output = Result<Value, Value>> + Send>>;
type ActorFn = Arc<dyn Fn(Value) -> ActorFuture + Send + Sync>;

/// The code a JSON definition refers to by name.
#[derive(Clone, Default)]
pub struct Sources {
    guards: HashMap<String, GuardFn>,
    actions: HashMap<String, EffectFn>,
    actors: HashMap<String, ActorFn>,
    delays: HashMap<String, Duration>,
}

impl Sources {
    /// No sources: enough for a definition that names none.
    pub fn new() -> Self {
        Self::default()
    }

    /// The guard `{ "type": name, "params": .. }`. It gets the context, the
    /// event (none for an eventless or delayed transition) and the params.
    pub fn guard(
        mut self,
        name: impl Into<String>,
        guard: impl Fn(&Value, Option<&JsonEvent>, &Value) -> bool + Send + Sync + 'static,
    ) -> Self {
        self.guards.insert(name.into(), Arc::new(guard));
        self
    }

    /// The action `{ "type": name, "params": .. }`. It gets the params and
    /// runs as an effect: it cannot change the context.
    pub fn action(
        mut self,
        name: impl Into<String>,
        action: impl Fn(&Value) + Send + Sync + 'static,
    ) -> Self {
        self.actions.insert(name.into(), Arc::new(action));
        self
    }

    /// The actor `{ "src": name }`. It gets the invoke's `input` and its
    /// result goes to the invoke's `onDone` or `onError`.
    pub fn actor<F>(
        mut self,
        name: impl Into<String>,
        actor: impl Fn(Value) -> F + Send + Sync + 'static,
    ) -> Self
    where
        F: Future<Output = Result<Value, Value>> + Send + 'static,
    {
        self.actors
            .insert(name.into(), Arc::new(move |input| Box::pin(actor(input))));
        self
    }

    /// The delay a definition names in `after`, `timeout` or a delayed
    /// raise. It takes the place of one the definition declares itself.
    pub fn delay(mut self, name: impl Into<String>, delay: Duration) -> Self {
        self.delays.insert(name.into(), delay);
        self
    }
}

impl fmt::Debug for Sources {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let names = |keys: Vec<&String>| {
            let mut keys = keys;
            keys.sort();
            keys.into_iter().cloned().collect::<Vec<_>>()
        };
        f.debug_struct("Sources")
            .field("guards", &names(self.guards.keys().collect()))
            .field("actions", &names(self.actions.keys().collect()))
            .field("actors", &names(self.actors.keys().collect()))
            .field("delays", &self.delays)
            .finish()
    }
}

/// Why a JSON definition could not be loaded. Paths look like
/// `$.states.idle.on.START`.
#[derive(Clone, Debug, PartialEq)]
#[non_exhaustive]
#[allow(missing_docs)]
pub enum JsonError {
    /// The text is not JSON.
    Parse(String),
    /// The definition does not follow the format.
    Invalid { path: String, reason: String },
    /// The definition is valid, but uses a part of the format that this
    /// crate does not run yet.
    Unsupported { path: String, feature: String },
    /// The states and transitions do not make a machine.
    Build(BuildError),
}

impl fmt::Display for JsonError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Parse(reason) => write!(f, "the definition is not JSON: {reason}"),
            Self::Invalid { path, reason } => write!(f, "{path}: {reason}"),
            Self::Unsupported { path, feature } => {
                write!(
                    f,
                    "{path}: {feature} is not supported by XState for Rust yet"
                )
            }
            Self::Build(error) => error.fmt(f),
        }
    }
}

impl std::error::Error for JsonError {}

impl From<BuildError> for JsonError {
    fn from(error: BuildError) -> Self {
        Self::Build(error)
    }
}

fn invalid<T>(path: &str, reason: impl Into<String>) -> Result<T, JsonError> {
    Err(JsonError::Invalid {
        path: path.to_owned(),
        reason: reason.into(),
    })
}

fn unsupported<T>(path: &str, feature: impl Into<String>) -> Result<T, JsonError> {
    Err(JsonError::Unsupported {
        path: path.to_owned(),
        feature: feature.into(),
    })
}

impl Machine<Value, JsonEvent, Value> {
    /// Builds a machine from a JSON definition.
    pub fn from_json(definition: &Value, sources: Sources) -> Result<Self, JsonError> {
        Loader::load(definition, sources)
    }

    /// Builds a machine from the text of a JSON definition.
    pub fn from_json_str(definition: &str, sources: Sources) -> Result<Self, JsonError> {
        let value: Value =
            serde_json::from_str(definition).map_err(|e| JsonError::Parse(e.to_string()))?;
        Self::from_json(&value, sources)
    }
}

/// A thousand years. Longer delays are cut to this.
const MAX_DELAY_SECS: f64 = 1000.0 * 365.25 * 24.0 * 3600.0;

const NODE_KEYS: &[&str] = &[
    "id",
    "key",
    "type",
    "initial",
    "states",
    "on",
    "onError",
    "after",
    "always",
    "choice",
    "route",
    "invoke",
    "entry",
    "exit",
    "meta",
    "description",
    "tags",
    "input",
    "timeout",
    "onTimeout",
    "history",
    "target",
    "output",
    "context",
];
const MACHINE_KEYS: &[&str] = &[
    "@exprLang",
    "version",
    "actions",
    "guards",
    "actors",
    "delays",
    "schemas",
    "internalEvents",
];
const TRANSITION_KEYS: &[&str] = &[
    "reject",
    "target",
    "actions",
    "context",
    "matches",
    "guard",
    "input",
    "description",
    "reenter",
    "meta",
];
const CHOICE_KEYS: &[&str] = &[
    "when",
    "target",
    "context",
    "input",
    "description",
    "reenter",
    "meta",
];
const INVOKE_KEYS: &[&str] = &[
    "id",
    "registryKey",
    "src",
    "input",
    "onDone",
    "onError",
    "onSnapshot",
    "onRejection",
    "onTimeout",
    "timeout",
];

#[derive(Clone)]
enum Guard {
    Not(Box<Guard>),
    StateIn(String),
    Custom { test: GuardFn, params: Value },
}

impl Guard {
    fn test(
        &self,
        context: &Value,
        event: Option<&JsonEvent>,
        enq: &Enqueue<'_, Value, JsonEvent>,
    ) -> bool {
        match self {
            Self::Not(guard) => !guard.test(context, event, enq),
            Self::StateIn(state) => enq.is_in(state),
            Self::Custom { test, params } => test(context, event, params),
        }
    }
}

#[derive(Clone)]
enum Act {
    Assign(Map<String, Value>),
    Raise {
        event: JsonEvent,
        id: Option<String>,
        delay: Option<Duration>,
    },
    Emit(JsonEvent),
    Cancel(String),
    Log(Value),
    Custom {
        run: EffectFn,
        params: Value,
    },
}

/// Applies actions in order. Returns the new context if one assigned.
fn run_acts(
    acts: &[Act],
    context: &Value,
    enq: &mut Enqueue<'_, Value, JsonEvent>,
) -> Option<Value> {
    let mut next = None;
    for act in acts {
        match act {
            Act::Assign(patch) => merge(next.get_or_insert_with(|| context.clone()), patch),
            other => run_effect(other, enq),
        }
    }
    next
}

/// Queues what an action does other than assigning.
fn run_effect(act: &Act, enq: &mut Enqueue<'_, Value, JsonEvent>) {
    match act {
        Act::Assign(_) => {}
        Act::Raise { event, id, delay } => match (id, delay) {
            // Only a delay makes a raise wait. An id names it for `cancel`.
            (Some(id), Some(delay)) => enq.schedule(id.clone(), *delay, event.clone()),
            (None, Some(delay)) => enq.raise_after(*delay, event.clone()),
            (_, None) => enq.raise(event.clone()),
        },
        Act::Emit(event) => enq.emit(event.clone()),
        Act::Cancel(id) => enq.cancel(id.clone()),
        Act::Log(args) => {
            let args = args.clone();
            enq.action(move || eprintln!("{args}"));
        }
        Act::Custom { run, params } => {
            let run = run.clone();
            let params = params.clone();
            enq.action(move || run(&params));
        }
    }
}

/// Assigning merges the top-level keys.
fn merge(context: &mut Value, patch: &Map<String, Value>) {
    match context {
        Value::Object(object) => {
            for (key, value) in patch {
                object.insert(key.clone(), value.clone());
            }
        }
        other => *other = Value::Object(patch.clone()),
    }
}

struct Branch {
    guard: Option<Guard>,
    /// Event fields that must be equal for the branch to apply.
    matches: Option<Map<String, Value>>,
    /// What a rejecting branch reports: `{ "source": .., "reasons": [..] }`.
    reject: Option<Value>,
    targets: Vec<String>,
    context: Option<Map<String, Value>>,
    acts: Vec<Act>,
    reenter: bool,
}

/// Notes what a diagram draws for these branches under `label`.
fn drawn(declared: &mut crate::builder::Declared, label: &str, branches: &[Branch]) {
    declared.read.push(label.to_owned());
    for branch in branches.iter().filter(|b| b.reject.is_none()) {
        declared
            .drawn
            .push((label.to_owned(), branch.targets.clone()));
    }
}

impl Branch {
    /// The context after this branch: its `context`, then its assign
    /// actions, on top of what the exit actions left.
    fn assign(&self, context: &Value) -> Value {
        let mut next = context.clone();
        if let Some(patch) = &self.context {
            merge(&mut next, patch);
        }
        for act in &self.acts {
            if let Act::Assign(patch) = act {
                merge(&mut next, patch);
            }
        }
        next
    }
}

fn handler(branches: Vec<Branch>) -> HandlerFn<Value, JsonEvent> {
    let branches: Vec<Arc<Branch>> = branches.into_iter().map(Arc::new).collect();
    Arc::new(move |context, event, enq| {
        for branch in &branches {
            if let Some(expected) = &branch.matches {
                let fits = event.is_some_and(|event| {
                    expected
                        .iter()
                        .all(|(key, value)| match (key.as_str(), value) {
                            // The type is a field of the event like any other.
                            ("type", Value::String(expected)) => event.event_type() == expected,
                            ("type", _) => false,
                            _ => event.get(key) == Some(value),
                        })
                });
                if !fits {
                    continue;
                }
            }
            if let Some(guard) = &branch.guard {
                if !guard.test(context, event, enq) {
                    continue;
                }
            }
            if let Some(rejection) = &branch.reject {
                // Nothing happens and no parent state gets the event. The
                // host hears why, as in JavaScript. An eventless transition
                // that rejects only blocks the ones after it.
                if let Some(event) = event {
                    enq.emit(
                        JsonEvent::new("xstate.rejection")
                            .with("event", event.to_value())
                            .with("rejections", Value::Array(vec![rejection.clone()])),
                    );
                }
                return Some(Transition {
                    refused: true,
                    ..Transition::stay()
                });
            }
            for act in &branch.acts {
                run_effect(act, enq);
            }
            let assigns = branch.context.is_some()
                || branch.acts.iter().any(|act| matches!(act, Act::Assign(_)));
            return Some(Transition {
                targets: branch.targets.clone(),
                context: None,
                reenter: branch.reenter,
                refused: false,
                update: assigns.then(|| {
                    let branch = branch.clone();
                    Update::Plain(Arc::new(move |context| branch.assign(context)))
                }),
            });
        }
        None
    })
}

fn action(acts: Vec<Act>) -> ActionFn<Value, JsonEvent> {
    Arc::new(move |context, enq| run_acts(&acts, context, enq))
}

struct Loader<'a> {
    root: &'a Map<String, Value>,
    sources: Sources,
    delays: HashMap<String, Duration>,
    /// State ids that guards ask about, with the path of each guard.
    state_refs: Vec<(String, String)>,
    /// The `output` of each final state, by state id.
    outputs: HashMap<String, Value>,
    /// The id of the state whose transitions are being read.
    source: String,
}

fn object<'v>(value: &'v Value, path: &str) -> Result<&'v Map<String, Value>, JsonError> {
    match value.as_object() {
        Some(object) => Ok(object),
        None => invalid(path, "expected an object"),
    }
}

fn known_keys(
    object: &Map<String, Value>,
    allowed: &[&[&str]],
    path: &str,
) -> Result<(), JsonError> {
    for key in object.keys() {
        if !allowed.iter().any(|keys| keys.contains(&key.as_str())) {
            return invalid(path, format!("unknown key `{key}`"));
        }
    }
    Ok(())
}

/// One value or a list of them.
fn items(value: &Value) -> Vec<&Value> {
    match value {
        Value::Array(items) => items.iter().collect(),
        other => vec![other],
    }
}

fn strings(value: &Value, path: &str) -> Result<Vec<String>, JsonError> {
    items(value)
        .into_iter()
        .map(|item| match item.as_str() {
            Some(text) => Ok(text.to_owned()),
            None => invalid(path, "expected a string or a list of strings"),
        })
        .collect()
}

/// Refuses `@expr` and `@code` values, which need an evaluator.
fn data(value: &Value, path: &str) -> Result<(), JsonError> {
    match value {
        Value::Object(object) => {
            if object.contains_key("@expr") || object.contains_key("@code") {
                return unsupported(path, "an `@expr` or `@code` expression");
            }
            for (key, value) in object {
                data(value, &format!("{path}.{key}"))?;
            }
        }
        Value::Array(items) => {
            for (index, value) in items.iter().enumerate() {
                data(value, &format!("{path}[{index}]"))?;
            }
        }
        _ => {}
    }
    Ok(())
}

fn event(value: Option<&Value>, path: &str) -> Result<JsonEvent, JsonError> {
    let Some(value) = value else {
        return invalid(path, "requires `event`");
    };
    data(value, path)?;
    match JsonEvent::from_value(value) {
        Some(event) => Ok(event),
        None => invalid(path, "an event is an object with a string `type`"),
    }
}

impl<'a> Loader<'a> {
    fn load(definition: &'a Value, sources: Sources) -> Result<JsonMachine, JsonError> {
        let root = object(definition, "$")?;
        if root.contains_key("version") && !root.contains_key("id") {
            return invalid("$.version", "a machine with a version needs an id");
        }
        if root
            .get("actors")
            .and_then(Value::as_object)
            .is_some_and(|actors| !actors.is_empty())
        {
            return invalid("$.actors", "supply actors by name through `Sources::actor`");
        }
        let mut loader = Loader {
            root,
            sources,
            delays: HashMap::new(),
            state_refs: Vec::new(),
            outputs: HashMap::new(),
            source: String::new(),
        };
        if let Some(delays) = root.get("delays") {
            for (name, value) in object(delays, "$.delays")? {
                let path = format!("$.delays.{name}");
                let value = match value.as_object() {
                    Some(declared) => match declared.get("duration") {
                        Some(duration) => duration,
                        None => return invalid(&path, "requires `duration`"),
                    },
                    None => value,
                };
                let delay = loader.duration(value, &path)?;
                loader.delays.insert(name.clone(), delay);
            }
        }

        let (id, place) = match root.get("id") {
            Some(Value::String(id)) => (id.clone(), id.clone()),
            Some(_) => return invalid("$.id", "expected a string"),
            // Like JavaScript, a machine without an id has an empty root
            // id, so that no state key can collide with it.
            None => (String::new(), String::new()),
        };
        let context = match root.get("context") {
            Some(context) => {
                object(context, "$.context")?;
                data(context, "$.context")?;
                context.clone()
            }
            None => Value::Object(Map::new()),
        };
        let mut builder = loader.node(root, id.clone(), id, &place, "$", true)?;
        builder.context = Some(context);

        let machine_output = match root.get("output") {
            Some(output) => {
                data(output, "$.output")?;
                Some(output.clone())
            }
            None => None,
        };
        // The output of each top-level final state, by key.
        let final_outputs: HashMap<String, Value> = builder
            .states
            .iter()
            .filter_map(|state| {
                let id = state
                    .id
                    .clone()
                    .unwrap_or_else(|| format!("{}.{}", builder.key, state.key));
                Some((state.key.clone(), loader.outputs.get(&id)?.clone()))
            })
            .collect();
        let output = Arc::new(move |snapshot: &Snapshot<Value>| {
            if let Some(output) = &machine_output {
                return output.clone();
            }
            match snapshot.value() {
                StateValue::Atomic(key) => final_outputs.get(key).cloned().unwrap_or(Value::Null),
                StateValue::Compound(_) => Value::Null,
            }
        });

        let outputs = std::mem::take(&mut loader.outputs);
        let done_event = Arc::new(move |state: &str, by: Option<&str>| {
            let event = JsonEvent::new("xstate.done.state").with("stateId", state);
            match by.and_then(|id| outputs.get(id)) {
                Some(output) => event.with("output", output.clone()),
                None => event,
            }
        });
        let state_refs = loader.state_refs;
        let machine = builder.build_inner(output, Some(done_event))?;
        for (state, path) in state_refs {
            let known = match state.strip_prefix('#') {
                Some(id) => machine.state_ids().any(|known| known == id),
                None => false,
            };
            if !known {
                return invalid(&path, format!("`{state}` is not `#` and the id of a state"));
            }
        }
        Ok(machine)
    }

    fn duration(&self, value: &Value, path: &str) -> Result<Duration, JsonError> {
        let millis = |millis: f64| {
            if millis.is_finite() && millis >= 0.0 {
                // JavaScript takes any number. Past a thousand years the
                // exact value makes no difference, and a clock can still
                // add it to the current time.
                Ok(Duration::from_secs_f64(
                    (millis / 1000.0).min(MAX_DELAY_SECS),
                ))
            } else {
                invalid(path, "a delay is a number of milliseconds, zero or more")
            }
        };
        match value {
            Value::Number(number) => millis(number.as_f64().unwrap_or(f64::NAN)),
            Value::String(name) => {
                if let Some(delay) = self.sources.delays.get(name).or(self.delays.get(name)) {
                    return Ok(*delay);
                }
                match name.parse::<f64>() {
                    Ok(number) => millis(number),
                    Err(_) => invalid(path, format!("no delay is named `{name}`")),
                }
            }
            Value::Object(_) => unsupported(path, "an `@expr` or `@code` expression"),
            _ => invalid(
                path,
                "expected a number of milliseconds or the name of a delay",
            ),
        }
    }

    fn guard(
        &mut self,
        value: &Value,
        path: &str,
        seen: &mut Vec<String>,
    ) -> Result<Guard, JsonError> {
        data(value, path)?;
        let reference = object(value, path)?;
        known_keys(reference, &[&["type", "params"]], path)?;
        let Some(Value::String(name)) = reference.get("type") else {
            return invalid(path, "a guard needs a string `type`");
        };
        let params = reference.get("params").cloned().unwrap_or(Value::Null);
        match name.as_str() {
            "@xstate.not" => match params.get("guard") {
                Some(inner) => Ok(Guard::Not(Box::new(self.guard(
                    inner,
                    &format!("{path}.params.guard"),
                    seen,
                )?))),
                None => invalid(path, "`@xstate.not` requires `params.guard`"),
            },
            "@xstate.stateIn" => match params.get("stateId").and_then(Value::as_str) {
                Some(state) => {
                    self.state_refs
                        .push((state.to_owned(), format!("{path}.params.stateId")));
                    Ok(Guard::StateIn(state.to_owned()))
                }
                None => invalid(path, "`@xstate.stateIn` requires `params.stateId`"),
            },
            _ => {
                if let Some(test) = self.sources.guards.get(name) {
                    return Ok(Guard::Custom {
                        test: test.clone(),
                        params,
                    });
                }
                let declared = self
                    .root
                    .get("guards")
                    .and_then(|guards| guards.get(name))
                    .and_then(|guard| guard.get("when"));
                let Some(declared) = declared else {
                    return invalid(path, format!("no guard is named `{name}`"));
                };
                if seen.contains(name) {
                    return invalid(path, format!("guard `{name}` refers to itself"));
                }
                seen.push(name.clone());
                let guard = self.guard(declared, &format!("$.guards.{name}.when"), seen);
                seen.pop();
                guard
            }
        }
    }

    fn acts(
        &mut self,
        value: &Value,
        path: &str,
        seen: &mut Vec<String>,
    ) -> Result<Vec<Act>, JsonError> {
        let mut acts = Vec::new();
        for (index, item) in items(value).into_iter().enumerate() {
            let path = format!("{path}[{index}]");
            data(item, &path)?;
            let action = object(item, &path)?;
            let Some(Value::String(name)) = action.get("type") else {
                return invalid(&path, "an action needs a string `type`");
            };
            let text = |key: &str| match action.get(key) {
                Some(Value::String(text)) => Ok(text.clone()),
                _ => invalid(&path, format!("`{name}` requires a string `{key}`")),
            };
            match name.as_str() {
                "@xstate.assign" => match action.get("context").and_then(Value::as_object) {
                    Some(patch) => acts.push(Act::Assign(patch.clone())),
                    None => return invalid(&path, "`@xstate.assign` requires a `context` object"),
                },
                "@xstate.raise" => acts.push(Act::Raise {
                    event: event(action.get("event"), &path)?,
                    id: action.get("id").map(|_| text("id")).transpose()?,
                    delay: action
                        .get("delay")
                        .map(|delay| self.duration(delay, &format!("{path}.delay")))
                        .transpose()?,
                }),
                "@xstate.emit" => acts.push(Act::Emit(event(action.get("event"), &path)?)),
                "@xstate.cancel" => acts.push(Act::Cancel(text("id")?)),
                "@xstate.log" => {
                    acts.push(Act::Log(action.get("args").cloned().unwrap_or(Value::Null)))
                }
                _ if name.starts_with("@xstate.") || name.starts_with("xstate.") => {
                    return unsupported(&path, format!("the action `{name}`"));
                }
                _ => {
                    if let Some(run) = self.sources.actions.get(name) {
                        acts.push(Act::Custom {
                            run: run.clone(),
                            params: action.get("params").cloned().unwrap_or(Value::Null),
                        });
                        continue;
                    }
                    let declared = self
                        .root
                        .get("actions")
                        .and_then(|actions| actions.get(name));
                    let Some(declared) = declared else {
                        return invalid(&path, format!("no action is named `{name}`"));
                    };
                    if seen.contains(name) {
                        return invalid(&path, format!("action `{name}` refers to itself"));
                    }
                    seen.push(name.clone());
                    let expanded = self.acts(declared, &format!("$.actions.{name}"), seen);
                    seen.pop();
                    acts.extend(expanded?);
                }
            }
        }
        Ok(acts)
    }

    /// The branches of one transition or a list of them. Targets are added
    /// to `declared`, so that the builder checks them.
    fn branches(
        &mut self,
        value: &Value,
        path: &str,
        declared: &mut crate::builder::Declared,
    ) -> Result<Vec<Branch>, JsonError> {
        let mut branches = Vec::new();
        for (index, item) in items(value).into_iter().enumerate() {
            let path = match value {
                Value::Array(_) => format!("{path}[{index}]"),
                _ => path.to_owned(),
            };
            let Some(branch) = item.as_object() else {
                return invalid(
                    &path,
                    "a transition is an object such as { \"target\": \"done\" }",
                );
            };
            if branch.contains_key("@expr") || branch.contains_key("@code") {
                return unsupported(&path, "an `@expr` or `@code` expression");
            }
            known_keys(branch, &[TRANSITION_KEYS], &path)?;
            if branch.contains_key("input") {
                return unsupported(&format!("{path}.input"), "state input");
            }
            let reject = match branch.get("reject") {
                Some(reasons) => {
                    let valid = reasons.as_array().is_some_and(|reasons| {
                        !reasons.is_empty()
                            && reasons
                                .iter()
                                .all(|r| r.get("type").is_some_and(Value::is_string))
                    });
                    let mixed = ["target", "actions", "context", "reenter"]
                        .iter()
                        .any(|key| branch.contains_key(*key));
                    if !valid || mixed {
                        return invalid(
                            &path,
                            "`reject` is a list of reasons with a `type`, with no target, context or actions beside it",
                        );
                    }
                    Some(serde_json::json!({ "source": self.source, "reasons": reasons }))
                }
                None => None,
            };
            let targets = match branch.get("target") {
                Some(target) => strings(target, &format!("{path}.target"))?,
                None => Vec::new(),
            };
            declared.all.extend(targets.iter().cloned());
            if targets.len() > 1 {
                declared.together.extend(targets.iter().cloned());
            }
            let context = match branch.get("context") {
                Some(context) => {
                    data(context, &format!("{path}.context"))?;
                    Some(object(context, &format!("{path}.context"))?.clone())
                }
                None => None,
            };
            let matches = match branch.get("matches") {
                Some(matches) => {
                    data(matches, &format!("{path}.matches"))?;
                    Some(object(matches, &format!("{path}.matches"))?.clone())
                }
                None => None,
            };
            branches.push(Branch {
                guard: branch
                    .get("guard")
                    .map(|guard| self.guard(guard, &format!("{path}.guard"), &mut Vec::new()))
                    .transpose()?,
                matches,
                reject,
                targets,
                context,
                acts: match branch.get("actions") {
                    Some(actions) => {
                        self.acts(actions, &format!("{path}.actions"), &mut Vec::new())?
                    }
                    None => Vec::new(),
                },
                reenter: match branch.get("reenter") {
                    Some(Value::Bool(reenter)) => *reenter,
                    Some(_) => {
                        return invalid(&format!("{path}.reenter"), "expected true or false")
                    }
                    None => false,
                },
            });
        }
        Ok(branches)
    }

    fn node(
        &mut self,
        json: &Map<String, Value>,
        key: String,
        id: String,
        // The state's place in the tree: the machine's id, if it was given
        // one, and the keys down to this state. A state without an id of
        // its own is named by it, as in JavaScript.
        place: &str,
        path: &str,
        is_root: bool,
    ) -> Result<StateBuilder<Value, JsonEvent>, JsonError> {
        self.source.clone_from(&id);
        if is_root {
            known_keys(json, &[NODE_KEYS, MACHINE_KEYS], path)?;
        } else {
            known_keys(json, &[NODE_KEYS], path)?;
        }
        for (key, feature) in [
            ("route", "a route state"),
            ("onError", "`onError` on a state"),
            ("input", "state input"),
        ] {
            if json.contains_key(key) {
                return unsupported(&format!("{path}.{key}"), feature);
            }
        }

        let mut builder = StateBuilder::new(key);
        builder.id = Some(id.clone());

        let kind = match json.get("type") {
            Some(Value::String(kind)) => Some(kind.as_str()),
            Some(_) => return invalid(&format!("{path}.type"), "expected a string"),
            None => None,
        };
        let history = match json.get("history") {
            Some(Value::String(history)) if history == "deep" => Some(true),
            Some(Value::String(history)) if history == "shallow" => Some(false),
            // JavaScript reads `true` as shallow.
            Some(Value::Bool(true)) => Some(false),
            Some(_) => {
                return invalid(
                    &format!("{path}.history"),
                    "expected `shallow`, `deep` or `true`",
                )
            }
            None => None,
        };
        let targets = match json.get("target") {
            Some(target) => strings(target, &format!("{path}.target"))?,
            None => Vec::new(),
        };
        match kind {
            None if history.is_some() => {}
            None | Some("atomic") | Some("compound") => {}
            Some("parallel") => builder.kind = Some(NodeKind::Parallel),
            Some("final") => {
                builder.kind = Some(NodeKind::Final);
                if let Some(output) = json.get("output") {
                    data(output, &format!("{path}.output"))?;
                    self.outputs.insert(id.clone(), output.clone());
                }
            }
            Some("history") => {}
            Some("choice") => {
                let Some(Value::Array(_)) = json.get("choice") else {
                    return match json.get("choice") {
                        Some(_) => unsupported(&format!("{path}.choice"), "a `choice` expression"),
                        None => invalid(path, "a choice state needs `choice`"),
                    };
                };
            }
            Some("fork") => {
                if targets.is_empty() {
                    return invalid(path, "a fork state needs `target`");
                }
                builder.declared_targets.all.extend(targets.iter().cloned());
                let targets = targets.clone();
                builder
                    .always
                    .push(RawHandler::Static(Transition::to_all(targets)));
            }
            Some("join") => {
                let [_] = targets.as_slice() else {
                    return invalid(path, "a join state needs one `target`");
                };
                if is_root {
                    return invalid(path, "a join cannot be the machine itself");
                }
                if let Some(key) = json.keys().find(|key| {
                    !["type", "target", "id", "description", "meta", "order"]
                        .contains(&key.as_str())
                }) {
                    return invalid(path, format!("a join cannot declare `{key}`"));
                }
                builder.kind = Some(NodeKind::Join);
                builder.history_default = targets.clone();
            }
            Some(other) => {
                return invalid(
                    &format!("{path}.type"),
                    format!("unknown state type `{other}`"),
                )
            }
        }
        if kind == Some("history") || history.is_some() {
            if targets.is_empty() {
                return invalid(path, "a history state needs `target`");
            }
            builder.kind = Some(NodeKind::History {
                deep: history.unwrap_or(false),
            });
            builder.history_default = targets;
            return Ok(builder);
        }

        if let Some(choice) = json.get("choice") {
            if kind != Some("choice") {
                return invalid(
                    &format!("{path}.choice"),
                    "only a choice state has `choice`",
                );
            }
            let mut branches = Vec::new();
            for (index, item) in items(choice).into_iter().enumerate() {
                let path = format!("{path}.choice[{index}]");
                let branch = object(item, &path)?;
                known_keys(branch, &[CHOICE_KEYS], &path)?;
                if branch.contains_key("input") {
                    return unsupported(&format!("{path}.input"), "state input");
                }
                // A choice branch is a transition whose guard is called `when`.
                let mut transition = branch.clone();
                if let Some(when) = transition.remove("when") {
                    transition.insert("guard".into(), when);
                }
                let before = builder.declared_targets.all.len();
                branches.extend(self.branches(
                    &Value::Object(transition),
                    &path,
                    &mut builder.declared_targets,
                )?);
                let added = builder.declared_targets.all[before..].to_vec();
                builder.declared_targets.choice.extend(added);
            }
            drawn(&mut builder.declared_targets, "", &branches);
            builder.always.push(RawHandler::Dynamic(handler(branches)));
        }

        match json.get("initial") {
            Some(Value::String(initial)) => builder.initial = Some(initial.clone()),
            Some(Value::Object(initial)) => {
                if initial.contains_key("input") {
                    return unsupported(&format!("{path}.initial.input"), "state input");
                }
                match initial.get("target") {
                    Some(Value::String(target)) => builder.initial = Some(target.clone()),
                    _ => return invalid(&format!("{path}.initial"), "requires a string `target`"),
                }
            }
            Some(_) => return invalid(&format!("{path}.initial"), "expected a state key"),
            None => {}
        }

        if let Some(states) = json.get("states") {
            for (key, child) in object(states, &format!("{path}.states"))? {
                let path = format!("{path}.states.{key}");
                let child = object(child, &path)?;
                let child_place = match place {
                    "" => key.clone(),
                    place => format!("{place}.{key}"),
                };
                let child_id = match child.get("id") {
                    // Like JavaScript, an empty id counts as none.
                    Some(Value::String(id)) if !id.is_empty() => id.clone(),
                    Some(Value::String(_)) => child_place.clone(),
                    Some(_) => return invalid(&format!("{path}.id"), "expected a string"),
                    None => child_place.clone(),
                };
                builder.states.push(self.node(
                    child,
                    key.clone(),
                    child_id,
                    &child_place,
                    &path,
                    false,
                )?);
                self.source.clone_from(&id);
            }
        }

        if let Some(tags) = json.get("tags") {
            builder.tags = strings(tags, &format!("{path}.tags"))?;
        }
        for (key, list) in [("entry", &mut builder.entry), ("exit", &mut builder.exit)] {
            if let Some(actions) = json.get(key) {
                let acts = self.acts(actions, &format!("{path}.{key}"), &mut Vec::new())?;
                list.push(action(acts));
            }
        }

        if let Some(on) = json.get("on") {
            for (descriptor, transition) in object(on, &format!("{path}.on"))? {
                let branches = self.branches(
                    transition,
                    &format!("{path}.on.{descriptor}"),
                    &mut builder.declared_targets,
                )?;
                drawn(&mut builder.declared_targets, descriptor, &branches);
                builder
                    .on
                    .push((descriptor.clone(), RawHandler::Dynamic(handler(branches))));
            }
        }
        if let Some(always) = json.get("always") {
            let branches = self.branches(
                always,
                &format!("{path}.always"),
                &mut builder.declared_targets,
            )?;
            drawn(&mut builder.declared_targets, "", &branches);
            if !branches.is_empty() {
                builder.always.push(RawHandler::Dynamic(handler(branches)));
            }
        }
        if let Some(after) = json.get("after") {
            // The order of a JavaScript object: delays written as whole
            // numbers first, shortest first, then named delays as written.
            let mut entries: Vec<_> = object(after, &format!("{path}.after"))?.iter().collect();
            entries.sort_by_key(|(delay, _)| match delay.parse::<u32>() {
                Ok(number) if number.to_string() == **delay => (0, number),
                _ => (1, 0),
            });
            for (delay, transition) in entries {
                let path = format!("{path}.after.{delay}");
                let duration = self.duration(&Value::String(delay.clone()), &path)?;
                let branches = self.branches(transition, &path, &mut builder.declared_targets)?;
                drawn(
                    &mut builder.declared_targets,
                    &format!("after {duration:?}"),
                    &branches,
                );
                builder
                    .after
                    .push((duration, RawHandler::Dynamic(handler(branches))));
            }
        }
        match (json.get("timeout"), json.get("onTimeout")) {
            (Some(timeout), Some(transition)) => {
                let duration = self.duration(timeout, &format!("{path}.timeout"))?;
                let branches = self.branches(
                    transition,
                    &format!("{path}.onTimeout"),
                    &mut builder.declared_targets,
                )?;
                drawn(
                    &mut builder.declared_targets,
                    &format!("after {duration:?}"),
                    &branches,
                );
                builder
                    .after
                    .push((duration, RawHandler::Dynamic(handler(branches))));
            }
            (None, None) => {}
            _ => return invalid(path, "`timeout` and `onTimeout` go together"),
        }

        if let Some(invoke) = json.get("invoke") {
            for (index, item) in items(invoke).into_iter().enumerate() {
                let path = match invoke {
                    Value::Array(_) => format!("{path}.invoke[{index}]"),
                    _ => format!("{path}.invoke"),
                };
                self.invoke(object(item, &path)?, index, &id, &path, &mut builder)?;
            }
        }
        Ok(builder)
    }

    fn invoke(
        &mut self,
        json: &Map<String, Value>,
        index: usize,
        state_id: &str,
        path: &str,
        builder: &mut StateBuilder<Value, JsonEvent>,
    ) -> Result<(), JsonError> {
        known_keys(json, &[INVOKE_KEYS], path)?;
        for key in ["onSnapshot", "onRejection", "onTimeout", "timeout"] {
            if json.contains_key(key) {
                return unsupported(&format!("{path}.{key}"), format!("`{key}` on an invoke"));
            }
        }
        let Some(Value::String(src)) = json.get("src") else {
            return invalid(path, "an invoke needs a string `src`");
        };
        let Some(actor) = self.sources.actors.get(src).cloned() else {
            return invalid(path, format!("no actor is named `{src}`"));
        };
        let id = match json.get("id") {
            Some(Value::String(id)) => id.clone(),
            Some(_) => return invalid(&format!("{path}.id"), "expected a string"),
            None => format!("{index}.{state_id}"),
        };
        let input = json.get("input").cloned().unwrap_or(Value::Null);
        data(&input, &format!("{path}.input"))?;

        // As in JavaScript, every invoke reports with the same two event
        // types and says which one it is in `actorId`.
        let done = "xstate.done.actor".to_owned();
        let error = "xstate.error.actor".to_owned();
        for (key, event_type) in [("onDone", &done), ("onError", &error)] {
            if let Some(transition) = json.get(key) {
                let branches = self.branches(
                    transition,
                    &format!("{path}.{key}"),
                    &mut builder.declared_targets,
                )?;
                let label = format!("{} {id}", if key == "onDone" { "done" } else { "error" });
                drawn(&mut builder.declared_targets, &label, &branches);
                builder.declared_targets.read.push(event_type.clone());
                let take = handler(branches);
                let actor_id = Value::String(id.clone());
                let only_this: HandlerFn<Value, JsonEvent> =
                    Arc::new(move |context, event, enq| {
                        if event.and_then(|event| event.get("actorId")) != Some(&actor_id) {
                            return None;
                        }
                        take(context, event, enq)
                    });
                builder
                    .on
                    .push((event_type.clone(), RawHandler::Dynamic(only_this)));
            }
        }
        let actor_id = id.clone();
        builder.invoke.push(
            Child::future(id, move |_: &Value| actor(input.clone()))
                .on_done(move |result| match result {
                    Ok(output) => JsonEvent::new(done.clone())
                        .with("actorId", actor_id.clone())
                        .with("output", output),
                    Err(reason) => JsonEvent::new(error.clone())
                        .with("actorId", actor_id.clone())
                        .with("error", reason),
                })
                .into(),
        );
        Ok(())
    }
}
