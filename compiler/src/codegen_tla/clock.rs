//! Relate one saved cutoff to its readers, updates and queued requests.
//! A queued command retains its original cutoff when a state is updated.
use super::numbers::{Fields, Update};
use super::{
    Diagnostic, EventPattern, Guard, LeafTransition, StateBlock, StateVersionDecl, VariantPayload,
};
use std::collections::BTreeSet;
use std::fmt::Write;

pub(super) type Group<'a> = (
    &'a StateBlock,
    Vec<(&'a [EventPattern], Vec<LeafTransition>)>,
);

pub(crate) struct Clock {
    pub field: Option<String>,
    pub states: BTreeSet<String>,
    pub linked: BTreeSet<String>,
    pub independent: BTreeSet<String>,
    pub turns: bool,
}

impl Clock {
    pub(super) fn analyze(
        schema: &StateVersionDecl,
        init: &[LeafTransition],
        groups: &mut [Group<'_>],
    ) -> Self {
        // A named record can move between several state tags. Equal field
        // names on unrelated records have no such meaning.
        let key = |tag: &str| {
            let state = schema.states.iter().find(|s| s.tag == tag).unwrap();
            match &state.payload {
                VariantPayload::Single(t) => format!("type:{}", t.name),
                _ => format!("state:{tag}"),
            }
        };
        let mut candidates = BTreeSet::new();
        for (s, handlers) in groups.iter() {
            for (_, leaves) in handlers {
                for (d, _) in leaves.iter().flat_map(|l| l.facts.sent_deadlines.values()) {
                    if let Update::Increment(f, 0) = d {
                        candidates.insert((key(&s.state_tag), f.clone()));
                    }
                }
            }
        }
        let tags = || schema.states.iter().map(|s| s.tag.clone());
        let mut clock = Clock {
            field: None,
            states: BTreeSet::new(),
            linked: BTreeSet::new(),
            independent: BTreeSet::new(),
            turns: false,
        };
        if candidates.len() == 1 {
            let (owner, field) = candidates.pop_first().unwrap();
            clock.states = tags().filter(|tag| key(tag) == owner).collect();
            clock.field = Some(field);
        }

        // Initialization has no waiting replay. An arbitrary initial
        // deadline can be crossed before the first input. During replay
        // the transaction time is fixed, so later writes need an origin.
        let mut detached = Vec::new();
        for leaf in init {
            clock.record(leaf);
        }
        for (s, handlers) in groups.iter() {
            let active = clock.states.contains(&s.state_tag);
            for (events, leaves) in handlers {
                for leaf in leaves {
                    clock.record(leaf);
                    let Some(update) = clock.write(&leaf.next_state, &leaf.facts.fields) else {
                        continue;
                    };
                    match update {
                        Update::Increment(ref name, 0)
                            if active && Some(name) == clock.field.as_ref() =>
                        {
                            continue
                        }
                        Update::After(ms) => clock.turns |= active && ms > 0,
                        // An arbitrary replacement may be earlier or later.
                        // Leave comparisons open rather than keeping old bits.
                        _ => clock.field = None,
                    }
                    // Stay can preserve other attempts. A reply settles its
                    // own request first, even if a new one reuses the slot.
                    if !leaf.entered {
                        detached.push(*events);
                    }
                }
            }
        }
        if clock.field.is_none() {
            // No branch reads this bit, and no queued expiry can rely on it.
            clock.states.clear();
            clock.turns = false;
        }
        for op in &clock.linked {
            if clock.field.is_none()
                || detached.iter().any(|events| {
                    events
                        .iter()
                        .any(|e| e.event_key.split_once("::").map(|p| p.0) != Some(op))
                })
            {
                clock.independent.insert(op.clone());
            }
        }
        clock.linked.retain(|op| !clock.independent.contains(op));
        for (s, handlers) in groups {
            for (_, leaves) in handlers {
                for g in leaves.iter_mut().flat_map(|l| &mut l.facts.guards) {
                    if let Guard::Clock(name, _, line) = g {
                        if clock.field.as_ref() != Some(name)
                            || !clock.states.contains(&s.state_tag)
                        {
                            *g = Guard::Open(*line);
                        }
                    }
                }
            }
        }
        clock
    }

    fn write(&self, dest: &str, fields: &Fields) -> Option<Update> {
        let f = self.field.as_ref()?;
        self.states.contains(dest).then(|| fields.get(f))
    }

    fn record(&mut self, leaf: &LeafTransition) {
        let to = self.write(&leaf.next_state, &leaf.facts.fields);
        for (op, (sent, _)) in &leaf.facts.sent_deadlines {
            if *sent != Update::Unknown && to.as_ref() == Some(sent) {
                self.linked.insert(op.clone());
            } else {
                self.independent.insert(op.clone());
            }
        }
    }

    pub(super) fn check_fair(&self, event: &str, line: usize) -> Result<(), Vec<Diagnostic>> {
        if let Some(op) = event.strip_suffix("::Expired") {
            if self.independent.contains(op) {
                return Err(vec![Diagnostic {
                    code: "E0821", line,
                    message: format!("unverified fairness for `{event}` with an independent cutoff"),
                    help: Some("Keep the queued cutoff equal to a tracked saved deadline for the lifetime of the request.".into()),
                }]);
            }
        }
        Ok(())
    }

    pub(super) fn step(&self, out: &mut String, from: &str, leaf: &LeafTransition) {
        if self.field.is_none() {
            return;
        }
        let renew = match self.write(&leaf.next_state, &leaf.facts.fields) {
            Some(Update::After(ms)) => {
                let overdue = if ms == 0 { "TRUE" } else { "FALSE" };
                let _ = writeln!(out, "  /\\ past_safe_until' = {overdue}");
                self.states.contains(from) && ms > 0
            }
            _ => {
                let _ = writeln!(out, "  /\\ UNCHANGED past_safe_until");
                false
            }
        };
        if self.turns {
            if renew {
                let _ = writeln!(out, "  /\\ cutoffTurn' = ~cutoffTurn");
            } else {
                let _ = writeln!(out, "  /\\ UNCHANGED cutoffTurn");
            }
        }
    }

    pub(super) fn fairness(&self, fair: &mut Vec<String>) {
        if self.turns {
            // A replacement can interrupt continuous eligibility even if
            // every snapshot has a still-future deadline.
            for flag in ["FALSE", "TRUE"] {
                fair.push(format!("cutoffTurn = {flag} /\\ ClockAdvancePastSafe"));
            }
        } else {
            fair.push("ClockAdvancePastSafe".into());
        }
    }
}
