//! Expose the actual finite domains and their values without presenting
//! a saturated count as an exact observation or an unknown as a number.
pub(super) mod view_copies;
use super::{coverage::State, Trace};
use crate::{
    ast::{Program, ViewValue},
    codegen_tla::{
        reply_inputs::Assignment,
        views::{Answer, Views},
        TlaOutput,
    },
    json::string,
};
use std::collections::{BTreeMap, BTreeSet};

pub(super) fn reply_json(row: &Assignment) -> String {
    let inputs = row
        .iter()
        .map(|(field, b)| format!(r#"{{"field":{},"value":{b}}}"#, string(field.input_name())))
        .collect::<Vec<_>>();
    match inputs.as_slice() {
        [] => String::new(),
        [one] => format!(r#","replyFlag":{one}"#),
        rest => format!(r#","replyInputs":[{}]"#, rest.join(",")),
    }
}

#[derive(Default)]
pub(super) struct Projection {
    data: String,
    views: Views,
    flags: Vec<String>,
    saved: Vec<Counter>,
    bits: BTreeMap<String, BTreeSet<String>>,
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

fn public(v: &ViewValue) -> String {
    match v {
        ViewValue::Text(text) => string(text),
        ViewValue::Flag(b) => b.to_string(),
    }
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
                    let extra = if s.defers.iter().any(|(key, _)| key == &t.event_name) {
                        r#","deferred":true"#
                    } else {
                        ""
                    };
                    format!(
                        r#"{{"state":{},"event":{},"afterMs":{},"line":{}{extra}}}"#,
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
        let bits: BTreeMap<_, _> = m
            .booleans
            .active
            .iter()
            .map(|(slot, states)| (slot.key(), states.clone()))
            .collect();
        let saved_bits = map(bits
            .iter()
            .map(|(key, states)| format!("{}:[{}]", string(key), list(states))));
        let table = map(m.views.answers.iter().map(|(path, values)| {
            let entries = map(values.iter().map(|(tag, answer)| {
                let value = match answer {
                    Answer::Literal(v) => public(v),
                    Answer::Cases(values) => map(values
                        .iter()
                        .map(|(variant, v)| format!("{}:{}", string(variant), public(v)))),
                };
                format!("{}:{value}", string(tag))
            }));
            format!("{}:{entries}", string(&path.label()))
        }));
        // Retain the original single-field wire format.
        let inputs = map(m.reply_inputs.iter().map(|(event, fields)| {
            let names = fields
                .iter()
                .map(|f| string(f.input_name()))
                .collect::<Vec<_>>();
            let names = match names.as_slice() {
                [one] => one.clone(),
                rest => format!("[{}]", rest.join(",")),
            };
            format!("{}:{names}", string(event))
        }));
        let selections = map(m
            .flags
            .iter()
            .map(|(e, f)| format!("{}:{}", string(e), string(f))));
        let flags = m
            .flags
            .iter()
            .flat_map(|(e, f)| [format!("{e}.{f}=false"), format!("{e}.{f}=true")])
            .collect();
        let observed = if m.views.automatic {
            let slot = m.views.slot.as_ref().map_or_else(|| "null".to_owned(), |name| string(name));
            // A grouped arm already explicitly chooses a shared answer.
            // Keep separate arms distinct even when printed on one line.
            let arms = map(p.views.iter().map(|v| {
                let rows = map(v.arms.iter().filter(|a| !a.grouped)
                    .map(|a| format!("{}:{}", string(&a.tag), a.line)));
                format!("{}:{rows}", string(&v.name))
            }));
            format!(
                r#","viewSlot":{slot},"viewCopies":{},"viewConstants":{},"viewText":{},"viewOptionExpressions":{},"separateArms":{arms}"#,
                view_copies::read(p),
                view_copies::literals(p),
                view_copies::text(p),
                view_copies::computed_options(p)
            )
        } else { String::new() };
        let batch = m.batch_capacity.map_or_else(String::new, |n| format!(r#""batchCapacity":{n},"#));
        let data = format!(
            r#"{{{batch}"views":{table}{observed},"replyFlags":{selections},"replyInputs":{inputs},"sent":{},"savedNumbers":{},"savedBooleans":{saved_bits},"cutoff":{cutoff},"timerDeclarations":[{timers}],"expiry":{{"linked":[{}],"independent":[{}],"renewable":{}}}}}"#,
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
            views: m.views.clone(),
            flags,
            bits,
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
    fn variant<'a>(&self, s: &'a State) -> Option<&'a String> {
        s.slots.get(self.views.slot.as_ref()?)
    }

    fn published(&self, answer: &Answer, s: &State) -> Option<String> {
        match answer {
            Answer::Literal(value) => Some(public(value)),
            Answer::Cases(cases) => Some(public(cases.get(self.variant(s)?)?)),
        }
    }

    fn active_bits<'a>(&'a self, s: &'a State) -> impl Iterator<Item = (&'a str, Option<bool>)> {
        self.bits
            .iter()
            .filter(|(_, states)| states.contains(&s.tag))
            .map(|(key, _)| (key.as_str(), s.bits.get(key).copied().flatten()))
    }

    pub fn readings(&self, step: &Trace) -> String {
        let Some(s) = step.snapshot.as_ref() else {
            return String::new();
        };
        let mut fields = step
            .location
            .as_ref()
            .map(|l| reply_json(&l.reply_inputs))
            .unwrap_or_default();
        if let Some((_,i)) = s.batch_action.as_deref().and_then(|a| a.rsplit_once("__Slot")) {
            if let Ok(position) = i.parse::<usize>() {
                fields.push_str(&format!(r#","batchPosition":{position}"#));
            }
        }
        if !self.flags.is_empty() {
            let bits = self
                .flags
                .iter()
                .filter(|f| s.seen.contains(*f))
                .map(|f| string(f))
                .collect::<Vec<_>>()
                .join(",");
            fields.push_str(&format!(r#","seenFlags":[{bits}]"#));
        }
        if !self.views.answers.is_empty() {
            if self
                .views
                .answers
                .values()
                .any(|row| matches!(row.get(&s.tag), Some(Answer::Cases(_))))
            {
                if let Some(variant) = self.variant(s) {
                    fields.push_str(&format!(r#","viewVariant":{}"#, string(variant)));
                }
            }
            let entries = map(self.views.answers.iter().filter_map(|(path, values)| {
                Some(format!(
                    "{}:{}",
                    string(&path.label()),
                    self.published(values.get(&s.tag)?, s)?
                ))
            }));
            fields.push_str(&format!(r#","views":{entries}"#));
        }
        if !self.bits.is_empty() {
            let bits = map(self.active_bits(s).map(|(key, value)| {
                let bit = value.map_or_else(|| "null".to_owned(), |b| b.to_string());
                format!("{}:{bit}", string(key))
            }));
            fields.push_str(&format!(r#","savedBooleans":{bits}"#));
        }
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
    fn details(&self, s: &State, step: &Trace) -> String {
        let saved = self
            .saved
            .iter()
            .filter_map(|c| c.display(c.name.clone(), s.numbers.get(&c.variable)));
        let bits = self.active_bits(s).map(|(key, value)| {
            let name = key.strip_prefix("field_").unwrap_or(key);
            let value = value.map_or_else(|| "unknown".to_owned(), |b| b.to_string());
            format!("{name}={value}")
        });
        let sent = self
            .sent
            .iter()
            .filter_map(|c| c.display(format!("sent({})", c.name), s.sent.get(&c.variable)));
        let clock = self.active(s).map(|f| {
            format!(
                "{f}={}",
                if s.past == Some(true) {
                    "expired"
                } else {
                    "before cutoff"
                }
            )
        });
        let views = self.views.answers.iter().filter_map(|(path, values)| {
            Some(format!(
                "view({})={}",
                path.label(),
                self.published(values.get(&s.tag)?, s)?
            ))
        });
        let reply = step
            .location
            .as_ref()
            .into_iter()
            .flat_map(|l| &l.reply_inputs)
            .map(|(field, b)| format!("{}={b}", field.path("reply")));
        let flags = self
            .flags
            .iter()
            .filter(|f| s.seen.contains(*f))
            .filter_map(|f| {
                let (event, value) = f.rsplit_once('.')?;
                let (field, b) = value.split_once('=')?;
                Some(format!("seen({event} where {field} == {b})"))
            });
        saved
            .chain(bits)
            .chain(views)
            .chain(reply)
            .chain(flags)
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
            .map(|s| self.details(s, step))
            .unwrap_or_default();
        if values.is_empty() {
            tag.to_owned()
        } else {
            format!("{tag}  [{values}]")
        }
    }
}
