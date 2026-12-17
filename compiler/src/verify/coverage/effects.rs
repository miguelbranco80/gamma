//! Compute effects from the pre-render branch table. This catches a
//! wrong TLA+ update, but still trusts branch extraction from decisions.
mod booleans;
use super::{Input, Problem, State, TlaOutput};
use crate::ast::Program;
use crate::codegen_tla::numbers::{Test, Update};
use crate::codegen_tla::{payloads::UNKNOWN, Guard, Route};
use crate::projection::Tag;
use std::collections::BTreeSet;

fn armed(p: &Program, tag: &str) -> bool {
    p.machine
        .iter()
        .flat_map(|m| &m.handlers)
        .any(|b| b.state_tag == tag && b.timer.is_some())
}

fn same_requests(mut want: Vec<String>, s: &State) -> bool {
    if s.batch_action.is_some() { return want == s.pending; }
    let mut actual = s.pending.clone();
    actual.sort();
    want.sort();
    want == actual
}

fn counted(m: &TlaOutput, before: Option<&State>, next: &State, sends: &[String]) -> bool {
    let mut names = 0;
    for (op, var, cap) in m.counts.counters() {
        let old = match before {
            Some(s) => match s.sent.get(&var) {
                Some(n) => *n,
                None => return false,
            },
            None => 0,
        };
        let added = sends.iter().filter(|name| *name == op).count() as u64;
        if next.sent.get(&var) != Some(&(old.saturating_add(added).min(cap))) {
            return false;
        }
        names += 1;
    }
    next.sent.len() == names
}

fn guard(m: &TlaOutput, s: &State, test: &Test) -> bool {
    let Some(&n) = s.numbers.get(&test.field) else {
        return false;
    };
    if n > m.numbers.caps[&test.field] {
        return true;
    }
    let actual = match test.op.as_str() {
        "==" => n == test.limit,
        "!=" => n != test.limit,
        ">" => n > test.limit,
        "<" => n < test.limit,
        ">=" => n >= test.limit,
        "<=" => n <= test.limit,
        _ => return false,
    };
    actual != test.negated
}

fn numbers(m: &TlaOutput, s: Option<&State>, next: &State, route: Option<&Route>) -> bool {
    let Some(r) = route else {
        return s.is_some_and(|s| s.numbers == next.numbers);
    };
    next.numbers.len() == m.numbers.caps.len()
        && m.numbers.caps.iter().all(|(f, &cap)| {
            let value = match r.fields.get(f) {
                Update::Constant(n) => n.min(cap),
                Update::Increment(src, k) if &src == f => {
                    match s.and_then(|s| s.numbers.get(f)).copied() {
                        Some(n) if n <= cap => n.saturating_add(k).min(cap),
                        _ => cap + 1,
                    }
                }
                _ => cap + 1,
            };
            next.numbers.get(f) == Some(&value)
        })
}

// A scalar obligation is forced by the state schema. Check it regardless
// of where the value originated or how the emitter chose to update it.
// An optional slot can also be absent. Compare its constructor, carried
// value or explicit close on this particular path.
fn resources(m: &TlaOutput, before: Option<&State>, next: &State, branch: Option<&Route>) -> bool {
    let domain = &m.resources;
    let scalar = domain.slots.is_empty() || !domain.required.is_empty();
    if next.required != scalar.then(|| domain.required.contains(&next.tag))
        || !domain.slots.iter().eq(next.handles.keys())
    {
        return false;
    }
    let declared = domain.optional.get(&next.tag);
    for (key, live) in &next.handles {
        // The destination schema establishes absence even if the old slot
        // transferred its handle into a differently named field.
        if !declared.is_some_and(|fields| fields.contains(key)) {
            if *live {
                return false;
            }
            continue;
        }
        let previous = before
            .and_then(|s| s.handles.get(key))
            .copied()
            .unwrap_or(false);
        let expected = match branch {
            Some(r) => r
                .optional
                .get(key)
                .copied()
                .unwrap_or(previous && !r.closed.contains(key)),
            None => previous,
        };
        if expected != *live {
            return false;
        }
    }
    true
}

pub(super) fn initial(p: &Program, m: &TlaOutput, s: &State, start: &Route) -> bool {
    let timer = m.timer_turns.then(|| u8::from(armed(p, &s.tag)));
    let initial_past = m.clock.field.as_ref().is_some_and(|f| {
        m.clock.states.contains(&start.to) && start.fields.get(f) == Update::After(0)
    });
    !(s.tag != start.to
        || s.batch_action.as_deref() != m.batch_capacity.map(|_| "Init")
        || !same_requests(start.sends.clone(), s)
        || !counted(m, None, s, &start.sends)
        || !numbers(m, None, s, Some(start))
        || !booleans::update(m, None, s, Some(start))
        || !resources(m, None, s, Some(start))
        || !tags(m, None, s, Some(start))
        || m.renewals.is_empty() != s.retry_turns.is_none()
        || s.retry_turns.as_ref().is_some_and(|v| !v.is_empty())
        || s.timer != timer
        || !s.queue.is_empty()
        || s.replay
        || s.past != m.clock.field.as_ref().map(|_| initial_past)
        || s.cutoff_turn != m.clock.turns.then_some(false))
}

fn branch<'m>(
    m: &'m TlaOutput,
    s: &State,
    key: &str,
    label: &str,
    event: &str,
) -> Option<&'m Route> {
    // The pre-render table keeps the source order of all alternatives,
    // including data branches that share a source line.
    let index = if key == label {
        0
    } else {
        label.strip_prefix(key)?.strip_prefix('_')?.parse().ok()?
    };
    m.routes
        .iter()
        .filter(|r| r.from.as_ref() == Some(&s.tag) && r.events.iter().any(|e| e == event))
        .nth(index)
}

pub(super) fn step<'m>(
    p: &Program,
    m: &'m TlaOutput,
    s: &State,
    next: &State,
    key: &str,
    label: &str,
    input: &Input,
) -> Result<Option<&'m Route>, Problem> {
    let event = &input.event;
    let error = |what: &str| {
        (
            input.line,
            format!("{what} differs from decision for {label} in {}", s.tag),
        )
    };
    let action = if key.starts_with("Step_") || key.starts_with("Replay_") {
        Some(branch(m, s, key, label, event).ok_or_else(|| error("branch"))?)
    } else {
        None
    };
    let tag = action.map_or(&s.tag, |r| &r.to);
    if tag != &next.tag {
        return Err(error("destination"));
    }
    let mut past = s.past.map(|old| old || label == "ClockAdvancePastSafe");
    let mut turn = s.cutoff_turn;
    if let (Some(route), Some(field)) = (action, &m.clock.field) {
        if m.clock.states.contains(&route.to) {
            if let Update::After(ms) = route.fields.get(field) {
                past = Some(ms == 0);
                if ms > 0 && m.clock.states.contains(&s.tag) {
                    turn = turn.map(|v| !v);
                }
            }
        }
    }
    if next.past != past || next.cutoff_turn != turn {
        return Err(error("cutoff"));
    }
    let entered = action.is_some_and(|r| r.entered);

    // Consume only the attempted operation. Entry cancels any survivors
    // before installing the new requests. A stay preserves the siblings.
    let mut requests = s.pending.clone();
    if let Some(limit) = m.batch_capacity.filter(|_| label != "TerminalStutter") {
        let slot = label.rsplit_once("__Slot").and_then(|(_, i)| i.parse::<usize>().ok())
            .and_then(|i| i.checked_sub(1)).ok_or_else(|| error("reply position"))?;
        let (op, _) = event.split_once("::").ok_or_else(|| error("batch reply"))?;
        if s.batch_action.is_none() || next.batch_action.as_deref() != Some(label) ||
            requests.get(slot).map(String::as_str) != Some(op) || next.pending.len() > limit {
            return Err(error("batch position or bound"));
        }
        requests.remove(slot);
        if entered { requests.clear(); }
    } else if entered {
        requests.clear();
    } else if let Some((op, _)) = event.split_once("::") {
        let at = requests.iter().position(|other| other == op)
            .ok_or_else(|| error("missing pending attempt"))?;
        requests.swap_remove(at);
    }
    if let Some(r) = action {
        requests.extend(r.sends.iter().cloned());
    }
    if !same_requests(requests, next) {
        return Err(error("outbox"));
    }

    if !counted(m, Some(s), next, action.map_or(&[], |r| r.sends.as_slice())) {
        return Err(error("send count"));
    }

    if !tags(m, Some(s), next, action) {
        return Err(error("saved enum"));
    }
    let mut turns = s.retry_turns.clone();
    if let Some(set) = &mut turns {
        let answered = event.split_once("::").map(|pair| pair.0);
        for op in &m.renewals {
            let own = answered == Some(op.as_str());
            let replaced =
                tag == &s.tag && (entered || own) && action.is_some_and(|r| r.sends.contains(op));
            if replaced {
                if !set.remove(op) {
                    set.insert(op.clone());
                }
            } else if own {
                set.remove(op);
            }
        }
    }
    if next.retry_turns != turns {
        return Err(error("retry generation"));
    }
    if !resources(m, Some(s), next, action) {
        return Err(error("resource presence"));
    }
    if !booleans::update(m, Some(s), next, action) {
        return Err(error("saved Boolean"));
    }
    if !numbers(m, Some(s), next, action) {
        return Err(error("numeric update"));
    }
    let turn = s.timer.map(|old| {
        if entered {
            if !armed(p, tag) {
                0
            } else if tag == &s.tag && old == 1 {
                2
            } else {
                1
            }
        } else if !s.replay
            && p.machine.iter().flat_map(|m| &m.handlers).any(|b| {
                b.state_tag == s.tag && b.timer.as_ref().is_some_and(|t| &t.event_name == event)
            })
        {
            0
        } else {
            old
        }
    });
    if turn != next.timer {
        return Err(error("timer generation"));
    }
    Ok(action)
}

fn tags(m: &TlaOutput, s: Option<&State>, next: &State, route: Option<&Route>) -> bool {
    if !m.slots.iter().eq(next.slots.keys()) {
        return false;
    }
    next.slots.iter().all(|(f, value)| {
        let expected = match route.and_then(|r| r.tags.get(f)) {
            Some(Tag::Literal(tag)) => Some(tag.as_str()),
            Some(Tag::Saved(src)) => s.and_then(|s| s.slots.get(src).map(String::as_str)),
            None if s.is_none() || route.is_some_and(|r| r.entered) => Some("NONE"),
            None => s.and_then(|s| s.slots.get(f).map(String::as_str)),
        };
        expected == Some(value.as_str())
    })
}

// A handler can have several enabled branches in the same state. A
// value outside the projection never justifies omitting an alternative.
pub(super) fn alternatives(
    m: &TlaOutput,
    node: &super::dot::Node,
    key: &str,
    input: &Input,
    open: &mut BTreeSet<usize>,
) -> Result<(), Problem> {
    let s = &node.state;
    let branches: Vec<_> = m
        .routes
        .iter()
        .filter(|r| r.from.as_ref() == Some(&s.tag) && r.events.contains(&input.event))
        .collect();
    for (index, r) in branches.iter().enumerate() {
        let label = if branches.len() == 1 {
            key.to_owned()
        } else {
            format!("{key}_{index}")
        };
        let expected = r.guards.iter().all(|g| match g {
            Guard::Clock(_, required, _) => s.past == Some(*required),
            Guard::Handle(f, required) => s.handles.get(f) == Some(required),
            Guard::Tag(f, tag, yes) => s.slots.get(f).is_some_and(|v| (v == tag) == *yes),
            Guard::Payload(f, tag, yes, _) => s
                .slots
                .get(f)
                .is_some_and(|v| v == UNKNOWN || (v == tag) == *yes),
            Guard::Number(t, _) => guard(m, s, t),
            Guard::Boolean(t, want, _) => booleans::evaluate(Some(s), t).is_none_or(|b| b == *want),
            Guard::Open(_) => true,
        });
        if node.steps.contains_key(label.as_str()) != expected {
            let how = if expected { "missing" } else { "unexpected" };
            return Err((
                r.line,
                format!("{how} branch {label} for {} in {}", input.event, s.tag),
            ));
        }
        if expected {
            for g in &r.guards {
                match g {
                    Guard::Payload(f, _, _, line) if s.slots[f] == UNKNOWN => {
                        open.insert(*line);
                    }
                    Guard::Open(line) => {
                        open.insert(*line);
                    }
                    Guard::Boolean(t, _, line) if booleans::evaluate(Some(s), t).is_none() => {
                        open.insert(*line);
                    }
                    Guard::Number(t, line) if s.numbers[&t.field] > m.numbers.caps[&t.field] => {
                        open.insert(*line);
                    }
                    _ => {}
                }
            }
        }
    }
    Ok(())
}
