//! Small expressions that can survive a suspension. A path names an
//! argument or one incoming payload. Before treating an input as a stable
//! value the consumer must exclude a second occurrence of that event.
use crate::ast::{Expr, Program};
use crate::codegen_ts::to_camel;
use crate::json::string;
use std::collections::BTreeMap;

pub(super) type Env = BTreeMap<String, Origin>;

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(super) enum Origin {
    #[default]
    Unknown,
    Path(Vec<String>),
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
        if let (
            Self::Record {
                fields: a,
                complete,
            },
            Self::Record { fields: mut b, .. },
        ) = (&mut *self, other)
        {
            // The intersection may still justify a field read. Never treat
            // two identical projections as equality of the whole records.
            *complete = false;
            a.retain(|k, v| {
                v.join(b.remove(k).unwrap_or_default());
                *v != Self::Unknown
            });
        } else {
            *self = Self::Unknown;
        }
    }

    pub(super) fn get(self, field: &str) -> Self {
        let key = to_camel(field);
        match self {
            Self::Record { mut fields, .. } => fields.remove(&key).unwrap_or_default(),
            Self::Path(mut path) => {
                path.push(key);
                Self::Path(path)
            }
            _ => Self::Unknown,
        }
    }

    // Bound duplication even when one helper repeatedly doubles its input.
    fn size(&self) -> usize {
        1 + match self {
            Self::Record { fields, .. } => fields.values().map(Self::size).sum(),
            Self::Binary(_, a, b) => a.size() + b.size(),
            Self::Path(keys) => keys.len(),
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
                module: None,
                callee,
                args,
                ..
            } => {
                let Some(f) = self
                    .program
                    .functions
                    .iter()
                    .find(|f| &f.name == callee && f.params.len() == args.len())
                else {
                    return Origin::Unknown;
                };
                // A pure call has no access to the caller's bindings.
                let mut locals = Env::new();
                for (param, arg) in f.params.iter().zip(args) {
                    locals.insert(param.name.clone(), self.eval(arg, env, depth + 1));
                }
                self.eval(&f.body, &locals, depth + 1)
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
