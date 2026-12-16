//! One bit per distinct ordered pair in seen_since. A bit starts clear.
//! A handled input sets or clears all bits mentioning that tag. Other
//! transitions, including deferral and ignored replay, preserve them.
use super::{quote_set, Formula};
use std::collections::BTreeSet;
use std::fmt::Write;

#[derive(Default)]
pub(super) struct History {
    pub(super) lifetime: BTreeSet<String>,
    rounds: BTreeSet<(String, String)>,
    pub(super) replies: super::replies::Flags,
    pub(super) views: std::collections::BTreeMap<crate::ast::ViewPath, usize>,
    pub(super) counts: super::counts::Counts,
    pub(super) copies: super::outbox::Copies,
    pub(super) numbers: super::numbers::Numbers,
    pub(super) booleans: super::booleans::Booleans,
}

pub(super) fn label(event: &str, reset: &str) -> String {
    format!("{event} since {reset}")
}

impl History {
    pub(super) fn collect(&mut self, f: &Formula) {
        match f {
            Formula::ViewIs(path, _, line) => {
                self.views.entry(path.clone()).or_insert(*line);
            }
            Formula::Sent {
                external,
                operation,
                limit,
                ..
            } => {
                self.counts
                    .record(format!("{external}.{operation}"), *limit);
            }
            Formula::SeenFlag {
                event, field, line, ..
            } => {
                self.lifetime.insert(event.clone());
                self.replies.record(event, field, *line);
            }
            Formula::Seen(tag, _) => {
                self.lifetime.insert(tag.clone());
            }
            Formula::SeenSince(tag, reset, _) => {
                self.rounds.insert((tag.clone(), reset.clone()));
            }
            Formula::Not(inner, _) => self.collect(inner),
            Formula::And(a, b, _)
            | Formula::Or(a, b, _)
            | Formula::Implies(a, b, _)
            | Formula::LeadsTo(a, b, _) => {
                self.collect(a);
                self.collect(b);
            }
            Formula::InState(..)
            | Formula::IsTerminal(_)
            | Formula::LinearLive(_)
            | Formula::Holds(..)
            | Formula::Pending(..) => {}
        }
    }

    pub(super) fn active(&self) -> bool {
        !self.rounds.is_empty()
    }

    pub(super) fn domain(&self) -> String {
        quote_set(
            &self
                .rounds
                .iter()
                .map(|(a, b)| label(a, b))
                .collect::<Vec<_>>(),
        )
    }

    pub(super) fn update(&self, out: &mut String, tag: &str) {
        if !self.active() {
            return;
        }
        let mut remove = Vec::new();
        let mut add = Vec::new();
        for (a, b) in &self.rounds {
            if tag == a {
                add.push(label(a, b));
            }
            if tag == b {
                remove.push(label(a, b));
            }
        }
        if add.is_empty() && remove.is_empty() {
            let _ = writeln!(out, "  /\\ UNCHANGED recent");
        } else {
            let _ = writeln!(
                out,
                "  /\\ recent' = (recent \\ {{{}}}) \\cup {{{}}}",
                quote_set(&remove),
                quote_set(&add)
            );
        }
    }
}
