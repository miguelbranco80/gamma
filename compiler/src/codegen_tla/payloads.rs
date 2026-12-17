//! Track the constructor of a whole, non-terminal unit enum whenever
//! a handler can inspect it. A state has only one payload. A column can
//! serve every such state, regardless of their different enum types.
use super::clock::Group;
use super::values::{Bindings, Value};
use super::{Guard, LeafTransition};
use crate::ast::{Program, StateVersionDecl, TransitionPayload, VariantPayload};
use crate::projection::{unit_enums, Tag};
use std::collections::{BTreeMap, BTreeSet};

// A dot cannot occur in a Gamma constructor. In particular, NONE can
// be a real constructor when the current state owns the column.
pub(crate) const UNKNOWN: &str = ".unknown";

#[derive(Debug, Default)]
pub(super) struct Payloads {
    pub slot: String,
    states: BTreeMap<String, Vec<String>>,
}

impl Payloads {
    pub fn new(
        program: &Program,
        schema: &StateVersionDecl,
        slots: &BTreeMap<String, Vec<String>>,
    ) -> Self {
        let enums = unit_enums(program);
        let mut slot = "payload".to_owned();
        while slots.contains_key(&slot) {
            slot.push('_');
        }
        let states = schema
            .states
            .iter()
            .filter(|s| !s.is_terminal)
            .filter_map(|s| {
                let VariantPayload::Single(ty) = &s.payload else {
                    return None;
                };
                Some((s.tag.clone(), enums.get(&ty.name)?.clone()))
            })
            .collect();
        Self { slot, states }
    }

    pub fn owns(&self, state: &str) -> bool {
        self.states.contains_key(state)
    }

    pub fn write(
        &self,
        vars: &Bindings,
        target: &str,
        data: &TransitionPayload,
        updates: &mut BTreeMap<String, Tag>,
    ) {
        let Some(domain) = self.states.get(target) else {
            return;
        };
        let tag = match data {
            TransitionPayload::Expr(expr) => match vars.eval(expr) {
                Value::Variant(tag) if domain.contains(&tag) => Tag::Literal(tag),
                Value::Payload => Tag::Saved(self.slot.clone()),
                v => vars
                    .enum_slot(v)
                    .map(Tag::Saved)
                    .unwrap_or_else(|| Tag::Literal(UNKNOWN.into())),
            },
            _ => Tag::Literal(UNKNOWN.into()),
        };
        // Unknown is a replacement even for a stay.
        updates.insert(self.slot.clone(), tag);
    }

    // Follow copies back from guards, including through states that
    // never inspect the value themselves. Unused payloads add no states.
    pub fn select(
        &self,
        init: &mut [LeafTransition],
        groups: &mut [Group<'_>],
        slots: &mut BTreeMap<String, Vec<String>>,
    ) -> BTreeSet<String> {
        let mut incoming = BTreeMap::<_, Vec<_>>::new();
        let mut work = vec![];
        for (s, handlers) in groups.iter() {
            for leaf in handlers.iter().flat_map(|(_, leaves)| leaves) {
                if leaf
                    .facts
                    .guards
                    .iter()
                    .any(|g| matches!(g, Guard::Payload(..)))
                {
                    work.push(&s.state_tag);
                }
                if matches!(leaf.enum_updates.get(&self.slot), Some(Tag::Saved(src)) if src == &self.slot)
                {
                    incoming
                        .entry(&leaf.next_state)
                        .or_default()
                        .push(&s.state_tag);
                }
            }
        }
        let mut active = BTreeSet::new();
        while let Some(state) = work.pop() {
            if active.insert(state.clone()) {
                work.extend(incoming.get(state).into_iter().flatten().copied());
            }
        }
        let steps = groups
            .iter_mut()
            .flat_map(|(_, handlers)| handlers.iter_mut().flat_map(|(_, leaves)| leaves));
        for leaf in init.iter_mut().chain(steps) {
            if !active.contains(&leaf.next_state) {
                leaf.enum_updates.remove(&self.slot);
            }
        }
        if !active.is_empty() {
            let mut domain = BTreeSet::from([UNKNOWN.to_owned()]);
            for owner in &active {
                domain.extend(self.states[owner].iter().cloned());
            }
            slots.insert(self.slot.clone(), domain.into_iter().collect());
        }
        active
    }
}
