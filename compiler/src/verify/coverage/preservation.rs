//! Check a projection from the policy graph onto the ordinary control graph.
//! Every history must retain every enabled ordinary choice. Comparing the
//! union of choices over all histories would hide a missing transition.
use super::{Checked, State, TlaOutput};
use crate::codegen_tla::views::Answer;
use std::collections::{BTreeMap, BTreeSet};

#[derive(Debug)]
pub(in crate::verify) struct Preservation {
    states: usize,
    edges: usize,
    observed_states: usize,
    observed_edges: usize,
    groups: usize,
    split: usize,
}

impl Preservation {
    pub(in crate::verify) fn json(&self) -> String {
        format!(
            concat!(
                r#"{{"status":"preserved","states":{},"edges":{},"observedStates":{},"#,
                r#""observedEdges":{},"fairnessGroups":{},"splitActions":{}}}"#
            ),
            self.states,
            self.edges,
            self.observed_states,
            self.observed_edges,
            self.groups,
            self.split
        )
    }

    pub(in crate::verify) fn print(&self) {
        println!(
            "  Policy preserved {} ordinary states and {} transitions across {} observed states, {} transitions and {} weak fairness groups.",
            self.states, self.edges, self.observed_states, self.observed_edges, self.groups
        );
    }
}

fn records_result(m: &TlaOutput, tag: &str) -> bool {
    m.views
        .answers
        .values()
        .any(|v| matches!(v.get(tag), Some(Answer::Cases(_))))
}

// Do not use generated suffixes as identities. Adding a flag can split one
// action, reverse the emitted order of two branches or do both at once.
#[derive(PartialEq, Eq, PartialOrd, Ord)]
enum Action<'a> {
    Handler {
        replay: bool,
        from: &'a str,
        event: &'a str,
        decisions: &'a [usize],
        to: &'a str,
        result: &'a [usize],
        inputs: Vec<bool>,
    },
    Other(&'a str, &'a str),
}

fn actions<'a>(m: &'a TlaOutput, base: &TlaOutput) -> Result<Vec<(Action<'a>, &'a str)>, String> {
    let mut actions = vec![(Action::Other("TerminalStutter", ""), "TerminalStutter")];
    if m.clock.field.is_some() {
        actions.push((
            Action::Other("ClockAdvancePastSafe", ""),
            "ClockAdvancePastSafe",
        ));
    }
    for (label, at) in &m.locations {
        if label == "Init" {
            continue;
        }
        let action = if let Some(path) = &at.choice {
            // A policy can refine a reply by adding an observation. Match
            // the original tuple by field name even if the order changes.
            let inputs = base
                .reply_inputs
                .get(&at.event)
                .into_iter()
                .flatten()
                .map(|field| {
                    at.reply_inputs.get(field).copied().ok_or_else(|| {
                        format!(
                            "changed ordinary reply field {} on {label}",
                            field.input_name()
                        )
                    })
                })
                .collect::<Result<_, _>>()?;
            Action::Handler {
                replay: label.starts_with("Replay_"),
                from: &path.from,
                event: &at.event,
                decisions: &path.decisions,
                to: &path.to,
                result: if records_result(base, &path.to) {
                    &path.result
                } else {
                    &[]
                },
                inputs,
            }
        } else {
            Action::Other(label, &at.event)
        };
        actions.push((action, label));
    }
    Ok(actions)
}

type Expansion<'a> = BTreeMap<&'a str, BTreeSet<&'a str>>;

fn describe(model: &TlaOutput, label: &str) -> String {
    match model.locations.get(label) {
        Some(at) => format!("{label} ({} on line {})", at.event, at.line),
        None => label.to_owned(),
    }
}

fn expansion<'a>(base: &'a TlaOutput, observed: &'a TlaOutput) -> Result<Expansion<'a>, String> {
    let mut ordinary = BTreeMap::new();
    let mut map = Expansion::new();
    for (key, label) in actions(base, base)? {
        if ordinary.insert(key, label).is_some() {
            return Err(format!("ambiguous ordinary action {label}"));
        }
        map.insert(label, BTreeSet::new());
    }
    for (key, label) in actions(observed, base)? {
        let Some(&original) = ordinary.get(&key) else {
            return Err(format!(
                "no matching ordinary choice for {}",
                describe(observed, label)
            ));
        };
        map.get_mut(original).unwrap().insert(label);
    }
    if let Some((&label, _)) = map.iter().find(|(_, alternatives)| alternatives.is_empty()) {
        return Err(format!(
            "ordinary choice {} has no policy counterpart. A new observation can eliminate an open data branch.",
            describe(base, label)
        ));
    }
    Ok(map)
}

type Group<'a> = (&'a str, BTreeSet<&'a str>);

// Compare the actual clauses and the complete tuple used to define
// non-stuttering steps. A split reply must stay in one WF disjunction.
fn fairness<'a>(
    m: &'a TlaOutput,
    expand: Option<&Expansion<'a>>,
) -> Result<Vec<Group<'a>>, String> {
    let vars = m
        .tla
        .split_once("\nVARIABLES\n")
        .and_then(|(_, body)| body.split_once("\n\nvars == <<"))
        .and_then(|(names, tail)| tail.split_once(">>\n").map(|(tuple, _)| (names, tuple)));
    if !vars.is_some_and(|(names, tuple)| names.split(',').map(str::trim).eq(tuple.split(", ")))
        || !m.cfg.lines().any(|line| line == "SPECIFICATION Spec")
        || !m
            .tla
            .lines()
            .any(|line| line == r"Spec == Init /\ [][Next]_vars /\ Fairness")
    {
        return Err("unsupported specification or fairness variables".into());
    }
    let (_, rest) = m
        .tla
        .split_once("\nFairness ==\n")
        .ok_or("missing Fairness")?;
    let (body, _) = rest.split_once("\nSpec ==").ok_or("missing Spec")?;
    let expected = if m.fair_actions.is_empty() {
        "  TRUE".into()
    } else {
        m.fair_actions
            .iter()
            .map(|a| format!(r"  /\ WF_vars({a})"))
            .collect::<Vec<_>>()
            .join("\n")
    };
    if body.trim_end() != expected {
        return Err("fairness differs from the exported clauses".into());
    }
    let mut groups = vec![];
    for clause in &m.fair_actions {
        let (guard, terms) = clause.split_once(r" /\ ").unwrap_or(("", clause.as_str()));
        // The scheduler may inspect only state retained by projection.
        // Accepting an arbitrary shared guard would be unsound if it read
        // a history bit or counter with different meanings on the two sides.
        let stable = match guard {
            "" => true,
            "timerTurn = 1" | "timerTurn = 2" => m.timer_turns,
            "cutoffTurn = FALSE" | "cutoffTurn = TRUE" => m.clock.turns,
            _ => m.renewals.iter().any(|op| {
                [r"\in", r"\notin"]
                    .iter()
                    .any(|sign| guard == format!(r#""{op}" {sign} retryTurns"#))
            }),
        };
        if !stable {
            return Err(format!("unsupported weak fairness guard {guard}"));
        }
        let terms = terms
            .strip_prefix('(')
            .and_then(|s| s.strip_suffix(')'))
            .unwrap_or(terms);
        let mut labels = BTreeSet::new();
        for name in terms.split(r" \/ ") {
            if let Some(map) = expand {
                let split = map
                    .get(name)
                    .ok_or_else(|| format!("unknown fair action {name}"))?;
                labels.extend(split);
            } else if name != "ClockAdvancePastSafe" && !m.locations.contains_key(name) {
                return Err(format!("unknown observed fair action {name}"));
            } else {
                labels.insert(name);
            }
        }
        groups.push((guard, labels));
    }
    groups.sort();
    Ok(groups)
}

impl Checked<'_> {
    pub(in crate::verify) fn compare_policy(
        &self,
        base: &TlaOutput,
        policy: &Checked,
        observed: &TlaOutput,
    ) -> Result<Preservation, String> {
        let map = expansion(base, observed)?;
        let groups = fairness(observed, None)?;
        if fairness(base, Some(&map))? != groups {
            return Err("policy changes weak fairness obligations".into());
        }
        let fair: BTreeSet<_> = groups
            .iter()
            .flat_map(|(_, labels)| labels.iter().copied())
            .collect();
        let caps: BTreeMap<_, _> = base
            .counts
            .counters()
            .map(|(_, k, limit)| (k, limit))
            .collect();
        let project = |s: &State| {
            let mut out = s.clone();
            self.claims.retain_history(&mut out);
            out.sent.retain(|key, value| {
                if let Some(&bound) = caps.get(key) {
                    *value = (*value).min(bound);
                    true
                } else {
                    false
                }
            });
            if let Some(slot) = &observed.views.slot {
                if base.views.slot.is_none() {
                    out.slots.remove(slot);
                } else if !records_result(base, &s.tag) {
                    out.slots.insert(slot.clone(), "NONE".into());
                }
            }
            out
        };

        // Match every initial decision in the source, including outcomes
        // that project to the same vertex. A policy can split a terminal
        // answer by constructor, just as it can on a handler.
        let choice = |r: &crate::codegen_tla::Route| {
            let (steps, result) = r.initial_choice.as_ref().unwrap();
            (
                steps.clone(),
                r.to.clone(),
                if records_result(base, &r.to) {
                    result.clone()
                } else {
                    vec![]
                },
            )
        };
        let ordinary: BTreeMap<_, _> = self.starts.iter().map(|(id, r)| (choice(r), *id)).collect();
        if ordinary.len() != self.starts.len() {
            return Err("ambiguous initial policy projection".into());
        }
        let mut covered = BTreeSet::new();
        let mut todo = Vec::new();
        for &(id, r) in &policy.starts {
            let key = choice(r);
            let original = ordinary.get(&key).ok_or("extra policy initialization")?;
            covered.insert(key);
            todo.push((id, *original));
        }
        if covered.len() != ordinary.len() {
            return Err("missing policy initialization".into());
        }
        // A destination is fixed by its source choice, never guessed from
        // a matching tag or convenient endpoint.
        let mut paired = BTreeMap::new();
        let mut reached = BTreeSet::new();
        while let Some((id, original)) = todo.pop() {
            if let Some(other) = paired.insert(id, original) {
                if other != original {
                    return Err(format!("policy state {id} maps to two ordinary states"));
                }
                continue;
            }
            reached.insert(original);
            let node = &policy.graph.nodes[&id];
            let old = &self.graph.nodes[&original];
            if project(&node.state) != old.state {
                return Err(format!(
                    "policy state {} ({id}) differs from ordinary {} ({original})",
                    node.state.tag, old.state.tag
                ));
            }
            let mut expected = 0;
            for (&label, &dest) in &old.steps {
                let choices = map
                    .get(label)
                    .ok_or_else(|| format!("unknown ordinary action {label}"))?;
                for &choice in choices {
                    let Some(&next) = node.steps.get(choice) else {
                        return Err(format!(
                            "policy loses {choice} at {} ({id})",
                            node.state.tag
                        ));
                    };
                    if fair.contains(choice) && (next == id) != (dest == original) {
                        return Err(format!(
                            "policy changes whether fair step {choice} stutters at {id}"
                        ));
                    }
                    expected += 1;
                    todo.push((next, dest));
                }
            }
            if node.steps.len() != expected {
                return Err(format!("extra policy choice at {} ({id})", node.state.tag));
            }
        }
        if paired.len() != policy.graph.nodes.len() || reached.len() != self.graph.nodes.len() {
            return Err("unmatched reachable states in policy or ordinary graph".into());
        }
        Ok(Preservation {
            states: reached.len(),
            edges: self.graph.edges,
            observed_states: paired.len(),
            observed_edges: policy.graph.edges,
            groups: groups.len(),
            split: map.values().filter(|labels| labels.len() > 1).count(),
        })
    }
}
