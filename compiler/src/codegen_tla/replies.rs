//! Split a handled reply on one decision or contract-selected Bool.
//! Split before exploring the handler even when the handler ignores the
//! field. The two possible inputs need not produce different outputs.
use super::booleans::{Slot, Term};
use super::numbers::Fields;
use super::{Diagnostic, EventPattern, PathFacts};
use crate::codegen_tla::values::Value;
use std::collections::BTreeMap;

#[derive(Default)]
pub(super) struct Flags {
    // Remember only the source contract's lifetime observations.
    pub(super) fields: BTreeMap<String, String>,
    // A decision may use an input immediately or after saving it.
    pub(super) inputs: BTreeMap<String, Slot>,
    errors: Vec<Diagnostic>,
}

pub(super) fn label(event: &str, field: &str, b: bool) -> String {
    format!("{event}.{field}={b}")
}

impl Flags {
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
        let Some(field) = self.inputs.get(&p.event_key) else {
            return vec![facts];
        };
        [false, true]
            .into_iter()
            .map(|value| {
                let mut case = facts.clone();
                case.flag = Some(value);
                if let Some(var) = &p.binding {
                    let input = match field {
                        Slot::Scalar => Value::Flag(value),
                        Slot::Field(name) => {
                            Value::Record(Fields::bits([(name.clone(), Term::Constant(value))]))
                        }
                    };
                    case.vars.bind(var, input);
                }
                case
            })
            .collect()
    }
}
