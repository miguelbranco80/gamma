//! A typed sum has a Boolean tag and independent payload slots. Only
//! matching the right constructor makes a slot available in source code.
//! A slot underneath an absent constructor can hold an arbitrary scalar.
//! Never publish unconditional facts about such a payload.
use super::{clear, component, copy, Env, Kind, Plan, Shape};
use crate::ast::{Expr, Program, TransitionPayload, TypeDecl, TypeRef, VariantDecl};

pub(super) fn named<'a>(p: &'a Program, ty: &str) -> Option<&'a [VariantDecl]> {
    let mut choices = std::iter::once(p)
        .chain(&p.imported_modules)
        .flat_map(|module| &module.types)
        .filter_map(|decl| match decl {
            TypeDecl::Enum { name, variants, .. } if name == ty => Some(variants),
            _ => None,
        });
    let (Some(variants), None) = (choices.next(), choices.next()) else {
        return None;
    };
    Some(variants)
}

pub(super) fn slots(p: &Program, out: &mut Shape, key: &str, ty: &TypeRef, depth: u8) {
    match (ty.name.as_str(), ty.args.as_slice()) {
        ("Option", [some]) => {
            out.insert(format!("{key}.#isSome"), "Bool".into());
            component(p, out, &format!("{key}.#Some"), some, depth + 1);
        }
        ("Result", [ok, err]) => {
            out.insert(format!("{key}.#isOk"), "Bool".into());
            component(p, out, &format!("{key}.#Ok"), ok, depth + 1);
            component(p, out, &format!("{key}.#Err"), err, depth + 1);
        }
        _ => {}
    }
}

pub(super) fn tag(arm: &str) -> Option<(&'static str, bool)> {
    match arm {
        "Some" => Some(("#isSome", true)),
        "None" => Some(("#isSome", false)),
        "Ok" => Some(("#isOk", true)),
        "Err" => Some(("#isOk", false)),
        _ => None,
    }
}

fn selected(fields: &Env, key: &str, arm: &str) -> Option<String> {
    let (field, positive) = tag(arm)?;
    let bit = fields.get(&format!("{key}.{field}")).filter(|v| v.kind == Kind::Boolean)?;
    Some(if positive { bit.term.clone() } else { format!("(not {})", bit.term) })
}

// The protocol validates refinements only on the selected payload.
// For instance, Option<Impossible> can still be None.
pub(super) fn active(fields: &Env, name: &str) -> Option<String> {
    let mut parts = vec![];
    for (index, _) in name.match_indices(".#") {
        let arm = name[index + 2..].split('.').next()?;
        parts.push(selected(fields, &name[..index], arm)?);
    }
    Some(super::and(&parts))
}

impl Plan<'_> {
    pub(super) fn constructor(
        &mut self, dest: &str, env: &Env, arm: &str, payload: &TransitionPayload,
    ) -> Env {
        let mut values = Env::new();
        if let Some((field, positive)) = tag(arm) {
            let bit = super::super::atom(Kind::Boolean, positive.to_string());
            values.insert(format!("{dest}.{field}"), bit);
            if let TransitionPayload::Expr(value) = payload {
                values.extend(self.value(&format!("{dest}.#{arm}"), env, value));
            }
        }
        values
    }

    pub(super) fn choose(
        &mut self, env: &mut Env, value: &Expr, arm: &str, binding: Option<&str>,
    ) -> Option<String> {
        // Read the scrutinee before clearing a shadowed binding.
        let fields = self.value("case", env, value);
        let test = selected(&fields, "case", arm);
        if let Some(name) = binding {
            clear(env, name);
            if test.is_some() {
                env.extend(copy(&fields, &format!("case.#{arm}"), name));
            }
        }
        test
    }
}
