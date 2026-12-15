//! Model the presence of a durable obligation after each decision.
//! Construction can happen inside any expression, including a helper.
//! The checked destination schema establishes which states require one.
use super::{Diagnostic, LeafTransition};
use crate::ast::{Program, StateVersionDecl, TypeDecl, TypeRef, VariantPayload};
use std::collections::{BTreeMap, BTreeSet};
use std::fmt::Write;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum Presence {
    Never,
    Sometimes,
    Always,
}

type Types = BTreeMap<String, Presence>;

fn choice(values: impl Iterator<Item = Presence>) -> Presence {
    let mut any = false;
    let mut all = true;
    for v in values {
        any |= v != Presence::Never;
        all &= v == Presence::Always;
    }
    if !any {
        Presence::Never
    } else if all {
        Presence::Always
    } else {
        Presence::Sometimes
    }
}

fn kind(t: &TypeRef, types: &Types) -> Presence {
    let optional = |v: Presence| v.min(Presence::Sometimes);
    match t.name.as_str() {
        "List" | "Option" | "Map" => t
            .args
            .last()
            .map(|arg| optional(kind(arg, types)))
            .unwrap_or(Presence::Sometimes),
        "Result" => choice(t.args.iter().map(|a| kind(a, types))),
        _ => types.get(&t.name).copied().unwrap_or(Presence::Never),
    }
}

fn payload(data: &VariantPayload, types: &Types) -> Presence {
    match data {
        VariantPayload::Unit => Presence::Never,
        VariantPayload::Single(t) => kind(t, types),
        VariantPayload::Fields(fields) => fields
            .iter()
            .map(|f| kind(&f.ty, types))
            .max()
            .unwrap_or(Presence::Never),
    }
}

// Least fixed point handles forward declarations and recursive aliases.
// Each type can increase only twice. In a product one required component
// suffices. A sum needs an obligation in every possible alternative.
fn resolve(p: &Program, linear: &BTreeSet<String>) -> Types {
    let mut types: Types = linear
        .iter()
        .map(|k| (k.clone(), Presence::Always))
        .collect();
    loop {
        let mut changed = false;
        for decl in p.imported_modules.iter().chain([p]).flat_map(|m| &m.types) {
            let (name, v) = match decl {
                TypeDecl::Record { name, fields, .. } => (
                    name,
                    fields
                        .iter()
                        .map(|f| kind(&f.ty, &types))
                        .max()
                        .unwrap_or(Presence::Never),
                ),
                TypeDecl::Enum { name, variants, .. } => (
                    name,
                    choice(variants.iter().map(|v| payload(&v.payload, &types))),
                ),
                TypeDecl::Alias { name, base, .. } => (name, kind(base, &types)),
            };
            if v > types.get(name).copied().unwrap_or(Presence::Never) {
                types.insert(name.clone(), v);
                changed = true;
            }
        }
        if !changed {
            return types;
        }
    }
}

#[derive(Default)]
pub(crate) struct Resources {
    pub required: BTreeSet<String>,
    pub optional: BTreeMap<String, BTreeSet<String>>,
    pub slots: BTreeSet<String>,
}

impl Resources {
    pub(super) fn collect(
        p: &Program,
        schema: &StateVersionDecl,
        linear: &BTreeSet<String>,
        errors: &mut Vec<Diagnostic>,
    ) -> Self {
        let types = resolve(p, linear);
        let mut result = Self::default();
        for s in &schema.states {
            let mut add = |t: &TypeRef, field: Option<&str>| {
                if let Some(f) = field.filter(|_| crate::projection::optional_linear(t, linear)) {
                    result.slots.insert(f.into());
                    result
                        .optional
                        .entry(s.tag.clone())
                        .or_default()
                        .insert(f.into());
                    return;
                }
                match kind(t, &types) {
                    Presence::Never => {}
                    Presence::Always => {
                        result.required.insert(s.tag.clone());
                    }
                    Presence::Sometimes => errors.push(Diagnostic {
                        code: "E0820",
                        line: t.line,
                        message: format!("unverified conditional obligation in state `{}`", s.tag),
                        help: Some(
                            "Use an inline Option<LinearType> field or split the state.".into(),
                        ),
                    }),
                }
            };
            match &s.payload {
                VariantPayload::Unit => {}
                VariantPayload::Single(t) => add(t, None),
                VariantPayload::Fields(fs) => {
                    for f in fs {
                        add(&f.ty, Some(&f.name));
                    }
                }
            }
        }
        result
    }

    fn scalar(&self) -> Option<&'static str> {
        if self.slots.is_empty() {
            Some("linear_live")
        } else if !self.required.is_empty() {
            Some("required_live")
        } else {
            None
        }
    }
    pub(super) fn names(&self) -> impl Iterator<Item = String> + '_ {
        self.slots
            .iter()
            .map(|name| format!("lin_{name}"))
            .chain(self.scalar().map(String::from))
    }
    pub(super) fn define(&self, out: &mut String) {
        if !self.slots.is_empty() {
            let _ = writeln!(
                out,
                "linear_live == ({})\n",
                self.names().collect::<Vec<_>>().join(" \\/ ")
            );
        }
    }
    pub(super) fn init(&self, out: &mut String, leaf: &LeafTransition) {
        let flag = |b| if b { "TRUE" } else { "FALSE" };
        for slot in &self.slots {
            let set = leaf.opt_lin_updates.get(slot) == Some(&true);
            let _ = writeln!(out, "  /\\ lin_{slot} = {}", flag(set));
        }
        if let Some(name) = self.scalar() {
            let _ = writeln!(
                out,
                "  /\\ {name} = {}",
                flag(self.required.contains(&leaf.next_state))
            );
        }
    }
    pub(super) fn step(&self, out: &mut String, from: &str, leaf: &LeafTransition) {
        for f in &self.slots {
            // Do not clear a slot merely because the destination omits it.
            if leaf.opt_lin_updates.get(f) == Some(&true) {
                let _ = writeln!(out, "  /\\ lin_{f}' = TRUE");
            } else if leaf.facts.closed.contains(f) {
                let _ = writeln!(out, "  /\\ lin_{f}' = FALSE");
            } else {
                let _ = writeln!(out, "  /\\ UNCHANGED lin_{f}");
            }
        }
        if let Some(name) = self.scalar() {
            if self.required.contains(&leaf.next_state) {
                // A close and a replacement can occur on the same branch.
                if self.required.contains(from) {
                    let _ = writeln!(out, "  /\\ UNCHANGED {name}");
                } else {
                    let _ = writeln!(out, "  /\\ {name}' = TRUE");
                }
            } else if leaf.facts.any_close {
                let _ = writeln!(out, "  /\\ {name}' = FALSE");
            } else {
                let _ = writeln!(out, "  /\\ UNCHANGED {name}");
            }
        }
    }
}
