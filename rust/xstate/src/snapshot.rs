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

use alloc::collections::{BTreeMap, BTreeSet};
use alloc::sync::Arc;
use core::fmt;

/// Saves and loads a shared value as the value itself.
#[cfg(feature = "serde")]
mod shared {
    use alloc::sync::Arc;

    use serde::{Deserialize, Deserializer, Serialize, Serializer};

    pub fn serialize<T: Serialize, S: Serializer>(
        value: &Arc<T>,
        serializer: S,
    ) -> Result<S::Ok, S::Error> {
        T::serialize(value, serializer)
    }

    pub fn deserialize<'de, T: Deserialize<'de>, D: Deserializer<'de>>(
        deserializer: D,
    ) -> Result<Arc<T>, D::Error> {
        T::deserialize(deserializer).map(Arc::new)
    }
}

#[cfg(feature = "serde")]
fn no_tags(tags: &Arc<BTreeSet<String>>) -> bool {
    tags.is_empty()
}

/// Which states are active.
///
/// It has the same shape as XState's state value: `"idle"` for a single
/// active state, and a map such as `{ "playing": "paused" }` for nested or
/// parallel states.
#[derive(Clone, Debug, PartialEq, Eq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
#[cfg_attr(feature = "serde", serde(untagged))]
pub enum StateValue {
    /// One active child state that has no children of its own.
    Atomic(String),
    /// Active child states by key. A parallel state lists all its regions.
    Compound(BTreeMap<String, StateValue>),
}

impl StateValue {
    /// Whether the state at `path` is active. `path` is a dot-separated list
    /// of state keys from the root, such as `"playing.paused"`.
    pub fn matches(&self, path: impl AsRef<str>) -> bool {
        let keys: Vec<&str> = crate::machine::segments(path.as_ref()).collect();
        self.matches_keys(&keys)
    }

    fn matches_keys(&self, keys: &[&str]) -> bool {
        let Some((first, rest)) = keys.split_first() else {
            return true;
        };
        match self {
            Self::Atomic(key) => rest.is_empty() && key == first,
            Self::Compound(map) => map.get(*first).is_some_and(|v| v.matches_keys(rest)),
        }
    }
}

impl fmt::Display for StateValue {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Atomic(key) => f.write_str(key),
            Self::Compound(map) => {
                f.write_str("{")?;
                for (i, (key, value)) in map.iter().enumerate() {
                    if i > 0 {
                        f.write_str(", ")?;
                    }
                    write!(f, "{key}: {value}")?;
                }
                f.write_str("}")
            }
        }
    }
}

impl From<&str> for StateValue {
    fn from(key: &str) -> Self {
        Self::Atomic(key.to_owned())
    }
}

/// Whether an actor can still receive events.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
#[cfg_attr(feature = "serde", serde(rename_all = "lowercase"))]
pub enum Status {
    /// The machine handles events.
    Active,
    /// The machine reached a top-level final state.
    Done,
    /// The actor was stopped before the machine finished.
    Stopped,
}

/// The state of a machine at one point in time: its active states and its
/// context.
///
/// A snapshot is plain data. With the `serde` feature it can be saved and
/// later passed to [`ActorOptions::snapshot`](crate::ActorOptions::snapshot).
#[derive(Clone, Debug, PartialEq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct Snapshot<C> {
    /// Shared with the machine that made the snapshot, which keeps the
    /// value of each set of active states it has seen.
    #[cfg_attr(feature = "serde", serde(with = "shared"))]
    pub(crate) value: Arc<StateValue>,
    pub(crate) context: C,
    pub(crate) status: Status,
    #[cfg_attr(
        feature = "serde",
        serde(default, with = "shared", skip_serializing_if = "no_tags")
    )]
    pub(crate) tags: Arc<BTreeSet<String>>,
    /// State ids each history state remembers, by history state id.
    #[cfg_attr(
        feature = "serde",
        serde(default, skip_serializing_if = "BTreeMap::is_empty")
    )]
    pub(crate) history: BTreeMap<String, Vec<String>>,
    /// What the machine that made this snapshot already worked out.
    #[cfg_attr(feature = "serde", serde(skip))]
    pub(crate) cache: Cache,
}

/// The active states of a snapshot as the machine that made it holds them,
/// so that its next transition does not read them from the state value
/// again. It is not part of the snapshot's value: it is not saved, and two
/// snapshots are equal with or without it.
#[derive(Clone, Default)]
pub(crate) struct Cache(pub Option<Cached>);

#[derive(Clone)]
pub(crate) struct Cached {
    /// The machine the indices belong to.
    pub machine: u64,
    pub config: crate::set::NodeSet,
    pub history: BTreeMap<usize, Vec<usize>>,
}

impl PartialEq for Cache {
    fn eq(&self, _: &Self) -> bool {
        true
    }
}

impl fmt::Debug for Cache {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(if self.0.is_some() { "cached" } else { "none" })
    }
}

impl<C> Snapshot<C> {
    /// The active states.
    pub fn value(&self) -> &StateValue {
        &self.value
    }

    /// The machine's data.
    pub fn context(&self) -> &C {
        &self.context
    }

    /// Whether the machine is active, done or stopped.
    pub fn status(&self) -> Status {
        self.status
    }

    /// Whether the machine reached a top-level final state.
    pub fn is_done(&self) -> bool {
        self.status == Status::Done
    }

    /// Whether the state at `path` is active, such as `"playing.paused"`.
    pub fn matches(&self, path: impl AsRef<str>) -> bool {
        self.value.matches(path.as_ref())
    }

    /// Whether any active state has this tag.
    pub fn has_tag(&self, tag: &str) -> bool {
        self.tags.contains(tag)
    }

    /// The tags of all active states.
    pub fn tags(&self) -> impl Iterator<Item = &str> {
        self.tags.iter().map(String::as_str)
    }
}
