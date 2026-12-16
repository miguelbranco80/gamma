//! A second bound independent of send origins. The runtime checks exact
//! record fields and variant forms, including payload presence. Count the
//! possibilities in those wire shapes. Refinements can only remove values.
use crate::ast::{ExternalOp, FieldDecl, Program, TypeDecl, TypeRef, VariantPayload};
use std::collections::{BTreeMap, BTreeSet};

// Preserve exact JSON integers for JS readers. A failed budget, unsupported
// shape or arithmetic overflow never yields a small count.
pub(super) fn exact(n: usize) -> Option<usize> {
    ((n as u128) <= 9_007_199_254_740_991).then_some(n)
}

struct Domain<'a> {
    types: BTreeMap<&'a str, &'a TypeDecl>,
    remaining: usize,
}

impl Domain<'_> {
    fn record(&mut self, fields: &[FieldDecl], depth: usize) -> Option<usize> {
        fields
            .iter()
            .try_fold(1usize, |n, f| n.checked_mul(self.count(&f.ty, depth)?))
    }

    fn count(&mut self, ty: &TypeRef, depth: usize) -> Option<usize> {
        if depth > 32 || self.remaining == 0 {
            return None;
        }
        self.remaining -= 1;
        let next = depth + 1;
        match (ty.name.as_str(), ty.args.as_slice()) {
            ("Bool", []) => Some(2),
            // The protocol always decodes these as primitives. Never
            // substitute a same-named user shape, even on unchecked input.
            ("Int" | "Nat" | "String" | "Instant" | "Duration" | "AttemptId", []) => None,
            ("Option", [inner]) => self.count(inner, next)?.checked_add(1),
            ("Result", [ok, err]) => self.count(ok, next)?.checked_add(self.count(err, next)?),
            (name, []) => match *self.types.get(name)? {
                TypeDecl::Alias { base, .. } => self.count(base, next),
                TypeDecl::Record { fields, .. } => self.record(fields, next),
                TypeDecl::Enum { variants, .. } => variants
                    .iter()
                    .try_fold(0usize, |n, v| {
                        n.checked_add(match &v.payload {
                            VariantPayload::Unit => 1,
                            VariantPayload::Single(inner) => self.count(inner, next)?,
                            VariantPayload::Fields(fields) => self.record(fields, next)?,
                        })
                    })
                    .filter(|&n| n > 0),
            },
            _ => None,
        }
    }
}

fn same(a: &TypeRef, b: &TypeRef) -> bool {
    a.name == b.name
        && a.args.len() == b.args.len()
        && a.args.iter().zip(&b.args).all(|(x, y)| same(x, y))
}

// Require the same complete method signature across all contributing
// routes. Otherwise even equal cardinalities may describe disjoint sets.
pub(super) fn fields(
    p: &Program,
    operations: &BTreeSet<String>,
) -> Option<BTreeMap<String, Option<usize>>> {
    let mut shape: Option<&[FieldDecl]> = None;
    let mut missing = operations.clone();
    for ext in &p.externals {
        for op in &ext.ops {
            let ExternalOp::Send {
                name,
                params,
                readonly: false,
                local: false,
                ..
            } = op
            else {
                continue;
            };
            if !missing.remove(&format!("{}.{name}", ext.name)) {
                continue;
            }
            if let Some(first) = shape {
                if first.len() != params.len()
                    || first
                        .iter()
                        .zip(params)
                        .any(|(a, b)| a.name != b.name || !same(&a.ty, &b.ty))
                {
                    return None;
                }
            }
            shape = Some(params);
        }
    }
    if !missing.is_empty() {
        return None;
    }
    let libraries = crate::codegen_ts::modules::libraries(p);
    let mut domain = Domain {
        types: BTreeMap::new(),
        remaining: 0,
    };
    for ty in p.types.iter().chain(
        libraries
            .iter()
            .filter(|l| l.declare_types)
            .flat_map(|l| &l.program.types),
    ) {
        let (TypeDecl::Alias { name, .. }
        | TypeDecl::Record { name, .. }
        | TypeDecl::Enum { name, .. }) = ty;
        if domain.types.insert(name, ty).is_some() {
            return None;
        }
    }
    Some(
        shape?
            .iter()
            .filter(|f| !matches!(f.name.as_str(), "timeout" | "safe_until"))
            .map(|f| {
                domain.remaining = 2048;
                (f.name.clone(), domain.count(&f.ty, 0).and_then(exact))
            })
            .collect(),
    )
}
