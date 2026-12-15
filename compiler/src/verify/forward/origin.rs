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
    Fields(Env),
    Literal(String),
    Add(Box<Origin>, Box<Origin>),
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
            Self::Add(a, b) => format!(r#"["+",{},{}]"#, a.term_json(), b.term_json()),
            _ => "null".into(),
        }
    }

    pub(super) fn join(&mut self, mut other: Self) {
        if let (Self::Fields(a), Self::Fields(b)) = (&mut *self, &mut other) {
            a.retain(|k, v| {
                v.join(b.remove(k).unwrap_or_default());
                *v != Self::Unknown
            });
        } else if *self != other {
            *self = Self::Unknown;
        }
    }

    fn get(self, field: &str) -> Self {
        let key = to_camel(field);
        match self {
            Self::Fields(mut fields) => fields.remove(&key).unwrap_or_default(),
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
            Self::Fields(fields) => fields.values().map(Self::size).sum(),
            Self::Add(a, b) => a.size() + b.size(),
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
        self.record(Env::new(), fields, env, 0)
    }

    fn record(
        &mut self,
        mut values: Env,
        fields: &[(String, Expr)],
        env: &Env,
        depth: usize,
    ) -> Origin {
        for (key, expr) in fields {
            let value = self.eval(expr, env, depth + 1);
            let key = to_camel(key);
            if value == Origin::Unknown {
                values.remove(&key);
            } else {
                values.insert(key, value);
            }
        }
        Origin::Fields(values)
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
            Expr::BinOp { lhs, op, rhs, .. } if op == "+" => {
                let left = self.eval(lhs, env, depth + 1);
                let right = self.eval(rhs, env, depth + 1);
                if matches!(left, Origin::Unknown | Origin::Fields(_))
                    || matches!(right, Origin::Unknown | Origin::Fields(_))
                {
                    return Origin::Unknown;
                }
                Origin::Add(Box::new(left), Box::new(right))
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
            Expr::RecordLit { fields, .. } => self.record(Env::new(), fields, env, depth),
            Expr::RecordWith { base, updates, .. } => {
                let fields = match self.eval(base, env, depth + 1) {
                    Origin::Fields(fields) => fields,
                    _ => Env::new(),
                };
                self.record(fields, updates, env, depth)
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
