//! Split a handled reply before exploring its handler. Different Boolean
//! assignments need not produce different outputs. Only a contract-selected
//! field persists in the event history.
use super::booleans::{Slot, Term};
use super::numbers::Fields;
use super::reply_inputs::{Inputs, LIMIT};
use super::{Diagnostic, EventPattern, PathFacts};
use crate::codegen_tla::values::Value;
use std::collections::BTreeMap;

#[derive(Default)]
pub(super) struct Flags {
    // Remember only the source contract's lifetime observations.
    pub(super) fields: BTreeMap<String, String>,
    // A decision may use an input immediately or after saving it.
    pub(super) inputs: Inputs,
    errors: Vec<Diagnostic>,
}

pub(super) fn label(event: &str, field: &str, b: bool) -> String {
    format!("{event}.{field}={b}")
}

impl Flags {
    pub(super) fn add_views(&mut self, views: Inputs) {
        for (event, fields) in views {
            let selected = self.inputs.entry(event).or_default();
            for field in fields {
                if selected.len() == LIMIT {
                    break;
                }
                selected.insert(field);
            }
        }
    }

    pub(super) fn add_history(&mut self) {
        for (event, name) in &self.fields {
            let selected = self.inputs.entry(event.clone()).or_default();
            let slot = Slot::Field(name.clone());
            // An explicit history field is required, even at the limit.
            // Losing an ordinary input fails external policy preservation.
            if selected.len() == LIMIT && !selected.contains(&slot) {
                selected.pop_last();
            }
            selected.insert(slot);
        }
    }

    pub fn record(&mut self, event: &str, field: &str, line: usize) {
        let prior = self
            .fields
            .entry(event.into())
            .or_insert_with(|| field.into());
        if prior != field {
            self.errors.push(Diagnostic {
                code: "E0824",
                line,
                message: format!("more than one observed Bool on `{event}`"),
                help: Some(format!(
                    "the control model already follows `{prior}` on this reply"
                )),
            });
        }
    }

    pub fn check(&mut self) -> Result<(), Vec<Diagnostic>> {
        if self.errors.is_empty() {
            Ok(())
        } else {
            Err(std::mem::take(&mut self.errors))
        }
    }

    pub fn domain(&self) -> Vec<String> {
        self.fields
            .iter()
            .flat_map(|(e, f)| [label(e, f, false), label(e, f, true)])
            .collect()
    }

    pub fn groups<'a>(&self, patterns: &'a [EventPattern]) -> Vec<&'a [EventPattern]> {
        if patterns.len() > 1
            && patterns
                .iter()
                .any(|p| self.inputs.contains_key(&p.event_key))
        {
            patterns.chunks(1).collect()
        } else {
            vec![patterns]
        }
    }

    pub fn cases(&self, patterns: &[EventPattern], facts: PathFacts) -> Vec<PathFacts> {
        let [p] = patterns else { return vec![facts] };
        let Some(fields) = self.inputs.get(&p.event_key) else {
            return vec![facts];
        };
        (0..1usize << fields.len())
            .map(|bits| {
                let mut case = facts.clone();
                for (position, field) in fields.iter().rev().enumerate() {
                    case.reply_inputs
                        .insert(field.clone(), bits & (1 << position) != 0);
                }
                if let Some(var) = &p.binding {
                    let input = if let Some(value) = case.reply_inputs.get(&Slot::Scalar) {
                        Value::Flag(*value)
                    } else {
                        Value::Record(Fields::bits(case.reply_inputs.iter().map(
                            |(field, &bit)| (field.input_name().into(), Term::Constant(bit)),
                        )))
                    };
                    case.vars.bind(var, input);
                }
                case
            })
            .collect()
    }
}
