//! A generated helper validates its complete arguments before running
//! its body. For flat records quantify each validated leaf independently.
//! Do not assume that a record built at another expression is valid.
use super::{and, ensure, kind, Check, Env, Query, Subject, Value};
use crate::ast::*;
pub(in crate::refine) mod order;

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
    let value = q.expr(p, env, &f.body, 0)?;
    checked(q, p, f, value)
}

fn checked(q: &mut Query, p: &Program, f: &FnDecl, value: Value) -> Check<Value> {
    ensure(f.ret_ty.args.is_empty(), "Generic helper result")?;
    let valid = q.domain(p, &f.ret_ty.name, &value)?;
    Ok(q.value(value.kind, value.term, and(&[value.ok, valid])))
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
