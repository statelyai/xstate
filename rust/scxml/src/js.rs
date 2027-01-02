//! One ECMAScript datamodel, on its own thread because the engine's values
//! cannot move between threads.

use std::sync::mpsc::{channel, Sender};
use std::sync::Mutex;

use boa_engine::{Context, Source};
use serde_json::Value;

enum Request {
    /// Run statements.
    Run(String),
    /// Evaluate an expression and return its value as JSON.
    Value(String),
}

type Reply = Sender<Result<Value, String>>;

pub struct Js {
    requests: Mutex<Sender<(Request, Reply)>>,
}

impl Js {
    pub fn new() -> Self {
        let (requests, inbox) = channel::<(Request, Reply)>();
        std::thread::Builder::new()
            .stack_size(16 * 1024 * 1024)
            .spawn(move || {
                let mut context = Context::default();
                context
                    .runtime_limits_mut()
                    .set_loop_iteration_limit(1_000_000);
                for (request, reply) in inbox {
                    let result = match request {
                        Request::Run(code) => context
                            .eval(Source::from_bytes(&code))
                            .map(|_| Value::Null)
                            .map_err(|e| e.to_string()),
                        Request::Value(expr) => {
                            let code = format!("JSON.stringify(({expr}\n))");
                            match context.eval(Source::from_bytes(&code)) {
                                Err(e) => Err(e.to_string()),
                                Ok(value) => match value.as_string() {
                                    Some(text) => {
                                        serde_json::from_str(&text.to_std_string_escaped())
                                            .map_err(|e| e.to_string())
                                    }
                                    // `undefined`, or a function.
                                    None => Ok(Value::Null),
                                },
                            }
                        }
                    };
                    let _ = reply.send(result);
                }
            })
            .expect("a thread for the datamodel");
        Self {
            requests: Mutex::new(requests),
        }
    }

    fn ask(&self, request: Request) -> Result<Value, String> {
        let (reply, result) = channel();
        self.requests
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .send((request, reply))
            .map_err(|_| "the datamodel stopped".to_owned())?;
        result
            .recv()
            .map_err(|_| "the datamodel stopped".to_owned())?
    }

    pub fn run(&self, code: &str) -> Result<(), String> {
        self.ask(Request::Run(code.to_owned())).map(|_| ())
    }

    pub fn value(&self, expr: &str) -> Result<Value, String> {
        let expr = expr.trim();
        let expr = expr.strip_suffix(';').unwrap_or(expr);
        self.ask(Request::Value(expr.to_owned()))
    }

    pub fn truthy(&self, expr: &str) -> Result<bool, String> {
        Ok(self.value(&format!("Boolean({expr}\n)"))? == Value::Bool(true))
    }

    pub fn set(&self, name: &str, value: &Value) -> Result<(), String> {
        self.run(&format!("var {name} = {value};"))
    }
}
