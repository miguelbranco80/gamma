//! Infer a Boolean input only when the checked decision writes it to a
//! saved slot that can influence a later guard. This pass does not read
//! contract observations or view results.
use super::booleans::{self, Booleans, Slot, Term};
use super::numbers::Fields;
use super::values::Value;
use super::{
    paths, views, Diagnostic, EventPattern, ExternalOp, PathFacts, Program, StateBlock,
    StateVersionDecl,
};
use crate::decision::Machine;
use std::collections::{BTreeMap, BTreeSet};

pub(crate) fn declared(p: &Program) -> BTreeMap<String, BTreeSet<String>> {
    let mut fields = BTreeMap::new();
    for ext in &p.externals {
        for op in &ext.ops {
            let ExternalOp::Send { name, replies, .. } = op else {
                continue;
            };
            for r in replies {
                for slot in booleans::schema(p, &r.payload) {
                    if let Slot::Field(field) = slot {
                        fields
                            .entry(format!("{}.{name}::{}", ext.name, r.tag))
                            .or_insert_with(BTreeSet::new)
                            .insert(field);
                    }
                }
            }
        }
    }
    fields
}

pub(super) fn infer(
    p: &Program,
    m: &Machine<'_>,
    schema: &StateVersionDecl,
    reaction: impl Fn(&StateBlock, &[EventPattern]) -> PathFacts,
) -> Result<BTreeMap<String, String>, Vec<Diagnostic>> {
    let declared = declared(p);
    if declared.is_empty()
        || !schema
            .states
            .iter()
            .any(|v| !v.is_terminal && !booleans::schema(p, &v.payload).is_empty())
    {
        return Ok(BTreeMap::new());
    }
    // Mark reads in the lexical binding of this specific reply. Use
    // ordinary decision lowering for let aliases, copies and shadowing.
    // Discard these temporary paths before constructing either graph.
    let mut groups = vec![];
    let views = views::Views::default();
    for state in &m.states {
        let mut handlers = vec![];
        for on in &state.reactions {
            for pat in on.patterns {
                let patterns = std::slice::from_ref(pat);
                let mut facts = reaction(state.source, patterns);
                if let (Some(var), Some(fields)) = (&pat.binding, declared.get(&pat.event_key)) {
                    let record =
                        Fields::bits(fields.iter().map(|f| (f.clone(), Term::Input(f.clone()))));
                    facts.vars.bind(var, Value::Record(record));
                }
                handlers.push((patterns, paths::collect(&on.body, facts, &views)?));
            }
        }
        groups.push((state.source, handlers));
    }
    let mut saved = Booleans::default();
    saved.collect(&groups);
    let mut uses = BTreeMap::<_, BTreeSet<_>>::new();
    for (_, handlers) in groups {
        for (patterns, leaves) in handlers {
            let event = &patterns[0].event_key;
            if !declared.contains_key(event) {
                continue;
            }
            for leaf in leaves {
                for (slot, states) in &saved.active {
                    if states.contains(&leaf.next_state) {
                        leaf.facts
                            .fields
                            .boolean(slot)
                            .inputs(uses.entry(event).or_default());
                    }
                }
            }
        }
    }
    // The model supports one field per reply. If two different fields
    // matter, both stay unknown in the ordinary graph.
    Ok(uses
        .into_iter()
        .filter_map(|(event, mut fields)| {
            (fields.len() == 1).then(|| (event.clone(), fields.pop_first().unwrap()))
        })
        .collect())
}
