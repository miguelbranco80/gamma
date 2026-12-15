//! A continuously armed timer is eventually delivered under the model's
//! scheduling assumption. Replacing one timer with another restarts that
//! obligation. Two alternating generations suffice to break continuity.
use super::{Diagnostic, EventPattern, LeafTransition};
use crate::decision::Machine;
use std::collections::{BTreeMap, BTreeSet};
use std::fmt::Write;

#[derive(Default)]
pub(super) struct Timers {
    owners: BTreeMap<String, String>,
    names: BTreeSet<String>,
    renew: BTreeSet<String>,
    consumed_in_place: bool,
}

impl Timers {
    pub fn collect(machine: &Machine, errors: &mut Vec<Diagnostic>) -> Self {
        let mut timers = Self::default();
        for state in &machine.states {
            let s = state.source;
            if let Some(t) = &s.timer {
                timers
                    .owners
                    .insert(s.state_tag.clone(), t.event_name.clone());
                timers.names.insert(t.event_name.clone());
                timers.consumed_in_place |= s.ignores.iter().any(|(k, _)| k == &t.event_name);
            }
        }
        for state in &machine.states {
            for (key, line) in &state.source.defers {
                if timers.named(key) {
                    errors.push(Diagnostic {
                        code: "E0817",
                        line: *line,
                        message: format!("unverified deferral of timer `{key}`"),
                        help: Some("Handle the firing in the state that arms it. The deferred input model covers caller events.".into()),
                    });
                }
            }
        }
        timers
    }

    pub fn named(&self, event: &str) -> bool {
        self.names.contains(event)
    }

    pub fn owns(&self, state: &str, event: &str) -> bool {
        self.owners.get(state).is_some_and(|key| key == event)
    }

    pub fn record(&mut self, from: &str, on: &[EventPattern], leaf: &LeafTransition) {
        if from != leaf.next_state || !self.owners.contains_key(from) {
            return;
        }
        if leaf.entered {
            self.renew.insert(from.into());
        } else if on.iter().any(|p| self.owns(from, &p.event_key)) {
            self.consumed_in_place = true;
        }
    }

    // If every firing leaves its state and no action can reenter in one
    // step, the state tag already determines the entire timer lifecycle.
    pub fn tracked(&self) -> bool {
        self.consumed_in_place || !self.renew.is_empty()
    }

    pub fn init(&self, out: &mut String, state: &str) {
        if self.tracked() {
            let armed = u8::from(self.owners.contains_key(state));
            let _ = writeln!(out, "  /\\ timerTurn = {armed}");
        }
    }

    pub fn step(&self, out: &mut String, from: &str, event: &str, leaf: &LeafTransition) {
        if !self.tracked() {
            return;
        }
        let fires = self.owns(from, event);
        if fires {
            let _ = writeln!(out, "  /\\ timerTurn # 0");
        }
        let next = &leaf.next_state;
        if leaf.entered && self.owners.contains_key(next) {
            if from == next {
                let _ = writeln!(out, "  /\\ timerTurn' = IF timerTurn = 1 THEN 2 ELSE 1");
            } else {
                let _ = writeln!(out, "  /\\ timerTurn' = 1");
            }
        } else if fires || leaf.entered {
            let _ = writeln!(out, "  /\\ timerTurn' = 0");
        } else {
            let _ = writeln!(out, "  /\\ UNCHANGED timerTurn");
        }
    }

    pub fn fairness(&self, state: &str, action: String, fair: &mut Vec<String>) {
        if self.renew.contains(state) {
            for turn in [1, 2] {
                fair.push(format!("timerTurn = {turn} /\\ ({action})"));
            }
        } else {
            fair.push(action);
        }
    }
}
