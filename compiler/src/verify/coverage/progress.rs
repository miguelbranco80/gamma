//! Independently evaluate source progress rules over the complete graph.
//! Do not read the generated temporal formulas or list of fair actions.
pub(super) mod cycles;
use super::{claims::Claims, dot, Problem, State, TlaOutput};
use crate::ast::{ContractItem, ExternalOp, Formula, Program};
use crate::codegen_tla::{numbers::Update, Route};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Eq, PartialEq, Ord, PartialOrd)]
enum Fair<'a> {
    Clock,
    Timer(&'a str),
    Replay(&'a str, &'a str),
    Answer(&'a str, &'a str),
    Specific(&'a str, &'a str),
}

fn network(
    p: &Program,
    m: &TlaOutput,
    graph: &dot::Graph,
    routes: &BTreeMap<&str, &Route>,
) -> cycles::Graph {
    let mut net = cycles::Graph::new(graph.nodes.len());
    labelled(p, m, graph, routes, |from, to, _, groups| {
        net.observe(from, to, &groups, true);
    });
    net
}

// Group membership belongs to the original labelled edge. An analysis
// restricting future steps must not silently assume the removed actions
// were disabled. In particular a caller-free suffix still owes replies.
pub(super) fn labelled<'a>(
    p: &Program,
    m: &TlaOutput,
    graph: &dot::Graph<'a>,
    routes: &BTreeMap<&str, &Route>,
    mut observe: impl FnMut(usize, usize, &'a str, Vec<usize>),
) {
    let indices: BTreeMap<_, _> = graph
        .nodes
        .keys()
        .copied()
        .enumerate()
        .map(|(i, id)| (id, i))
        .collect();
    let explicit: BTreeSet<_> = p
        .contract
        .iter()
        .flat_map(|c| &c.items)
        .filter_map(|item| match item {
            ContractItem::FairCall { operation, .. } => Some(operation.as_str()),
            _ => None,
        })
        .collect();
    let mut remote = BTreeSet::new();
    for ext in &p.externals {
        for op in &ext.ops {
            if let ExternalOp::Send {
                name, local: false, ..
            } = op
            {
                remote.insert(format!("{}.{name}", ext.name));
            }
        }
    }
    let timers: BTreeMap<_, _> = p
        .machine
        .iter()
        .flat_map(|m| &m.handlers)
        .filter_map(|h| {
            h.timer
                .as_ref()
                .map(|t| (h.state_tag.as_str(), t.event_name.as_str()))
        })
        .collect();
    let mut ids = BTreeMap::new();
    for (i, node) in graph.nodes.values().enumerate() {
        let tag = node.state.tag.as_str();
        for (&label, to) in &node.steps {
            // Reconstruct the end of a pending obligation directly from
            // the event and commit. Never read a generation bit or WF
            // expression to decide which schedules are fair.
            let mut groups = vec![];
            if label == "ClockAdvancePastSafe" {
                groups.push(Fair::Clock);
            } else if let Some(loc) = m.locations.get(label) {
                let event = loc.event.as_str();
                let s = &node.state;
                if s.replay {
                    groups.push(Fair::Replay(tag, event));
                } else {
                    let route = routes.get(label);
                    let entered = route.is_some_and(|r| r.entered);
                    let answer = event.split_once("::").map(|pair| pair.0);
                    if let Some(timer) = timers.get(tag) {
                        if s.timer != Some(0) && (event == *timer || entered) {
                            groups.push(Fair::Timer(tag));
                        }
                    } else {
                        // If an attempt survives forever, eventually no older
                        // sibling retires. Conversely a suffix without a head
                        // reply or entry retains the same head indefinitely.
                        let head = m.batch_capacity.is_none() || label.ends_with("__Slot1");
                        for op in s.pending.iter().collect::<BTreeSet<_>>() {
                            if remote.contains(op) && (entered || (head && answer == Some(op))) {
                                groups.push(Fair::Answer(tag, op));
                            }
                        }
                    }
                    if let (Some(r), Some(field)) = (route, &m.clock.field) {
                        if s.past == Some(false)
                            && m.clock.states.contains(tag)
                            && m.clock.states.contains(&r.to)
                            && matches!(r.fields.get(field), Update::After(_))
                        {
                            groups.push(Fair::Clock);
                        }
                    }
                    if let Some(op) = answer {
                        if label.starts_with("Step_")
                            && (explicit.contains(event) || explicit.contains(op))
                        {
                            groups.push(Fair::Specific(tag, event));
                        }
                    }
                }
            }
            let completed = groups
                .into_iter()
                .map(|group| {
                    let next = ids.len();
                    *ids.entry(group).or_insert(next)
                })
                .collect();
            observe(i, indices[to], label, completed);
        }
    }
}

// A ~> B is !F(A && !F B). Give each response two bits for these
// eventualities in postorder. Evaluate both operands even if Boolean
// evaluation could short-circuit. Every bit needs its current target.
fn width(f: &Formula) -> u32 {
    use Formula::*;
    match f {
        Not(a, _) => width(a),
        And(a, b, _) | Or(a, b, _) | Implies(a, b, _) => width(a) + width(b),
        LeadsTo(a, b, _) => 2 + width(a) + width(b),
        _ => 0,
    }
}

fn test(
    f: &Formula,
    c: &Claims,
    s: &State,
    mask: usize,
    bit: &mut u32,
    now: &mut usize,
) -> Option<bool> {
    use Formula::*;
    Some(match f {
        Not(a, _) => !test(a, c, s, mask, bit, now)?,
        And(a, b, _) | Or(a, b, _) | Implies(a, b, _) | LeadsTo(a, b, _) => {
            let a = test(a, c, s, mask, bit, now)?;
            let b = test(b, c, s, mask, bit, now)?;
            match f {
                And(..) => a && b,
                Or(..) => a || b,
                Implies(..) => !a || b,
                LeadsTo(..) => {
                    let reply = 1usize << *bit;
                    let failure = reply << 1;
                    *bit += 2;
                    if b {
                        *now |= reply;
                    }
                    if a && mask & reply == 0 {
                        *now |= failure;
                    }
                    mask & failure == 0
                }
                _ => unreachable!(),
            }
        }
        _ => c.eval(f, s)?,
    })
}

fn clause(
    f: &Formula,
    claims: &Claims,
    states: &[&State],
    net: &cycles::Graph,
) -> Result<Option<usize>, &'static str> {
    // [] (A /\ B) distributes, avoiding an unnecessary product.
    if let Formula::And(a, b, _) = f {
        if let Some(i) = clause(a, claims, states, net)? {
            return Ok(Some(i));
        }
        return clause(b, claims, states, net);
    }
    net.violation(width(f), |i, mask| {
        let mut bit = 0;
        let mut now = 0;
        let truth = test(f, claims, states[i], mask, &mut bit, &mut now)?;
        Some((truth, now))
    })
}

pub(super) fn check(
    p: &Program,
    m: &TlaOutput,
    g: &dot::Graph,
    claims: &Claims,
    routes: &BTreeMap<&str, &Route>,
) -> Result<usize, Problem> {
    let rules: Vec<_> = p
        .contract
        .iter()
        .flat_map(|c| &c.items)
        .filter_map(|item| match item {
            ContractItem::Liveness {
                name,
                formula,
                line,
            } => Some((name, formula, *line)),
            _ => None,
        })
        .collect();
    if rules.is_empty() {
        return Ok(0);
    }
    let net = network(p, m, g, routes);
    let states: Vec<_> = g.nodes.values().map(|n| &n.state).collect();
    for &(name, f, line) in &rules {
        if let Some(i) = clause(f, claims, &states, &net)
            .map_err(|reason| (line, format!("Live_{name}: {reason}")))?
        {
            return Err((line, format!("source progress Live_{name} admits a fair violation from {} despite the TLC pass",states[i].tag)));
        }
    }
    Ok(rules.len())
}

#[cfg(test)]
mod tests;
