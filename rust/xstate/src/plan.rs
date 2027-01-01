//! What a machine works out once and keeps: which states a set of
//! transitions exits and enters from a given set of active states. A
//! transition that was taken before looks its answer up here.

use std::collections::{BTreeSet, HashMap};
use std::hash::{BuildHasherDefault, Hasher};
use std::sync::{Arc, RwLock};

use crate::set::NodeSet;
use crate::snapshot::StateValue;

/// The most plans a machine keeps. A machine with more combinations of
/// active states and transitions than this works the rest out each time.
const LIMIT: usize = 4096;
/// The most transitions in one step, and targets in one transition, that a
/// plan is kept for.
pub(crate) const EDGES: usize = 4;
pub(crate) const TARGETS: usize = 2;

/// The active states before a step and the transitions it takes.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) struct Key {
    pub config: [u64; 2],
    pub count: u8,
    /// Source, targets, and whether the transition re-enters.
    pub edges: [(u32, [u32; TARGETS], u8, bool); EDGES],
}

impl std::hash::Hash for Key {
    fn hash<H: Hasher>(&self, state: &mut H) {
        state.write_u64(self.config[0]);
        state.write_u64(self.config[1]);
        for edge in &self.edges[..self.count as usize] {
            state.write_u64(u64::from(edge.0) << 32 | u64::from(edge.1[0]));
            state
                .write_u64(u64::from(edge.1[1]) << 32 | u64::from(edge.2) << 1 | u64::from(edge.3));
        }
    }
}

/// What such a step does to the active states.
pub(crate) struct Plan {
    pub exits: NodeSet,
    pub enter: NodeSet,
    pub shape: Arc<Shape>,
}

/// A set of active states as a snapshot shows it.
pub(crate) struct Shape {
    pub config: NodeSet,
    pub value: Arc<StateValue>,
    pub tags: Arc<BTreeSet<String>>,
}

#[derive(Default)]
pub(crate) struct Plans(RwLock<HashMap<Key, Arc<Plan>, BuildHasherDefault<Mix>>>);

impl Plans {
    pub fn get(&self, key: &Key) -> Option<Arc<Plan>> {
        self.0.read().ok()?.get(key).cloned()
    }

    pub fn keep(&self, key: Key, plan: Arc<Plan>) {
        if let Ok(mut plans) = self.0.write() {
            if plans.len() < LIMIT {
                plans.insert(key, plan);
            }
        }
    }
}

/// A small, fast hash for keys made of a few integers. The keys come from
/// the machine's own states, not from outside, so it need not resist
/// chosen collisions.
#[derive(Default)]
pub(crate) struct Mix(u64);

impl Mix {
    fn add(&mut self, word: u64) {
        self.0 = (self.0.rotate_left(5) ^ word).wrapping_mul(0x517c_c1b7_2722_0a95);
    }
}

impl Hasher for Mix {
    fn finish(&self) -> u64 {
        self.0
    }

    fn write(&mut self, bytes: &[u8]) {
        for chunk in bytes.chunks(8) {
            let mut word = [0; 8];
            word[..chunk.len()].copy_from_slice(chunk);
            self.add(u64::from_le_bytes(word));
        }
    }

    fn write_u8(&mut self, value: u8) {
        self.add(value.into());
    }

    fn write_u32(&mut self, value: u32) {
        self.add(value.into());
    }

    fn write_u64(&mut self, value: u64) {
        self.add(value);
    }

    fn write_usize(&mut self, value: usize) {
        self.add(value as u64);
    }
}
