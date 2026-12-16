//! A generated helper validates its complete arguments before running
//! its body. For flat records quantify each validated leaf independently.
//! Do not assume that a record built at another expression is valid.
use super::{and, ensure, kind, Check, Env, Query, Subject, Value};
use crate::ast::*;

fn fields(p: &Program, f: &FnDecl) -> Check<Vec<FieldDecl>> {
    ensure(p.imported_modules.is_empty(), "Record helper imports are unsupported")?;
    let mut leaves = vec![];
    for param in &f.params {
        ensure(param.ty.args.is_empty(), "Generic helper parameter")?;
        if kind(p, &param.ty.name).is_ok() {
            leaves.push(param.clone());
            continue;
        }
        let fields = p
            .types
            .iter()
            .find_map(|ty| match ty {
                TypeDecl::Record {
                    name,
                    fields,
                    is_linear: false,
                    is_sealed: false,
                    ..
                } if name == &param.ty.name => Some(fields),
                _ => None,
            })
            .ok_or("Expected a local ordinary record")?;
        ensure(!fields.is_empty(), "Empty record parameter")?;
        for member in fields {
            leaves.push(FieldDecl {
                name: format!("{}.{}", param.name, member.name),
                ..member.clone()
            });
        }
    }
    ensure(leaves.len() <= 64, "Too many helper inputs")?;
    Ok(leaves)
}

fn body(q: &mut Query, p: &Program, f: &FnDecl, env: &Env) -> Check<Value> {
    ensure(f.ret_ty.args.is_empty(), "Generic helper result")?;
    let value = q.expr(p, env, &f.body, 0)?;
    let valid = q.domain(p, &f.ret_ty.name, &value)?;
    Ok(q.value(value.kind, value.term, and(&[value.ok, valid])))
}

// Both calls receive independently quantified arguments, even if their
// parameter names or types coincide. If each could fail, the product
// contains a pair on which both fail. The domain itself must be nonempty.
pub(in crate::refine) fn one_total(p: &Program, x: &FnDecl, y: &FnDecl) -> Check<String> {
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
    let a = body(&mut q, p, x, &side("first."))?;
    let b = body(&mut q, p, y, &side("second."))?;
    let label = format!("{} or {}", x.name, y.name);
    q.finish(
        Subject::Helper(&label),
        vec![format!("(or {} {})", a.ok, b.ok)],
        &[],
        &[],
    )
}

pub(super) fn function(a: &Program, b: &Program, x: &FnDecl, y: &FnDecl) -> Check<String> {
    ensure(
        x.params.len() == y.params.len()
            && x.params
                .iter()
                .zip(&y.params)
                .all(|(s, t)| s.name == t.name && s.ty.name == t.ty.name),
        "Changed record helper signature",
    )?;
    let mut q = Query::default();
    // parameters checks both domains for every leaf, even unused fields.
    let env = q.parameters(a, b, &fields(a, x)?, &fields(b, y)?, false)?;
    let left = body(&mut q, a, x, &env)?;
    let right = body(&mut q, b, y, &env)?;
    q.finish(Subject::Helper(&x.name), vec![], &[left], &[right])
}
