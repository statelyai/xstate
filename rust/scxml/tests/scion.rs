//! Replays the pinned SCION charts, which include the W3C ECMAScript tests.
//!
//! Set `SCXML_TESTS` to the `test` directory of
//! `@scion-scxml/test-framework@2.0.16` (see `python/tests/upstream/fetch.sh`).
//! Charts listed in `tests/known-failures.txt` are expected to fail.

use std::collections::BTreeMap;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::mpsc::channel;
use std::sync::Arc;
use std::time::Duration;

use serde_json::Value;
use xstate::{Actor, ActorOptions, SimulatedClock, StateValue, Status};
use xstate_scxml_tests::{leaves, xml, Ev, Http, Session, HTTP};

type Logs = Vec<(Option<String>, Option<String>, Value)>;

/// A Basic HTTP processor that takes one message at a time on loopback.
fn http() -> Http {
    let listener = TcpListener::bind("127.0.0.1:0").expect("a loopback port");
    let location = format!("http://{}/", listener.local_addr().unwrap());
    let here = location.clone();
    Http {
        location,
        exchange: Arc::new(move |target, event| {
            if target != here {
                return Err(format!("Unknown target {target}"));
            }
            let body = format!("_scxmleventname={event}");
            let mut client =
                TcpStream::connect(listener.local_addr().unwrap()).map_err(|e| e.to_string())?;
            write!(
                client,
                "POST / HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/x-www-form-urlencoded\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            )
            .map_err(|e| e.to_string())?;
            let (mut server, _) = listener.accept().map_err(|e| e.to_string())?;
            let mut request = Vec::new();
            let mut buffer = [0; 1024];
            let received = loop {
                let n = server.read(&mut buffer).map_err(|e| e.to_string())?;
                request.extend_from_slice(&buffer[..n]);
                let text = String::from_utf8_lossy(&request).into_owned();
                if let Some((head, body)) = text.split_once("\r\n\r\n") {
                    let length: usize = head
                        .lines()
                        .find_map(|l| {
                            l.to_ascii_lowercase()
                                .strip_prefix("content-length:")
                                .map(|v| v.trim().parse().unwrap_or(0))
                        })
                        .unwrap_or(0);
                    if body.len() >= length {
                        break body
                            .split('&')
                            .find_map(|pair| pair.strip_prefix("_scxmleventname="))
                            .unwrap_or("")
                            .to_owned();
                    }
                }
                if n == 0 {
                    return Err("the request ended early".to_owned());
                }
            };
            server
                .write_all(b"HTTP/1.1 204 No Content\r\n\r\n")
                .map_err(|e| e.to_string())?;
            Ok(received)
        }),
    }
}

fn sorted(mut names: Vec<String>) -> Vec<String> {
    names.sort();
    names
}

fn names(value: &Value) -> Vec<String> {
    sorted(
        value
            .as_array()
            .map(|list| {
                list.iter()
                    .filter_map(|v| v.as_str().map(str::to_owned))
                    .collect()
            })
            .unwrap_or_default(),
    )
}

fn manual(case: &str, logs: &Logs) -> Result<(), String> {
    let check = |ok: bool| {
        if ok {
            Ok(())
        } else {
            Err(format!("logs {logs:?}"))
        }
    };
    match case {
        "w3c-ecma/test230.txml" => {
            let pick = |child: bool| -> Vec<_> {
                logs.iter()
                    .filter(|l| l.0.is_some() == child)
                    .map(|l| (l.1.clone(), l.2.clone()))
                    .collect()
            };
            check(pick(false).len() == 7 && pick(false) == pick(true))
        }
        "w3c-ecma/test250.txml" => {
            let child: Vec<_> = logs
                .iter()
                .filter(|l| l.0.is_some())
                .map(|l| l.2.clone())
                .collect();
            check(child == ["Exiting sub01", "Exiting sub0"])
        }
        "w3c-ecma/test307.txml" => check(
            logs.len() == 4
                && logs[0].2 == logs[2].2
                && logs[0].2.is_null()
                && [1, 3].iter().all(|&i| {
                    logs[i]
                        .1
                        .as_deref()
                        .unwrap_or("")
                        .to_lowercase()
                        .contains("no error")
                }),
        ),
        _ => Err(format!("Missing manual assertions for {case}")),
    }
}

fn run(case: &str, path: &Path) -> Result<(), String> {
    let text = std::fs::read_to_string(path).map_err(|e| e.to_string())?;
    let mut trace: Value = serde_json::from_str(&text).map_err(|e| e.to_string())?;
    if case == "more-parallel/test10" || case == "more-parallel/test10b" {
        trace = trace["legacySemantics"].clone();
    }
    let source =
        std::fs::read_to_string(path.with_extension("scxml")).map_err(|e| e.to_string())?;
    let server = source.contains(HTTP).then(http);
    let (session, machine) = Session::new(xml::parse(&source)?, path.parent().unwrap(), server)?;
    let clock = SimulatedClock::new();
    let actor = Actor::with_options(machine, ActorOptions::new().clock(clock.clone())).start();
    clock.advance(Duration::ZERO);

    let w3c = case.starts_with("w3c-ecma/");
    let config = || sorted(leaves(actor.snapshot().value()));
    let done = || actor.snapshot().status() == Status::Done;
    if !w3c {
        let expected = names(&trace["initialConfiguration"]);
        if config() != expected {
            return Err(format!("initially {:?}, expected {expected:?}", config()));
        }
    }
    let empty = Vec::new();
    let events = trace["events"].as_array().unwrap_or(&empty);
    for (index, step) in events.iter().enumerate() {
        clock.advance(Duration::from_millis(step["after"].as_u64().unwrap_or(0)));
        let name = step["event"]["name"].as_str().unwrap_or("");
        if !done() {
            actor.send(Ev::named(name));
            clock.advance(Duration::ZERO);
        }
        if !w3c || !done() {
            let expected = names(&step["nextConfiguration"]);
            if config() != expected {
                return Err(format!(
                    "after event {index} `{name}`: {:?}, expected {expected:?}, logs {:?}",
                    config(),
                    session.logs.lock().unwrap()
                ));
            }
        }
    }
    if w3c {
        if events.is_empty() && !done() {
            // These charts drive themselves with timers.
            clock.advance(Duration::from_millis(30_000));
        }
        if !done() {
            return Err(format!("not done, in {:?}", config()));
        }
        let logs = session.logs.lock().unwrap().clone();
        match actor.snapshot().value() {
            StateValue::Atomic(name) if name == "pass" => {}
            StateValue::Atomic(name) if name == "final" => manual(case, &logs)?,
            other => return Err(format!("ended in {other:?}, logs {logs:?}")),
        }
    }
    Ok(())
}

#[test]
fn scion() {
    let Ok(root) = std::env::var("SCXML_TESTS") else {
        eprintln!("skipped: set SCXML_TESTS to the SCION test directory");
        return;
    };
    let root = PathBuf::from(root);
    let mut cases = BTreeMap::new();
    for dir in std::fs::read_dir(&root).expect("the SCION test directory") {
        let dir = dir.unwrap().path();
        if !dir.is_dir() {
            continue;
        }
        for file in std::fs::read_dir(&dir).unwrap() {
            let file = file.unwrap().path();
            if file.extension().is_some_and(|e| e == "json")
                && file.with_extension("scxml").exists()
            {
                let name = format!(
                    "{}/{}",
                    dir.file_name().unwrap().to_string_lossy(),
                    file.file_stem().unwrap().to_string_lossy()
                );
                cases.insert(name, file);
            }
        }
    }
    assert_eq!(cases.len(), 316, "the pinned corpus has 316 charts");
    let only = std::env::var("SCXML_ONLY").ok();

    let known: BTreeMap<String, String> = include_str!("known-failures.txt")
        .lines()
        .filter(|l| !l.trim().is_empty() && !l.starts_with('#'))
        .map(|l| {
            let (name, why) = l.split_once(char::is_whitespace).unwrap_or((l, ""));
            (name.to_owned(), why.trim().to_owned())
        })
        .collect();

    let mut failed = BTreeMap::new();
    let mut ran = 0;
    for (name, path) in &cases {
        if only.as_ref().is_some_and(|o| !name.contains(o.as_str())) {
            continue;
        }
        ran += 1;
        let (tx, rx) = channel();
        let (case, file) = (name.clone(), path.clone());
        std::thread::Builder::new()
            .stack_size(32 * 1024 * 1024)
            .spawn(move || {
                let result = std::panic::catch_unwind(|| run(&case, &file))
                    .unwrap_or_else(|_| Err("panicked".to_owned()));
                let _ = tx.send(result);
            })
            .unwrap();
        match rx.recv_timeout(Duration::from_secs(20)) {
            Ok(Ok(())) => {}
            Ok(Err(reason)) => {
                failed.insert(name.clone(), reason);
            }
            Err(_) => {
                failed.insert(name.clone(), "did not finish in 20 s".to_owned());
            }
        }
    }
    for (name, reason) in &failed {
        let reason: String = reason.chars().take(300).collect();
        eprintln!("FAIL {name}: {reason}");
    }
    eprintln!("{} of {ran} charts pass", ran - failed.len());
    assert!(ran > 0, "SCXML_ONLY selects no chart");
    let selected = |name: &&String| only.as_ref().is_none_or(|o| name.contains(o.as_str()));
    let unexpected: Vec<_> = failed.keys().filter(|n| !known.contains_key(*n)).collect();
    let fixed: Vec<_> = known
        .keys()
        .filter(selected)
        .filter(|n| !failed.contains_key(*n))
        .collect();
    assert!(
        unexpected.is_empty(),
        "charts that should pass: {unexpected:?}"
    );
    assert!(
        fixed.is_empty(),
        "remove from known-failures.txt: {fixed:?}"
    );
}
