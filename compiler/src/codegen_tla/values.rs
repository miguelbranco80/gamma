//! Which values can be read back from the control projection? A field
//! spelling alone is never enough. Follow the lexical binding of its base.
use super::booleans::{self, Slot, Term};
use super::helpers::{Expansion, Helpers};
use crate::ast::*;
use std::collections::{BTreeMap, BTreeSet};

#[derive(Clone, Debug, PartialEq)]
pub(super) enum Value {
    Saved,
    Payload,
    Variant(String),
    Flag(bool),
    Bit(Term),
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
    pub payloads: std::rc::Rc<super::payloads::Payloads>,
    helpers: Helpers,
    names: BTreeMap<String, Value>,
    enums: BTreeSet<String>,
    booleans: BTreeSet<Slot>,
    handles: BTreeSet<String>,
    direct: BTreeSet<String>,
    carriers: BTreeMap<String, Transfers>,
}

// Follow the old owner through a match binding, local aliases and repacking.
// Reading a handle's id does not transfer the handle itself.
#[derive(Clone, Debug, Default, PartialEq)]
pub(super) struct Transfers {
    pub slots: BTreeSet<String>,
    pub direct: bool,
}

impl Transfers {
    fn include(&mut self, other: &Self) {
        self.slots.extend(other.slots.iter().cloned());
        self.direct |= other.direct;
    }
}

impl Bindings {
    pub fn initial(program: &Program) -> Self {
        Self {
            helpers: Helpers::new(program),
            ..Self::default()
        }
    }

    pub fn reaction(
        &self,
        program: &Program,
        state: &StateBlock,
        patterns: &[EventPattern],
        schema: &StateVersionDecl,
        enums: &BTreeMap<String, Vec<String>>,
        linear: &BTreeSet<String>,
    ) -> Self {
        let mut vars = self.clone();
        if let Some(name) = &state.binding {
            let saved = if vars.payloads.owns(&state.state_tag) {
                Value::Payload
            } else {
                Value::Saved
            };
            vars.bind(name, saved);
        }
        for pattern in patterns {
            if let Some(name) = &pattern.binding {
                vars.bind(name, Value::Unknown);
            }
        }
        // Only inline fields have named slots. Another state can have a
        // field with the same name but a different type.
        let payload = schema
            .states
            .iter()
            .find(|v| v.tag == state.state_tag)
            .map(|v| &v.payload);
        if let Some(data) = payload {
            vars.booleans = booleans::schema(program, data);
            if let Some(name) = &state.binding {
                if vars.booleans.contains(&Slot::Scalar)
                    && vars.names.get(name) == Some(&Value::Saved)
                {
                    vars.bind(name, Value::Bit(Term::Read(Slot::Scalar)));
                }
            }
        }
        if let Some(VariantPayload::Fields(fields)) = payload {
            for f in fields {
                if enums.contains_key(&f.ty.name) {
                    vars.enums.insert(f.name.clone());
                }
                if crate::projection::optional_linear(&f.ty, linear) {
                    vars.handles.insert(f.name.clone());
                }
                if linear.contains(&f.ty.name) {
                    vars.direct.insert(f.name.clone());
                }
            }
        }
        if let (Some(VariantPayload::Single(t)), Some(b)) = (payload, &state.binding) {
            if linear.contains(&t.name) && vars.names.get(b) == Some(&Value::Saved) {
                vars.carriers.entry(b.clone()).or_default().direct = true;
            }
        }
        vars
    }

    pub fn bind(&mut self, name: &str, value: Value) {
        self.carriers.remove(name);
        if let Value::Handle(slot) = &value {
            self.carriers
                .entry(name.into())
                .or_default()
                .slots
                .insert(slot.clone());
        }
        self.names.insert(name.into(), value);
    }

    pub fn assign(&mut self, name: &str, expr: &Expr, value: Value) {
        let mut moved = Transfers::default();
        self.transfer(expr, &mut moved);
        self.bind(name, value);
        if moved.direct || !moved.slots.is_empty() {
            self.carriers.insert(name.into(), moved);
        }
    }

    fn transfer(&self, expr: &Expr, moved: &mut Transfers) {
        match expr {
            Expr::Ident { name, .. } => {
                if let Some(owner) = self.carriers.get(name) {
                    moved.include(owner);
                }
            }
            Expr::Field { base, field, .. }
                if self.direct.contains(field) && self.eval(base) == Value::Saved =>
            {
                moved.direct = true;
            }
            Expr::Variant { payload, .. } => moved.include(&self.transfers(payload)),
            Expr::RecordLit { fields, .. }
            | Expr::RecordWith {
                updates: fields, ..
            } => {
                if let Expr::RecordWith { base, .. } = expr {
                    self.transfer(base, moved);
                }
                for (_, e) in fields {
                    self.transfer(e, moved);
                }
            }
            _ => {}
        }
    }

    pub fn transfers(&self, data: &TransitionPayload) -> Transfers {
        let mut moved = Transfers::default();
        match data {
            TransitionPayload::Expr(e) => self.transfer(e, &mut moved),
            TransitionPayload::Fields(fields) => {
                for (_, e) in fields {
                    self.transfer(e, &mut moved);
                }
            }
            TransitionPayload::Unit => {}
        }
        moved
    }

    // A slot holds Option<Job>. Some(job) extracts a Job, which can have
    // its own Some/None tags independent of the outer slot's presence.
    pub fn optional_slot(&self, expr: &Expr) -> Option<String> {
        match self.eval(expr) {
            Value::Field(f) if self.handles.contains(&f) => Some(f),
            _ => None,
        }
    }

    pub fn closed_slot(&self, expr: &Expr) -> Option<String> {
        match self.eval(expr) {
            Value::Handle(f) => Some(f),
            _ => None,
        }
    }

    pub fn enum_slot(&self, value: Value) -> Option<String> {
        match value {
            Value::Field(f) if self.enums.contains(&f) => Some(f),
            _ => None,
        }
    }

    pub fn eval(&self, expr: &Expr) -> Value {
        self.eval_in(expr, &self.names, &mut Expansion::default(), 0)
    }

    // Evaluate every argument against the caller before binding any
    // parameter. A saved record passed as an argument still needs the
    // caller's Boolean schema, but no caller name is in scope.
    pub fn parameters(&self, f: &FnDecl, args: &[Expr]) -> Self {
        Self {
            helpers: self.helpers.clone(),
            booleans: self.booleans.clone(),
            names: f
                .params
                .iter()
                .zip(args)
                .map(|(param, arg)| (param.name.clone(), self.eval(arg)))
                .collect(),
            ..Self::default()
        }
    }

    fn eval_in(
        &self,
        expr: &Expr,
        names: &BTreeMap<String, Value>,
        calls: &mut Expansion,
        depth: usize,
    ) -> Value {
        use Value::*;
        let local = calls.inside();
        if local && !calls.visit(depth) {
            return Unknown;
        }
        let mut eval = |e: &Expr| self.eval_in(e, names, calls, depth + 1);
        let value = match expr {
            Expr::Variant {
                tag,
                payload: TransitionPayload::Unit,
                ..
            } => Variant(tag.clone()),
            Expr::BoolLit(b, _) => Flag(*b),
            Expr::IntLit(n, _) if *n >= 0 => Literal(*n as u64),
            Expr::RecordLit { fields, .. } => {
                Record(super::numbers::Fields::default().set(fields, eval))
            }
            Expr::RecordWith { base, updates, .. } => {
                Record(super::numbers::Fields::from(eval(base)).set(updates, eval))
            }
            Expr::Call {
                module: None,
                callee,
                args,
                ..
            } => {
                let Some(f) = self.helpers.get(callee, args.len()) else {
                    return Unknown;
                };
                // Evaluate all arguments in the caller. A callee receives
                // only these values, never names from an enclosing frame.
                let parameters = f
                    .params
                    .iter()
                    .zip(args)
                    .map(|(p, a)| (p.name.clone(), eval(a)))
                    .collect();
                calls.call(callee, |calls| {
                    self.eval_in(
                        &f.body,
                        &parameters,
                        calls,
                        if local { depth + 1 } else { 0 },
                    )
                })
            }
            Expr::Block { lets, tail, .. } => {
                let mut scope = names.clone();
                for binding in lets {
                    let value = self.eval_in(&binding.value, &scope, calls, depth + 1);
                    scope.insert(binding.name.clone(), value);
                }
                self.eval_in(tail, &scope, calls, depth + 1)
            }
            Expr::If {
                cond,
                then_expr,
                else_expr,
                ..
            } => booleans::conditional(eval(cond), eval(then_expr), eval(else_expr)),
            Expr::Ident { name, .. } if name == "now" => Now,
            Expr::Ident { name, .. } => names.get(name).cloned().unwrap_or(Unknown),
            Expr::Field { base, field, .. } => match eval(base) {
                Saved if self.booleans.contains(&Slot::Field(field.clone())) => {
                    Bit(Term::Read(Slot::Field(field.clone())))
                }
                Saved => Field(field.clone()),
                Record(fields) => match fields.boolean(&Slot::Field(field.clone())) {
                    Term::Constant(b) => Flag(b),
                    Term::Unknown => Unknown,
                    Term::Read(ref slot) if !self.booleans.contains(slot) => Unknown,
                    term => Bit(term),
                },
                _ => Unknown,
            },
            Expr::UnaryOp { op, expr, .. } if op == "!" => match eval(expr) {
                Flag(b) => Flag(!b),
                Bit(Term::Not(t)) => Bit(*t),
                Bit(t) => Bit(Term::Not(Box::new(t))),
                Expired(field, polarity) => Expired(field, !polarity),
                Test(mut t) => {
                    t.negated = !t.negated;
                    Test(t)
                }
                _ => Unknown,
            },
            Expr::BinOp { op, lhs, rhs, .. } => {
                if let Some(b) = booleans::reflexive(lhs, op, rhs) {
                    return Flag(b);
                }
                match (eval(lhs), op.as_str(), eval(rhs)) {
                    (Flag(a), "==", Flag(b)) => Flag(a == b),
                    (Flag(a), "!=", Flag(b)) => Flag(a != b),
                    (Flag(a), "&&", Flag(b)) => Flag(a && b),
                    (Flag(a), "||", Flag(b)) => Flag(a || b),
                    // The other operand may be outside the projection.
                    // On any successful evaluation these results are fixed.
                    (Flag(false), "&&", _) | (_, "&&", Flag(false)) => Flag(false),
                    (Flag(true), "||", _) | (_, "||", Flag(true)) => Flag(true),
                    (Field(f), "+", Literal(n)) | (Literal(n), "+", Field(f)) => Increment(f, n),
                    (Field(f), op, Literal(n)) => super::numbers::Test::compare(f, op, n, false),
                    (Literal(n), op, Field(f)) => super::numbers::Test::compare(f, op, n, true),
                    (Now, "+", Literal(k)) | (Literal(k), "+", Now) => After(k),
                    (Now, ">=", Field(f)) | (Field(f), "<=", Now) => Expired(f, true),
                    (Now, "<", Field(f)) | (Field(f), ">", Now) => Expired(f, false),
                    (a, op, b) => Term::combine(a, op, b),
                }
            }
            _ => Unknown,
        };
        // Record values can supply a Boolean field, including a saved
        // read. Do not infer a number, deadline or resource through a call.
        match value {
            Flag(_) | Bit(_) | Saved | Record(_) => value,
            _ if local => Unknown,
            _ => value,
        }
    }
}
