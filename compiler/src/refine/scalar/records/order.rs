//! Reversing two unchanged pure calls matters only when both fail.
//! Each cause below is sufficient on its own to identify the first
//! public error. Unclassified paths still need the other call to succeed.
use super::super::{alias, and, Check, Env, Kind, Query, Subject, Value};
use super::{checked, fields};
use crate::ast::{Expr, FnDecl, Program};
use std::fmt::Write;

#[derive(PartialEq)]
enum Error<'a> {
    Arithmetic(&'a str),
    Refinement(&'a str),
    Return(&'a str, &'a str),
}

struct Cause<'a> {
    error: Error<'a>,
    when: String,
    value: Option<String>,
}

struct Outcome<'a> {
    success: String,
    raw: Value,
    causes: Vec<Cause<'a>>,
}

fn refined(p: &Program, name: &str) -> bool {
    // The scalar domain accepts only simple, non-throwing predicates.
    matches!(alias(p, name), Ok((base, Some(_))) if matches!(base.name.as_str(), "Int" | "Nat"))
}

fn outcome<'a>(q: &mut Query, p: &Program, f: &'a FnDecl, env: &Env) -> Check<Outcome<'a>> {
    let raw = q.expr(p, env, &f.body, 0)?;
    let success = checked(q, p, f, raw.clone())?.ok;
    let ty = f.ret_ty.name.as_str();
    let mut causes = vec![];
    let error = match ty {
        // ProtocolError identifies both the callee's result path and type.
        "Nat" | "Duration" | "AttemptId" => Some(Error::Return(&f.name, ty)),
        _ if refined(p, ty) => Some(Error::Refinement(ty)),
        _ => None,
    };
    if let Some(error) = error {
        causes.push(Cause {
            error,
            when: format!("(and {} (not {success}))", raw.ok),
            value: Some(raw.term.clone()),
        });
    }
    Ok(Outcome { success, raw, causes })
}

// Follow only the first subexpression. It runs unconditionally with the
// same bindings. Do not walk into later lets, a conditional branch or a
// callee's body. Use the same scalar evaluator for all success conditions.
fn prefix<'a>(q: &mut Query, p: &'a Program, env: &Env, mut e: &'a Expr, result: &mut Outcome<'a>) -> Check<()> {
    let mut value = result.raw.clone();
    for depth in 1..=8 {
        let first = match e {
            Expr::BinOp { op, lhs, rhs, .. } => {
                let left = q.expr(p, env, lhs, depth)?;
                if value.kind == Kind::Number && matches!(op.as_str(), "+" | "-" | "*" | "/") {
                    let right = q.expr(p, env, rhs, depth)?;
                    // With successful operands division can fail only at zero,
                    // the other operators only on overflow.
                    result.causes.push(Cause {
                        error: Error::Arithmetic(op),
                        when: format!("(and {} {} (not {}))", left.ok, right.ok, value.ok),
                        value: None,
                    });
                }
                value = left;
                e = lhs;
                continue;
            }
            Expr::Call {
                module: None,
                callee,
                args,
                ..
            } if !args.is_empty() => {
                let f = p.functions.iter().find(|f| f.name == *callee).ok_or("Missing helper")?;
                let ty = &f.params.first().ok_or("Missing parameter")?.ty.name;
                value = q.expr(p, env, &args[0], depth)?;
                if refined(p, ty) {
                    // JS evaluates ALL arguments before checking parameter one.
                    let mut prior = vec![value.ok.clone()];
                    for arg in &args[1..] {
                        prior.push(q.expr(p, env, arg, depth)?.ok);
                    }
                    let valid = q.domain(p, ty, &value)?;
                    result.causes.push(Cause {
                        error: Error::Refinement(ty),
                        when: format!("(and {} (not {valid}))", and(&prior)),
                        value: Some(value.term.clone()),
                    });
                }
                e = &args[0];
                continue;
            }
            Expr::Block { lets, .. } if !lets.is_empty() => &lets[0].value,
            Expr::UnaryOp { expr, .. } => expr,
            Expr::If { cond, .. } => cond,
            _ => break,
        };
        value = q.expr(p, env, first, depth)?;
        e = first;
    }
    Ok(())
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
    let (left, right) = (side("first."), side("second."));
    let mut a = outcome(&mut q, p, x, &left)?;
    let mut b = outcome(&mut q, p, y, &right)?;
    // Optional evidence. If the expression budget runs out the success
    // conditions above remain valid and no new cause is inferred.
    let _ = prefix(&mut q, p, &left, &x.body, &mut a);
    let _ = prefix(&mut q, p, &right, &y.body, &mut b);
    let mut alternatives = vec![a.success, b.success];
    for l in &a.causes {
        for r in b.causes.iter().filter(|r| r.error == l.error) {
            let class = match l.error {
                Error::Arithmetic(_) => "Arithmetic",
                Error::Refinement(_) => "Refinement",
                Error::Return(..) => "Protocol",
            };
            // Same declaration fixes the predicate and message. Preserve
            // rejected integers, including the single canonical zero.
            let same = match (&l.value, &r.value) {
                (Some(x), Some(y)) => format!("(= {x} {y})"),
                (None, None) => "true".into(),
                _ => continue,
            };
            let key = format!("same{class}Error{}", alternatives.len());
            writeln!(q.lines, "(define-fun {key} () Bool (and {} {} {same}))", l.when, r.when).unwrap();
            alternatives.push(key);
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
