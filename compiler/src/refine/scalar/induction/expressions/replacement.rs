//! Equality of pure helpers over complete, validated values. Borrow the
//! checked expression evaluator, never a partial decision projection.
//! Generic sums have a tag and the fields of only the selected payload.
use super::{absent, and, ite, variants, Env, Evaluated, Kind, Plan, Value, ROOT};
use crate::{
    ast::{FnDecl, Program, TypeDecl, TypeRef},
    checker::equalities::Index,
    codegen_ts::to_camel,
    refine::{
        ensure,
        scalar::{atom, induction::evaluations, kind, Query, Subject},
        Check,
    },
};
use std::collections::{BTreeMap, BTreeSet};

type Layout = BTreeMap<String, String>;

// Every tag and leaf is needed even when the rewritten body ignores it.
// Never accept a projection cut short by a size limit or an opaque member.
fn layout<'a>(p: &Program, roots: impl Iterator<Item = (&'a str, &'a TypeRef)>) -> Check<Layout> {
    fn add(p: &Program, out: &mut Layout, key: &str, ty: &TypeRef, depth: usize) -> Check<()> {
        ensure(depth <= 6 && out.len() < 64, "Structured value budget exceeded")?;
        let d = depth + 1;
        match (ty.name.as_str(), ty.args.as_slice()) {
            ("Option", [some]) => {
                out.insert(format!("{key}.#isSome"), "Bool".into());
                add(p, out, &format!("{key}.#Some"), some, d)?;
            }
            ("Result", [ok, err]) => {
                out.insert(format!("{key}.#isOk"), "Bool".into());
                add(p, out, &format!("{key}.#Ok"), ok, d)?;
                add(p, out, &format!("{key}.#Err"), err, d)?;
            }
            (name, []) if kind(p, name).is_ok() => {
                out.insert(key.into(), name.into());
            }
            (name, []) => {
                let fields = p
                    .types
                    .iter()
                    .find_map(|decl| match decl {
                        TypeDecl::Record {
                            name: n,
                            fields,
                            is_sealed: false,
                            is_linear: false,
                            ..
                        } if n == name => Some(fields),
                        _ => None,
                    })
                    .ok_or("Unsupported record")?;
                ensure(!fields.is_empty(), "Empty record")?;
                for f in fields {
                    add(p, out, &format!("{key}.{}", f.name), &f.ty, d)?;
                }
            }
            _ => return Err("Unsupported structured type".into()),
        }
        Ok(())
    }
    let mut out = Layout::new();
    for (key, ty) in roots {
        add(p, &mut out, key, ty, 0)?;
    }
    Ok(out)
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
        let k = kind(p, ty)?;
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

fn evaluate(q: &mut Query, p: &Program, f: &FnDecl, env: &Env) -> Check<(String, Evaluated)> {
    let index = Index::checked(p)?;
    let results = BTreeMap::new();
    let mut plan = Plan::new(p, &index, &results, false, std::mem::take(q));
    let mut valid = vec![];
    for param in &f.params {
        valid.push(
            plan.admits(p, &param.ty, env, &param.name, 0)
                .ok_or("Missing input validator")?,
        );
    }
    // No text abstraction or fallback expression. A single unrepresented
    // calculation, including an eager argument, prevents the replacement.
    let result = plan
        .returned(p, env, &f.body, &f.ret_ty, 0)
        .ok_or("Unsupported helper expression")?;
    ensure(
        plan.gaps.is_empty() && plan.q.text_joins.is_empty(),
        "Incomplete helper",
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
        ensure(
            a.imported_modules.is_empty() && b.imported_modules.is_empty(),
            "Imported helper",
        )?;
        let shape = |p: &Program, f: &FnDecl| -> Check<_> {
            let inputs = layout(p, f.params.iter().map(|f| (f.name.as_str(), &f.ty)))?;
            let result = layout(p, std::iter::once((ROOT, &f.ret_ty)))?;
            Ok((inputs, result))
        };
        let (inputs, result) = shape(a, x)?;
        ensure(
            x.ret_ty.name == y.ret_ty.name
                && x.params.len() == y.params.len()
                && x.params
                    .iter()
                    .zip(&y.params)
                    .all(|(l, r)| l.name == r.name && l.ty.name == r.ty.name)
                && inputs.keys().chain(result.keys()).any(|k| k.contains('.')),
            "Expected a matching structured signature",
        )?;
        let (other_inputs, other_result) = shape(b, y)?;
        ensure(
            inputs == other_inputs && result == other_result,
            "Changed helper schema",
        )?;
        let mut q = Query {
            keep_known_tags: true,
            ..Query::default()
        };
        let mut env = Env::new();
        let mut wires = BTreeSet::new();
        for (key, ty) in &inputs {
            let wire = to_camel(key);
            ensure(wires.insert(wire.clone()), "Duplicate input field")?;
            let v = q.variable(kind(a, ty)?, &wire);
            // Inactive slots can always be filled by a primitive value.
            // A refined payload need not have *any* inhabiting value.
            let base = q.domain(a, evaluations::base(a, ty), &v)?;
            q.inputs.push(base);
            env.insert(key.clone(), v);
        }
        let (left, l) = evaluate(&mut q, a, x, &env)?;
        let (right, r) = evaluate(&mut q, b, y, &env)?;
        q.inputs.push(format!("(or {left} {right})"));
        q.domains.extend([left, right]);
        let first = selected(a, &result, &l)?;
        let second = selected(b, &result, &r)?;
        q.finish(Subject::Helper(&x.name), vec![l.safe, r.safe], &first, &second)
    }
}
