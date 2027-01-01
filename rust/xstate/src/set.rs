//! A set of state indices. Machines with up to 128 states use two words on
//! the stack, so a transition does not allocate for its sets.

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

const INLINE: usize = 2;

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum NodeSet {
    Small([u64; INLINE]),
    Large(Vec<u64>),
}

impl Default for NodeSet {
    fn default() -> Self {
        Self::new()
    }
}

impl NodeSet {
    pub fn new() -> Self {
        Self::Small([0; INLINE])
    }

    #[inline]
    fn words(&self) -> &[u64] {
        match self {
            Self::Small(words) => words,
            Self::Large(words) => words,
        }
    }

    /// The words, grown to hold bit `index`.
    fn words_for(&mut self, index: usize) -> &mut [u64] {
        let needed = index / 64 + 1;
        if let Self::Small(words) = self {
            if needed > INLINE {
                *self = Self::Large(words.to_vec());
            }
        }
        match self {
            Self::Small(words) => words,
            Self::Large(words) => {
                if words.len() < needed {
                    words.resize(needed, 0);
                }
                words
            }
        }
    }

    /// Adds `index`. True if it was not in the set.
    #[inline]
    pub fn insert(&mut self, index: usize) -> bool {
        if let (Self::Small(words), true) = (&mut *self, index < INLINE * 64) {
            let word = &mut words[index / 64];
            let bit = 1 << (index % 64);
            let added = *word & bit == 0;
            *word |= bit;
            return added;
        }
        let word = &mut self.words_for(index)[index / 64];
        let bit = 1 << (index % 64);
        let added = *word & bit == 0;
        *word |= bit;
        added
    }

    #[inline]
    pub fn remove(&mut self, index: &usize) {
        if self.contains(index) {
            self.words_for(*index)[index / 64] &= !(1 << (index % 64));
        }
    }

    #[inline]
    pub fn contains(&self, index: &usize) -> bool {
        self.words()
            .get(index / 64)
            .is_some_and(|word| word & (1 << (index % 64)) != 0)
    }

    /// The lowest member from `from` to `to`, both included.
    pub fn first_in(&self, from: usize, to: usize) -> Option<usize> {
        let words = self.words();
        let mut at = from / 64;
        let mut word = *words.get(at)? & (u64::MAX << (from % 64));
        loop {
            if word != 0 {
                let found = at * 64 + word.trailing_zeros() as usize;
                return (found <= to).then_some(found);
            }
            at += 1;
            if at * 64 > to {
                return None;
            }
            word = *words.get(at)?;
        }
    }

    pub fn is_disjoint(&self, other: &Self) -> bool {
        self.words()
            .iter()
            .zip(other.words())
            .all(|(a, b)| a & b == 0)
    }

    /// The members that are also in `other`.
    pub fn intersection(&self, other: &Self) -> Self {
        let mut both = self.clone();
        match &mut both {
            Self::Small(words) => {
                let theirs = other.words();
                for (at, word) in words.iter_mut().enumerate() {
                    *word &= theirs.get(at).copied().unwrap_or(0);
                }
            }
            Self::Large(words) => {
                let theirs = other.words();
                for (at, word) in words.iter_mut().enumerate() {
                    *word &= theirs.get(at).copied().unwrap_or(0);
                }
            }
        }
        both
    }

    /// The members from `from` to `to`, both included.
    pub fn between(&self, from: usize, to: usize) -> Self {
        let mut found = self.clone();
        let words = match &mut found {
            Self::Small(words) => &mut words[..],
            Self::Large(words) => &mut words[..],
        };
        for (at, word) in words.iter_mut().enumerate() {
            let (low, high) = (at * 64, at * 64 + 63);
            if to < from || high < from || to < low {
                *word = 0;
                continue;
            }
            if from > low {
                *word &= u64::MAX << (from - low);
            }
            if to < high {
                *word &= u64::MAX >> (high - to);
            }
        }
        found
    }

    /// The set as two words, when it has no member from 128 up.
    pub fn small(&self) -> Option<[u64; INLINE]> {
        match self {
            Self::Small(words) => Some(*words),
            Self::Large(_) => None,
        }
    }

    /// Adds everything in `other`.
    pub fn extend(&mut self, other: &Self) {
        let theirs = other.words();
        if let Some(last) = theirs.iter().rposition(|&word| word != 0) {
            let mine = self.words_for(last * 64);
            for (a, b) in mine.iter_mut().zip(theirs) {
                *a |= b;
            }
        }
    }

    /// The members, lowest first: parents before their children.
    #[inline]
    pub fn iter(&self) -> Members<'_> {
        Members {
            words: self.words(),
            at: 0,
            rest: self.words().first().copied().unwrap_or(0),
        }
    }

    /// The members, highest first: children before their parents.
    pub fn iter_rev(&self) -> impl Iterator<Item = usize> + '_ {
        self.words()
            .iter()
            .enumerate()
            .rev()
            .flat_map(|(at, &word)| {
                let mut rest = word;
                core::iter::from_fn(move || {
                    if rest == 0 {
                        return None;
                    }
                    let bit = 63 - rest.leading_zeros() as usize;
                    rest &= !(1 << bit);
                    Some(at * 64 + bit)
                })
            })
    }
}

/// The members of a set, lowest first.
pub(crate) struct Members<'a> {
    words: &'a [u64],
    at: usize,
    rest: u64,
}

impl Iterator for Members<'_> {
    type Item = usize;

    #[inline]
    fn next(&mut self) -> Option<usize> {
        while self.rest == 0 {
            self.at += 1;
            self.rest = *self.words.get(self.at)?;
        }
        let bit = self.rest.trailing_zeros() as usize;
        self.rest &= self.rest - 1;
        Some(self.at * 64 + bit)
    }
}

impl FromIterator<usize> for NodeSet {
    fn from_iter<I: IntoIterator<Item = usize>>(iter: I) -> Self {
        let mut set = Self::new();
        for index in iter {
            set.insert(index);
        }
        set
    }
}

#[cfg(test)]
mod tests {
    use super::NodeSet;

    #[test]
    fn behaves_like_a_sorted_set() {
        let mut set = NodeSet::new();
        for index in [5, 0, 127, 64, 300, 5] {
            set.insert(index);
        }
        assert!(!set.insert(300));
        assert_eq!(set.iter().collect::<Vec<_>>(), [0, 5, 64, 127, 300]);
        assert_eq!(set.iter_rev().collect::<Vec<_>>(), [300, 127, 64, 5, 0]);
        assert!(set.contains(&300) && !set.contains(&301) && !set.contains(&9000));
        set.remove(&64);
        set.remove(&9000);
        assert_eq!(set.iter().collect::<Vec<_>>(), [0, 5, 127, 300]);

        let members = |set: NodeSet| set.iter().collect::<Vec<_>>();
        assert_eq!(members(set.between(0, 300)), [0, 5, 127, 300]);
        assert_eq!(members(set.between(5, 127)), [5, 127]);
        assert!(members(set.between(6, 126)).is_empty());
        assert_eq!(members(set.between(128, 9000)), [300]);
        assert!(members(set.between(7, 3)).is_empty());

        assert_eq!(set.first_in(0, 300), Some(0));
        assert_eq!(set.first_in(1, 4), None);
        assert_eq!(set.first_in(6, 127), Some(127));
        assert_eq!(set.first_in(128, 299), None);
        assert_eq!(set.first_in(128, 9000), Some(300));
        assert_eq!(set.first_in(301, 9000), None);

        let small: NodeSet = [1, 2].into_iter().collect();
        assert!(small.is_disjoint(&set));
        let mut both = small.clone();
        both.extend(&set);
        assert_eq!(both.iter().collect::<Vec<_>>(), [0, 1, 2, 5, 127, 300]);
        assert!(!both.is_disjoint(&set));
        // Equal sets compare equal only in the same representation, which
        // is all the engine needs: it never compares sets.
        assert_eq!(small, [2, 1].into_iter().collect());
    }
}
