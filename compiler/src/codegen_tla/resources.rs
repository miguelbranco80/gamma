//! Model the presence of a durable obligation after each decision.
//! Construction can happen inside any expression, including a helper.
//! The checked destination schema establishes which states require one.
use super::{Diagnostic, Guard, LeafTransition};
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

// Share the type-level presence calculation with symbolic verification.
// An unsupported conditional shape must not turn into an absent handle.
pub(crate) fn inventory(p: &Program) -> String {
    use crate::json::{string, strings};
    let Some(schema) = p.state_versions.iter().find(|s| s.version == p.version) else {
        return "null".into();
    };
    let linear = crate::projection::linear_types(p);
    let mut errors = vec![];
    let result = Resources::collect(p, schema, &linear, &mut errors);
    if !errors.is_empty() {
        return "null".into();
    }
    let list = |values: BTreeSet<String>| strings(&values.into_iter().collect::<Vec<_>>());
    let optional = result.optional.into_iter()
        .map(|(state, slots)| format!("{}:[{}]", string(&state), list(slots)))
        .collect::<Vec<_>>();
    format!(
        r#"{{"types":[{}],"required":[{}],"optional":{{{}}}}}"#,
        list(linear), list(result.required), optional.join(",")
    )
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

    fn receives(&self, leaf: &LeafTransition) -> bool {
        self.required.contains(&leaf.next_state) || leaf.opt_lin_updates.values().any(|&v| v)
    }

    // Refuse an opaque move or close before exporting a model. In particular
    // a helper could obscure the slot that provided an otherwise live handle.
    pub(super) fn check_moves(
        &self,
        from: &str,
        leaf: &LeafTransition,
        errors: &mut Vec<Diagnostic>,
    ) {
        let facts = &leaf.facts;
        // With no receiving location and no unidentified close, dropping a
        // slot must leave its obligation visible, even if the checker erred.
        let unknown_close = facts.any_close && facts.closed.is_empty();
        if !self.receives(leaf) && !unknown_close {
            return;
        }
        let destination = self.optional.get(&leaf.next_state);
        let missing = self.optional.get(from).into_iter().flatten().any(|f| {
            let retained = destination.is_some_and(|slots| slots.contains(f))
                && leaf.opt_lin_updates.get(f) != Some(&false);
            let empty = facts
                .guards
                .iter()
                .any(|g| matches!(g, Guard::Handle(slot, false) if slot == f));
            !retained && !empty && !facts.closed.contains(f) && !facts.moved.slots.contains(f)
        });
        let direct = self.required.contains(from)
            && !self.required.contains(&leaf.next_state)
            && !facts.any_close
            && !facts.moved.direct;
        if missing || direct {
            errors.push(Diagnostic {
                code: "E0820",
                line: leaf.line,
                message: format!(
                    "unverified handle movement from {from} into {}",
                    leaf.next_state
                ),
                help: Some(
                    "Match the saved item and move it into the next state or close it directly."
                        .into(),
                ),
            });
        }
    }

    pub(super) fn step(&self, out: &mut String, from: &str, leaf: &LeafTransition) {
        let receives = self.receives(leaf);
        for f in &self.slots {
            // Do not clear a slot merely because the destination omits it.
            if leaf.opt_lin_updates.get(f) == Some(&true) {
                let _ = writeln!(out, "  /\\ lin_{f}' = TRUE");
            } else if leaf.facts.closed.contains(f)
                || receives && leaf.facts.moved.slots.contains(f)
            {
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
            } else if leaf.facts.any_close || receives && leaf.facts.moved.direct {
                let _ = writeln!(out, "  /\\ {name}' = FALSE");
            } else {
                let _ = writeln!(out, "  /\\ UNCHANGED {name}");
            }
        }
    }
}
