//! Equal operation names can hide a removal of the wrong position even
//! in the complete graph. Check the sequence equations and the fairness
//! group from the source as well as checking every reachable transition.
use super::{Problem, Program, TlaOutput};
use crate::ast::{Stmt, Transition};
use std::collections::BTreeSet;

pub(super) fn audit(p: &Program, m: &TlaOutput) -> Result<(), Problem> {
    let Some(limit) = m.batch_capacity else {
        return Ok(());
    };
    let machine = p.machine.as_ref().unwrap();
    let bad = || {
        (
            machine.line,
            "incorrect ordered queue or head fairness in TLA+".to_owned(),
        )
    };
    if !m
        .tla
        .lines()
        .any(|l| l == r"RemoveAt(q, i) == SubSeq(q, 1, i - 1) \o SubSeq(q, i + 1, Len(q))")
    {
        return Err(bad());
    }
    let mut expected = BTreeSet::new();
    for state in &machine.handlers {
        let mut fair = BTreeSet::new();
        let handlers = state.ons.iter().flat_map(|h| {
            h.patterns
                .iter()
                .map(move |a| (&a.event_key, Some(&h.body)))
        });
        let ignores = state.ignores.iter().map(|(e, _)| (e, None));
        for (event, body) in handlers.chain(ignores) {
            let mode = if body.is_some() {
                "Step"
            } else {
                "IgnoreReply"
            };
            let entered = body.is_some_and(|b| matches!(b.tail, Transition::Enter { .. }));
            let operation = event.split_once("::").ok_or_else(bad)?.0;
            let commands = body
                .into_iter()
                .flat_map(|b| &b.stmts)
                .filter(|s| matches!(s, Stmt::Send { .. }))
                .count();
            let sent = vec![format!("\"{operation}\""); commands].join(", ");
            for i in 1..=limit {
                let action = format!(
                    "{mode}_{}_{}__Slot{i}",
                    state.state_tag,
                    event.replace(['.', ':'], "_")
                );
                let body = m
                    .tla
                    .split_once(&format!("\n{action} ==\n"))
                    .ok_or_else(bad)?
                    .1
                    .split_once("\n\n")
                    .ok_or_else(bad)?
                    .0;
                let keep = if entered {
                    String::new()
                } else {
                    format!("RemoveAt(outbox, {i}) \\o ")
                };
                let statements = [
                    format!("Len(outbox) >= {i}"),
                    format!("outbox[{i}] = \"{operation}\""),
                    format!("batchAction' = \"{action}\""),
                    format!("outbox' = {keep}<<{sent}>>"),
                ];
                for s in statements {
                    if !body.lines().any(|l| l.strip_prefix("  /\\ ") == Some(&s)) {
                        return Err(bad());
                    }
                }
                if entered || i == 1 {
                    fair.insert(action);
                }
            }
        }
        expected.insert(fair);
    }
    let body = m
        .tla
        .split_once("\nFairness ==\n")
        .ok_or_else(bad)?
        .1
        .split_once("\n\n")
        .ok_or_else(bad)?
        .0;
    let mut actual = BTreeSet::new();
    for line in body.lines() {
        let clause = line
            .strip_prefix("  /\\ WF_vars(")
            .and_then(|c| c.strip_suffix(')'))
            .ok_or_else(bad)?;
        actual.insert(
            clause
                .split(" \\/ ")
                .map(str::to_owned)
                .collect::<BTreeSet<_>>(),
        );
    }
    if expected != actual {
        return Err(bad());
    }
    Ok(())
}

// Use the actual recorded actions, including the back edge. A self-loop
// on a younger slot may be executable but cannot keep the head waiting
// forever under the steady service assumption.
impl super::Checked<'_> {
    pub(in crate::verify) fn confirm_loop(
        &self,
        model: &TlaOutput,
        trace: &[crate::verify::Trace],
    ) -> Result<(), String> {
        let bad = || "temporal trace is not a fair loop in the ordered graph".to_owned();
        let (back, steps) = trace.split_last().ok_or_else(bad)?;
        let (turn, label) = back
            .action
            .strip_prefix("Back to state ")
            .and_then(|s| s.split_once(": <"))
            .ok_or_else(bad)?;
        let index = turn
            .parse::<usize>()
            .ok()
            .and_then(|n| n.checked_sub(1))
            .ok_or_else(bad)?;
        let action = label
            .split_whitespace()
            .next()
            .ok_or_else(bad)?
            .trim_end_matches('>');
        if index >= steps.len() || steps[0].action != "Init" || self.graph.initial.len() != 1 {
            return Err(bad());
        }
        let mut at = *self.graph.initial.first().ok_or_else(bad)?;
        let mut cycle = vec![];
        for (i, step) in steps.iter().enumerate() {
            let node = &self.graph.nodes[&at];
            if step.snapshot.as_ref() != Some(&node.state) || node.state.pending.is_empty() {
                return Err(bad());
            }
            let next = steps.get(i + 1).map_or(action, |s| s.action.as_str());
            if i >= index {
                cycle.push((node, next));
            }
            at = *node.steps.get(next).ok_or_else(bad)?;
        }
        if steps[index].snapshot.as_ref() != Some(&self.graph.nodes[&at].state) {
            return Err(bad());
        }
        for group in &model.fair_actions {
            let actions = group.split(" \\/ ").collect::<BTreeSet<_>>();
            let always = cycle
                .iter()
                .all(|(n, _)| n.steps.keys().any(|a| actions.contains(a)));
            if always && !cycle.iter().any(|(_, a)| actions.contains(a)) {
                return Err(bad());
            }
        }
        Ok(())
    }
}
