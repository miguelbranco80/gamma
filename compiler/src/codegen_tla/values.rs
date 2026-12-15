//! Which values can be read back from the control projection? A field
//! spelling alone is never enough. Follow the lexical binding of its base.
use crate::ast::*;
use std::collections::{BTreeMap, BTreeSet};

#[derive(Clone, Debug, PartialEq)]
pub(super) enum Value {
    Saved,
    Field(String),
    Handle(String),
    Now,
    Expired(bool),
    Unknown,
}

#[derive(Clone, Debug, Default)]
pub(super) struct Bindings {
    names: BTreeMap<String, Value>,
    enums: BTreeSet<String>,
    handles: BTreeSet<String>,
    pub cutoff: Option<String>,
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
            Expr::Ident { name, .. } if name == "now" => Now,
            Expr::Ident { name, .. } => self.names.get(name).cloned().unwrap_or(Unknown),
            Expr::Field { base, field, .. } if self.eval(base) == Saved => Field(field.clone()),
            Expr::UnaryOp { op, expr, .. } if op == "!" => match self.eval(expr) {
                Expired(polarity) => Expired(!polarity),
                _ => Unknown,
            },
            Expr::BinOp { op, lhs, rhs, .. } => match (self.eval(lhs), op.as_str(), self.eval(rhs))
            {
                (Now, ">=", Field(f)) | (Field(f), "<=", Now)
                    if Some(&f) == self.cutoff.as_ref() =>
                {
                    Expired(true)
                }
                (Now, "<", Field(f)) | (Field(f), ">", Now) if Some(&f) == self.cutoff.as_ref() => {
                    Expired(false)
                }
                _ => Unknown,
            },
            _ => Unknown,
        }
    }
}
