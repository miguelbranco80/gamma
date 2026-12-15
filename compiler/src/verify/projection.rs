//! Expose the actual finite domains and their values without presenting
//! a saturated count as an exact observation or an unknown as a number.
use super::{coverage::State, Trace};
use crate::{ast::Program, codegen_tla::TlaOutput, json::string};

#[derive(Default)]
pub(super) struct Projection {
    data: String,
    saved: Vec<Counter>,
    sent: Vec<Counter>,
    cutoff: Option<(String, std::collections::BTreeSet<String>)>,
    pub independent: Vec<String>,
}
struct Counter {
    name: String,
    variable: String,
    cap: u64,
}

fn map(fields: impl Iterator<Item = String>) -> String {
    format!("{{{}}}", fields.collect::<Vec<_>>().join(","))
}

impl Counter {
    fn entry(&self, value: Option<&u64>) -> String {
        let n = match value {
            Some(&v) if v < self.cap => v.to_string(),
            Some(&v) if v == self.cap => format!(r#"{{"atLeast":{v}}}"#),
            _ => "null".to_owned(),
        };
        format!("{}:{n}", string(&self.name))
    }
    fn display(&self, label: String, value: Option<&u64>) -> Option<String> {
        match value {
            Some(&v) if v < self.cap => Some(format!("{label}={v}")),
            Some(&v) if v == self.cap => Some(format!("{label}>={v}")),
            _ => None,
        }
    }
}

impl Projection {
    pub fn read(p: &Program, m: &TlaOutput) -> Self {
        let saved: Vec<_> = m
            .numbers
            .caps
            .iter()
            .map(|(name, &cap)| Counter {
                name: name.clone(),
                variable: name.clone(),
                cap,
            })
            .collect();
        let sent: Vec<_> = m
            .counts
            .counters()
            .map(|(name, variable, cap)| Counter {
                name: name.into(),
                variable,
                cap,
            })
            .collect();
        let bounds = |fields: &[Counter]| {
            map(fields
                .iter()
                .map(|c| format!(r#"{}:{{"saturatesAt":{}}}"#, string(&c.name), c.cap)))
        };
        let timers = p
            .machine
            .iter()
            .flat_map(|machine| &machine.handlers)
            .filter_map(|s| {
                s.timer.as_ref().map(|t| {
                    format!(
                        r#"{{"state":{},"event":{},"afterMs":{},"line":{}}}"#,
                        string(&s.state_tag),
                        string(&t.event_name),
                        t.duration_ms,
                        t.line
                    )
                })
            })
            .collect::<Vec<_>>()
            .join(",");
        let cutoff = match &m.clock.field {
            Some(field) => format!(
                r#"{{"field":{},"states":[{}]}}"#,
                string(field),
                m.clock
                    .states
                    .iter()
                    .map(|s| string(s))
                    .collect::<Vec<_>>()
                    .join(",")
            ),
            None => "null".into(),
        };
        let list = |ops: &std::collections::BTreeSet<String>| {
            ops.iter().map(|s| string(s)).collect::<Vec<_>>().join(",")
        };
        let data = format!(
            r#"{{"sent":{},"savedNumbers":{},"cutoff":{cutoff},"timerDeclarations":[{timers}],"expiry":{{"linked":[{}],"independent":[{}],"renewable":{}}}}}"#,
            bounds(&sent),
            bounds(&saved),
            list(&m.clock.linked),
            list(&m.clock.independent),
            m.clock.turns
        );
        let cutoff = m
            .clock
            .field
            .clone()
            .map(|field| (field, m.clock.states.clone()));
        let independent = m.clock.independent.iter().cloned().collect();
        Self {
            data,
            saved,
            sent,
            cutoff,
            independent,
        }
    }

    pub fn json(&self) -> &str {
        if self.data.is_empty() {
            "null"
        } else {
            &self.data
        }
    }
    pub fn readings(&self, step: &Trace) -> String {
        let Some(s) = step.snapshot.as_ref() else {
            return String::new();
        };
        let mut fields = String::new();
        for (key, counters, values) in [
            ("savedNumbers", &self.saved, &s.numbers),
            ("sent", &self.sent, &s.sent),
        ] {
            if !counters.is_empty() {
                let entries = map(counters.iter().map(|c| c.entry(values.get(&c.variable))));
                fields.push_str(&format!(",\"{key}\":{entries}"));
            }
        }
        if let Some(past) = s.past.filter(|_| self.active(s).is_some()) {
            fields.push_str(&format!(r#","pastCutoff":{past}"#));
        }
        fields
    }
    fn active(&self, s: &State) -> Option<&str> {
        let (field, tags) = self.cutoff.as_ref()?;
        tags.contains(&s.tag).then_some(field)
    }
    fn details(&self, s: &State) -> String {
        let saved = self
            .saved
            .iter()
            .filter_map(|c| c.display(c.name.clone(), s.numbers.get(&c.variable)));
        let sent = self
            .sent
            .iter()
            .filter_map(|c| c.display(format!("sent({})", c.name), s.sent.get(&c.variable)));
        let clock = self
            .active(s)
            .map(|f| format!("{f}={}", if s.past == Some(true) { "expired" } else { "before cutoff" }));
        saved
            .chain(sent)
            .chain(clock)
            .collect::<Vec<_>>()
            .join(", ")
    }
    pub fn label(&self, step: &Trace) -> String {
        let tag = step.state.as_deref().unwrap_or("");
        let values = step
            .snapshot
            .as_ref()
            .map(|s| self.details(s))
            .unwrap_or_default();
        if values.is_empty() {
            tag.to_owned()
        } else {
            format!("{tag}  [{values}]")
        }
    }
}
