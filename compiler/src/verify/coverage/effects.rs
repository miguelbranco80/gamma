//! Compute effects from the pre-render branch table. This catches a
//! wrong TLA+ update, but still trusts branch extraction from decisions.
use super::{Input, Problem, State, TlaOutput};
use crate::ast::Program;
use crate::codegen_tla::numbers::{Test, Update};
use crate::codegen_tla::Route;

fn armed(p: &Program, tag: &str) -> bool {
    p.machine
        .iter()
        .flat_map(|m| &m.handlers)
        .any(|b| b.state_tag == tag && b.timer.is_some())
}

fn same_requests(mut want: Vec<String>, s: &State) -> bool {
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
    if let Some(s) = s {
        if !r.tests.iter().all(|t| guard(m, s, t)) {
            return false;
        }
    }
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
        if *live && !declared.is_some_and(|fields| fields.contains(key)) {
            return false;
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

pub(super) fn initial(p: &Program, m: &TlaOutput, s: &State) -> Result<(), Problem> {
    let mut starts = m.routes.iter().filter(|r| r.from.is_none());
    let start = starts
        .next()
        .ok_or((0, "missing initial decision".into()))?;
    let timer = m.timer_turns.then(|| u8::from(armed(p, &s.tag)));
    if starts.next().is_some()
        || s.tag != start.to
        || !same_requests(start.sends.clone(), s)
        || !counted(m, None, s, &start.sends)
        || !numbers(m, None, s, Some(start))
        || !resources(m, None, s, Some(start))
        || s.timer != timer
        || !s.queue.is_empty()
        || s.replay
        || s.past
    {
        return Err((
            start.line,
            "initial control state differs from the initial decision".into(),
        ));
    }
    Ok(())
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

pub(super) fn step(
    p: &Program,
    m: &TlaOutput,
    s: &State,
    next: &State,
    key: &str,
    label: &str,
    input: &Input,
) -> Result<(), Problem> {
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
    let entered = action.is_some_and(|r| r.entered);

    // Consume only the attempted operation. Entry cancels any survivors
    // before installing the new requests. A stay preserves the siblings.
    let mut requests = s.pending.clone();
    if entered {
        requests.clear();
    } else if let Some((op, _)) = event.split_once("::") {
        requests.retain(|other| other != op);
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

    if !resources(m, Some(s), next, action) {
        return Err(error("resource presence"));
    }
    if !numbers(m, Some(s), next, action) {
        return Err(error("numeric guard or update"));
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
        } else if p.machine.iter().flat_map(|m| &m.handlers).any(|b| {
            b.state_tag == s.tag && b.timer.as_ref().is_some_and(|t| &t.event_name == event)
        }) {
            0
        } else {
            old
        }
    });
    if turn != next.timer {
        return Err(error("timer generation"));
    }
    Ok(())
}
