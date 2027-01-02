//! A machine drawn as a Mermaid state diagram.

#[cfg(not(feature = "std"))]
#[allow(unused_imports)]
use alloc::{
    borrow::ToOwned,
    boxed::Box,
    format,
    string::{String, ToString},
    vec,
    vec::Vec,
};

use core::fmt::Write;

use crate::machine::{Handler, Machine, Node, NodeKind};

impl<C, E, O> Machine<C, E, O> {
    /// The machine as a [Mermaid state diagram](https://mermaid.js.org/syntax/stateDiagram.html),
    /// to paste into documentation or a pull request.
    ///
    /// Every state is drawn, with its initial state, and every transition
    /// whose target the machine knows: one written as a target, on an
    /// event, after a delay, eventless, or on completion. That is every
    /// transition of a machine read from JSON. A transition function
    /// written in Rust decides its target when it runs, so a state that
    /// has any gets a note naming their events instead of arrows. Transitions of
    /// the machine itself, which apply in every state, are left out.
    ///
    /// ```
    /// use xstate::{EventType, Machine};
    ///
    /// #[derive(EventType)]
    /// enum Event {
    ///     Toggle,
    /// }
    ///
    /// let machine = Machine::<(), Event>::builder("toggle", ())
    ///     .initial("off")
    ///     .state("off", |s| s.on(Event::TOGGLE, "on"))
    ///     .state("on", |s| s.on(Event::TOGGLE, "off"))
    ///     .build()?;
    ///
    /// assert_eq!(
    ///     machine.to_mermaid(),
    ///     "stateDiagram-v2
    ///     state \"off\" as s1
    ///     state \"on\" as s2
    ///     [*] --> s1
    ///     s1 --> s2: Toggle
    ///     s2 --> s1: Toggle
    /// "
    /// );
    /// # Ok::<(), xstate::BuildError>(())
    /// ```
    pub fn to_mermaid(&self) -> String {
        let nodes = &self.inner.nodes;
        let mut out = String::from("stateDiagram-v2\n");
        declare(nodes, 0, 1, &mut out);
        for (index, node) in nodes.iter().enumerate() {
            // The machine itself is not a box an arrow can leave.
            if index == 0 || node.waiting_for.is_some() {
                continue;
            }
            let mut in_code = Vec::new();
            let mut edge = |handler: &Handler<C, E>, label: String| match handler {
                Handler::Forbidden => {}
                Handler::Dynamic(_) => in_code.push(label),
                Handler::Static { targets, .. } => {
                    // A transition without a target stays in its state.
                    let stay = [index];
                    let targets = if targets.is_empty() {
                        &stay[..]
                    } else {
                        targets
                    };
                    for &target in targets {
                        // A region waits at a join in a state of its own,
                        // which the diagram leaves out.
                        let target = nodes[target].waiting_for.unwrap_or(target);
                        let _ = write!(out, "    s{index} --> s{target}");
                        if !label.is_empty() {
                            let _ = write!(out, ": {}", text(&label));
                        }
                        out.push('\n');
                    }
                }
            };
            for (event, handler) in &node.on {
                edge(handler, event.clone());
            }
            for handler in &node.always {
                edge(handler, String::new());
            }
            for (delay, handler) in &node.after {
                edge(handler, format!("after {delay:?}"));
            }
            if let Some(handler) = &node.on_done {
                edge(handler, "done".into());
            }
            // Where the transition functions of a machine read from JSON lead.
            for (label, targets) in &node.drawn {
                edge(
                    &Handler::Static {
                        targets: targets.clone(),
                        context: None,
                        reenter: false,
                        update: None,
                    },
                    label.clone(),
                );
            }
            for &target in &node.history_default {
                let _ = writeln!(out, "    s{index} --> s{target}");
            }
            in_code.retain(|label| !node.read.contains(label));
            if !in_code.is_empty() {
                let events = in_code
                    .iter()
                    .map(|e| if e.is_empty() { "always" } else { e })
                    .collect::<Vec<_>>()
                    .join(", ");
                let _ = writeln!(
                    out,
                    "    note right of s{index}: In code: {}",
                    text(&events)
                );
            }
        }
        out
    }
}

/// Writes the states inside `parent`, each with the states inside it.
fn declare<C, E>(nodes: &[Node<C, E>], parent: usize, depth: usize, out: &mut String) {
    let pad = "    ".repeat(depth);
    let shown = |&&child: &&usize| nodes[child].waiting_for.is_none();
    let mut first = true;
    for &child in nodes[parent].children.iter().filter(shown) {
        let node = &nodes[child];
        // The regions of a parallel state are drawn side by side.
        if nodes[parent].kind == NodeKind::Parallel && !first {
            let _ = writeln!(out, "{pad}--");
        }
        first = false;
        let name = match node.kind {
            NodeKind::History { deep: false } => "H".to_owned(),
            NodeKind::History { deep: true } => "H*".to_owned(),
            _ => text(&node.key).replace('"', "'"),
        };
        if node.kind == NodeKind::Join {
            let _ = writeln!(out, "{pad}state s{child} <<join>>");
        } else if node
            .children
            .iter()
            .any(|c| nodes[*c].waiting_for.is_none())
        {
            let _ = writeln!(out, "{pad}state \"{name}\" as s{child} {{");
            declare(nodes, child, depth + 1, out);
            let _ = writeln!(out, "{pad}}}");
        } else {
            let _ = writeln!(out, "{pad}state \"{name}\" as s{child}");
        }
    }
    if let Some(initial) = nodes[parent].initial {
        let _ = writeln!(out, "{pad}[*] --> s{initial}");
    }
    for &child in nodes[parent].children.iter().filter(shown) {
        if nodes[child].kind == NodeKind::Final {
            let _ = writeln!(out, "{pad}s{child} --> [*]");
        }
    }
}

/// A label on one line.
fn text(label: &str) -> String {
    label.replace(['\n', '\r'], " ")
}
