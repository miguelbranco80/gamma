//! Reversing two unchanged pure calls matters only when both fail.
//! Each cause below is sufficient on its own to identify the first
//! public error. Unclassified paths still need the other call to succeed.
use super::super::{alias, Check, Env, Kind, Query, Subject, Value};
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
    Ok(Outcome { success, causes })
}

// A recorded error must be reached before any other failure. Reuse the
// checked value evaluator for each guard. Stop after eight levels or 16
// candidate causes. There is no assumption about the remaining paths.
fn causes<'a>(
    q: &mut Query,
    p: &'a Program,
    env: &Env,
    e: &'a Expr,
    at: &str,
    depth: usize,
    out: &mut Vec<Cause<'a>>,
) -> Check<Value> {
    let value = q.expr(p, env, e, depth)?;
    if depth >= 8 || out.len() >= 16 {
        return Ok(value);
    }
    let d = depth + 1;
    match e {
        Expr::BinOp { op, lhs, rhs, .. } => {
            let left = causes(q, p, env, lhs, at, d, out)?;
            let right_at = match op.as_str() {
                "&&" => format!("(and {at} {} {})", left.ok, left.term),
                "||" => format!("(and {at} {} (not {}))", left.ok, left.term),
                _ => format!("(and {at} {})", left.ok),
            };
            let right = causes(q, p, env, rhs, &right_at, d, out)?;
            if out.len() < 16 && value.kind == Kind::Number && matches!(op.as_str(), "+" | "-" | "*" | "/") {
                // Successful operands exclude every other error at this node.
                out.push(Cause {
                    error: Error::Arithmetic(op),
                    when: format!("(and {right_at} {} (not {}))", right.ok, value.ok),
                    value: None,
                });
            }
        }
        Expr::UnaryOp { expr, .. } => {
            causes(q, p, env, expr, at, d, out)?;
        }
        Expr::If {
            cond,
            then_expr,
            else_expr,
            ..
        } => {
            let c = causes(q, p, env, cond, at, d, out)?;
            let yes = format!("(and {at} {} {})", c.ok, c.term);
            let no = format!("(and {at} {} (not {}))", c.ok, c.term);
            causes(q, p, env, then_expr, &yes, d, out)?;
            causes(q, p, env, else_expr, &no, d, out)?;
        }
        Expr::Block { lets, tail, .. } => {
            let mut local = env.clone();
            let mut next = at.to_string();
            for binding in lets {
                let v = causes(q, p, &local, &binding.value, &next, d, out)?;
                next = q.bind(Kind::Boolean, format!("(and {next} {})", v.ok));
                local.insert(binding.name.clone(), v);
            }
            causes(q, p, &local, tail, &next, d, out)?;
        }
        Expr::Call {
            module: None,
            callee,
            args,
            ..
        } => {
            let f = p.functions.iter().find(|f| f.name == *callee).ok_or("Missing helper")?;
            // JS evaluates ALL arguments before validating any parameter.
            let mut arguments = vec![];
            let mut next = at.to_string();
            for arg in args {
                let v = causes(q, p, env, arg, &next, d, out)?;
                next = q.bind(Kind::Boolean, format!("(and {next} {})", v.ok));
                arguments.push(v);
            }
            for (param, argument) in f.params.iter().zip(arguments) {
                let ty = &param.ty.name;
                let valid = q.domain(p, ty, &argument)?;
                if out.len() < 16 && refined(p, ty) {
                    out.push(Cause {
                        error: Error::Refinement(ty),
                        when: format!("(and {next} (not {valid}))"),
                        value: Some(argument.term),
                    });
                }
                next = q.bind(Kind::Boolean, format!("(and {next} {valid})"));
            }
        }
        _ => {}
    }
    Ok(value)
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
    let _ = causes(&mut q, p, &left, &x.body, "true", 0, &mut a.causes);
    let _ = causes(&mut q, p, &right, &y.body, "true", 0, &mut b.causes);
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
