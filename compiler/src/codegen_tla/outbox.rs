//! The outbox is a set of names and, for interchangeable reads launched
//! together, extra slots. Other attempts must still be unique per route.
use super::{Diagnostic, LeafTransition, Route};
use crate::ast::{EventPattern, ExternalOp, Program};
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
        help: Some("Use distinct declared lanes for simultaneous sends. Counting several attempts on one route requires a remote read without closes or safe_until, sent only on entry. This check ignores data guards.".into()),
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
                if op == other && !leaf.entered {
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

// The original name denotes at least one pending request. For k live
// requests there are also tokens #2 through #k. These are *counts*, never
// runtime attempt IDs. On a stay the answering route loses its highest
// token. On entry the entire set is replaced. Thus the representation
// remains dense even if the first request actually answered last.
#[derive(Default)]
pub(super) struct Copies(BTreeMap<String, usize>);

impl Copies {
    pub(super) fn collect(p: &Program, routes: &[Route], errors: &mut Vec<Diagnostic>) -> Self {
        let mut eligible = BTreeSet::new();
        for ext in &p.externals {
            for item in &ext.ops {
                if let ExternalOp::Send {
                    local: false,
                    readonly: true,
                    name,
                    params,
                    replies,
                    ..
                } = item
                {
                    if !params.iter().any(|f| f.name == "safe_until")
                        && !replies.iter().any(|r| r.closes_type.is_some())
                    {
                        eligible.insert(format!("{}.{name}", ext.name));
                    }
                }
            }
        }
        for r in routes.iter().filter(|r| !r.entered) {
            for op in &r.sends {
                eligible.remove(op);
            }
        }
        let mut maxima = BTreeMap::new();
        for r in routes.iter().filter(|r| r.entered) {
            let mut counts = BTreeMap::new();
            for op in &r.sends {
                *counts.entry(op).or_insert(0) += 1;
            }
            for (op, n) in counts {
                if n < 2 {
                    continue;
                }
                if !eligible.contains(op) {
                    errors.push(overlap(op, r.line));
                } else {
                    let max = maxima.entry(op.clone()).or_insert(0);
                    *max = n.max(*max);
                }
            }
        }
        Copies(maxima)
    }

    pub(super) fn domain(&self, names: &[String]) -> Vec<String> {
        let mut result = names.to_vec();
        for (op, n) in &self.0 {
            result.extend((2..=*n).map(|i| format!("{op}#{i}")));
        }
        result
    }

    pub(super) fn tokens(&self, sends: &[String]) -> String {
        let mut count = BTreeMap::new();
        let mut names = vec![];
        for op in sends {
            let n = count.entry(op).or_insert(0);
            *n += 1;
            names.push(if *n == 1 {
                op.clone()
            } else {
                format!("{op}#{n}")
            });
        }
        super::quote_set(&names)
    }

    pub(super) fn retired(&self, op: &str) -> String {
        use std::fmt::Write;
        let mut expr = String::new();
        let n = self.0.get(op).copied().unwrap_or(1);
        for i in (2..=n).rev() {
            let _ = write!(expr, "IF \"{op}#{i}\" \\in outbox THEN \"{op}#{i}\" ELSE ");
        }
        let _ = write!(expr, "\"{op}\"");
        expr
    }
}
