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
        scalar::{atom, induction::aliases, kind, Query, Subject},
        Check,
    },
};
use std::collections::{BTreeMap, BTreeSet};

mod commits;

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
                // Follow a record alias only for its layout. The input
                // and result validators still check the original type,
                // including every predicate on the complete record.
                if let Some(base) = p.types.iter().find_map(|t| match t {
                    TypeDecl::Alias { name: n, base, .. } if n == name => Some(base),
                    _ => None,
                }) {
                    ensure(
                        aliases::record(p, name).is_some(),
                        "Unsupported record alias",
                    )?;
                    return add(p, out, key, base, d);
                }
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
    let schema =
        |p: &Program, fields: &[FieldDecl]| layout(p, fields.iter().map(|f| (f.name.as_str(), &f.ty)));
    let inputs = schema(a, x)?;
    ensure(inputs == schema(b, y)?, "Changed input schema")?;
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
    let mut plan = Plan::new(p, &index, &results, super::super::Projection::Standard, std::mem::take(q));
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
        q.finish(Subject::Helper(&x.name), vec![l.safe, r.safe], &first, &second)
    }
}
