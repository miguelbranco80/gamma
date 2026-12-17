//! Expand an extra helper only when all its argument and result checks are
//! redundant. The surrounding decision still has to match in full.
use super::{Env, Pass, Shape};
use crate::ast::*;
use std::collections::BTreeMap;

// Simultaneous substitution. No intervening binder or call, and never
// substitute again inside a caller's expression.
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

impl<'a> Pass<'a, '_> {
    // Match defineValues.check, including its two integer domains. A
    // literal has already passed the safe-integer test in read(). Checking
    // a user refinement remains an obligation even on a primitive read.
    fn admitted(&self, env: &Env<'a>, ty: &TypeRef, value: &Expr) -> bool {
        if !ty.args.is_empty() {
            return false;
        }
        let shape = self.read(env, value);
        match ty.name.as_str() {
            "Int" | "Instant" => shape.scalar() == Some("Int"),
            "Nat" | "Duration" | "AttemptId" => match shape {
                Shape::Scalar("Nat" | "Duration" | "AttemptId") => true,
                Shape::Scalar("Int") => matches!(value, Expr::IntLit(0.., _)),
                _ => false,
            },
            name => matches!(shape, Shape::Scalar(s) | Shape::Fields(_, Some(s)) if s == name),
        }
    }

    pub(super) fn expanded_call(
        &self,
        env: &Env<'a>,
        name: &str,
        args: &[Expr],
    ) -> Option<(Expr, &'static str)> {
        let f = self.p.functions.iter().find(|f| f.name == name)?;
        if f.params.len() != args.len()
            || !f.ret_ty.args.is_empty()
            || (f.ret_ty.name != "Bool" && !matches!(f.body, Expr::RecordLit { .. }))
        {
            return None;
        }
        let mut actual = BTreeMap::new();
        for (param, arg) in f.params.iter().zip(args) {
            // Even a discarded or repeated argument is evaluated once
            // before any parameter validator runs.
            if !self.admitted(env, &param.ty, arg)
                || param.name == "now"
                || actual.insert(param.name.as_str(), arg).is_some()
            {
                return None;
            }
        }
        let mut body = f.body.clone();
        if f.ret_ty.name == "Bool" {
            substitute(&mut body, &actual)?;
            return self
                .total_test(env, &body)
                .then_some((body, "an extracted test on validated values"));
        }

        // The checker establishes exactly one initializer per declared
        // field. Preserve their order and prove the result validator field
        // by field, using the actual reads rather than the formal types.
        let Expr::RecordLit {
            type_name, fields, ..
        } = &mut body
        else {
            return None;
        };
        let Shape::Fields(decl, Some(record)) = self.ty(&f.ret_ty) else {
            return None;
        };
        if record != type_name || record != f.ret_ty.name || fields.len() != decl.len() {
            return None;
        }
        for (key, value) in fields {
            let field = decl.iter().find(|d| d.name == *key)?;
            substitute(value, &actual)?;
            if !self.admitted(env, &field.ty, value) {
                return None;
            }
        }
        Some((body, "a record constructor on validated values"))
    }
}
