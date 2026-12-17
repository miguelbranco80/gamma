//! Reversing two unchanged pure calls matters only when both fail.
//! Each cause below is sufficient on its own to identify the first
//! public error. Unclassified paths still need the other call to succeed.
use super::super::{alias, ensure, Check, Env, Kind, Query, Subject, Value};
use super::{checked, fields};
use crate::ast::{Expr, FieldDecl, FnDecl, Program};
use std::collections::BTreeMap;
use std::fmt::Write;

const MAX_CAUSES: usize = 16;

#[derive(PartialEq)]
enum Error<'a> {
    Arithmetic(&'a str),
    Refinement(&'a str),
    Protocol {
        helper: &'a str,
        parameter: Option<&'a str>,
        expected: &'a str,
    },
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

// Plain numeric rejection names the helper and its parameter or result.
// A refinement reports the type, predicate and rejected integer instead.
fn rejection<'a>(
    p: &Program,
    f: &'a FnDecl,
    param: Option<&'a FieldDecl>,
    value: &Value,
    when: String,
    out: &mut Vec<Cause<'a>>,
) {
    if out.len() >= MAX_CAUSES {
        return;
    }
    let ty = param.map_or(&f.ret_ty, |param| &param.ty).name.as_str();
    let error = match ty {
        "Nat" | "Duration" | "AttemptId" => Error::Protocol {
            helper: &f.name,
            parameter: param.map(|x| x.name.as_str()),
            expected: ty,
        },
        // The scalar domain accepts only simple, non-throwing predicates.
        _ if matches!(alias(p, ty), Ok((base, Some(_))) if matches!(base.name.as_str(), "Int" | "Nat")) => {
            Error::Refinement(ty)
        }
        _ => return,
    };
    out.push(Cause {
        error,
        when,
        value: Some(value.term.clone()),
    });
}

fn outcome<'a>(q: &mut Query, p: &Program, f: &'a FnDecl, env: &Env) -> Check<Outcome<'a>> {
    let raw = q.expr(p, env, &f.body, 0)?;
    let success = checked(q, p, f, raw.clone())?.ok;
    let mut causes = vec![];
    let when = format!("(and {} (not {success}))", raw.ok);
    rejection(p, f, None, &raw, when, &mut causes);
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
    if depth >= 8 || out.len() >= MAX_CAUSES {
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
            if out.len() < MAX_CAUSES && value.kind == Kind::Number && matches!(op.as_str(), "+" | "-" | "*" | "/") {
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
            let mut local = Env::new();
            for (param, argument) in f.params.iter().zip(arguments) {
                let valid = q.domain(p, &param.ty.name, &argument)?;
                rejection(p, f, Some(param), &argument, format!("(and {next} (not {valid}))"), out);
                next = q.bind(Kind::Boolean, format!("(and {next} {valid})"));
                local.insert(param.name.clone(), argument);
            }
            // Only enter the callee after all validations. Once its body
            // succeeds, failure of the call can only be result rejection.
            let raw = causes(q, p, &local, &f.body, &next, d, out)?;
            let when = format!("(and {next} {} (not {}))", raw.ok, value.ok);
            rejection(p, f, None, &raw, when, out);
        }
        _ => {}
    }
    Ok(value)
}

// Only repeated reads share a value. Parameter or helper names alone
// imply nothing. The solver still checks that the joint domain is nonempty.
fn arguments(
    q: &mut Query,
    p: &Program,
    (x, left): (&FnDecl, &[String]),
    (y, right): (&FnDecl, &[String]),
) -> Check<(Env, Env, bool)> {
    let mut args: Vec<FieldDecl> = vec![];
    let mut sources = BTreeMap::new();
    let mut copies = vec![];
    for (prefix, f, paths) in [("first.", x, left), ("second.", y, right)] {
        let inputs: BTreeMap<_, _> = f
            .params
            .iter()
            .zip(paths)
            .map(|(p, path)| (p.name.as_str(), path))
            .collect();
        for mut field in fields(p, f)? {
            // A record argument and a direct read of one of its fields
            // can refer to the same leaf under different parameter names.
            let root = field.name.split('.').next().unwrap();
            let path = inputs.get(root).ok_or("Missing validated helper input")?;
            let source = format!("{path}{}", &field.name[root.len()..]);
            field.name.insert_str(0, prefix);
            let index = *sources.entry(source).or_insert(args.len());
            if let Some(first) = args.get(index) {
                ensure(
                    first.ty.name == field.ty.name && field.ty.args.is_empty(),
                    "Shared input type mismatch",
                )?;
                copies.push((field.name, first.name.clone()));
            } else {
                args.push(field);
            }
        }
    }
    // One variable per distinct source also leaves the replay model
    // with one candidate per input, even for repeated projections.
    let mut env = q.parameters(p, p, &args, &args, false)?;
    let shared = !copies.is_empty();
    for (name, first) in copies {
        let value = env[&first].clone();
        ensure(env.insert(name, value).is_none(), "Duplicate scalar input")?;
    }
    let side = |prefix: &str| {
        env.iter()
            .filter_map(|(key, value)| Some((key.strip_prefix(prefix)?.to_string(), value.clone())))
            .collect::<Env>()
    };
    Ok((side("first."), side("second."), shared))
}

pub(in crate::refine) fn call_order(
    p: &Program,
    (x, first): (&FnDecl, &[String]),
    (y, second): (&FnDecl, &[String]),
) -> Check<(String, bool)> {
    let mut q = Query::default();
    let (left, right, shared) = arguments(&mut q, p, (x, first), (y, second))?;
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
                Error::Protocol { .. } => "Protocol",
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
    // With shared inputs the calls can fail on disjoint subsets even if
    // neither helper is total in isolation.
    let compares_errors = alternatives.len() > 2 || shared;
    let label = if compares_errors {
        format!("first error from {} and {}", x.name, y.name)
    } else {
        format!("{} or {}", x.name, y.name)
    };
    let safe = format!("(or {})", alternatives.join(" "));
    Ok((q.finish(Subject::Order(&label), vec![safe], &[], &[])?, compares_errors))
}
