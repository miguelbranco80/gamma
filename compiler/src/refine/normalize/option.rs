//! Reduce an extracted match only at a call with a known constructor.
//! Keep the selected call, including all its validators and any failure,
//! in the common program.
use super::{Env, Pass, Shape};
use crate::ast::*;
use std::collections::BTreeMap;

impl<'a> Pass<'a, '_> {
    fn validated_read(&self, env: &Env<'a>, ty: &TypeRef, value: &Expr) -> bool {
        ty.args.is_empty()
            && match self.read(env, value) {
                Shape::Scalar(name) | Shape::Fields(_, Some(name)) => ty.name == name,
                _ => false,
            }
    }

    pub(super) fn option_case(&self, env: &Env<'a>, name: &str, args: &[Expr]) -> Option<Expr> {
        let f = self.p.functions.iter().find(|f| f.name == name)?;
        let Expr::Match { scrutinee, arms, .. } = &f.body else {
            return None;
        };
        let Expr::Ident { name: subject, .. } = &**scrutinee else {
            return None;
        };
        let i = f.params.iter().position(|p| &p.name == subject)?;
        let ty = &f.params[i].ty;
        if f.params.len() != args.len() || ty.name != "Option" || arms.len() != 2 {
            return None;
        }
        let [inner] = ty.args.as_slice() else { return None };
        let Expr::Variant { tag, payload, .. } = &args[i] else {
            return None;
        };
        let arm = arms.iter().find(|arm| &arm.tag == tag)?;

        // Check every eager argument, even if the selected arm discards it.
        // The match binding can stand for the payload, never the whole option.
        let mut actual = BTreeMap::new();
        for (param, value) in f.params.iter().zip(args) {
            if param.name == "now" {
                return None;
            }
            if &param.name != subject {
                if !self.validated_read(env, &param.ty, value) {
                    return None;
                }
                actual.insert(param.name.as_str(), value);
            }
        }
        match (tag.as_str(), payload, arm.binding.as_deref()) {
            ("Some", TransitionPayload::Expr(x), Some(b)) => {
                if b == "now" || f.params.iter().any(|p| p.name == b) || !self.validated_read(env, inner, x) {
                    return None;
                }
                actual.insert(b, x);
            }
            ("None", TransitionPayload::Unit, None) => (),
            _ => return None,
        }
        self.checked_arm(&f.ret_ty, &arm.body, &actual)
    }

    // The outer result check is redundant for a declared unit case or a
    // helper that has already checked this exact ordinary enum.
    fn checked_arm(&self, ty: &TypeRef, body: &Expr, actual: &BTreeMap<&str, &Expr>) -> Option<Expr> {
        if !ty.args.is_empty() {
            return None;
        }
        let variants = self.p.types.iter().find_map(|d| match d {
            TypeDecl::Enum {
                name,
                variants,
                is_linear: false,
                is_sealed: false,
                ..
            } if *name == ty.name => Some(variants),
            _ => None,
        })?;
        if let Expr::Variant {
            tag,
            payload: TransitionPayload::Unit,
            ..
        } = body
        {
            return variants
                .iter()
                .any(|v| v.tag == *tag && matches!(v.payload, VariantPayload::Unit))
                .then(|| body.clone());
        }

        let mut call = body.clone();
        let Expr::Call {
            module: None,
            callee,
            args,
            ..
        } = &mut call
        else {
            return None;
        };
        let inner = self.p.functions.iter().find(|g| &g.name == callee)?;
        if inner.ret_ty.name != ty.name || !inner.ret_ty.args.is_empty() {
            return None;
        }
        // One simultaneous substitution. No nested binders or second
        // substitution inside an inserted expression.
        for arg in args {
            let Expr::Ident { name, .. } = arg else { return None };
            *arg = (*actual.get(name.as_str())?).clone();
        }
        Some(call)
    }
}
