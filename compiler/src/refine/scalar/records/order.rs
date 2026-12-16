//! The calls are unchanged and pure. Reversing them can change the first
//! public error only when both fail. Admit just two cases in which we know
//! exactly what failed. An unknown earlier failure never matches.
use super::super::{alias, and, Check, Env, Kind, Query, Subject, Value};
use super::{checked, fields};
use crate::ast::{Expr, FnDecl, Program};
use std::fmt::Write;

struct Outcome<'a> {
    success: String,
    arithmetic: Option<(&'a str, String)>,
    refinement: Option<(&'a str, Value)>,
}

fn outcome<'a>(q: &mut Query, p: &Program, f: &'a FnDecl, env: &Env) -> Check<Outcome<'a>> {
    let mut arithmetic = None;
    let raw = match &f.body {
        Expr::BinOp { op, lhs, rhs, .. } if matches!(op.as_str(), "+" | "-" | "*" | "/") => {
            let a = q.expr(p, env, lhs, 1)?;
            let b = q.expr(p, env, rhs, 1)?;
            let prior = and(&[a.ok.clone(), b.ok.clone()]);
            let result = q.binary(op, a, b)?;
            // Both operands must already be safe integers. Division can
            // then fail only at zero, the other operations only at overflow.
            if result.kind == Kind::Number {
                arithmetic = Some((op.as_str(), format!("(and {prior} (not {}))", result.ok)));
            }
            result
        }
        _ => q.expr(p, env, &f.body, 0)?,
    };
    let success = checked(q, p, f, raw.clone())?.ok;
    let name = f.ret_ty.name.as_str();
    // The scalar domain accepts only simple, non-throwing predicates.
    // Direct Int and Nat refinements throw RefinementError. A bare Nat
    // can instead throw ProtocolError with the callee's public path.
    let refinement = match alias(p, name) {
        Ok((base, Some(_))) if matches!(base.name.as_str(), "Int" | "Nat") => Some((name, raw)),
        _ => None,
    };
    Ok(Outcome {
        success,
        arithmetic,
        refinement,
    })
}

// Independent arguments even for the same helper or parameter names.
// The solver separately checks that their joint domain is nonempty.
pub(in crate::refine) fn call_order(p: &Program, x: &FnDecl, y: &FnDecl) -> Check<(String, bool)> {
    let mut q = Query::default();
    let mut args = vec![];
    for (prefix, f) in [("first.", x), ("second.", y)] {
        for mut field in fields(p, f)? {
            field.name.insert_str(0, prefix);
            args.push(field);
        }
    }
    let env = q.parameters(p, p, &args, &args, false)?;
    let side = |prefix: &str| {
        env.iter()
            .filter_map(|(key, value)| Some((key.strip_prefix(prefix)?.to_string(), value.clone())))
            .collect::<Env>()
    };
    let a = outcome(&mut q, p, x, &side("first."))?;
    let b = outcome(&mut q, p, y, &side("second."))?;
    let mut alternatives = vec![a.success.clone(), b.success.clone()];
    if let (Some((op, left)), Some((other, right))) = (a.arithmetic, b.arithmetic) {
        if op == other {
            writeln!(q.lines, "(define-fun sameArithmeticError () Bool (and {left} {right}))").unwrap();
            alternatives.push("sameArithmeticError".into());
        }
    }
    if let (Some((ty, left)), Some((other, right))) = (a.refinement, b.refinement) {
        if ty == other {
            // Same local declaration fixes the predicate and diagnostic.
            // Runtime snapshots and arithmetic give integers a single zero.
            writeln!(
                q.lines,
                "(define-fun sameRefinementError () Bool (and {} {} (not {}) (not {}) (= {} {})))",
                left.ok, right.ok, a.success, b.success, left.term, right.term
            )
            .unwrap();
            alternatives.push("sameRefinementError".into());
        }
    }
    let compares_errors = alternatives.len() > 2;
    let label = if compares_errors {
        format!("first error from {} and {}", x.name, y.name)
    } else {
        format!("{} or {}", x.name, y.name)
    };
    let safe = format!("(or {})", alternatives.join(" "));
    Ok((q.finish(Subject::Order(&label), vec![safe], &[], &[])?, compares_errors))
}
