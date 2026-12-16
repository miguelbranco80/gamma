//! The destination determines which refinements the protocol checks.
//! A let can hold a record until commit. An update can repair an invalid
//! field before anything observes it.
use super::{
    evaluations::{self, Target},
    expressions, record, variants, Env, Plan,
};
use crate::ast::{Expr, ExternalOp, Program, ReplyVariant, TypeRef, VariantPayload};

pub(super) fn local_types<'a>(p: &'a Program, key: &str) -> Option<(&'a TypeRef, &'a TypeRef)> {
    let (port, method) = key.split_once('.')?;
    for module in std::iter::once(p).chain(&p.imported_modules) {
        for ext in module.externals.iter().filter(|e| e.name == port) {
            for op in &ext.ops {
                if let ExternalOp::Send {
                    local: true,
                    name,
                    params,
                    replies,
                    ..
                } = op
                {
                    if name != method {
                        continue;
                    }
                    let (
                        [arg],
                        [ReplyVariant {
                            payload: VariantPayload::Single(ty),
                            ..
                        }],
                    ) = (params.as_slice(), replies.as_slice())
                    else {
                        return None;
                    };
                    return Some((&arg.ty, ty));
                }
            }
        }
    }
    None
}

// Walk the actual schema, independently of the projection budget.
// A missing coordinate in the symbolic environment means unsupported.
// Even a completely missing subtree must be visible in the inventory.
fn needed<'a>(
    p: &'a Program,
    ty: &'a TypeRef,
    path: &str,
    work: &mut usize,
    out: &mut Vec<(String, &'a str)>,
) -> Option<()> {
    *work = work.checked_sub(1)?;
    match (ty.name.as_str(), ty.args.as_slice()) {
        ("Option", [v]) => needed(p, v, &format!("{path}.#Some"), work, out)?,
        ("Result", [a, b]) => {
            needed(p, a, &format!("{path}.#Ok"), work, out)?;
            needed(p, b, &format!("{path}.#Err"), work, out)?;
        }
        (name, []) if super::super::kind(p, name).is_ok() => {
            if evaluations::narrow(p, name) {
                out.push((path.to_string(), name));
            }
        }
        (name, []) => {
            if let Some(fields) = record(p, name) {
                for field in fields {
                    needed(p, &field.ty, &format!("{path}.{}", field.name), work, out)?;
                }
            } else if let Some(choices) = variants::named(p, name) {
                // An indirect named sum has no tag slots. A constrained
                // payload still needs a visible unsupported obligation.
                for arm in choices {
                    let name = format!("{path}.#choice.{}", arm.tag);
                    match &arm.payload {
                        VariantPayload::Unit => {}
                        VariantPayload::Single(t) => needed(p, t, &name, work, out)?,
                        VariantPayload::Fields(fs) => {
                            for f in fs {
                                needed(p, &f.ty, &format!("{name}.{}", f.name), work, out)?;
                            }
                        }
                    }
                }
            } else {
                return None;
            }
        }
        _ => return None,
    }
    Some(())
}

// A helper validates its declared result before returning. The eager
// expression check already includes that check, including named variants
// whose tags cannot otherwise be projected through an intermediate value.
fn checked_result(p: &Program, expr: &Expr, target: &TypeRef) -> bool {
    fn same(a: &TypeRef, b: &TypeRef) -> bool {
        a.name == b.name
            && a.args.len() == b.args.len()
            && a.args.iter().zip(&b.args).all(|(x, y)| same(x, y))
    }
    let Expr::Call {
        module,
        callee,
        args,
        ..
    } = expr
    else {
        return false;
    };
    let owner = match module {
        Some(m) => p.imported_modules.iter().find(|lib| lib.module_name == *m),
        None => Some(p),
    };
    owner.is_some_and(|lib| {
        lib.functions
            .iter()
            .any(|f| f.name == *callee && f.params.len() == args.len() && same(&f.ret_ty, target))
    })
}

impl Plan<'_> {
    pub(super) fn carried(
        &mut self,
        env: &Env,
        when: &str,
        label: &str,
        e: &Expr,
        target: Target<'_>,
    ) {
        let p = self.p;
        const ROOT: &str = "out";
        let mut leaves = vec![];
        let mut budget = 128;
        let complete = match target {
            Target::Checked(ty) if checked_result(p, e, ty) => return,
            Target::Checked(ty) => needed(p, ty, ROOT, &mut budget, &mut leaves),
            Target::Fields(fs) => fs.iter().try_for_each(|f| {
                needed(
                    p,
                    &f.ty,
                    &format!("{ROOT}.{}", f.name),
                    &mut budget,
                    &mut leaves,
                )
            }),
            _ => return,
        };
        if complete.is_none() {
            self.emit_site("validator", label, e.line(), when, None);
            return;
        }
        if let Expr::RecordWith { updates, .. } = e {
            // The explicitly replaced fields already get typed checks.
            leaves.retain(|(key, _)| {
                !updates
                    .iter()
                    .any(|(k, _)| key.split('.').nth(1) == Some(k.as_str()))
            });
        }
        if leaves.is_empty() {
            return;
        }
        let values = self.value(ROOT, env, e);
        for (key, name) in leaves {
            if expressions::absent(&values, &key) {
                continue;
            }
            let path = key[ROOT.len()..]
                .replace(".#choice.", ".")
                .replace(".#", ".");
            let label = format!("{label}{path}");
            let test = variants::active(&values, &key);
            let safe = test
                .as_ref()
                .and_then(|_| values.get(&key))
                .and_then(|v| self.q.domain(p, name, v).ok());
            let cond = test
                .map(|t| format!("(and {when} {t})"))
                .unwrap_or_else(|| when.into());
            self.emit_site("validator", &label, e.line(), &cond, safe);
        }
    }
}
