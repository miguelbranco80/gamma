//! Check a computed arm on every typed old payload. The induction
//! evaluator supplies terms, never invariants from a fresh execution.
use super::Query;
use crate::{
    ast::*,
    refine::{ensure, Check},
};

pub(in crate::refine) fn query(
    a: &Program,
    b: &Program,
    old: &StateVariantDecl,
    arm: &MigrateArm,
) -> Check<String> {
    for p in [a, b] {
        ensure(
            !p.machine.as_ref().unwrap().is_task,
            "Computed migrations require an explicit machine",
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

    let mut args = vec![];
    let mut fields = |key: &str, fs: &[FieldDecl]| {
        args.extend(fs.iter().map(|f| FieldDecl {
            name: format!("{key}.{}", f.name),
            ..f.clone()
        }));
    };
    fields("context", &a.machine.as_ref().unwrap().params);
    match &old.payload {
        VariantPayload::Fields(fs) => fields("value", fs),
        VariantPayload::Single(t) => args.push(FieldDecl {
            name: "value".into(),
            line: arm.line,
            ty: t.clone(),
        }),
        VariantPayload::Unit => return Err("Expected a saved value".into()),
    }
    Query::saved_arm(a, b, &args, tag, binding, payload)
}
