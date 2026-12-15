//! Weak fairness waits for some answer to a continuously pending
//! attempt. An operation name can stay present while every attempt is
//! cancelled. A fresh generation breaks continuity in that case.
use super::{quote_set, EventPattern, LeafTransition, StateBlock};
use std::collections::{BTreeMap, BTreeSet};
use std::fmt::Write;

#[derive(Default)]
pub(super) struct Attempts {
    pub turns: BTreeSet<String>,
    interruptible: BTreeMap<String, BTreeSet<String>>,
}

impl Attempts {
    pub fn record(
        &mut self,
        state: &StateBlock,
        events: &[EventPattern],
        leaf: &LeafTransition,
        remote: &BTreeSet<String>,
    ) {
        if state.state_tag != leaf.next_state {
            return;
        }
        for op in leaf.sent_ops.iter().filter(|op| remote.contains(*op)) {
            for input in events {
                let own_reply = input
                    .event_key
                    .split_once("::")
                    .is_some_and(|(key, _)| key == op);
                if own_reply {
                    // Make a self-retry visible even when every other
                    // variable would stutter. It already counts as an answer.
                    self.turns.insert(op.clone());
                } else if leaf.entered && state.timer.is_none() {
                    // Enter cancels all previous attempts. An operation
                    // reissued here can survive by name only.
                    self.turns.insert(op.clone());
                    self.interruptible
                        .entry(state.state_tag.clone())
                        .or_default()
                        .insert(op.clone());
                }
            }
        }
    }

    pub fn fairness(&self, state: &str, op: &str, actions: &[String], fair: &mut Vec<String>) {
        let group = actions.join(" \\/ ");
        if self
            .interruptible
            .get(state)
            .is_some_and(|ops| ops.contains(op))
        {
            for sign in ["\\in", "\\notin"] {
                fair.push(format!("\"{op}\" {sign} retryTurns /\\ ({group})"));
            }
        } else {
            fair.push(group);
        }
    }

    pub fn step(&self, out: &mut String, from: &str, reply: Option<&str>, leaf: &LeafTransition) {
        if self.turns.is_empty() {
            return;
        }
        let toggled: Vec<_> = leaf
            .sent_ops
            .iter()
            .filter(|op| {
                leaf.next_state == from
                    && self.turns.contains(*op)
                    && (leaf.entered || Some(op.as_str()) == reply)
            })
            .cloned()
            .collect();
        let clear = reply.filter(|op| self.turns.contains(*op) && !toggled.iter().any(|x| x == op));
        match (&toggled[..], clear) {
            ([], None) => {
                let _ = writeln!(out, "  /\\ UNCHANGED retryTurns");
            }
            ([], Some(op)) => {
                let _ = writeln!(out, "  /\\ retryTurns' = retryTurns \\ {{\"{op}\"}}");
            }
            ([op], None) => {
                let _ = writeln!(out, "  /\\ retryTurns' = IF \"{op}\" \\in retryTurns");
                let _ = writeln!(
                    out,
                    "       THEN retryTurns \\ {{\"{op}\"}} ELSE retryTurns \\cup {{\"{op}\"}}"
                );
            }
            _ => {
                // Atomic parallel replacements flip each affected bit.
                let flip = quote_set(&toggled);
                let mut removed = toggled;
                removed.extend(clear.map(str::to_string));
                let drop = quote_set(&removed);
                let _ = writeln!(out, "  /\\ retryTurns' = (retryTurns \\ {{{drop}}}) \\cup ({{{flip}}} \\ retryTurns)");
            }
        }
    }
}
