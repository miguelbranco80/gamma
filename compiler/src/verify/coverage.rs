//! Acceptance of a control model needs a successor for each eligible
//! input, even if another label has the same successor. Start from the
//! parsed interface, not the flattened branches, routes or fairness list.
mod dot;
use super::codegen_tla::{TlaOutput, MAX_DEFERRED};
use crate::ast::{ExternalOp, Program};
use dot::State;
use std::collections::{BTreeMap, BTreeSet};

#[derive(Debug)]
pub(super) struct Coverage {
    pub states: usize,
    pub edges: usize,
    pub inputs: usize,
}

struct Input {
    event: String,
    line: usize,
}
type Expected = BTreeMap<String, Input>;
type Problem = (usize, String);

fn expected(p: &Program, s: &State, clocks: &BTreeSet<String>) -> Result<Expected, Problem> {
    let machine = p.machine.as_ref().unwrap();
    let mut required = Expected::new();
    let Some(block) = machine.handlers.iter().find(|b| b.state_tag == s.tag) else {
        let terminal = p
            .state_versions
            .iter()
            .filter(|v| v.version == p.version)
            .flat_map(|v| &v.states)
            .any(|st| st.tag == s.tag && st.is_terminal);
        if !terminal || s.replay || s.timer.is_some_and(|v| v != 0) {
            return Err((
                machine.line,
                format!("invalid terminal snapshot in {}", s.tag),
            ));
        }
        required.insert(
            "TerminalStutter".into(),
            Input {
                event: "terminal".into(),
                line: machine.line,
            },
        );
        return Ok(required);
    };
    let ignored = |e: &str| block.ignores.iter().any(|(name, _)| name == e);
    let deferred = |e: &str| block.defers.iter().any(|(name, _)| name == e);
    let mut add = |mode: &str, event: &str| {
        let line = block
            .ons
            .iter()
            .flat_map(|on| &on.patterns)
            .find(|p| p.event_key == event)
            .map(|p| p.line)
            .or_else(|| {
                block
                    .ignores
                    .iter()
                    .chain(&block.defers)
                    .find(|(e, _)| e == event)
                    .map(|(_, l)| *l)
            })
            .unwrap_or(block.line);
        let key = event.replace([':', '.'], "_");
        required.insert(
            format!("{mode}_{}_{key}", s.tag),
            Input {
                event: event.into(),
                line,
            },
        );
    };

    // The store scans in FIFO order, skipping items still deferred here.
    let first = s.queue.iter().find(|e| !deferred(e));
    if first.is_some() != s.replay || s.queue.len() > MAX_DEFERRED {
        return Err((
            block.line,
            format!("inconsistent replay status in {} for {:?}", s.tag, s.queue),
        ));
    }
    if let Some(event) = first {
        add(
            if ignored(event) {
                "ReplayIgnore"
            } else {
                "Replay"
            },
            event,
        );
        return Ok(required);
    }
    for e in &p.events {
        if deferred(&e.tag) {
            if s.queue.len() < MAX_DEFERRED {
                add("Defer", &e.tag);
            }
        } else if !ignored(&e.tag) {
            add("Step", &e.tag);
        }
    }
    if let Some(timer) = &block.timer {
        let event = &timer.event_name;
        if s.timer != Some(0) {
            add(
                if ignored(event) {
                    "IgnoreTimer"
                } else {
                    "Step"
                },
                event,
            );
        }
    } else if s.timer.is_some_and(|v| v != 0) {
        return Err((block.line, format!("unexpected armed timer in {}", s.tag)));
    }

    // Start from each outstanding operation's full declared reply alphabet.
    for op in &s.pending {
        let replies = p
            .externals
            .iter()
            .find_map(|ext| {
                ext.ops.iter().find_map(|item| match item {
                    ExternalOp::Send { name, replies, .. }
                        if format!("{}.{name}", ext.name) == *op =>
                    {
                        Some(replies)
                    }
                    _ => None,
                })
            })
            .ok_or_else(|| (block.line, format!("undeclared pending operation {op}")))?;
        for reply in replies {
            if reply.tag == "Expired" && !s.past {
                continue;
            }
            let event = format!("{op}::{}", reply.tag);
            add(
                if ignored(&event) {
                    "IgnoreReply"
                } else {
                    "Step"
                },
                &event,
            );
        }
    }
    if !s.past && clocks.contains(&s.tag) {
        required.insert(
            "ClockAdvancePastSafe".into(),
            Input {
                event: "@clock_past_safe".into(),
                line: block.line,
            },
        );
    }
    Ok(required)
}

fn group<'a>(expected: &'a Expected, model: &TlaOutput, label: &str) -> Option<&'a str> {
    if matches!(label, "ClockAdvancePastSafe" | "TerminalStutter") {
        return expected.get_key_value(label).map(|(k, _)| k.as_str());
    }
    let at = model.locations.get(label)?;
    // Multiple leaves have suffixes _0, _1, ... . A source event itself
    // may end in "_1", so check the exact event and the whole label.
    let base = label
        .rsplit_once('_')
        .filter(|(_, n)| n.parse::<usize>().is_ok())
        .map(|(k, _)| k);
    [Some(label), base].into_iter().flatten().find_map(|key| {
        let (k, input) = expected.get_key_value(key)?;
        (input.event == at.event).then_some(k.as_str())
    })
}

pub(super) fn check(
    p: &Program,
    model: &TlaOutput,
    raw: &str,
    distinct: usize,
    generated: usize,
) -> Result<Coverage, Problem> {
    let graph = dot::parse(raw, distinct, generated).ok_or_else(|| {
        (
            0,
            "missing or inconsistent labelled control graph from TLC".to_owned(),
        )
    })?;
    let first = &graph.nodes[&graph.initial].state;
    if !first.queue.is_empty() || first.replay || first.past {
        return Err((0, "unexpected queue or clock in initial state".into()));
    }
    let mut inputs = 0;
    for (&from, node) in &graph.nodes {
        let s = &node.state;
        let expected = expected(p, s, &model.clock_states)?;
        let mut enabled = BTreeSet::new();
        for (&label, &to) in &node.steps {
            let key = group(&expected, model, label).ok_or_else(|| {
                (
                    0,
                    format!("unexpected action {label} in {} ({from})", s.tag),
                )
            })?;
            let Input { event, line } = &expected[key];
            enabled.insert(key);
            let next = &graph.nodes[&to].state;
            let mut queue = s.queue.clone();
            if label.starts_with("Defer_") {
                queue.push(event.clone());
            } else if s.replay {
                let index = queue.iter().position(|e| e == event).unwrap();
                queue.remove(index);
            }
            let clock = label == "ClockAdvancePastSafe";
            if next.queue != queue
                || next.past != (s.past || clock)
                || (label == "TerminalStutter" && to != from)
                || (clock
                    && (s.tag != next.tag || s.pending != next.pending || s.timer != next.timer))
            {
                return Err((
                    *line,
                    format!("inconsistent control transition {label} at {from}"),
                ));
            }
        }
        for (key, input) in &expected {
            if !enabled.contains(key.as_str()) {
                return Err((
                    input.line,
                    format!(
                        "no {key} successor for {} in {} ({from})",
                        input.event, s.tag
                    ),
                ));
            }
            if !matches!(key.as_str(), "ClockAdvancePastSafe" | "TerminalStutter") {
                inputs += 1;
            }
        }
    }
    Ok(Coverage {
        states: distinct,
        edges: graph.edges,
        inputs,
    })
}

#[cfg(test)]
mod tests;
