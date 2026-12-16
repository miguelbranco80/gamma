//! Keep just the saved Boolean values on which a guard depends. A value
//! outside this fragment is unknown (2), never a guess at true or false.
//! An unknown guard must enable both choices.
use super::clock::Group;
use super::values::Value;
use super::{Guard, LeafTransition};
use crate::ast::{Expr, Program, TypeDecl, TypeRef, VariantPayload};
use std::collections::{BTreeMap, BTreeSet};
use std::fmt::Write;

// Reading the same binding twice in one expression is total. Do not
// fold repeated arithmetic, calls, constructors or other computations.
fn same_read(left: &Expr, right: &Expr) -> bool {
    match (left, right) {
        (Expr::Ident { name: a, .. }, Expr::Ident { name: b, .. }) => a == b,
        (
            Expr::Field {
                base: a, field: x, ..
            },
            Expr::Field {
                base: b, field: y, ..
            },
        ) => x == y && same_read(a, b),
        (Expr::IntLit(a, _), Expr::IntLit(b, _)) => a == b,
        (Expr::StrLit(a, _), Expr::StrLit(b, _)) => a == b,
        (Expr::BoolLit(a, _), Expr::BoolLit(b, _)) => a == b,
        _ => false,
    }
}

pub(super) fn reflexive(left: &Expr, op: &str, right: &Expr) -> Option<bool> {
    let answer = match op {
        "==" | "<=" | ">=" => true,
        "!=" | "<" | ">" => false,
        _ => return None,
    };
    same_read(left, right).then_some(answer)
}

// A Boolean conditional uses the same terms as a guard. Keep the common
// one-sided cases small. In particular, an opaque test cannot make
// `if unknown { saved } else { false }` true when saved is false.
pub(super) fn conditional(test: Value, yes: Value, no: Value) -> Value {
    use Value::{Bit, Flag, Unknown};
    let boolean = |v| match v {
        Bit(_) | Flag(_) => v,
        _ => Unknown,
    };
    let (test, yes, no) = (boolean(test), boolean(yes), boolean(no));
    if let Flag(b) = test {
        return if b { yes } else { no };
    }
    if yes == no {
        return yes;
    }
    let inverse = match &test {
        Bit(Term::Not(t)) => Bit(*t.clone()),
        Bit(t) => Bit(Term::Not(Box::new(t.clone()))),
        _ => Unknown,
    };
    match (yes, no) {
        (Flag(true), Flag(false)) => test,
        (Flag(false), Flag(true)) => inverse,
        (a, Flag(false)) => Term::combine(test, "&&", a),
        (Flag(true), b) => Term::combine(test, "||", b),
        (a, Flag(true)) => Term::combine(inverse, "||", a),
        (Flag(false), b) => Term::combine(inverse, "&&", b),
        (a, b) => Term::combine(
            Term::combine(test, "&&", a),
            "||",
            Term::combine(inverse, "&&", b),
        ),
    }
}

#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub(crate) enum Slot {
    Scalar,
    Field(String),
}

impl Slot {
    // Only the wire format needs a marker for the whole reply. The
    // brackets cannot occur in a Gamma field name, including "value".
    pub(crate) fn input_name(&self) -> &str {
        match self {
            Self::Scalar => "<payload>",
            Self::Field(name) => name,
        }
    }

    pub(crate) fn path(&self, base: &str) -> String {
        match self {
            Self::Scalar => base.into(),
            Self::Field(name) => format!("{base}.{name}"),
        }
    }

    pub fn key(&self) -> String {
        match self {
            Slot::Scalar => "value".into(),
            Slot::Field(field) => format!("field_{field}"),
        }
    }
}

// Resolve aliases without confusing a named record with its fields, or
// field names shared by unrelated state variants.
pub(super) fn schema(p: &Program, payload: &VariantPayload) -> BTreeSet<Slot> {
    let declarations = || p.imported_modules.iter().chain([p]).flat_map(|m| &m.types);
    let resolve = |ty: &TypeRef| {
        let mut name = ty.name.clone();
        let mut seen = BTreeSet::new();
        while seen.insert(name.clone()) {
            let Some(base) = declarations().find_map(|decl| match decl {
                TypeDecl::Alias {
                    name: alias, base, ..
                } if alias == &name => Some(base),
                _ => None,
            }) else {
                break;
            };
            name.clone_from(&base.name);
        }
        name
    };
    let fields = match payload {
        VariantPayload::Unit => return BTreeSet::new(),
        VariantPayload::Fields(fields) => fields,
        VariantPayload::Single(ty) => {
            let tag = resolve(ty);
            if tag == "Bool" {
                return BTreeSet::from([Slot::Scalar]);
            }
            let Some(fields) = declarations().find_map(|decl| match decl {
                TypeDecl::Record { name, fields, .. } if name == &tag => Some(fields),
                _ => None,
            }) else {
                return BTreeSet::new();
            };
            fields
        }
    };
    fields
        .iter()
        .filter(|f| resolve(&f.ty) == "Bool")
        .map(|f| Slot::Field(f.name.clone()))
        .collect()
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) enum Term {
    Constant(bool),
    Read(Slot),
    // Temporary marker used only for the policy-free dependency pass.
    Input(Slot),
    Not(Box<Term>),
    And(Box<Term>, Box<Term>),
    Or(Box<Term>, Box<Term>),
    Equal(Box<Term>, Box<Term>),
    Unknown,
}

impl Term {
    pub(super) fn combine(a: Value, op: &str, b: Value) -> Value {
        // Even when one input is opaque, a saved false in an AND or
        // saved true in an OR determines the result. Keep both outcomes
        // whenever the other input could still change the decision.
        let partial =
            matches!(op, "&&" | "||") && (matches!(a, Value::Bit(_)) || matches!(b, Value::Bit(_)));
        let bit = |v| match v {
            Value::Flag(b) => Some(Box::new(Self::Constant(b))),
            Value::Bit(term) => Some(Box::new(term)),
            _ if partial => Some(Box::new(Self::Unknown)),
            _ => None,
        };
        let (Some(a), Some(b)) = (bit(a), bit(b)) else {
            return Value::Unknown;
        };
        let term = match op {
            "&&" => Self::And(a, b),
            "||" => Self::Or(a, b),
            "==" => Self::Equal(a, b),
            "!=" => Self::Not(Box::new(Self::Equal(a, b))),
            _ => return Value::Unknown,
        };
        // Reused aliases must not expand to an exponential TLA+ expression.
        if term.size() > 32 {
            Value::Unknown
        } else {
            Value::Bit(term)
        }
    }

    fn size(&self) -> usize {
        match self {
            Self::Not(a) => 1 + a.size(),
            Self::And(a, b) | Self::Or(a, b) | Self::Equal(a, b) => 1 + a.size() + b.size(),
            _ => 1,
        }
    }

    fn visit(&self, record: &mut impl FnMut(&Slot)) {
        match self {
            Self::Read(slot) => record(slot),
            Self::Not(a) => a.visit(record),
            Self::And(a, b) | Self::Or(a, b) | Self::Equal(a, b) => {
                a.visit(record);
                b.visit(record);
            }
            Self::Constant(_) | Self::Unknown | Self::Input(_) => {}
        }
    }

    pub(super) fn inputs(&self, fields: &mut BTreeSet<Slot>) {
        match self {
            Self::Input(slot) => {
                fields.insert(slot.clone());
            }
            Self::Not(a) => a.inputs(fields),
            Self::And(a, b) | Self::Or(a, b) | Self::Equal(a, b) => {
                a.inputs(fields);
                b.inputs(fields);
            }
            _ => {}
        }
    }

    pub(super) fn render(&self) -> String {
        match self {
            Self::Constant(n) => u8::from(*n).to_string(),
            Self::Read(slot) => format!("bit_{}", slot.key()),
            Self::Not(a) => format!("BitNot({})", a.render()),
            Self::And(a, b) => format!("BitAnd({}, {})", a.render(), b.render()),
            Self::Or(a, b) => format!("BitOr({}, {})", a.render(), b.render()),
            Self::Equal(a, b) => format!("BitEqual({}, {})", a.render(), b.render()),
            Self::Unknown | Self::Input(_) => "2".into(),
        }
    }
}

#[derive(Default)]
pub(crate) struct Booleans {
    pub active: BTreeMap<Slot, BTreeSet<String>>,
}

impl Booleans {
    pub(super) fn collect(&mut self, groups: &[Group<'_>]) {
        // Build backward dependencies by (state, slot). Only read the
        // field in states where this very value can reach a decision.
        let mut work = Vec::new();
        let mut incoming = BTreeMap::<_, Vec<_>>::new();
        for (state, handlers) in groups {
            for leaf in handlers.iter().flat_map(|(_, leaves)| leaves) {
                incoming
                    .entry(&leaf.next_state)
                    .or_default()
                    .push((&state.state_tag, &leaf.facts.fields));
                for guard in &leaf.facts.guards {
                    if let Guard::Boolean(term, _, _) = guard {
                        term.visit(&mut |slot| work.push((&state.state_tag, slot.clone())));
                    }
                }
            }
        }
        while let Some((state, slot)) = work.pop() {
            if !self
                .active
                .entry(slot.clone())
                .or_default()
                .insert(state.clone())
            {
                continue;
            }
            for (prior, fields) in incoming.get(state).into_iter().flatten() {
                fields
                    .boolean(&slot)
                    .visit(&mut |source| work.push((prior, source.clone())));
            }
        }
    }

    pub(super) fn variables(&self) -> impl Iterator<Item = String> + '_ {
        self.active.keys().map(|slot| format!("bit_{}", slot.key()))
    }

    pub(super) fn definitions(&self, out: &mut String) {
        if self.active.is_empty() {
            return;
        }
        out.push_str(
            r"\* Saved Boolean: 0 = false, 1 = true, 2 = unknown.
BitNot(a) == IF a = 2 THEN 2 ELSE 1 - a
BitAnd(a, b) == IF a = 0 \/ b = 0 THEN 0 ELSE IF a = 1 /\ b = 1 THEN 1 ELSE 2
BitOr(a, b) == IF a = 1 \/ b = 1 THEN 1 ELSE IF a = 0 /\ b = 0 THEN 0 ELSE 2
BitEqual(a, b) == IF a = 2 \/ b = 2 THEN 2 ELSE IF a = b THEN 1 ELSE 0
",
        );
    }

    pub(super) fn types(&self, out: &mut String) {
        for name in self.variables() {
            let _ = writeln!(out, "  /\\ {name} \\in 0..2");
        }
    }

    pub(super) fn emit(&self, out: &mut String, leaf: &LeafTransition, initial: bool) {
        let prime = if initial { "" } else { "'" };
        for (slot, states) in &self.active {
            let value = if states.contains(&leaf.next_state) {
                leaf.facts.fields.boolean(slot)
            } else {
                Term::Unknown
            };
            let _ = writeln!(out, "  /\\ bit_{}{prime} = {}", slot.key(), value.render());
        }
    }
}
