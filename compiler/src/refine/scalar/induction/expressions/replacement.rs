//! Equality of pure helpers over complete, validated values. Borrow the
//! checked expression evaluator, never a partial decision projection.
//! Generic sums have a tag and the fields of only the selected payload.
use super::{absent, and, ite, variants, Env, Evaluated, Kind, Plan, Value, ROOT};
use crate::{
    ast::{FieldDecl, FnDecl, Program, TypeDecl, TypeRef},
    checker::equalities::Index,
    codegen_ts::to_camel,
    refine::{
        ensure,
        scalar::{atom, induction::aliases, Query, Subject},
        Check,
    },
};
use std::collections::{BTreeMap, BTreeSet};

mod commits;

type Layout = BTreeMap<String, String>;

// Every tag and leaf is needed even when the rewritten body ignores it.
// Never accept a projection cut short by a size limit or an opaque member.
fn layout<'a>(p: &Program, roots: impl Iterator<Item = (&'a str, &'a TypeRef)>) -> Check<Layout> {
    complete(p, roots, false)
}

fn complete<'a>(
    p: &Program,
    roots: impl Iterator<Item = (&'a str, &'a TypeRef)>,
    saved: bool,
) -> Check<Layout> {
    struct Fields<'a> {
        p: &'a Program,
        saved: bool,
        wires: BTreeSet<String>,
        slots: Layout,
    }

    impl Fields<'_> {
        fn add(&mut self, key: &str, ty: &TypeRef, depth: usize) -> Check<()> {
            let (levels, width) = if self.saved { (24, 128) } else { (7, 64) };
            ensure(
                depth < levels && self.slots.len() < width,
                "Structured value budget exceeded",
            )?;
            let d = depth + 1;
            let p = self.p;
            let ty = aliases::generic(p, ty).unwrap_or(ty);
            let wire = key.split('.').map(to_camel).collect::<Vec<_>>().join(".");
            ensure(self.wires.insert(wire), "Duplicate input field")?;
            match (ty.name.as_str(), ty.args.as_slice()) {
                ("Option", [some]) => {
                    self.slots.insert(format!("{key}.#isSome"), "Bool".into());
                    self.add(&format!("{key}.#Some"), some, d)?;
                }
                ("Result", [ok, err]) => {
                    self.slots.insert(format!("{key}.#isOk"), "Bool".into());
                    self.add(&format!("{key}.#Ok"), ok, d)?;
                    self.add(&format!("{key}.#Err"), err, d)?;
                }
                (name, []) if aliases::kind(p, name).is_ok() => {
                    self.slots.insert(key.into(), name.into());
                }
                (name, []) => {
                    // Resolve an alias only for layout. The caller must
                    // still validate the original type and refinements.
                    let Some(TypeDecl::Record {
                        fields,
                        is_linear: false,
                        is_sealed,
                        ..
                    }) = aliases::record_type(p, name).map(|c| c.base)
                    else {
                        return Err("Unsupported record".into());
                    };
                    ensure(!*is_sealed || self.saved, "Expected ordinary record")?;
                    ensure(!fields.is_empty(), "Empty record")?;
                    for f in fields {
                        self.add(&format!("{key}.{}", f.name), &f.ty, d)?;
                    }
                }
                _ => return Err("Unsupported structured type".into()),
            }
            Ok(())
        }
    }

    let mut fields = Fields {
        p,
        saved,
        wires: BTreeSet::new(),
        slots: Layout::new(),
    };
    for (key, ty) in roots {
        fields.add(key, ty, 0)?;
    }
    Ok(fields.slots)
}

// Compare the active tags and values. Mask the other slots separately on
// each side, since a copied None can carry arbitrary internal Some slots.
fn selected(p: &Program, shape: &Layout, v: &Evaluated) -> Check<Vec<Value>> {
    ensure(
        v.fields.keys().all(|k| shape.contains_key(k)),
        "Unexpected result field",
    )?;
    let mut result = vec![];
    for (key, ty) in shape {
        let k = aliases::kind(p, ty)?;
        let zero = if k == Kind::Boolean { "false" } else { "0" };
        let term = if absent(&v.fields, key) {
            zero.to_owned()
        } else {
            let leaf = v.fields.get(key).ok_or("Missing result field")?;
            ensure(leaf.kind == k, "Incompatible result type")?;
            let owner = key
                .strip_suffix(".#isSome")
                .or_else(|| key.strip_suffix(".#isOk"))
                .unwrap_or(key);
            let active = variants::active(&v.fields, owner).ok_or("Missing result tag")?;
            ite(&active, &leaf.term, zero)
        };
        result.push(atom(k, term));
    }
    Ok(result)
}

fn inputs(a: &Program, b: &Program, x: &[FieldDecl], y: &[FieldDecl]) -> Check<(Query, Env)> {
    ensure(
        a.imported_modules.is_empty()
            && b.imported_modules.is_empty()
            && x.len() == y.len()
            && x.iter()
                .zip(y)
                .all(|(l, r)| l.name == r.name && l.ty.name == r.ty.name),
        "Expected matching local parameters",
    )?;
    let schema = |p: &Program, fields: &[FieldDecl]| {
        layout(p, fields.iter().map(|f| (f.name.as_str(), &f.ty)))
    };
    let inputs = schema(a, x)?;
    ensure(inputs == schema(b, y)?, "Changed input schema")?;
    variables(a, &inputs)
}

fn variables(a: &Program, inputs: &Layout) -> Check<(Query, Env)> {
    let mut q = Query {
        keep_known_tags: true,
        ..Query::default()
    };
    let mut env = Env::new();
    let mut wires = BTreeSet::new();
    for (key, ty) in inputs {
        let wire = key.split('.').map(to_camel).collect::<Vec<_>>().join(".");
        ensure(wires.insert(wire.clone()), "Duplicate input field")?;
        let v = q.variable(aliases::kind(a, ty)?, &wire);
        // Inactive slots can always be filled by a primitive value.
        // A refined payload need not have *any* inhabiting value.
        let base = q.domain(a, aliases::base(a, ty), &v)?;
        q.inputs.push(base);
        env.insert(key.clone(), v);
    }
    Ok((q, env))
}

fn evaluate<T>(
    q: &mut Query,
    p: &Program,
    args: &[FieldDecl],
    env: &Env,
    compute: impl FnOnce(&mut Plan) -> Check<T>,
) -> Check<(String, T)> {
    let index = Index::checked(p)?;
    let results = BTreeMap::new();
    let mut plan = Plan::new(
        p,
        &index,
        &results,
        super::super::Projection::Standard,
        std::mem::take(q),
    );
    let mut valid = vec![];
    for param in args {
        valid.push(
            plan.admits(p, &param.ty, env, &param.name, 0)
                .ok_or("Missing input validator")?,
        );
    }
    // No text abstraction or fallback expression. A single unrepresented
    // calculation, including an eager argument, prevents the replacement.
    let result = compute(&mut plan)?;
    ensure(
        plan.gaps.is_empty() && plan.q.text_joins.is_empty(),
        "Incomplete evaluation",
    )?;
    *q = plan.q;
    Ok((and(&valid), result))
}

impl Query {
    pub(in crate::refine::scalar) fn structured_helper(
        a: &Program,
        b: &Program,
        x: &FnDecl,
        y: &FnDecl,
    ) -> Check<String> {
        let (mut q, env) = inputs(a, b, &x.params, &y.params)?;
        let result = layout(a, std::iter::once((ROOT, &x.ret_ty)))?;
        ensure(
            x.ret_ty.name == y.ret_ty.name
                && env.keys().chain(result.keys()).any(|k| k.contains('.'))
                && result == layout(b, std::iter::once((ROOT, &y.ret_ty)))?,
            "Expected matching structured signatures",
        )?;
        let mut body = |p: &Program, f: &FnDecl| {
            evaluate(&mut q, p, &f.params, &env, |plan| {
                plan.returned(p, &env, &f.body, &f.ret_ty, 0)
                    .ok_or("Unsupported helper expression".into())
            })
        };
        let (left, l) = body(a, x)?;
        let (right, r) = body(b, y)?;
        q.inputs.push(format!("(or {left} {right})"));
        q.domains.extend([left, right]);
        let first = selected(a, &result, &l)?;
        let second = selected(b, &result, &r)?;
        q.finish(
            Subject::Helper(&x.name),
            vec![l.safe, r.safe],
            &first,
            &second,
        )
    }
}

// An upgrade has different premises from a two-sided replacement.
// Every old value must pass the candidate's old reader. The migrated
// result must then pass the new reader. Neither is an input constraint.
impl Query {
    pub(in crate::refine::scalar) fn saved_arm(
        a: &Program,
        b: &Program,
        args: &[FieldDecl],
        tag: &str,
        binding: &str,
        payload: &crate::ast::TransitionPayload,
    ) -> Check<String> {
        use super::super::{super::fresh, copy};
        use crate::ast::TransitionPayload;

        let schema = |p: &Program| complete(p, args.iter().map(|f| (f.name.as_str(), &f.ty)), true);
        let mut shape = schema(a)?;
        ensure(shape == schema(b)?, "Saved schema changed")?;
        let (mut q, env) = variables(a, &shape)?;
        let (old, _) = evaluate(&mut q, a, args, &env, |_| Ok(()))?;
        q.inputs.push(old);

        let mut names = Env::new();
        for (path, x) in &env {
            if let Some(name) = path.strip_prefix("context.") {
                names.insert(name.into(), x.clone());
            }
        }
        ensure(fresh(&names, binding), "Shadowed context input")?;
        names.extend(copy(&env, "value", binding));
        let (readable, after) = evaluate(&mut q, b, args, &env, |plan| {
            let result = match payload {
                TransitionPayload::Expr(e) => plan.pure(b, &names, e, 0),
                TransitionPayload::Fields(fs) => plan.object(b, &names, None, fs, 0),
                TransitionPayload::Unit => None,
            }
            .ok_or("Incomplete saved expression")?;
            let fields = result.at("value");
            let mut checks = vec![result.safe];
            for f in args.iter().filter(|f| !f.name.starts_with("context.")) {
                checks.push(
                    plan.admits(b, &f.ty, &fields, &f.name, 0)
                        .ok_or("Incomplete saved result validator")?,
                );
            }
            Ok(Evaluated {
                fields,
                safe: and(&checks),
            })
        })?;
        q.domains.push(readable);
        shape.retain(|key, _| !key.starts_with("context."));
        let before = Evaluated {
            fields: copy(&env, "value", "value"),
            safe: "true".into(),
        };
        let first = selected(a, &shape, &before)?;
        let second = selected(b, &shape, &after)?;
        q.finish(Subject::Migration(tag, &shape), vec![after.safe], &first, &second)
    }
}
