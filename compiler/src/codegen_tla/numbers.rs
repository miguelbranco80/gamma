//! Preserve small comparisons on saved fields. For each selected field,
//! use exact values through the greatest tested literal, a saturated value
//! above it and a separate unknown. Unknown leaves both branches open.
use super::booleans::{Slot, Term};
use super::values::{Bindings, Value};
use crate::ast::{Expr, TransitionPayload};
use std::collections::BTreeMap;
use std::fmt::Write;

// Bound automatic state expansion. Larger comparisons stay abstract.
pub(super) const MAX_LITERAL: u64 = 64;

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Test {
    pub field: String,
    pub limit: u64,
    pub op: String,
    pub negated: bool,
}

impl Test {
    pub(super) fn compare(field: String, op: &str, limit: u64, reversed: bool) -> Value {
        let cmp = match (op, reversed) {
            ("<", true) => ">",
            (">", true) => "<",
            ("<=", true) => ">=",
            (">=", true) => "<=",
            ("==" | "!=" | "<" | ">" | "<=" | ">=", _) => op,
            _ => return Value::Unknown,
        };
        if limit > MAX_LITERAL {
            return Value::Unknown;
        }
        Value::Test(Self {
            field,
            op: cmp.into(),
            limit,
            negated: false,
        })
    }

    pub fn guard(&self) -> String {
        let f = &self.field;
        let sign = if self.negated { "~" } else { "" };
        format!(
            "(IF num_{f} = Unknown_{f} THEN TRUE ELSE {sign}(num_{f} {} {}))",
            super::counts::compare(&self.op),
            self.limit
        )
    }
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) enum Update {
    Constant(u64),
    Boolean(Term),
    Increment(String, u64),
    After(u64),
    Bound(usize),
    Unknown,
}

impl From<Value> for Update {
    fn from(value: Value) -> Self {
        match value {
            Value::Literal(n) => Self::Constant(n),
            Value::Flag(b) => Self::Boolean(Term::Constant(b)),
            Value::Bit(term) => Self::Boolean(term),
            Value::Field(f) => Self::Increment(f, 0),
            Value::Increment(f, n) => Self::Increment(f, n),
            Value::Now => Self::After(0),
            Value::After(n) => Self::After(n),
            Value::Bound(id) => Self::Bound(id),
            _ => Self::Unknown,
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq)]
pub(crate) struct Fields {
    inherit: bool,
    scalar: Option<Term>,
    changes: BTreeMap<String, Update>,
}

impl Fields {
    pub(super) fn bits(fields: impl IntoIterator<Item = (String, Term)>) -> Self {
        Self {
            changes: fields
                .into_iter()
                .map(|(name, t)| (name, Update::Boolean(t)))
                .collect(),
            ..Self::default()
        }
    }

    pub(super) fn from(value: Value) -> Self {
        match value {
            Value::Saved => Self {
                inherit: true,
                ..Self::default()
            },
            Value::Record(fields) => fields,
            Value::Bit(t) => Self {
                scalar: Some(t),
                ..Self::default()
            },
            Value::Flag(b) => Self {
                scalar: Some(Term::Constant(b)),
                ..Self::default()
            },
            _ => Self::default(),
        }
    }

    pub(super) fn set(
        mut self,
        items: &[(String, Expr)],
        mut eval: impl FnMut(&Expr) -> Value,
    ) -> Self {
        for (key, value) in items {
            self.changes.insert(key.clone(), eval(value).into());
        }
        self
    }

    pub(super) fn payload(env: &Bindings, data: &TransitionPayload) -> Self {
        match data {
            TransitionPayload::Unit => Self::default(),
            TransitionPayload::Expr(expr) => Self::from(env.eval(expr)),
            TransitionPayload::Fields(items) => Self::default().set(items, |e| env.eval(e)),
        }
    }

    // The old record is inherited only when explicitly copied.
    // An opaque or missing write never means "retain the previous bit".
    pub(crate) fn boolean(&self, slot: &Slot) -> Term {
        let Slot::Field(key) = slot else {
            return self.scalar.clone().unwrap_or(Term::Unknown);
        };
        match self.changes.get(key) {
            Some(Update::Boolean(t)) => t.clone(),
            None if self.inherit => Term::Read(slot.clone()),
            _ => Term::Unknown,
        }
    }

    pub(crate) fn written(&self) -> impl Iterator<Item = &String> {
        self.changes.keys()
    }

    pub(crate) fn get(&self, f: &str) -> Update {
        self.changes.get(f).cloned().unwrap_or_else(|| {
            if self.inherit {
                Update::Increment(f.into(), 0)
            } else {
                Update::Unknown
            }
        })
    }
}

#[derive(Default)]
pub(crate) struct Numbers {
    pub caps: BTreeMap<String, u64>,
}

impl Numbers {
    pub(super) fn collect(&mut self, t: &Test) {
        let cap = self.caps.entry(t.field.clone()).or_default();
        *cap = (*cap).max(t.limit + 1);
    }

    pub(super) fn definitions(&self, out: &mut String) {
        for (f, cap) in &self.caps {
            let _ = writeln!(
                out,
                "\\* num_{f} = {cap} represents {cap} and larger. Unknown permits either branch."
            );
            let _ = writeln!(out, "Unknown_{f} == {}", cap + 1);
        }
    }

    pub(super) fn types(&self, out: &mut String) {
        for f in self.caps.keys() {
            let _ = writeln!(out, "  /\\ num_{f} \\in 0..Unknown_{f}");
        }
    }

    pub(super) fn emit(&self, out: &mut String, fields: &Fields, initial: bool) {
        for (f, &cap) in &self.caps {
            let unknown = format!("Unknown_{f}");
            let val = match fields.get(f) {
                Update::Constant(n) => n.min(cap).to_string(),
                // The precision of another field might be lower. Do not
                // reinterpret its saturated value as exact.
                Update::Increment(src, k) if !initial && src == *f => {
                    if k == 0 {
                        let _ = writeln!(out, "  /\\ UNCHANGED num_{f}");
                        continue;
                    }
                    let k = k.min(cap);
                    format!("IF num_{f} = {unknown} THEN {unknown} ELSE IF num_{f} >= {} THEN {cap} ELSE num_{f} + {k}",cap-k)
                }
                _ => unknown,
            };
            let prime = if initial { "" } else { "'" };
            let _ = writeln!(out, "  /\\ num_{f}{prime} = {val}");
        }
    }
}
