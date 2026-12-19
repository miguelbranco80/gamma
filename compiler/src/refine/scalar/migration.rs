//! Check a computed arm on every typed old payload. The induction
//! evaluator supplies terms, never invariants from a fresh execution.
use super::{induction, induction::input_kind, Env, Query, Subject};
use crate::{
    ast::*,
    codegen_ts::to_camel,
    refine::{ensure, Check},
};
use std::collections::BTreeSet;

// A projected decision may omit fields. A frame comparison cannot.
// Walk the declared layout first and reject any incomplete projection.
#[derive(Default)]
struct Layout {
    leaves: Vec<(String, String)>,
    wires: BTreeSet<String>,
}

impl Layout {
    fn fields(&mut self, p: &Program, path: &str, fields: &[FieldDecl], depth: usize) -> Check<()> {
        ensure(!fields.is_empty(), "Empty saved record")?;
        for f in fields {
            self.add(p, &format!("{path}.{}", f.name), &f.ty, depth)?;
        }
        Ok(())
    }

    fn add(&mut self, p: &Program, path: &str, ty: &TypeRef, depth: usize) -> Check<()> {
        ensure(
            depth < 24 && self.leaves.len() < 128,
            "Saved layout budget exceeded",
        )?;
        ensure(ty.args.is_empty(), "Generic saved input")?;
        let wire = path.split('.').map(to_camel).collect::<Vec<_>>().join(".");
        ensure(self.wires.insert(wire), "Duplicate saved field")?;
        if input_kind(p, &ty.name).is_ok() {
            self.leaves.push((path.to_string(), ty.name.clone()));
            return Ok(());
        }
        // Sealed records can be stored and copied. No construction
        // authority or relation between two stored fields is assumed.
        let Some(TypeDecl::Record {
            fields,
            is_linear: false,
            ..
        }) = induction::declaration(p, &ty.name)
        else {
            return Err(format!("Unsupported saved input {}", ty.name));
        };
        self.fields(p, path, fields, depth + 1)
    }
}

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

    let mut layout = Layout::default();
    for f in &a.machine.as_ref().unwrap().params {
        layout.add(a, &format!("context.{}", f.name), &f.ty, 0)?;
    }
    let start = layout.leaves.len();
    match &old.payload {
        VariantPayload::Fields(fs) => layout.fields(a, "value", fs, 0)?,
        VariantPayload::Single(t) => layout.add(a, "value", t, 0)?,
        VariantPayload::Unit => return Err("Expected a saved value".into()),
    }

    let mut q = Query::default();
    let mut env = Env::new();
    let mut before = vec![];
    for (i, (path, ty)) in layout.leaves.iter().enumerate() {
        let wire = path.split('.').map(to_camel).collect::<Vec<_>>().join(".");
        let x = q.variable(input_kind(a, ty)?, &wire);
        let admitted = q.admitted(a, ty, &x)?;
        let accepted = q.admitted(b, ty, &x)?;
        q.inputs.push(admitted);
        q.domains.push(accepted);
        // A context member and the saved value are separate inputs.
        // Even identical source spellings establish no equation.
        if i < start {
            let name = path.strip_prefix("context.").ok_or("Invalid context path")?;
            ensure(name.split('.').next() != Some(binding), "Shadowed context input")?;
            env.insert(name.into(), x);
        } else {
            let suffix = path.strip_prefix("value").ok_or("Invalid state path")?;
            env.insert(format!("{binding}{suffix}"), x.clone());
            before.push(x);
        }
    }

    let (mut fields, safe) = induction::saved_values(b, &mut q, &env, payload)?;
    let mut after = vec![];
    let mut valid = vec![safe];
    for (path, ty) in &layout.leaves[start..] {
        let x = fields
            .remove(path)
            .ok_or_else(|| format!("Missing field {path}"))?;
        valid.push(q.admitted(b, ty, &x)?);
        after.push(x);
    }
    ensure(fields.is_empty(), "Unexpected migration fields")?;
    q.finish(Subject::Migration(tag), valid, &before, &after)
}
