//! A computed arm must preserve every valid old payload, even one which
//! no initialization or handler can produce. No fresh invariant is assumed.
use super::{kind, Env, Query, Subject, Value};
use crate::{
    ast::*,
    codegen_ts::to_camel,
    refine::{ensure, Check},
};

// The caller already checked identical released, claimed and destination
// shapes. Require acceptance by the new reader as a conclusion, never as a
// premise that could exclude a value admitted by the old release.
fn input(q: &mut Query, a: &Program, b: &Program, path: &str, ty: &TypeRef) -> Check<Value> {
    ensure(ty.args.is_empty(), "Expected a scalar saved input")?;
    let x = q.variable(kind(a, &ty.name)?, path);
    let admitted = q.domain(a, &ty.name, &x)?;
    let accepted = q.domain(b, &ty.name, &x)?;
    q.inputs.push(admitted);
    q.domains.push(accepted);
    Ok(x)
}

pub(in crate::refine) fn query(
    a: &Program,
    b: &Program,
    old: &StateVariantDecl,
    arm: &MigrateArm,
) -> Check<String> {
    for p in [a, b] {
        ensure(
            !p.machine.as_ref().unwrap().is_task && p.imported_modules.is_empty(),
            "Computed migrations require an explicit machine without imports",
        )?;
    }
    let binding = arm
        .binding
        .as_deref()
        .ok_or("Missing old payload binding")?;
    let Expr::Variant { tag, payload, .. } = &arm.body else {
        return Err("Unknown migration target".into());
    };
    ensure(tag == &old.tag, "State tag changed")?;
    let mut q = Query {
        saved_payload: true,
        ..Default::default()
    };
    let mut env = Env::new();
    // Include a valid context in a replay, but do not let expressions
    // depend on it. In particular, never equate a key with a saved field.
    for f in &a.machine.as_ref().unwrap().params {
        let key = format!("context.{}", to_camel(&f.name));
        input(&mut q, a, b, &key, &f.ty)?;
    }

    // A scalar, inline record or named record has one fixed layout.
    let fields = match &old.payload {
        VariantPayload::Fields(fs) => fs,
        VariantPayload::Single(ty) if ty.args.is_empty() => {
            if kind(a, &ty.name).is_ok() {
                let TransitionPayload::Expr(e) = payload else {
                    return Err("Expected a scalar result".into());
                };
                let x = input(&mut q, a, b, "value", ty)?;
                env.insert(binding.into(), x.clone());
                let y = q.expr(b, &env, e, 0)?;
                let valid = q.domain(b, &ty.name, &y)?;
                return q.finish(Subject::Migration(tag), vec![valid], &[x], &[y]);
            }
            a.types
                .iter()
                .find_map(|decl| match decl {
                    TypeDecl::Record {
                        name,
                        fields,
                        is_linear: false,
                        is_sealed: false,
                        ..
                    } if name == &ty.name => Some(fields),
                    _ => None,
                })
                .ok_or("Expected a scalar or plain record")?
        }
        _ => return Err("Unsupported computed payload".into()),
    };
    let (writes, partial) = match payload {
        TransitionPayload::Fields(fs) if matches!(old.payload, VariantPayload::Fields(_)) => {
            (fs, false)
        }
        TransitionPayload::Expr(e) => match &**e {
            Expr::RecordLit {
                type_name, fields, ..
            } if matches!(&old.payload, VariantPayload::Single(t) if &t.name == type_name) => {
                (fields, false)
            }
            Expr::RecordWith { base, updates, .. } if matches!(&**base, Expr::Ident { name, .. } if name == binding) => {
                (updates, true)
            }
            _ => return Err("Expected a record literal or an update of the old record".into()),
        },
        _ => return Err("Expected a record result".into()),
    };

    let mut before = vec![];
    for f in fields {
        let key = format!("value.{}", to_camel(&f.name));
        let x = input(&mut q, a, b, &key, &f.ty)?;
        env.insert(format!("{binding}.{}", f.name), x.clone());
        before.push(x);
    }
    let mut after = vec![];
    let mut valid = vec![];
    let mut seen = 0;
    for (field, old_value) in fields.iter().zip(&before) {
        let value = match writes.iter().find(|(key, _)| *key == field.name) {
            Some((_, e)) => {
                seen += 1;
                q.expr(b, &env, e, 0)?
            }
            None if partial => old_value.clone(),
            None => return Err(format!("Missing field {}", field.name)),
        };
        valid.push(q.domain(b, &field.ty.name, &value)?);
        after.push(value);
    }
    ensure(seen == writes.len(), "Unknown or duplicate migration field")?;
    q.finish(Subject::Migration(tag), valid, &before, &after)
}
