//! Which values can be read back from the control projection? A field
//! spelling alone is never enough. Follow the lexical binding of its base.
use crate::ast::*;
use std::collections::{BTreeMap, BTreeSet};

#[derive(Clone, Debug, PartialEq)]
pub(super) enum Value {
    Saved,
    // A concrete choice for a selected field of this reply. It can pass
    // through local aliases but is never inferred from a saved field.
    Reply(String, bool),
    Flag(bool),
    Field(String),
    Literal(u64),
    Increment(String, u64),
    Record(super::numbers::Fields),
    Test(super::numbers::Test),
    Handle(String),
    Now,
    After(u64),
    // Unique within one decision path. Two opaque expressions alone
    // never establish that a stored and a sent argument are equal.
    Bound(usize),
    Expired(String, bool),
    Unknown,
}

#[derive(Clone, Debug, Default)]
pub(super) struct Bindings {
    names: BTreeMap<String, Value>,
    enums: BTreeSet<String>,
    handles: BTreeSet<String>,
}

impl Bindings {
    pub fn reaction(
        state: &StateBlock,
        patterns: &[EventPattern],
        schema: &StateVersionDecl,
        enums: &BTreeMap<String, Vec<String>>,
        linear: &BTreeSet<String>,
    ) -> Self {
        let mut vars = Self::default();
        if let Some(name) = &state.binding {
            vars.bind(name, Value::Saved);
        }
        for pattern in patterns {
            if let Some(name) = &pattern.binding {
                vars.bind(name, Value::Unknown);
            }
        }
        // Only inline fields have slot_* and lin_* variables. Another state
        // can have a field with the same name but a different type.
        let payload = schema
            .states
            .iter()
            .find(|v| v.tag == state.state_tag)
            .map(|v| &v.payload);
        if let Some(VariantPayload::Fields(fields)) = payload {
            for f in fields {
                if enums.contains_key(&f.ty.name) {
                    vars.enums.insert(f.name.clone());
                }
                if crate::projection::optional_linear(&f.ty, linear) {
                    vars.handles.insert(f.name.clone());
                }
            }
        }
        vars
    }

    pub fn bind(&mut self, name: &str, value: Value) {
        self.names.insert(name.into(), value);
    }

    pub fn handle(&self, expr: &Expr) -> Option<String> {
        match self.eval(expr) {
            Value::Handle(f) => Some(f),
            Value::Field(f) if self.handles.contains(&f) => Some(f),
            _ => None,
        }
    }

    pub fn enum_slot(&self, expr: &Expr) -> Option<String> {
        match self.eval(expr) {
            Value::Field(f) if self.enums.contains(&f) => Some(f),
            _ => None,
        }
    }

    pub fn eval(&self, expr: &Expr) -> Value {
        use Value::*;
        match expr {
            Expr::BoolLit(b, _) => Flag(*b),
            Expr::IntLit(n, _) if *n >= 0 => Literal(*n as u64),
            Expr::RecordLit { fields, .. } => {
                Record(super::numbers::Fields::default().set(self, fields))
            }
            Expr::RecordWith { base, updates, .. } => {
                Record(super::numbers::Fields::from(self.eval(base)).set(self, updates))
            }
            Expr::Ident { name, .. } if name == "now" => Now,
            Expr::Ident { name, .. } => self.names.get(name).cloned().unwrap_or(Unknown),
            Expr::Field { base, field, .. } => match self.eval(base) {
                Saved => Field(field.clone()),
                Reply(name, value) if &name == field => Flag(value),
                _ => Unknown,
            },
            Expr::UnaryOp { op, expr, .. } if op == "!" => match self.eval(expr) {
                Flag(b) => Flag(!b),
                Expired(field, polarity) => Expired(field, !polarity),
                Test(mut t) => {
                    t.negated = !t.negated;
                    Test(t)
                }
                _ => Unknown,
            },
            Expr::BinOp { op, lhs, rhs, .. } => match (self.eval(lhs), op.as_str(), self.eval(rhs))
            {
                (Flag(a), "==", Flag(b)) => Flag(a == b),
                (Flag(a), "!=", Flag(b)) => Flag(a != b),
                (Flag(a), "&&", Flag(b)) => Flag(a && b),
                (Flag(a), "||", Flag(b)) => Flag(a || b),
                (Field(f), "+", Literal(n)) | (Literal(n), "+", Field(f)) => Increment(f, n),
                (Field(f), op, Literal(n)) => super::numbers::Test::compare(f, op, n, false),
                (Literal(n), op, Field(f)) => super::numbers::Test::compare(f, op, n, true),
                (Now, "+", Literal(k)) | (Literal(k), "+", Now) => After(k),
                (Now, ">=", Field(f)) | (Field(f), "<=", Now) => Expired(f, true),
                (Now, "<", Field(f)) | (Field(f), ">", Now) => Expired(f, false),
                _ => Unknown,
            },
            _ => Unknown,
        }
    }
}
