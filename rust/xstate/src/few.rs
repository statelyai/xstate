//! A list that is nearly always empty or one long, such as the transitions
//! one event takes. It only allocates from the second element on.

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

use core::ops::{Deref, DerefMut};

pub(crate) enum Few<T> {
    None,
    One(T),
    Many(Vec<T>),
}

impl<T> Few<T> {
    pub fn new() -> Self {
        Self::None
    }

    pub fn push(&mut self, value: T) {
        match core::mem::replace(self, Self::None) {
            Self::None => *self = Self::One(value),
            Self::One(first) => {
                let mut all = Vec::with_capacity(8);
                all.push(first);
                all.push(value);
                *self = Self::Many(all);
            }
            Self::Many(mut all) => {
                all.push(value);
                *self = Self::Many(all);
            }
        }
    }
}

impl<T> Deref for Few<T> {
    type Target = [T];

    fn deref(&self) -> &[T] {
        match self {
            Self::None => &[],
            Self::One(value) => core::slice::from_ref(value),
            Self::Many(all) => all,
        }
    }
}

impl<T> DerefMut for Few<T> {
    fn deref_mut(&mut self) -> &mut [T] {
        match self {
            Self::None => &mut [],
            Self::One(value) => core::slice::from_mut(value),
            Self::Many(all) => all,
        }
    }
}

impl<T> IntoIterator for Few<T> {
    type Item = T;
    type IntoIter = core::iter::Chain<core::option::IntoIter<T>, alloc::vec::IntoIter<T>>;

    fn into_iter(self) -> Self::IntoIter {
        let (one, many) = match self {
            Self::None => (None, Vec::new()),
            Self::One(value) => (Some(value), Vec::new()),
            Self::Many(all) => (None, all),
        };
        one.into_iter().chain(many)
    }
}

impl<T> FromIterator<T> for Few<T> {
    fn from_iter<I: IntoIterator<Item = T>>(iter: I) -> Self {
        let mut few = Self::new();
        for value in iter {
            few.push(value);
        }
        few
    }
}

impl<T> Extend<T> for Few<T> {
    fn extend<I: IntoIterator<Item = T>>(&mut self, iter: I) {
        for value in iter {
            self.push(value);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::Few;

    #[test]
    fn grows_from_nothing() {
        let mut few = Few::new();
        assert!(few.is_empty());
        few.push(1);
        assert_eq!(&*few, [1]);
        few.extend([2, 3]);
        few[0] = 7;
        assert_eq!(&*few, [7, 2, 3]);
        assert_eq!(few.into_iter().collect::<Vec<_>>(), [7, 2, 3]);
        let one: Few<u8> = [4].into_iter().collect();
        assert_eq!(one.into_iter().collect::<Vec<_>>(), [4]);
    }
}
