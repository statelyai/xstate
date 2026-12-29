//! Runs SCXML test charts on XState for Rust.
//!
//! This is a test runner, not an SCXML importer: it builds a machine whose
//! functions call into one ECMAScript datamodel per session. It follows the
//! Python runner in `python/tests/scxml_adapter.py`.

mod js;
pub mod xml;

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};
use std::time::Duration;

use serde_json::{json, Map, Value};
use xstate::{Child, Enqueue, EventType, Machine, StateBuilder, StateValue, Transition};

use js::Js;
use xml::El;

pub const SCXML: &str = "http://www.w3.org/TR/scxml/#SCXMLEventProcessor";
pub const HTTP: &str = "http://www.w3.org/TR/scxml/#BasicHTTPEventProcessor";
const SYSTEM: [&str; 4] = ["_sessionid", "_event", "_name", "_ioprocessors"];

/// An SCXML event: a JSON object with a `type`.
#[derive(Clone, Debug)]
pub struct Ev(pub Arc<Value>);

impl Ev {
    pub fn named(name: &str) -> Self {
        Self(Arc::new(json!({ "type": name })))
    }

    fn name(&self) -> &str {
        self.0["type"].as_str().unwrap_or("")
    }

    fn str(&self, key: &str) -> Option<&str> {
        self.0.get(key).and_then(Value::as_str)
    }
}

impl EventType for Ev {
    fn event_type(&self) -> &str {
        self.name()
    }
}

/// What a child session emits to reach its parent.
struct ToParent(Ev);

type Enq<'a, 'b> = &'a mut Enqueue<'b, (), Ev>;
type Builder = StateBuilder<(), Ev>;
pub type Logs = Arc<Mutex<Vec<(Option<String>, Option<String>, Value)>>>;

/// Sends one event to an address and returns the event that came back.
pub type HttpExchange = Arc<dyn Fn(&str, &str) -> Result<String, String> + Send + Sync>;

#[derive(Clone)]
pub struct Http {
    pub location: String,
    pub exchange: HttpExchange,
}

struct Invoked {
    id: String,
    parent: usize,
    el: Arc<El>,
    session: Arc<Session>,
}

#[derive(Default)]
struct St {
    bound: Option<Ev>,
    event_name: String,
    finished: bool,
    invokes: Vec<Invoked>,
    started: HashSet<usize>,
    outputs: HashMap<String, Value>,
    transient: HashMap<usize, Vec<(String, Arc<El>)>>,
}

pub struct Session {
    root: Arc<El>,
    root_id: String,
    directory: PathBuf,
    http: Option<Http>,
    invoke_id: Option<String>,
    location: String,
    params: Map<String, Value>,
    pub logs: Logs,
    js: Js,
    ids: AtomicUsize,
    parents: HashMap<usize, Arc<El>>,
    by_id: HashMap<String, Arc<El>>,
    st: Mutex<St>,
    machine: OnceLock<Machine<(), Ev, Value>>,
}

fn key(name: &str) -> String {
    name.replace('.', "\\.")
}

fn error_event(el: &El, reason: &str, sendid: Option<String>) -> Ev {
    Ev(Arc::new(json!({
        "type": "error.execution",
        "kind": "platform",
        "sendid": sendid,
        "data": { "tagname": el.tag, "reason": reason, "line": 0, "column": 0 },
    })))
}

/// The branches of an `<if>`: each condition with its actions.
fn branches(el: &El) -> Vec<(Option<&str>, Vec<Arc<El>>)> {
    let mut out = Vec::new();
    let mut cond = el.get("cond");
    let mut actions = Vec::new();
    for child in &el.children {
        if child.tag == "elseif" || child.tag == "else" {
            out.push((cond, std::mem::take(&mut actions)));
            cond = child.get("cond");
        } else {
            actions.push(child.clone());
        }
    }
    out.push((cond, actions));
    out
}

fn literal(text: &str) -> Result<Value, String> {
    let text = text.trim();
    if text.starts_with('<') {
        return Ok(xml::parse(text)?.to_value());
    }
    Ok(serde_json::from_str(text)
        .unwrap_or_else(|_| json!(text.split_whitespace().collect::<Vec<_>>().join(" "))))
}

fn is_identifier(name: &str) -> bool {
    let mut chars = name.chars();
    chars
        .next()
        .is_some_and(|c| c.is_alphabetic() || c == '_' || c == '$')
        && chars.all(|c| c.is_alphanumeric() || c == '_' || c == '$')
}

/// The ids of the active states that have no active child.
pub fn leaves(value: &StateValue) -> Vec<String> {
    match value {
        StateValue::Atomic(name) => vec![name.replace("\\.", ".")],
        StateValue::Compound(map) => map
            .iter()
            .flat_map(|(name, sub)| match sub {
                StateValue::Compound(inner) if inner.is_empty() => {
                    vec![name.replace("\\.", ".")]
                }
                sub => leaves(sub),
            })
            .collect(),
    }
}

impl Session {
    pub fn new(
        root: Arc<El>,
        directory: &Path,
        http: Option<Http>,
    ) -> Result<Arc<Session>, String> {
        Self::create(
            root,
            directory,
            http,
            None,
            Map::new(),
            Arc::new(Mutex::new(Vec::new())),
        )
    }

    fn create(
        root: Arc<El>,
        directory: &Path,
        http: Option<Http>,
        invoke_id: Option<String>,
        params: Map<String, Value>,
        logs: Logs,
    ) -> Result<Arc<Session>, String> {
        let session_id = invoke_id.clone().unwrap_or_else(|| "root".to_owned());
        let location = format!("#_scxml_{session_id}");
        let js = Js::new();
        let processor = json!({ "location": location });
        js.set(
            "_ioprocessors",
            &json!({
                SCXML: processor,
                "scxml": processor,
                "basichttp": { "location": http.as_ref().map(|h| h.location.clone()) },
            }),
        )?;
        js.set("_sessionid", &json!(session_id))?;
        js.set("_name", &json!(root.get("name").unwrap_or("scxml")))?;
        js.run(
            r#"
            var _event;
            var activeStates = new Set();
            function In(id) { return activeStates.has(id); }
            function hydrate(value) {
              if (!value || !value.$tag) return value;
              value.getAttribute = function (key) { return value.attrs[key]; };
              value.getElementsByTagName = function (key) {
                return value.children.flatMap(function (child) {
                  return (child.$tag === key ? [child] : []).concat(child.getElementsByTagName(key));
                });
              };
              value.children.forEach(hydrate);
              return value;
            }
            "#,
        )?;
        let states = root.states();
        if root.get("binding") == Some("late") {
            for state in &states {
                for model in state.all("datamodel") {
                    for var in model.all("data") {
                        js.run(&format!("var {};", var.get("id").unwrap_or("_")))?;
                    }
                }
            }
        }
        let mut parents = HashMap::new();
        let mut by_id = HashMap::new();
        for parent in &states {
            for child in parent.children.iter().filter(|c| c.is_state()) {
                parents.insert(child.uid, parent.clone());
                by_id.insert(child.get("id").unwrap_or("").to_owned(), child.clone());
            }
        }
        let session = Arc::new(Session {
            root_id: "$scxml".to_owned(),
            root,
            directory: directory.to_owned(),
            http,
            invoke_id,
            location,
            params,
            logs,
            js,
            ids: AtomicUsize::new(0),
            parents,
            by_id,
            st: Mutex::new(St::default()),
            machine: OnceLock::new(),
        });
        let mut builder = Machine::<(), Ev>::builder(session.root_id.clone(), ());
        builder = session.state(&session.root.clone(), builder)?;
        // Every event is bound to `_event`, also when no state listens.
        let this = session.clone();
        builder = builder.on_with("*", move |_, event: &Ev, enq| {
            this.bind(event, enq);
            None
        });
        if session.invoke_id.is_some() {
            // Cancelling exits the active states before the actor stops.
            builder = builder
                .state("$cancelled", |s| s.final_state())
                .on("$cancel", Transition::to(".$cancelled"));
        }
        let outputs = session.clone();
        let done = session.clone();
        let machine = builder
            .build_announcing_done(
                move |snapshot| match snapshot.value() {
                    StateValue::Atomic(name) => outputs
                        .st()
                        .outputs
                        .get(&name.replace("\\.", "."))
                        .cloned()
                        .unwrap_or(Value::Null),
                    _ => Value::Null,
                },
                move |state, by| {
                    let data = by
                        .and_then(|by| done.st().outputs.get(by).cloned())
                        .unwrap_or(Value::Null);
                    Ev(Arc::new(json!({
                        "type": format!("done.state.{state}"),
                        "kind": "internal",
                        "data": data,
                    })))
                },
            )
            .map_err(|e| e.to_string())?;
        let _ = session.machine.set(machine);
        Ok(session)
    }

    pub fn machine(&self) -> Machine<(), Ev, Value> {
        self.machine.get().expect("built in `create`").clone()
    }

    fn st(&self) -> MutexGuard<'_, St> {
        self.st.lock().unwrap_or_else(|p| p.into_inner())
    }

    fn next_id(&self) -> usize {
        self.ids.fetch_add(1, Ordering::Relaxed)
    }

    fn id_of<'a>(&'a self, el: &'a El) -> &'a str {
        if el.uid == self.root.uid {
            &self.root_id
        } else {
            el.get("id").unwrap_or("")
        }
    }

    /// The target string for the state with this SCXML id.
    fn target(&self, name: &str) -> Result<String, String> {
        let el = self
            .by_id
            .get(name)
            .ok_or_else(|| format!("no state `{name}`"))?;
        Ok(if el.tag == "history" {
            // A history state has no id of its own in the builder, so it is
            // named by its place: the machine and the keys down to it.
            let mut keys = vec![key(name)];
            let mut above = &self.parents[&el.uid];
            while above.uid != self.root.uid {
                keys.push(key(above.get("id").unwrap_or("")));
                above = &self.parents[&above.uid];
            }
            keys.push(self.root_id.clone());
            keys.reverse();
            format!("#{}", keys.join("."))
        } else {
            format!("#{name}")
        })
    }

    fn targets(&self, el: &El) -> Result<Vec<String>, String> {
        el.get("target")
            .unwrap_or("")
            .split_whitespace()
            .map(|name| self.target(name))
            .collect()
    }

    fn contains(&self, ancestor: &El, el: &Arc<El>) -> bool {
        let mut current = el.clone();
        loop {
            if current.uid == ancestor.uid {
                return true;
            }
            match self.parents.get(&current.uid) {
                Some(parent) => current = parent.clone(),
                None => return false,
            }
        }
    }

    // --- The datamodel -------------------------------------------------

    fn resource(&self, src: &str) -> Result<String, String> {
        let name = src.strip_prefix("file:").unwrap_or(src);
        let safe = name
            .chars()
            .all(|c| c.is_alphanumeric() || c == '_' || c == '.' || c == '-')
            && [".js", ".txt", ".scxml"]
                .iter()
                .any(|ext| name.ends_with(ext))
            && !name.contains("..");
        if !safe {
            return Err(format!("Invalid fixture resource {src}"));
        }
        std::fs::read_to_string(self.directory.join(name)).map_err(|e| e.to_string())
    }

    /// An attribute, or the value of its `expr` twin.
    fn attr(&self, el: &El, name: &str) -> Result<Option<String>, String> {
        if let Some(expr) = el.get(&format!("{name}expr")) {
            return Ok(Some(match self.js.value(expr)? {
                Value::String(text) => text,
                other => other.to_string(),
            }));
        }
        Ok(el.get(name).map(str::to_owned))
    }

    fn value(&self, el: &El) -> Result<Value, String> {
        if let Some(expr) = el.get("expr") {
            return self.js.value(expr);
        }
        if let Some(src) = el.get("src") {
            return literal(&self.resource(src)?);
        }
        if let Some(first) = el.children.first() {
            if first.tag == "scxml" {
                return Ok(json!(first.to_xml()));
            }
            return Ok(first.to_value());
        }
        literal(&el.text)
    }

    fn assign(&self, el: &El) -> Result<(), String> {
        let name = if el.tag == "data" {
            el.get("id").unwrap_or("")
        } else {
            el.get("location").unwrap_or("").trim()
        };
        if SYSTEM.contains(&name) {
            return Err(format!("Cannot assign {name}"));
        }
        if el.tag == "data" {
            self.js.run(&format!("var {name};"))?;
            if el.children.is_empty()
                && el.text.trim().is_empty()
                && !el.has("expr")
                && !el.has("src")
            {
                return Ok(());
            }
        }
        let expr = match el.get("expr") {
            Some(expr) => {
                let expr = expr.trim();
                expr.strip_suffix(';').unwrap_or(expr).to_owned()
            }
            None => format!("hydrate({})", self.value(el)?),
        };
        self.js
            .run(&format!("\"use strict\"; {name} = ({expr}\n);"))
    }

    fn payload(&self, el: &El) -> Result<Value, String> {
        match el.find("content") {
            Some(content) => self.value(content),
            None => self.params(el),
        }
    }

    fn params(&self, el: &El) -> Result<Value, String> {
        let mut data = Map::new();
        for name in el.get("namelist").unwrap_or("").split_whitespace() {
            data.insert(name.to_owned(), self.js.value(name)?);
        }
        for param in el.all("param") {
            let expr = param
                .get("expr")
                .or(param.get("location"))
                .ok_or("a param needs expr or location")?;
            data.insert(
                param.get("name").unwrap_or("").to_owned(),
                self.js.value(expr)?,
            );
        }
        Ok(if data.is_empty() {
            Value::Null
        } else {
            Value::Object(data)
        })
    }

    /// Makes `event` the current `_event`. Returns false for an event that
    /// is the runner's own and that no SCXML transition may see.
    fn bind(self: &Arc<Self>, event: &Ev, enq: Enq) -> bool {
        let own = event.name().starts_with('$');
        {
            let mut st = self.st();
            if st
                .bound
                .as_ref()
                .is_some_and(|b| Arc::ptr_eq(&b.0, &event.0))
            {
                return !own;
            }
            st.bound = Some(event.clone());
        }
        if event.name() == "$deliver" {
            let inner = Ev(Arc::new(event.0["event"].clone()));
            self.deliver(event.str("to").unwrap_or(""), inner, enq);
        }
        if own {
            return false;
        }
        let kind = event.str("kind").unwrap_or("external");
        let data = json!({
            "name": event.name(),
            "type": kind,
            "invokeid": event.0.get("invokeid"),
            "data": event.0.get("data"),
            "sendid": event.0.get("sendid"),
            "origin": event.0.get("origin"),
            "origintype": event.0.get("origintype"),
        });
        let _ = self.js.set("_event", &data);
        let _ = self.js.run(
            "for (var k of Object.keys(_event)) if (_event[k] === null) _event[k] = undefined;
             hydrate(_event.data);",
        );
        self.st().event_name = event.name().to_owned();
        let invokes: Vec<(String, Arc<El>)> = self
            .st()
            .invokes
            .iter()
            .map(|i| (i.id.clone(), i.el.clone()))
            .collect();
        for (id, inv) in invokes {
            if event.str("invokeid") == Some(&id) {
                for block in inv.all("finalize") {
                    self.actions(&block.children, enq, false).ok();
                }
            }
            if inv.get("autoforward") == Some("true") && kind == "external" {
                enq.send_to(id, event.clone());
            }
        }
        true
    }

    // --- Executable content ---------------------------------------------

    fn deliver(&self, to: &str, event: Ev, enq: Enq) {
        match to {
            "#_parent" => enq.emit(ToParent(event)),
            "#_self" => enq.schedule(format!("$send.{}", self.next_id()), Duration::ZERO, event),
            child => enq.send_to(child, event),
        }
    }

    fn send(&self, el: &El, enq: Enq) -> Result<(), String> {
        let mut sendid = el.get("id").map(str::to_owned);
        if let Some(location) = el.get("idlocation") {
            let id = format!("send.{}", self.next_id());
            self.js.set(location, &json!(id))?;
            sendid = Some(id);
        }
        let processor = self.attr(el, "type")?.unwrap_or_else(|| SCXML.to_owned());
        let mut target = self
            .attr(el, "target")?
            .unwrap_or_else(|| self.location.clone());
        let mut event = Map::new();
        event.insert("type".into(), json!(self.attr(el, "event")?));
        event.insert("data".into(), self.payload(el)?);
        event.insert("sendid".into(), json!(sendid));
        let is_http = processor == HTTP;
        if is_http {
            let http = self.http.as_ref().ok_or("no HTTP processor")?;
            let name = event["type"].as_str().unwrap_or("").to_owned();
            let received = (http.exchange)(&target, &name)?;
            event = Map::new();
            event.insert("type".into(), json!(received));
        } else if processor != SCXML && processor != "scxml" {
            return Err(format!("Unknown processor {processor}"));
        } else if target == "#_internal" {
            event.insert("kind".into(), json!("internal"));
            enq.raise(Ev(Arc::new(Value::Object(event))));
            return Ok(());
        } else if target.starts_with("#_scxml_") && target != self.location {
            enq.raise(Ev(Arc::new(json!({
                "type": "error.communication", "kind": "platform", "sendid": sendid,
            }))));
            return Ok(());
        } else if target != self.location
            && target != "#_parent"
            && !self
                .st()
                .invokes
                .iter()
                .any(|i| Some(i.id.as_str()) == target.strip_prefix("#_"))
        {
            return Err(format!("Unknown target {target}"));
        } else {
            event.insert("origin".into(), json!(self.location));
            event.insert("origintype".into(), json!(SCXML));
        }
        if target == "#_parent" {
            // Cancelling still runs the exit actions, but the parent is gone.
            if self
                .st()
                .bound
                .as_ref()
                .is_some_and(|b| b.name() == "$cancel")
            {
                return Ok(());
            }
            event.insert("invokeid".into(), json!(self.invoke_id));
        } else if target == self.location || is_http {
            target = "#_self".to_owned();
        } else {
            target = target.strip_prefix("#_").unwrap_or(&target).to_owned();
        }
        let event = Ev(Arc::new(Value::Object(event)));
        match self.attr(el, "delay")? {
            Some(delay) if !delay.is_empty() => {
                let ms = match delay.strip_suffix("ms") {
                    Some(ms) => ms.trim().parse::<f64>().map_err(|e| e.to_string())?,
                    None => {
                        delay
                            .strip_suffix('s')
                            .unwrap_or(&delay)
                            .trim()
                            .parse::<f64>()
                            .map_err(|e| e.to_string())?
                            * 1000.0
                    }
                };
                let delay = Duration::from_millis(ms.round().max(0.0) as u64);
                let id = sendid.unwrap_or_else(|| format!("timer.{}", self.next_id()));
                if target == "#_self" {
                    enq.schedule(id, delay, event);
                } else {
                    let wrapped = json!({ "type": "$deliver", "to": target, "event": *event.0 });
                    enq.schedule(id, delay, Ev(Arc::new(wrapped)));
                }
            }
            _ => self.deliver(&target, event, enq),
        }
        Ok(())
    }

    fn invoke(self: &Arc<Self>, el: &Arc<El>, parent: &El, enq: Enq) -> Result<(), String> {
        let kind = self.attr(el, "type")?.unwrap_or_else(|| "scxml".to_owned());
        if ![
            "scxml",
            "http://www.w3.org/TR/scxml/",
            "http://www.w3.org/TR/scxml",
        ]
        .contains(&kind.as_str())
        {
            return Err(format!("Unknown invoke type {kind}"));
        }
        let id = match el.get("id") {
            Some(id) => id.to_owned(),
            None => format!("{}.invoke.{}", self.id_of(parent), self.next_id()),
        };
        if let Some(location) = el.get("idlocation") {
            self.js.set(location, &json!(id))?;
        }
        let content = el.find("content");
        let chart = if let Some(src) = self.attr(el, "src")? {
            xml::parse(&self.resource(&src)?)?
        } else if let Some(content) = content {
            if content.has("expr") {
                let text = self.value(content)?;
                xml::parse(text.as_str().ok_or("the content is not a document")?)?
            } else {
                content
                    .find("scxml")
                    .ok_or("the content is not a document")?
                    .clone()
            }
        } else {
            return Err("nothing to invoke".to_owned());
        };
        let args = match self.params(el)? {
            Value::Object(map) => map,
            _ => Map::new(),
        };
        let child = Session::create(
            chart,
            &self.directory,
            self.http.clone(),
            Some(id.clone()),
            args,
            self.logs.clone(),
        )?;
        let machine = child.machine();
        self.st().invokes.push(Invoked {
            id: id.clone(),
            parent: parent.uid,
            el: el.clone(),
            session: child,
        });
        let done_id = id.clone();
        enq.spawn(
            Child::machine(id, move |_: &()| machine.clone())
                .on_done(move |output: Value| {
                    Ev(Arc::new(json!({
                        "type": format!("done.invoke.{done_id}"),
                        "invokeid": done_id,
                        "data": output,
                    })))
                })
                .listen::<ToParent>(|message| Some(message.0.clone())),
        );
        Ok(())
    }

    fn foreach(self: &Arc<Self>, el: &El, enq: Enq) -> Result<(), String> {
        let Value::Array(values) = self.js.value(el.get("array").unwrap_or(""))? else {
            return Err("Expected an array".to_owned());
        };
        for (index, value) in values.into_iter().enumerate() {
            for (name, item) in [(el.get("item"), value), (el.get("index"), json!(index))] {
                if let Some(name) = name {
                    if !is_identifier(name) {
                        return Err(format!("Invalid variable {name}"));
                    }
                    self.js.set(name, &item)?;
                }
            }
            self.actions(&el.children, enq, true)?;
        }
        Ok(())
    }

    fn action(self: &Arc<Self>, el: &Arc<El>, enq: Enq) -> Result<(), String> {
        match el.tag.as_str() {
            "assign" => self.assign(el),
            "script" => match el.get("src") {
                Some(src) => self.js.run(&self.resource(src)?),
                None => self.js.run(&el.text),
            },
            "raise" => {
                enq.raise(Ev(Arc::new(json!({
                    "type": el.get("event"), "kind": "internal",
                }))));
                Ok(())
            }
            "send" => self.send(el, enq),
            "cancel" => {
                if let Some(id) = self.attr(el, "sendid")? {
                    enq.cancel(id);
                }
                Ok(())
            }
            "log" => self.log(el),
            "if" => {
                for (cond, body) in branches(el) {
                    let take = match cond {
                        Some(cond) => self.js.truthy(cond)?,
                        None => true,
                    };
                    if take {
                        self.actions(&body, enq, true)?;
                        break;
                    }
                }
                Ok(())
            }
            "foreach" => self.foreach(el, enq),
            other => panic!("Unsupported executable content: {other}"),
        }
    }

    /// Runs a block. A failing action raises `error.execution` and ends the
    /// block, unless `propagate` leaves that to the enclosing block.
    fn actions(
        self: &Arc<Self>,
        actions: &[Arc<El>],
        enq: Enq,
        propagate: bool,
    ) -> Result<(), String> {
        for el in actions {
            if let Err(reason) = self.action(el, enq) {
                if propagate {
                    return Err(reason);
                }
                let sendid = match el.get("idlocation") {
                    Some(location) => self
                        .js
                        .value(location)
                        .ok()
                        .and_then(|v| v.as_str().map(str::to_owned)),
                    None => el.get("id").map(str::to_owned),
                };
                enq.raise(error_event(el, &reason, sendid));
                break;
            }
        }
        Ok(())
    }

    fn log(&self, el: &El) -> Result<(), String> {
        let value = match el.get("expr") {
            Some(expr) if !expr.trim().is_empty() => self.js.value(expr)?,
            _ => Value::Null,
        };
        self.logs.lock().unwrap_or_else(|p| p.into_inner()).push((
            self.invoke_id.clone(),
            el.get("label").map(str::to_owned),
            value,
        ));
        Ok(())
    }

    // --- Building the machine --------------------------------------------

    /// A state that only passes through, to run a transition's actions
    /// between the exits and the entries.
    fn bridge(&self, parent: &El, transition: &Arc<El>) -> String {
        let name = format!("$step{}", self.next_id());
        self.st()
            .transient
            .entry(parent.uid)
            .or_default()
            .push((name.clone(), transition.clone()));
        name
    }

    /// What taking `el` from `source` does, apart from its guard.
    fn plan(self: &Arc<Self>, source: &Arc<El>, el: &Arc<El>) -> Result<Plan, String> {
        let only_assigns = el.find("assign").is_some()
            && el
                .children
                .iter()
                .all(|a| a.tag == "assign" || a.tag == "log");
        let update = only_assigns.then(|| el.clone());
        if el.get("target").is_none() {
            return Ok(match update {
                Some(update) => Plan::Go {
                    targets: Vec::new(),
                    reenter: false,
                    update: Some(update),
                },
                None => Plan::Run,
            });
        }
        let destinations: Vec<Arc<El>> = el
            .get("target")
            .unwrap_or("")
            .split_whitespace()
            .map(|name| {
                self.by_id
                    .get(name)
                    .cloned()
                    .ok_or_else(|| format!("no state `{name}`"))
            })
            .collect::<Result<_, _>>()?;
        let is_root = |e: &Arc<El>| e.uid == self.root.uid;
        // An internal transition stays inside a compound source only when
        // every target is below it. Otherwise it exits to a compound ancestor.
        let mut parent = if el.get("type") == Some("internal") || is_root(source) {
            source.clone()
        } else {
            self.parents[&source.uid].clone()
        };
        while !is_root(&parent)
            && (parent.tag == "parallel"
                || !destinations
                    .iter()
                    .all(|t| t.uid != parent.uid && self.contains(&parent, t)))
        {
            parent = self.parents[&parent.uid].clone();
        }
        let cross_parallel = parent.uid != source.uid
            && self
                .parents
                .get(&source.uid)
                .is_some_and(|p| p.tag == "parallel")
            && destinations.iter().all(|t| self.contains(source, t));
        if cross_parallel || (!el.children.is_empty() && update.is_none()) {
            return Ok(Plan::Go {
                targets: vec![format!("#{}", self.bridge(&parent, el))],
                reenter: false,
                update: None,
            });
        }
        Ok(Plan::Go {
            targets: self.targets(el)?,
            reenter: parent.uid != source.uid,
            update,
        })
    }

    fn select(
        self: &Arc<Self>,
        source: &Arc<El>,
        transitions: Vec<Arc<El>>,
    ) -> Result<impl Fn(Option<&Ev>, Enq) -> Option<Transition<()>> + Send + Sync + 'static, String>
    {
        let plans: Vec<Plan> = transitions
            .iter()
            .map(|el| self.plan(source, el))
            .collect::<Result<_, _>>()?;
        let this = self.clone();
        Ok(move |event: Option<&Ev>, enq: Enq| {
            if let Some(event) = event {
                if !this.bind(event, enq) {
                    return None;
                }
            }
            let name = this.st().event_name.clone();
            for (el, plan) in transitions.iter().zip(&plans) {
                if let Some(descriptors) = el.get("event") {
                    let fits = descriptors.split_whitespace().any(|d| {
                        let prefix = d.strip_suffix(".*").unwrap_or(d);
                        d == "*"
                            || name == d
                            || name
                                .strip_prefix(prefix)
                                .is_some_and(|rest| rest.starts_with('.'))
                    });
                    if !fits {
                        continue;
                    }
                }
                if let Some(cond) = el.get("cond") {
                    match this.js.truthy(cond) {
                        Ok(true) => {}
                        Ok(false) => continue,
                        Err(reason) => {
                            enq.raise(error_event(el, &reason, None));
                            continue;
                        }
                    }
                }
                return Some(match plan {
                    Plan::Run => {
                        this.actions(&el.children, enq, false).ok();
                        Transition::stay()
                    }
                    Plan::Go {
                        targets,
                        reenter,
                        update,
                    } => {
                        let mut transition = if targets.is_empty() {
                            Transition::stay()
                        } else {
                            Transition::to_all(targets.iter().cloned())
                        };
                        if *reenter {
                            transition = transition.reenter();
                        }
                        if let Some(update) = update {
                            // Assignments run in transition order after
                            // every exit, also across parallel regions.
                            let this = this.clone();
                            let update = update.clone();
                            transition = transition.after_exit(move |_| {
                                for action in &update.children {
                                    let _ = if action.tag == "log" {
                                        this.log(action)
                                    } else {
                                        this.assign(action)
                                    };
                                }
                            });
                        }
                        transition
                    }
                });
            }
            None
        })
    }

    fn initialize(&self, state: &El, enq: Enq) {
        if !self.st().started.insert(state.uid) {
            return;
        }
        for model in state.all("datamodel") {
            for el in model.all("data") {
                let result = self.assign(el).and_then(|()| {
                    match el.get("id").and_then(|id| Some((id, self.params.get(id)?))) {
                        Some((id, value)) => self.js.set(id, value),
                        None => Ok(()),
                    }
                });
                if let Err(reason) = result {
                    enq.raise(error_event(el, &reason, None));
                }
            }
        }
    }

    fn enter(self: &Arc<Self>, el: &Arc<El>, enq: Enq) {
        if el.uid == self.root.uid {
            if el.get("binding") != Some("late") {
                for state in el.states() {
                    self.initialize(&state, enq);
                }
            } else {
                self.initialize(el, enq);
            }
            let scripts: Vec<Arc<El>> = el.all("script").cloned().collect();
            self.actions(&scripts, enq, false).ok();
        } else {
            self.initialize(el, enq);
        }
        let id = json!(el.get("id"));
        let _ = self.js.run(&format!("activeStates.add({id})"));
        for block in el.all("onentry") {
            self.actions(&block.children, enq, false).ok();
        }
        for inv in el.all("invoke") {
            if let Err(reason) = self.invoke(inv, el, enq) {
                enq.raise(error_event(inv, &reason, None));
            }
        }
        if let Some(done) = el.find("donedata") {
            let output = match self.payload(done) {
                Ok(output) => output,
                Err(reason) => {
                    enq.raise(error_event(done, &reason, None));
                    Value::Null
                }
            };
            self.st()
                .outputs
                .insert(el.get("id").unwrap_or("").to_owned(), output);
        }
    }

    fn leave(self: &Arc<Self>, el: &Arc<El>, enq: Enq) {
        for block in el.all("onexit") {
            self.actions(&block.children, enq, false).ok();
        }
        let id = json!(el.get("id"));
        let _ = self.js.run(&format!("activeStates.delete({id})"));
        let mut st = self.st();
        if el.uid == self.root.uid {
            st.finished = true;
        }
        let (gone, kept): (Vec<Invoked>, Vec<Invoked>) = std::mem::take(&mut st.invokes)
            .into_iter()
            .partition(|i| i.parent == el.uid);
        st.invokes = kept;
        drop(st);
        for invoked in gone {
            // Keep a `done.invoke` that is already queued behind the
            // child's last send.
            if !invoked.session.st().finished {
                enq.send_to(invoked.id.clone(), Ev::named("$cancel"));
                enq.stop(invoked.id);
            }
        }
    }

    fn state(self: &Arc<Self>, el: &Arc<El>, mut b: Builder) -> Result<Builder, String> {
        let is_root = el.uid == self.root.uid;
        if !is_root {
            b = b.id(el.get("id").unwrap_or(""));
        }
        match el.tag.as_str() {
            "parallel" => b = b.parallel(),
            "final" => b = b.final_state(),
            _ => {}
        }
        let (this, state) = (self.clone(), el.clone());
        b = b.entry(move |_, enq| this.enter(&state, enq));
        let (this, state) = (self.clone(), el.clone());
        b = b.exit(move |_, enq| this.leave(&state, enq));

        let children: Vec<Arc<El>> = el
            .children
            .iter()
            .filter(|c| c.is_state())
            .cloned()
            .collect();
        let mut failure = None;
        for child in &children {
            let name = key(child.get("id").unwrap_or(""));
            if child.tag == "history" {
                let default = child
                    .find("transition")
                    .ok_or("a history state needs a default transition")?;
                let targets = self.targets(default)?;
                let target = if default.children.is_empty() && targets.len() == 1 {
                    targets[0].clone()
                } else {
                    format!("#{}", self.bridge(el, default))
                };
                b = if child.get("type") == Some("deep") {
                    b.deep_history(name, target)
                } else {
                    b.history(name, target)
                };
            } else {
                b = b.state(name, |s| match self.state(child, s) {
                    Ok(s) => s,
                    Err(reason) => {
                        failure = Some(reason);
                        Machine::<(), Ev>::builder("failed", ())
                    }
                });
            }
        }
        if let Some(reason) = failure {
            return Err(reason);
        }
        if !children.is_empty() && el.tag != "parallel" {
            let initial = el
                .find("initial")
                .and_then(|i| i.find("transition"))
                .cloned();
            let first = || {
                children
                    .iter()
                    .find(|c| c.tag != "history")
                    .and_then(|c| c.get("id"))
                    .unwrap_or("")
                    .to_owned()
            };
            b = match initial {
                Some(transition) => {
                    let name = transition.get("target").unwrap_or("");
                    let child = children
                        .iter()
                        .any(|c| c.get("id") == Some(name) && c.tag != "history");
                    if transition.children.is_empty() && child {
                        b.initial(key(name))
                    } else {
                        b.initial(self.bridge(el, &transition))
                    }
                }
                None => {
                    let name = el.get("initial").map(str::to_owned).unwrap_or_else(first);
                    if children
                        .iter()
                        .any(|c| c.get("id") == Some(&name) && c.tag != "history")
                    {
                        b.initial(key(&name))
                    } else {
                        let transition = Arc::new(El {
                            uid: usize::MAX - self.next_id(),
                            tag: "transition".to_owned(),
                            attrs: vec![("target".to_owned(), name)],
                            text: String::new(),
                            children: Vec::new(),
                        });
                        b.initial(self.bridge(el, &transition))
                    }
                }
            };
        }
        let transitions: Vec<Arc<El>> = el.all("transition").cloned().collect();
        let (events, always): (Vec<_>, Vec<_>) =
            transitions.into_iter().partition(|t| t.has("event"));
        if !always.is_empty() {
            let choose = self.select(el, always)?;
            b = b.always_with(move |_, enq| choose(None, enq));
        }
        if !events.is_empty() {
            let choose = self.select(el, events)?;
            b = b.on_with("*", move |_, event: &Ev, enq| choose(Some(event), enq));
        }
        let bridges = self.st().transient.remove(&el.uid).unwrap_or_default();
        for (name, transition) in bridges {
            let targets = self.targets(&transition)?;
            let this = self.clone();
            b = b.state(name.clone(), move |s| {
                s.id(name)
                    .entry(move |_, enq| {
                        this.actions(&transition.children, enq, false).ok();
                    })
                    .always(Transition::to_all(targets))
            });
        }
        Ok(b)
    }
}

enum Plan {
    /// No target: run the actions where the transition is chosen.
    Run,
    Go {
        targets: Vec<String>,
        reenter: bool,
        /// A transition whose assignments run after the exits.
        update: Option<Arc<El>>,
    },
}
