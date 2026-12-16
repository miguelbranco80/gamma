//! A set of operation names is a faithful count only if there can be at
//! most one live attempt per name. Track pairs, not the powerset of sends.
use super::{Diagnostic, LeafTransition};
use crate::ast::EventPattern;
use std::collections::{BTreeMap, BTreeSet};

#[derive(Default)]
struct State {
    pairs: BTreeSet<(String, String)>,
    // A reply consumes this operation and sends a replacement on stay.
    replace: BTreeMap<String, BTreeSet<(String, usize)>>,
}

#[derive(Default)]
pub(super) struct Outbox(BTreeMap<String, State>);

fn overlap(op: &str, line: usize) -> Diagnostic {
    Diagnostic {
        code: "E0804", line,
        message: format!("unverified overlapping sends of `{op}`"),
        help: Some("Two live attempts on one route could collapse to one. Use distinct declared lanes for simultaneous sends. This check ignores data guards.".into()),
    }
}

impl Outbox {
    pub(super) fn record(
        &mut self,
        leaf: &LeafTransition,
        triggers: &[EventPattern],
        errors: &mut Vec<Diagnostic>,
    ) {
        // An enter already cancels every prior request before inserting new ones.
        if !leaf.entered {
            if let Some(line) = leaf.facts.cancelled_at {
                errors.push(Diagnostic {
                    code: "E0813", line,
                    message: "unverified attempt cancellation on a stay path".into(),
                    help: Some("An operation name cannot identify the cancelled attempt. The executable still supports this command.".into()),
                });
            }
        }
        let state = self.0.entry(leaf.next_state.clone()).or_default();
        for (i, op) in leaf.sent_ops.iter().enumerate() {
            for other in &leaf.sent_ops[..i] {
                if op == other {
                    errors.push(overlap(op, leaf.line));
                    continue;
                }
                state.pairs.insert((op.clone(), other.clone()));
                state.pairs.insert((other.clone(), op.clone()));
            }
            if leaf.entered {
                continue;
            }
            for trigger in triggers {
                let Some((from, _)) = trigger.event_key.split_once("::") else {
                    // Repeating an ordinary input can send again without a reply.
                    errors.push(overlap(op, leaf.line));
                    continue;
                };
                state
                    .replace
                    .entry(from.into())
                    .or_default()
                    .insert((op.clone(), leaf.line));
            }
        }
    }

    pub(super) fn check(self, errors: &mut Vec<Diagnostic>) {
        for (_, mut state) in self.0 {
            let mut todo: Vec<_> = state.pairs.iter().cloned().collect();
            while let Some((consumed, sibling)) = todo.pop() {
                let Some(replacements) = state.replace.get(&consumed) else {
                    continue;
                };
                for (next, line) in replacements {
                    if next == &sibling {
                        errors.push(overlap(next, *line));
                        continue;
                    }
                    // Each survivor might receive the next reply, in either order.
                    for pair in [
                        (next.clone(), sibling.clone()),
                        (sibling.clone(), next.clone()),
                    ] {
                        if state.pairs.insert(pair.clone()) {
                            todo.push(pair);
                        }
                    }
                }
            }
        }
    }
}
