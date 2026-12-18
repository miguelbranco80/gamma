//! Option and Result each use one bit. Named sums have a bit per tag,
//! independent of declaration order. Only a selected arm exposes its
//! payload. Never constrain the tags or refinements of an absent arm.
use super::{clear, component, copy, declaration, Env, Kind, Pass, Plan, Shape, Value, SLOT_LIMIT};
use crate::ast::{
    Expr, Program, TransitionPayload, TypeDecl, TypeRef, VariantDecl, VariantPayload,
};
use std::collections::BTreeMap;

pub(super) fn named<'a>(p: &'a Program, ty: &str) -> Option<&'a [VariantDecl]> {
    let TypeDecl::Enum { variants, .. } = declaration(p, ty)? else {
        return None;
    };
    Some(variants)
}

pub(super) fn slots(p: &Program, out: &mut Shape, key: &str, ty: &TypeRef, depth: u8, pass: Pass) {
    match (ty.name.as_str(), ty.args.as_slice()) {
        ("Option", [some]) => {
            out.insert(format!("{key}.#isSome"), "Bool".into());
            component(p, out, &format!("{key}.#Some"), some, depth + 1, pass);
        }
        ("Result", [ok, err]) => {
            out.insert(format!("{key}.#isOk"), "Bool".into());
            component(p, out, &format!("{key}.#Ok"), ok, depth + 1, pass);
            component(p, out, &format!("{key}.#Err"), err, depth + 1, pass);
        }
        (name, []) if pass != Pass::Plain => {
            let Some(arms) = named(p, name) else { return };
            // A partial list would exclude valid constructors. Reserve
            // all the tags together before considering any payload.
            // Later passes revisit tags to fill in nested aliases. Count
            // the group once even when the shape is close to full.
            if out.len() + arms.len() > SLOT_LIMIT
                && !arms
                    .iter()
                    .all(|arm| out.contains_key(&format!("{key}.#is_{}", arm.tag)))
            {
                return;
            }
            for arm in arms {
                out.insert(format!("{key}.#is_{}", arm.tag), "Bool".into());
            }
            for arm in arms {
                let path = format!("{key}.#as_{}", arm.tag);
                match &arm.payload {
                    VariantPayload::Unit => {}
                    VariantPayload::Single(t) => component(p, out, &path, t, depth + 1, pass),
                    VariantPayload::Fields(fs) => {
                        for f in fs {
                            component(
                                p,
                                out,
                                &format!("{path}.{}", f.name),
                                &f.ty,
                                depth + 2,
                                pass,
                            );
                        }
                    }
                }
            }
        }
        _ => {}
    }
}

// A nested sum may have no active tag at all, for example after the
// branch constructing None wins over Some(A(...)). Do not demand a
// particular filler for a tag the protocol never reads.
pub(super) fn domains(fields: &Env) -> Vec<String> {
    let mut groups = BTreeMap::<_, Vec<_>>::new();
    for (name, value) in fields {
        if let Some((parent, part)) = name.rsplit_once('.') {
            if part.starts_with("#is_") {
                groups
                    .entry(parent)
                    .or_default()
                    .push(format!("(ite {} 1 0)", value.term));
            }
        }
    }
    groups
        .into_iter()
        .filter_map(|(parent, bits)| {
            let guard = active(fields, parent)?;
            Some(format!("(=> {guard} (= (+ {}) 1))", bits.join(" ")))
        })
        .collect()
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

pub(super) fn bit<'a>(fields: &'a Env, key: &str, arm: &str) -> Option<(&'a Value, bool)> {
    let (field, positive) = match arm.strip_prefix("as_") {
        Some(name) => (format!("#is_{name}"), true),
        None => {
            let (field, positive) = tag(arm)?;
            (field.into(), positive)
        }
    };
    let bit = fields
        .get(&format!("{key}.{field}"))
        .filter(|v| v.kind == Kind::Boolean)?;
    Some((bit, positive))
}

fn selected(fields: &Env, key: &str, arm: &str) -> Option<String> {
    let (bit, positive) = bit(fields, key, arm)?;
    Some(if positive {
        bit.term.clone()
    } else {
        format!("(not {})", bit.term)
    })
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

// Constructors occur before any destination type is known, e.g. in a
// let binding. Fail closed if the tag cannot identify a unique schema.
pub(super) fn constructor_tags(p: &Program, dest: &str, arm: &str) -> Option<(Env, String)> {
    let mut values = Env::new();
    let flag = |b: bool| super::super::atom(Kind::Boolean, b.to_string());
    if let Some((field, positive)) = tag(arm) {
        values.insert(format!("{dest}.{field}"), flag(positive));
        return Some((values, format!("{dest}.#{arm}")));
    }
    let mut owners = std::iter::once(p)
        .chain(&p.imported_modules)
        .flat_map(|module| &module.types)
        .filter_map(|decl| match decl {
            TypeDecl::Enum { variants, .. } if variants.iter().any(|v| v.tag == arm) => {
                Some(variants)
            }
            _ => None,
        });
    let (Some(arms), None) = (owners.next(), owners.next()) else {
        return None;
    };
    if arms.len() > SLOT_LIMIT {
        return None;
    }
    for choice in arms {
        values.insert(
            format!("{dest}.#is_{}", choice.tag),
            flag(choice.tag == arm),
        );
    }
    Some((values, format!("{dest}.#as_{arm}")))
}

impl Plan<'_> {
    pub(super) fn constructor(
        &mut self,
        dest: &str,
        env: &Env,
        arm: &str,
        payload: &TransitionPayload,
    ) -> Env {
        let Some((mut values, path)) = constructor_tags(self.p, dest, arm) else {
            return Env::new();
        };
        match payload {
            TransitionPayload::Unit => {}
            TransitionPayload::Expr(value) => values.extend(self.value(&path, env, value)),
            TransitionPayload::Fields(fs) => self.fields(&path, &mut values, env, fs),
        }
        values
    }

    pub(super) fn choose(
        &mut self,
        env: &mut Env,
        value: &Expr,
        arm: &str,
        binding: Option<&str>,
    ) -> Option<String> {
        // Read the scrutinee before clearing a shadowed binding.
        let fields = self.value("case", env, value);
        let named = format!("as_{arm}");
        let key = if tag(arm).is_some() && !fields.contains_key(&format!("case.#is_{arm}")) {
            arm
        } else {
            &named
        };
        let test = selected(&fields, "case", key);
        if let Some(name) = binding {
            clear(env, name);
            if test.is_some() {
                env.extend(copy(&fields, &format!("case.#{key}"), name));
            }
        }
        test
    }
}

#[cfg(test)]
mod tests {
    use super::{constructor_tags, SLOT_LIMIT};
    use crate::parser::Parser;

    #[test]
    fn wide_enum_never_displaces_ordinary_or_optional_siblings() {
        let tags = (0..SLOT_LIMIT)
            .map(|i| format!("Tag{i}"))
            .collect::<Vec<_>>()
            .join(" | ");
        let p = Parser::parse_source(&format!(
            "module Wide\nversion 1\ntype Choice = {tags}\n\
             event {{ Pick {{ first: Choice, keep: Int, other: Option<Int> }} }}"
        ))
        .unwrap();
        let shape = super::super::shape(&p, "input", &p.events[0].payload);
        let names = shape.keys().map(String::as_str).collect::<Vec<_>>();
        assert_eq!(
            names,
            ["input.keep", "input.other.#Some", "input.other.#isSome"]
        );
    }

    #[test]
    fn refined_fields_only_use_slots_left_after_plain_fields_and_named_tags() {
        let fields = (0..SLOT_LIMIT)
            .map(|i| format!("value{i}: Nat"))
            .collect::<Vec<_>>()
            .join(", ");
        let p = Parser::parse_source(&format!(
            "module Wide\nversion 1\ntype Choice = East | West\n\
             type Row {{ {fields} }}\ntype Valid = Row where self.value0 > 0\n\
             event {{ Pick {{ first: Valid, keep: Int, other: Choice }} }}"
        ))
        .unwrap();
        let shape = super::super::shape(&p, "input", &p.events[0].payload);
        assert_eq!(shape.len(), SLOT_LIMIT);
        assert_eq!(shape["input.keep"], "Int");
        assert_eq!(shape["input.other.#is_East"], "Bool");
        assert_eq!(shape["input.other.#is_West"], "Bool");
        assert_eq!(shape["input.first.value0"], "Nat");
        assert!(!shape.contains_key(&format!("input.first.value{}", SLOT_LIMIT - 1)));
    }

    #[test]
    fn an_ambiguous_constructor_cannot_identify_the_other_tags() {
        let p = Parser::parse_source(
            "module Ambiguous\nversion 1\ntype Left = Same | A\ntype Right = Same | B",
        )
        .unwrap();
        assert!(constructor_tags(&p, "saved", "Same").is_none());
        let (fields, _) = constructor_tags(&p, "saved", "B").unwrap();
        assert_eq!(fields["saved.#is_Same"].term, "false");
        assert_eq!(fields["saved.#is_B"].term, "true");
        assert!(!fields.contains_key("saved.#is_A"));
    }
}
