//! A sufficient bound on the largest concatenation in ONE expression.
//! If L is the longest incoming string, every intermediate has length
//! at most fixed + copies * L UTF-16 units. The contents of a joined
//! string remain arbitrary, including when it participates in a guard.
use super::{and, Kind, Query, Value};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Clone, Copy, Default)]
struct Width {
    fixed: u64,
    copies: u64,
}

impl Width {
    fn longer(self, other: Self) -> Self {
        Self {
            fixed: self.fixed.max(other.fixed),
            copies: self.copies.max(other.copies),
        }
    }
}

#[derive(Default)]
pub(super) struct Text {
    values: BTreeMap<String, Width>,
    limit: Width,
    joins: usize,
    joined: BTreeSet<String>,
}

impl Text {
    fn width(&self, q: &Query, id: &str) -> Width {
        if let Some(v) = self.values.get(id) {
            return *v;
        }
        // A plain numeric term of kind Text is a literal index.
        if let Some(s) = id.parse::<usize>().ok().and_then(|i| q.strings.get(i)) {
            return Width {
                fixed: s.encode_utf16().count() as u64,
                copies: 0,
            };
        }
        Width {
            fixed: 0,
            copies: 1,
        }
    }

    pub(super) fn choice(&mut self, q: &Query, key: &str, a: &str, b: &str) {
        if self.joined.contains(a) || self.joined.contains(b) {
            self.joined.insert(key.into());
        }
        let width = self.width(q, a).longer(self.width(q, b));
        self.values.insert(key.into(), width);
    }

    pub(super) fn append(&mut self, q: &mut Query, left: Value, right: Value) -> Option<Value> {
        let a = self.width(q, &left.term);
        let b = self.width(q, &right.term);
        let width = Width {
            fixed: a.fixed.checked_add(b.fixed)?,
            copies: a.copies.checked_add(b.copies)?,
        };
        if width.fixed > super::super::MAX as u64 || width.copies > super::super::MAX as u64 {
            return None;
        }
        self.limit = self.limit.longer(width);
        self.joins += 1;
        let mut result = q.variable(Kind::Text, "joined");
        result.ok = and(&[left.ok, right.ok]);
        q.text_joins.push([result.term.clone(), left.term, right.term]);
        self.joined.insert(result.term.clone());
        self.values.insert(result.term.clone(), width);
        Some(result)
    }

    pub(super) fn has_joins(&self) -> bool {
        self.joins != 0
    }

    pub(super) fn joined(&self, term: &str) -> bool {
        self.joined.contains(term)
    }

    pub(super) fn metadata(self) -> String {
        if self.joins == 0 {
            return String::new();
        }
        format!(
            r#","text":{{"fixed":{},"copies":{},"joins":{}}}"#,
            self.limit.fixed, self.limit.copies, self.joins
        )
    }
}
