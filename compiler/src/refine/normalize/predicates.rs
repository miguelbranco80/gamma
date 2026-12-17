//! Compare total Boolean formulas over the validated parameters of a
//! helper. A call still runs all of its input and result checks. Never
//! commute short-circuit tests that might trap or run another helper.
use super::{Env, Pass, Shape};
use crate::{
    ast::*,
    codegen_ts::{emit_expr, to_camel},
};
use std::collections::{BTreeMap, BTreeSet};

// No binder or nested call may capture an argument. In particular the
// right hand side of a substituted identifier is never visited again.
fn substitute(e: &mut Expr, args: &BTreeMap<&str, &Expr>) -> Option<()> {
    match e {
        Expr::Ident { name, .. } => *e = (*args.get(name.as_str())?).clone(),
        Expr::Field { base, .. } | Expr::UnaryOp { expr: base, .. } => substitute(base, args)?,
        Expr::BinOp { lhs, rhs, .. } => {
            substitute(lhs, args)?;
            substitute(rhs, args)?;
        }
        Expr::IntLit(..) | Expr::StrLit(..) | Expr::BoolLit(..) => (),
        _ => return None,
    }
    Some(())
}

fn code(expr: &Expr) -> String {
    emit_expr(expr, &Default::default())
}

// Homogeneous conjunctions and disjunctions, including De Morgan forms.
// A decision guard can also compare validated integer reads by order.
#[derive(Default)]
struct Clause {
    join: Option<&'static str>,
    terms: Vec<Expr>,
    records: bool,
    guard: bool,
}

impl Clause {
    fn connect(&mut self, all: bool) -> Option<()> {
        let op = if all { "&&" } else { "||" };
        (*self.join.get_or_insert(op) == op).then_some(())
    }

    fn push(&mut self, x: &Expr, y: &Expr, equal: bool) {
        let (lhs, rhs) = if code(x) <= code(y) { (x, y) } else { (y, x) };
        self.terms.push(Expr::BinOp {
            op: if equal { "==" } else { "!=" }.into(),
            lhs: Box::new(lhs.clone()),
            rhs: Box::new(rhs.clone()),
            line: x.line(),
        });
    }

    fn finish(mut self) -> Option<Expr> {
        let join = self.join?;
        self.terms.sort_by_cached_key(code);
        self.terms.into_iter().reduce(|x, y| Expr::BinOp {
            op: join.into(),
            line: x.line(),
            lhs: Box::new(x),
            rhs: Box::new(y),
        })
    }
}

impl<'a> Pass<'a, '_> {
    // Normalize only total comparisons in the decision itself. In
    // particular, short-circuiting may hide a failing call or arithmetic.
    pub(super) fn guard(&self, env: &Env<'a>, e: &Expr) -> Option<(Expr, bool)> {
        if !self.total_test(env, e) {
            return None;
        }
        let mut c = Clause {
            guard: true,
            ..Clause::default()
        };
        // Leading negations have already swapped the arms. Give both
        // A || B and !(!A && !B) the same conjunction and arm order.
        let reverse = matches!(e, Expr::BinOp { op, .. } if op == "||");
        self.clause(env, e, reverse, &mut c)?;
        let normal = c.finish()?;
        (reverse || code(e) != code(&normal)).then_some((normal, reverse))
    }

    pub(super) fn total_test(&self, env: &Env<'a>, e: &Expr) -> bool {
        match e {
            Expr::BinOp { op, lhs, rhs, .. } if matches!(op.as_str(), "&&" | "||") => {
                self.total_test(env, lhs) && self.total_test(env, rhs)
            }
            Expr::UnaryOp { op, expr, .. } if op == "!" => self.total_test(env, expr),
            Expr::BinOp { op, lhs, rhs, .. } => self.test(env, op, lhs, rhs),
            _ => matches!(self.read(env, e), Shape::Scalar("Bool")),
        }
    }

    pub(super) fn expanded_test(&self, env: &Env<'a>, name: &str, args: &[Expr]) -> Option<Expr> {
        let f = self.p.functions.iter().find(|f| f.name == name)?;
        if f.params.len() != args.len() || f.ret_ty.name != "Bool" || !f.ret_ty.args.is_empty() {
            return None;
        }
        let mut actual = BTreeMap::new();
        for (param, arg) in f.params.iter().zip(args) {
            // Even unused arguments are evaluated eagerly. Each must be a
            // total read already admitted by this exact parameter validator.
            let kind = match self.read(env, arg) {
                Shape::Scalar(kind) if kind == param.ty.name => kind,
                Shape::Fields(_, Some(record)) => record,
                other => other.scalar()?,
            };
            if kind != param.ty.name
                || !param.ty.args.is_empty()
                || param.name == "now"
                || actual.insert(param.name.as_str(), arg).is_some()
            {
                return None;
            }
        }
        let mut body = f.body.clone();
        substitute(&mut body, &actual)?;
        self.total_test(env, &body).then_some(body)
    }

    pub(super) fn predicates(&mut self, other: &Program, functions: &mut [FnDecl]) {
        for (source, f) in self.p.functions.iter().zip(functions) {
            if !other
                .functions
                .iter()
                .any(|g| g.name == source.name && code(&g.body) != code(&source.body))
            {
                continue;
            }
            if let Some(expr) = self.comparison(source).and_then(Clause::finish) {
                f.body = expr;
                self.rules.insert("a helper comparing validated fields");
            } else {
                helper_choices(&mut f.body, self.rules);
            }
        }
    }

    fn comparison(&self, source: &'a FnDecl) -> Option<Clause> {
        let env: Env = source.params.iter().map(|p| (p.name.clone(), self.ty(&p.ty))).collect();
        if env.len() != source.params.len() || env.contains_key("now") {
            return None;
        }
        let mut c = Clause::default();
        self.clause(&env, &source.body, false, &mut c)?;
        Some(c)
    }

    fn clause(&self, env: &Env<'a>, e: &Expr, negate: bool, c: &mut Clause) -> Option<()> {
        if c.terms.len() >= 128 {
            return None;
        }
        match e {
            Expr::UnaryOp { op, expr, .. } if op == "!" => self.clause(env, expr, !negate, c),
            Expr::BinOp { op, lhs, rhs, .. } if matches!(op.as_str(), "&&" | "||") => {
                c.connect((op == "&&") != negate)?;
                self.clause(env, lhs, negate, c)?;
                self.clause(env, rhs, negate, c)
            }
            Expr::BinOp { op, lhs, rhs, line } if matches!(op.as_str(), "==" | "!=") => {
                let equal = (op == "==") != negate;
                if self.test(env, op, lhs, rhs) {
                    c.push(lhs, rhs, equal);
                    return Some(());
                }
                // sameValue compares exact records by key. An inequality
                // means *some* corresponding field differs, not every one.
                let (Shape::Fields(fields, Some(x)), Shape::Fields(_, Some(y))) =
                    (self.read(env, lhs), self.read(env, rhs))
                else {
                    return None;
                };
                if x != y || fields.is_empty() || fields.len() + c.terms.len() > 128 {
                    return None;
                }
                c.connect(equal)?;
                c.records = true;
                let mut keys = BTreeSet::new();
                for f in fields {
                    if !keys.insert(to_camel(&f.name)) || !matches!(self.ty(&f.ty), Shape::Scalar(_)) {
                        return None;
                    }
                    let field = |base| Expr::Field {
                        base,
                        field: f.name.clone(),
                        line: *line,
                    };
                    c.push(&field(lhs.clone()), &field(rhs.clone()), equal);
                }
                Some(())
            }
            Expr::BinOp { op, lhs, rhs, line } if c.guard && self.test(env, op, lhs, rhs) => {
                // All numbers here are validated safe integers. A negated
                // strict inequality includes the equality boundary.
                let (op, a, b) = match (op.as_str(), negate) {
                    ("<", false) | (">=", true) => ("<", lhs, rhs),
                    (">", false) | ("<=", true) => ("<", rhs, lhs),
                    ("<=", false) | (">", true) => ("<=", lhs, rhs),
                    (">=", false) | ("<", true) => ("<=", rhs, lhs),
                    _ => return None,
                };
                c.terms.push(Expr::BinOp {
                    op: op.into(),
                    lhs: a.clone(),
                    rhs: b.clone(),
                    line: *line,
                });
                Some(())
            }
            // A validated Bool (including a local bound to a total test)
            // is already a value. Do not move a call or the binding itself.
            _ if c.guard && matches!(self.read(env, e), Shape::Scalar("Bool")) => {
                c.terms.push(if negate {
                    Expr::UnaryOp {
                        op: "!".into(),
                        expr: Box::new(e.clone()),
                        line: e.line(),
                    }
                } else {
                    e.clone()
                });
                Some(())
            }
            _ => None,
        }
    }
}

// Orient each conditional in its original scope. Keep the function's
// input and result validators, let order, patterns and payload bindings.
// No assumption about a name bound inside a match or a block is needed.
fn helper_choices(e: &mut Expr, rules: &mut super::Rules) {
    match e {
        Expr::If {
            cond,
            then_expr,
            else_expr,
            ..
        } => {
            super::orient(cond, then_expr, else_expr, rules);
            helper_choices(cond, rules);
            helper_choices(then_expr, rules);
            helper_choices(else_expr, rules);
        }
        Expr::Match {
            scrutinee, arms, ..
        } => {
            helper_choices(scrutinee, rules);
            for arm in arms {
                helper_choices(&mut arm.body, rules);
            }
        }
        Expr::Block { lets, tail, .. } => {
            for item in lets {
                helper_choices(&mut item.value, rules);
            }
            helper_choices(tail, rules);
        }
        Expr::Field { base, .. } | Expr::UnaryOp { expr: base, .. } => helper_choices(base, rules),
        Expr::BinOp { lhs, rhs, .. } => {
            helper_choices(lhs, rules);
            helper_choices(rhs, rules);
        }
        Expr::Call { args, .. } => {
            for arg in args {
                helper_choices(arg, rules);
            }
        }
        Expr::RecordWith { base, updates, .. } => {
            helper_choices(base, rules);
            for (_, value) in updates {
                helper_choices(value, rules);
            }
        }
        Expr::RecordLit { fields, .. }
        | Expr::Variant {
            payload: TransitionPayload::Fields(fields),
            ..
        } => {
            for (_, value) in fields {
                helper_choices(value, rules);
            }
        }
        Expr::Variant {
            payload: TransitionPayload::Expr(x),
            ..
        } => helper_choices(x, rules),
        Expr::Variant {
            payload: TransitionPayload::Unit,
            ..
        }
        | Expr::Ident { .. }
        | Expr::IntLit(..)
        | Expr::BoolLit(..)
        | Expr::StrLit(..)
        | Expr::SendExpr { .. } => {}
    }
}

// Source induction uses this only for the body of a validated helper.
// Two equally incomplete projection maps are never evidence of equality.
pub(in crate::refine) fn record_test(p: &Program, f: &FnDecl) -> Option<Expr> {
    if f.ret_ty.name != "Bool" || !f.ret_ty.args.is_empty() {
        return None;
    }
    let pass = Pass {
        p,
        task: false,
        rules: &mut BTreeSet::new(),
        inlined: BTreeSet::new(),
        extra: BTreeSet::new(),
    };
    let comparison = pass.comparison(f)?;
    comparison.records.then_some(comparison)?.finish()
}
