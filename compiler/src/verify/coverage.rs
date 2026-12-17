//! Acceptance of a control model needs a successor for each eligible
//! input, even if another label has the same successor. Start from the
//! parsed interface, not the flattened branches, routes or fairness list.
mod automatic;
mod claims;
mod dot;
mod effects;
mod ordered;
mod preservation;
mod progress;
mod windows;
use super::codegen_tla::{TlaOutput, MAX_DEFERRED, MAX_DEFERRED_TIMERS};
use crate::ast::{ExternalOp, Program};
pub(super) use automatic::Automatic;
pub(super) use dot::State;
pub(super) use preservation::Preservation;
use std::collections::{BTreeMap, BTreeSet};
pub(super) use windows::Window;

#[derive(Debug)]
pub(super) struct Coverage {
    pub states: usize,
    pub initial_states: usize,
    pub initial_paths: usize,
    pub edges: usize,
    pub inputs: usize,
    pub invariant_checks: usize,
    pub progress_checks: usize,
    pub witness_steps: usize,
    pub open_guards: BTreeSet<usize>,
}

struct Input {
    event: String,
    line: usize,
}
type Expected = BTreeMap<String, Input>;
type Problem = (usize, String);

fn expected(p: &Program, s: &State, model: &TlaOutput) -> Result<Expected, Problem> {
    let machine = p.machine.as_ref().unwrap();
    let mut required = Expected::new();
    let Some(block) = machine.handlers.iter().find(|b| b.state_tag == s.tag) else {
        let terminal = p
            .state_versions
            .iter()
            .filter(|v| v.version == p.version)
            .flat_map(|v| &v.states)
            .any(|st| st.tag == s.tag && st.is_terminal);
        if !terminal || s.replay || s.timer.is_some_and(|v| v != 0) || (model.batch_capacity.is_some() && !s.pending.is_empty()) {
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
        let base = format!("{mode}_{}_{key}", s.tag);
        let mut put = |name| { required.insert(name, Input { event: event.into(), line }); };
        if model.batch_capacity.is_some() {
            for slot in 1..=s.pending.len() {
                put(format!("{base}__Slot{slot}"));
            }
        } else {
            put(base);
        }
    };

    // The store scans in FIFO order, skipping items still deferred here.
    let mut callers = 0;
    for event in &s.queue {
        if p.events.iter().any(|e| e.tag == *event) {
            callers += 1;
        } else if !machine.handlers.iter().any(|h| {
            h.timer.as_ref().is_some_and(|t| t.event_name == *event)
                && h.defers.iter().any(|(e, _)| e == event)
        }) {
            return Err((block.line, format!("no deferring owner for queued {event}")));
        }
    }
    let queued_timers = s.queue.len() - callers;
    let first = s.queue.iter().find(|e| !deferred(e));
    if first.is_some() != s.replay || callers > MAX_DEFERRED || queued_timers > MAX_DEFERRED_TIMERS
    {
        return Err((
            block.line,
            format!("inconsistent replay status in {} for {:?}", s.tag, s.queue),
        ));
    }
    if let Some(event) = first {
        // An unmentioned scoped timer has a silent generated fallback.
        let handled = block
            .ons
            .iter()
            .flat_map(|h| &h.patterns)
            .any(|p| p.event_key == *event);
        add(
            if ignored(event) || !handled {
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
            if callers < MAX_DEFERRED {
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
                if deferred(event) {
                    if queued_timers == MAX_DEFERRED_TIMERS {
                        return Err((timer.line, format!("no room for deferred timer {event}")));
                    }
                    "Defer"
                } else if ignored(event) {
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
    for op in s.pending.iter().collect::<BTreeSet<_>>() {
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
            if reply.tag == "Expired" && model.clock.linked.contains(op) && s.past != Some(true) {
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
    if s.past == Some(false) && model.clock.states.contains(&s.tag) {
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
    if model.batch_capacity.is_some() {
        let (key, input) = expected.get_key_value(label)?;
        return (input.event == at.event).then_some(key.as_str());
    }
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

#[derive(Debug)]
pub(super) struct Checked<'a> {
    pub summary: Coverage,
    graph: dot::Graph<'a>,
    starts: Vec<(i64, &'a crate::codegen_tla::Route)>,
    routes: BTreeMap<&'a str, &'a crate::codegen_tla::Route>,
    claims: claims::Claims<'a>,
}

impl Checked<'_> {
    // Reachability uses a separate TLC process. Its prefix must be a
    // path in this exact graph and must end at a satisfying snapshot.
    pub fn confirm(&self, key: &str, trace: &[super::Trace]) -> Result<(), String> {
        if trace.is_empty() {
            for node in self.graph.nodes.values() {
                if self.claims.witness(key, &node.state).map_err(|e| e.1)? {
                    return Err(format!(
                        "source witness {key} holds in a supposedly unreachable case"
                    ));
                }
            }
            return Ok(());
        }
        let mut at = self
            .graph
            .initial
            .iter()
            .copied()
            .find(|id| trace[0].snapshot.as_ref() == Some(&self.graph.nodes[id].state))
            .ok_or_else(|| format!("witness {key} has no matching initial control graph state"))?;
        for (i, step) in trace.iter().enumerate() {
            let bad = || {
                format!(
                    "witness {key} does not follow the control graph at step {} ({})",
                    i + 1,
                    step.action
                )
            };
            if i == 0 {
                if step.action != "Init" {
                    return Err(bad());
                }
            } else {
                at = *self.graph.nodes[&at]
                    .steps
                    .get(step.action.as_str())
                    .ok_or_else(bad)?;
            }
            if step.snapshot.as_ref() != Some(&self.graph.nodes[&at].state) {
                return Err(bad());
            }
        }
        if !self
            .claims
            .witness(key, &self.graph.nodes[&at].state)
            .map_err(|e| e.1)?
        {
            return Err(format!(
                "source witness {key} does not hold at the end of the TLC trace"
            ));
        }
        Ok(())
    }
}

pub(super) fn check<'a>(
    p: &'a Program,
    model: &'a TlaOutput,
    raw: &'a str,
    distinct: usize,
    generated: usize,
) -> Result<Checked<'a>, Problem> {
    let alternatives = model.routes.iter().filter(|r| r.from.is_none());
    let graph =
        dot::parse(raw, distinct, generated, alternatives.clone().count()).ok_or_else(|| {
            (
                0,
                "missing or inconsistent labelled control graph from TLC".to_owned(),
            )
        })?;
    ordered::audit(p,model)?;
    let claims = claims::Claims::read(p, model)?;
    for id in &graph.initial {
        if !claims.history(None, None, None, &graph.nodes[id].state) {
            return Err((0, "initial event history differs from source".into()));
        }
    }
    let mut inputs = 0;
    let mut open_guards = BTreeSet::new();
    // Require every projected commit and justify every filled vertex,
    // including a vertex also reachable through a later handler. Distinct
    // commits may have the same projection. Keep all of them for windows.
    let mut starts = Vec::new();
    let mut justified = BTreeSet::new();
    for route in alternatives {
        let mut matching = graph
            .initial
            .iter()
            .copied()
            .filter(|id| effects::initial(p, model, &graph.nodes[id].state, route));
        let (Some(id), None) = (matching.next(), matching.next()) else {
            return Err((
                route.line,
                "initial control state differs from the initial decision".into(),
            ));
        };
        for guard in &route.guards {
            let line = match guard {
                crate::codegen_tla::Guard::Open(line)
                | crate::codegen_tla::Guard::Boolean(_, _, line)
                | crate::codegen_tla::Guard::Number(_, line)
                | crate::codegen_tla::Guard::Clock(_, _, line) => *line,
                _ => route.line,
            };
            open_guards.insert(line);
        }
        justified.insert(id);
        starts.push((id, route));
    }
    if justified != graph.initial {
        return Err((0, "unexpected initial control state".into()));
    }
    let mut routes = BTreeMap::new();
    for (&from, node) in &graph.nodes {
        let s = &node.state;
        claims.invariants(s)?;
        let expected = expected(p, s, model)?;
        let mut enabled = BTreeSet::new();
        let mut flags = BTreeSet::new();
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
            let route = effects::step(p, model, s, next, key, label, &expected[key])?;
            if let Some(r) = route {
                routes.insert(label, r);
            }
            let handled = key.starts_with("Step_") || key.starts_with("Replay_");
            let reply = route.map(|r| &r.reply_inputs).filter(|row| !row.is_empty());
            let recorded = model
                .locations
                .get(label)
                .map(|loc| &loc.reply_inputs)
                .filter(|row| !row.is_empty());
            let selected = model.reply_inputs.get(event).filter(|_| handled);
            let matches_selection = match (selected, reply) {
                (None, None) => true,
                (Some(fields), Some(row)) => row.keys().eq(fields),
                _ => false,
            };
            if recorded != reply || !matches_selection {
                return Err((
                    *line,
                    format!("trace observation differs from the reply on {label}"),
                ));
            }
            if let Some(row) = reply {
                let bits = row
                    .values()
                    .fold(0usize, |bits, &b| 2 * bits + usize::from(b));
                flags.insert((key, bits));
            }
            let observed = claims.flags.get(event).and_then(|field| {
                reply?
                    .get(&crate::codegen_tla::booleans::Slot::Field(field.clone()))
                    .copied()
            });
            if !claims.history(Some(s), handled.then_some(event), observed, next) {
                return Err((
                    *line,
                    format!("event history differs from source after {label}"),
                ));
            }
            let mut queue = s.queue.clone();
            if label.starts_with("Defer_") {
                queue.push(event.clone());
            } else if s.replay {
                let index = queue.iter().position(|e| e == event).unwrap();
                queue.remove(index);
            }
            if next.queue != queue || (label == "TerminalStutter" && to != from) {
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
            if key.starts_with("Step_") || key.starts_with("Replay_") {
                if let Some(fields) = model.reply_inputs.get(&input.event) {
                    // Seeing each bit both ways does not establish that
                    // every combination is enabled at this source state.
                    for bits in 0..1usize << fields.len() {
                        if !flags.contains(&(key.as_str(), bits)) {
                            let missing = fields
                                .iter()
                                .enumerate()
                                .map(|(i, field)| {
                                    let bit = bits & (1 << (fields.len() - 1 - i)) != 0;
                                    format!("{}={bit}", field.path(&input.event))
                                })
                                .collect::<Vec<_>>()
                                .join(", ");
                            return Err((
                                input.line,
                                format!("missing input {missing} in {}", s.tag),
                            ));
                        }
                    }
                }
                effects::alternatives(model, node, key, input, &mut open_guards)?;
            }
            if !matches!(key.as_str(), "ClockAdvancePastSafe" | "TerminalStutter") {
                inputs += 1;
            }
        }
    }
    Ok(Checked {
        summary: Coverage {
            states: distinct,
            initial_states: graph.initial.len(),
            initial_paths: starts.len(),
            edges: graph.edges,
            inputs,
            invariant_checks: distinct * claims.safety_count(),
            progress_checks: progress::check(p, model, &graph, &claims, &routes)?,
            witness_steps: 0,
            open_guards,
        },
        graph,
        starts,
        routes,
        claims,
    })
}

#[cfg(test)]
mod tests;
