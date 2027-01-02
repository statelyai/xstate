//! An owned copy of an SCXML document, without namespaces.

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;

use serde_json::{json, Value};

pub const STATES: [&str; 4] = ["state", "parallel", "final", "history"];

static NEXT: AtomicUsize = AtomicUsize::new(0);

#[derive(Debug)]
pub struct El {
    /// Tells this element from any other, in any document.
    pub uid: usize,
    pub tag: String,
    pub attrs: Vec<(String, String)>,
    /// The text directly inside the element.
    pub text: String,
    pub children: Vec<Arc<El>>,
}

impl El {
    pub fn get(&self, name: &str) -> Option<&str> {
        self.attrs
            .iter()
            .find(|(key, _)| key == name)
            .map(|(_, value)| value.as_str())
    }

    pub fn has(&self, name: &str) -> bool {
        self.get(name).is_some()
    }

    pub fn is_state(&self) -> bool {
        STATES.contains(&self.tag.as_str())
    }

    pub fn all<'a>(&'a self, tag: &'a str) -> impl Iterator<Item = &'a Arc<El>> {
        self.children.iter().filter(move |child| child.tag == tag)
    }

    pub fn find(&self, tag: &str) -> Option<&Arc<El>> {
        self.children.iter().find(|child| child.tag == tag)
    }

    /// The states of this document from here down, parents first. Invoked
    /// documents are not included.
    pub fn states(self: &Arc<Self>) -> Vec<Arc<El>> {
        let mut out = vec![self.clone()];
        for child in &self.children {
            if child.is_state() {
                out.extend(child.states());
            }
        }
        out
    }

    /// The element as a value the datamodel can hold.
    pub fn to_value(&self) -> Value {
        let attrs: serde_json::Map<String, Value> = self
            .attrs
            .iter()
            .map(|(key, value)| (key.clone(), json!(value)))
            .collect();
        json!({
            "$tag": self.tag,
            "attrs": attrs,
            "children": self.children.iter().map(|c| c.to_value()).collect::<Vec<_>>(),
        })
    }

    pub fn to_xml(&self) -> String {
        let mut out = format!("<{}", self.tag);
        for (key, value) in &self.attrs {
            out.push_str(&format!(" {key}=\"{}\"", escape(value)));
        }
        out.push('>');
        out.push_str(&escape(&self.text));
        for child in &self.children {
            out.push_str(&child.to_xml());
        }
        out.push_str(&format!("</{}>", self.tag));
        out
    }
}

fn escape(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

pub fn parse(text: &str) -> Result<Arc<El>, String> {
    let options = roxmltree::ParsingOptions {
        allow_dtd: true,
        ..Default::default()
    };
    let doc = roxmltree::Document::parse_with_options(text, options).map_err(|e| e.to_string())?;
    let mut anonymous = 0;
    Ok(convert(doc.root_element(), true, &mut anonymous))
}

fn convert(node: roxmltree::Node<'_, '_>, root: bool, anonymous: &mut usize) -> Arc<El> {
    let tag = node.tag_name().name().to_owned();
    let mut attrs: Vec<(String, String)> = node
        .attributes()
        .map(|a| (a.name().to_owned(), a.value().to_owned()))
        .collect();
    if !root && STATES.contains(&tag.as_str()) && !attrs.iter().any(|(key, _)| key == "id") {
        attrs.push(("id".to_owned(), format!("anonymous-{anonymous}")));
        *anonymous += 1;
    }
    let mut text = String::new();
    let mut children = Vec::new();
    for child in node.children() {
        if child.is_element() {
            // A nested document numbers its own states.
            let nested = child.tag_name().name() == "scxml";
            let mut own = 0;
            children.push(convert(
                child,
                nested,
                if nested { &mut own } else { anonymous },
            ));
        } else if child.is_text() {
            text.push_str(child.text().unwrap_or(""));
        }
    }
    Arc::new(El {
        uid: NEXT.fetch_add(1, Ordering::Relaxed),
        tag,
        attrs,
        text,
        children,
    })
}
