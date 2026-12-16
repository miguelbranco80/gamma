//! Infer a Boolean input for an immediate or later guard. This pass
//! never reads contract observations. Automatic review may also observe
//! a Boolean guard on the constructor of a public answer.
use super::booleans::{self, Booleans, Slot, Term};
use super::numbers::Fields;
use super::values::Value;
use super::{
    paths, views, Diagnostic, EventPattern, ExternalOp, Guard, PathFacts, Program, StateBlock,
};
use crate::decision::Machine;
use std::collections::{BTreeMap, BTreeSet};

pub(crate) fn declared(p: &Program) -> BTreeMap<String, BTreeSet<Slot>> {
    let mut fields = BTreeMap::new();
    for ext in &p.externals {
        for op in &ext.ops {
            let ExternalOp::Send { name, replies, .. } = op else {
                continue;
            };
            for r in replies {
                let slots = booleans::schema(p, &r.payload);
                if !slots.is_empty() {
                    fields.insert(format!("{}.{name}::{}", ext.name, r.tag), slots);
                }
            }
        }
    }
    fields
}

pub(super) fn infer(
    p: &Program,
    m: &Machine<'_>,
    reaction: impl Fn(&StateBlock, &[EventPattern]) -> PathFacts,
    views: &views::Views,
) -> Result<BTreeMap<String, Slot>, Vec<Diagnostic>> {
    let declared = declared(p);
    if declared.is_empty() {
        return Ok(BTreeMap::new());
    }
    // Mark reads in the lexical binding of this specific reply. Use
    // ordinary decision lowering for let aliases, copies and shadowing.
    // Discard these temporary paths before constructing either graph.
    let mut groups = vec![];
    for state in &m.states {
        let mut handlers = vec![];
        for on in &state.reactions {
            for pat in on.patterns {
                let patterns = std::slice::from_ref(pat);
                let mut facts = reaction(state.source, patterns);
                if let (Some(var), Some(fields)) = (&pat.binding, declared.get(&pat.event_key)) {
                    let source = if fields.contains(&Slot::Scalar) {
                        Value::Bit(Term::Input(Slot::Scalar))
                    } else {
                        Value::Record(Fields::bits(
                            fields
                                .iter()
                                .map(|slot| (slot.input_name().into(), Term::Input(slot.clone()))),
                        ))
                    };
                    facts.vars.bind(var, source);
                }
                handlers.push((patterns, paths::collect(&on.body, facts, views)?));
            }
        }
        groups.push((state.source, handlers));
    }
    let mut saved = Booleans::default();
    saved.collect(&groups);
    let mut uses = BTreeMap::<_, (BTreeSet<_>, BTreeSet<_>)>::new();
    for (_, handlers) in groups {
        for (patterns, leaves) in handlers {
            let event = &patterns[0].event_key;
            if !declared.contains_key(event) {
                continue;
            }
            let (stored, immediate) = uses.entry(event).or_default();
            for leaf in leaves {
                for guard in &leaf.facts.guards {
                    if let Guard::Boolean(term, _, _) = guard {
                        term.inputs(immediate);
                    }
                }
                for (slot, states) in &saved.active {
                    if states.contains(&leaf.next_state) {
                        leaf.facts.fields.boolean(slot).inputs(stored);
                    }
                }
            }
        }
    }
    // Preserve an existing saved field even if another value is read
    // immediately. Otherwise split a unique direct guard input. Multiple
    // candidates at the same priority leave both choices open.
    Ok(uses
        .into_iter()
        .filter_map(|(event, (stored, immediate))| {
            let mut fields = if stored.is_empty() { immediate } else { stored };
            (fields.len() == 1).then(|| (event.clone(), fields.pop_first().unwrap()))
        })
        .collect())
}
