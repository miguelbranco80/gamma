//! Small expressions that can survive a suspension. A path names an
//! argument or one incoming payload. Before treating an input as a stable
//! value the consumer must exclude a second occurrence of that event.
use crate::ast::{Expr, Program, TransitionPayload};
use crate::codegen_ts::to_camel;
use crate::json::string;
use std::collections::{BTreeMap, BTreeSet};

pub(super) type Env = BTreeMap<String, Origin>;

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(super) enum Origin {
    #[default]
    Unknown,
    Path(Vec<String>),
    // A disjunction of copy sources. Never a claim that two values
    // taken from the same kind of event are equal.
    Choices(BTreeSet<Vec<String>>),
    Cases(Env),
    Record {
        fields: Env,
        complete: bool,
    },
    Int(i64),
    Bool(bool),
    Literal(String),
    Binary(String, Box<Origin>, Box<Origin>),
}

impl Origin {
    pub(super) fn arg(key: String) -> Self {
        Self::Path(vec!["arg".into(), key])
    }

    pub(super) fn input(key: &str) -> Self {
        Self::Path(vec!["input".into(), key.into()])
    }

    pub(super) fn copy_json(&self) -> String {
        if let Self::Path(path) = self {
            if let [kind, arg] = path.as_slice() {
                if kind == "arg" {
                    return string(arg);
                }
            }
        }
        "null".into()
    }

    // '+' is overloaded. It denotes concatenation only for string inputs.
    // Keep the tree intact for independent checking of the grouping.
    pub(super) fn term_json(&self) -> String {
        match self {
            Self::Literal(value) => format!(r#"["lit",{}]"#, string(value)),
            Self::Path(path) => format!("[{}]", crate::json::strings(path)),
            Self::Binary(op, a, b) if op == "+" => {
                let (a, b) = (a.term_json(), b.term_json());
                if a == "null" || b == "null" {
                    return "null".into();
                }
                format!(r#"["+",{a},{b}]"#)
            }
            _ => "null".into(),
        }
    }

    pub(super) fn join(&mut self, other: Self) {
        if *self == other {
            return;
        }
        match (&mut *self, other) {
            (
                Self::Record {
                    fields: a,
                    complete,
                },
                Self::Record { fields: mut b, .. },
            ) => {
                // The intersection may still justify a field read. Never treat
                // two identical projections as equality of the whole records.
                *complete = false;
                a.retain(|k, v| {
                    v.join(b.remove(k).unwrap_or_default());
                    *v != Self::Unknown
                });
            }
            (Self::Path(a), Self::Path(b)) => {
                *self = Self::Choices(BTreeSet::from([a.clone(), b]));
            }
            (Self::Choices(a), Self::Path(b)) => {
                a.insert(b);
            }
            (Self::Path(a), Self::Choices(mut b)) => {
                b.insert(a.clone());
                *self = Self::Choices(b);
            }
            (Self::Choices(a), Self::Choices(b)) => a.extend(b),
            (Self::Cases(a), Self::Cases(b)) => {
                // None has no bearing on what a later Some can contain.
                // Two Some branches must agree on every retained field.
                for (tag, value) in b {
                    match a.entry(tag) {
                        std::collections::btree_map::Entry::Occupied(mut prev) => {
                            prev.get_mut().join(value)
                        }
                        std::collections::btree_map::Entry::Vacant(slot) => {
                            slot.insert(value);
                        }
                    }
                }
            }
            _ => *self = Self::Unknown,
        }
        if self.size() > 256 {
            *self = Self::Unknown;
        }
    }

    pub(super) fn payload(&self, tag: &str) -> Self {
        match self {
            Self::Cases(values) => values.get(tag).cloned().unwrap_or_default(),
            // The binding exists only when this case matched. A copied
            // variant stores its payload in the wire field named value.
            // A release check substitutes a later saved projection back
            // through constructors. Distinguish an absent case from an
            // unknown value. No ordinary input or argument uses this root.
            Self::Path(path) if path[0] == "saved" || path[0] == "arrival" => {
                let mut path = path.clone();
                path.push(format!("@{tag}"));
                Self::Path(path)
            }
            Self::Path(_) | Self::Choices(_) => self.clone().get("value"),
            _ => Self::Unknown,
        }
    }

    pub(super) fn get(self, field: &str) -> Self {
        let key = to_camel(field);
        match self {
            Self::Record { mut fields, .. } => fields.remove(&key).unwrap_or_default(),
            Self::Choices(options) => Self::Choices(
                options
                    .into_iter()
                    .map(|mut path| {
                        path.push(key.clone());
                        path
                    })
                    .collect(),
            ),
            Self::Path(mut path) => {
                path.push(key);
                Self::Path(path)
            }
            _ => Self::Unknown,
        }
    }

    // Bound duplication even when one helper repeatedly doubles its input.
    pub(super) fn size(&self) -> usize {
        1 + match self {
            Self::Cases(fields) | Self::Record { fields, .. } => {
                fields.values().map(Self::size).sum()
            }
            Self::Binary(_, a, b) => a.size() + b.size(),
            Self::Path(keys) => keys.len(),
            Self::Choices(paths) => paths.iter().map(Vec::len).sum(),
            _ => 0,
        }
    }
}

pub(super) struct Evaluate<'a> {
    program: &'a Program,
    remaining: usize,
}

impl<'a> Evaluate<'a> {
    pub(super) fn new(program: &'a Program) -> Self {
        Self {
            program,
            remaining: 512,
        }
    }

    pub(super) fn fields(&mut self, fields: &[(String, Expr)], env: &Env) -> Origin {
        self.record(Env::new(), true, fields, env, 0)
    }

    fn record(
        &mut self,
        mut values: Env,
        mut complete: bool,
        fields: &[(String, Expr)],
        env: &Env,
        depth: usize,
    ) -> Origin {
        for (key, expr) in fields {
            let value = self.eval(expr, env, depth + 1);
            let key = to_camel(key);
            if value == Origin::Unknown {
                complete = false;
                values.remove(&key);
            } else {
                values.insert(key, value);
            }
        }
        Origin::Record {
            fields: values,
            complete,
        }
    }

    pub(super) fn origin(&mut self, expr: &Expr, env: &Env) -> Origin {
        self.eval(expr, env, 0)
    }

    fn eval(&mut self, expr: &Expr, env: &Env, depth: usize) -> Origin {
        if self.remaining == 0 || depth > 48 {
            return Origin::Unknown;
        }
        self.remaining -= 1;
        let value = match expr {
            Expr::Ident { name, .. } if name != "now" => env.get(name).cloned().unwrap_or_default(),
            Expr::StrLit(value, _) => Origin::Literal(value.clone()),
            Expr::IntLit(n, _) => Origin::Int(*n),
            Expr::BoolLit(b, _) => Origin::Bool(*b),
            Expr::BinOp { lhs, op, rhs, .. } if matches!(op.as_str(), "+" | "-" | "*" | "/") => {
                let left = self.eval(lhs, env, depth + 1);
                let right = self.eval(rhs, env, depth + 1);
                if matches!(left, Origin::Unknown | Origin::Record { .. })
                    || matches!(right, Origin::Unknown | Origin::Record { .. })
                {
                    return Origin::Unknown;
                }
                Origin::Binary(op.clone(), Box::new(left), Box::new(right))
            }
            Expr::Field { base, field, .. } => self.eval(base, env, depth + 1).get(field),
            Expr::If {
                then_expr,
                else_expr,
                ..
            } => {
                let mut value = self.eval(then_expr, env, depth + 1);
                value.join(self.eval(else_expr, env, depth + 1));
                value
            }
            Expr::Match {
                scrutinee, arms, ..
            } => {
                let variant = self.eval(scrutinee, env, depth + 1);
                arms.iter()
                    .map(|a| {
                        let mut local = env.clone();
                        if let Some(b) = &a.binding {
                            local.insert(b.clone(), variant.payload(&a.tag));
                        }
                        self.eval(&a.body, &local, depth + 1)
                    })
                    .reduce(|mut common, value| {
                        common.join(value);
                        common
                    })
                    .unwrap_or_default()
            }
            Expr::Variant { tag, payload, .. } => {
                let inner = match payload {
                    TransitionPayload::Unit => Origin::Unknown,
                    TransitionPayload::Expr(e) => self.eval(e, env, depth + 1),
                    TransitionPayload::Fields(fields) => {
                        self.record(Env::new(), true, fields, env, depth)
                    }
                };
                Origin::Cases(Env::from([(tag.clone(), inner)]))
            }
            Expr::RecordLit { fields, .. } => self.record(Env::new(), true, fields, env, depth),
            Expr::RecordWith { base, updates, .. } => {
                let (fields, complete) = match self.eval(base, env, depth + 1) {
                    Origin::Record { fields, complete } => (fields, complete),
                    _ => (Env::new(), false),
                };
                self.record(fields, complete, updates, env, depth)
            }
            Expr::Block { lets, tail, .. } => {
                let mut locals = env.clone();
                for binding in lets {
                    let v = self.eval(&binding.value, &locals, depth + 1);
                    locals.insert(binding.name.clone(), v);
                }
                self.eval(tail, &locals, depth + 1)
            }
            Expr::Call {
                module,
                callee,
                args,
                ..
            } => {
                let scope = if let Some(name) = module {
                    let mut matches = self
                        .program
                        .imported_modules
                        .iter()
                        .filter(|m| &m.module_name == name);
                    let (Some(m), None) = (matches.next(), matches.next()) else {
                        return Origin::Unknown;
                    };
                    m
                } else {
                    self.program
                };
                let mut matches = scope
                    .functions
                    .iter()
                    .filter(|f| &f.name == callee && f.params.len() == args.len());
                let (Some(f), None) = (matches.next(), matches.next()) else {
                    return Origin::Unknown;
                };
                // A pure call has no access to the caller's bindings.
                let mut locals = Env::new();
                for (param, arg) in f.params.iter().zip(args) {
                    locals.insert(param.name.clone(), self.eval(arg, env, depth + 1));
                }
                // Resolve nested helpers in the declaring module while
                // retaining the caller's remaining expansion budget.
                let mut nested = Evaluate {
                    program: scope,
                    remaining: self.remaining,
                };
                let result = nested.eval(&f.body, &locals, depth + 1);
                self.remaining = nested.remaining;
                result
            }
            _ => Origin::Unknown,
        };
        if value.size() > 256 {
            Origin::Unknown
        } else {
            value
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;

    fn pair(amount: i64) -> Origin {
        Origin::Record {
            fields: Env::from([
                ("id".into(), Origin::arg("id".into())),
                ("amount".into(), Origin::Int(amount)),
            ]),
            complete: true,
        }
    }

    #[test]
    fn agreement_of_one_field_does_not_imply_agreement_of_whole_records() {
        let mut row = pair(100);
        row.join(pair(100));
        assert_eq!(row, pair(100));
        row.join(pair(1));
        assert_eq!(row.clone().get("id"), Origin::arg("id".into()));
        assert_eq!(row.clone().get("amount"), Origin::Unknown);
        let saved = row.clone();
        row.join(pair(100));
        assert_eq!(row, saved);
        assert!(matches!(
            row,
            Origin::Record {
                complete: false,
                ..
            }
        ));
    }

    #[test]
    fn numeric_terms_are_not_string_concat_certificates() {
        let sum = Origin::Binary(
            "+".into(),
            Box::new(Origin::arg("x".into())),
            Box::new(Origin::Int(1)),
        );
        assert_eq!(sum.term_json(), "null");
        assert_eq!(sum.copy_json(), "null");
    }
}
#[cfg(test)]
mod case_tests {
    use super::*;

    #[test]
    fn optional_values_only_agree_when_every_present_value_agrees() {
        // Absence, two different values, and an unknown. Check every
        // sequence of five visits against a concrete set of possibilities.
        for mut code in 0..1024 {
            let mut summary: Option<Origin> = None;
            let mut seen = std::collections::BTreeSet::new();
            for _ in 0..5 {
                let which = code % 4;
                code /= 4;
                let (tag, value) = match which {
                    0 => ("None", Origin::Unknown),
                    1 | 2 => {
                        seen.insert(which);
                        ("Some", Origin::Int(which))
                    }
                    _ => {
                        seen.extend([1, 2]);
                        ("Some", Origin::Unknown)
                    }
                };
                let next = Origin::Cases(Env::from([(tag.into(), value)]));
                if let Some(saved) = &mut summary {
                    saved.join(next)
                } else {
                    summary = Some(next)
                }
            }
            let want = if seen.len() == 1 {
                Origin::Int(*seen.first().unwrap())
            } else {
                Origin::Unknown
            };
            assert_eq!(summary.unwrap().payload("Some"), want);
        }
    }
}
