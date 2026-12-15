//! Observe the existing graph. A request window starts on the first
//! issue of one operation per instance, even when its answer is lost.
//! Carry only copies of that exact timestamp across subsequent decisions.
use super::{Checked, Problem, TlaOutput};
use crate::codegen_tla::{numbers::Update, Route};
use crate::parser::Parser;
use std::collections::{BTreeMap, BTreeSet, VecDeque};

#[derive(Clone, Debug)]
pub(in crate::verify) struct Window {
    pub operation: String,
    pub duration: u64,
    pub first: BTreeSet<usize>,
    pub retries: BTreeSet<usize>,
    pub checked: bool,
}

fn duration(ms: u64) -> String {
    for (scale, suffix) in [
        (86_400_000, "d"),
        (3_600_000, "h"),
        (60_000, "m"),
        (1000, "s"),
    ] {
        if ms > 0 && ms % scale == 0 {
            return format!("{}{suffix}", ms / scale);
        }
    }
    format!("{ms}ms")
}

impl Window {
    pub fn summary(&self) -> String {
        let lines = |ns: &BTreeSet<usize>| {
            ns.iter()
                .map(|n| format!("L{n}"))
                .collect::<Vec<_>>()
                .join(", ")
        };
        let retries = if self.retries.is_empty() {
            "no reachable retry".to_string()
        } else {
            format!("reused at {}", lines(&self.retries))
        };
        format!(
            "{}  safe_until = first issue + {} at {}, {retries}",
            self.operation,
            duration(self.duration),
            lines(&self.first)
        )
    }

    pub fn parse(arg: &str) -> Result<Self, String> {
        let bad =
            || "expected --fixed-window Interface.operation=6d with a positive duration".to_owned();
        let (op, duration) = arg.split_once('=').ok_or_else(bad)?;
        let name =
            |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_');
        if !op.split_once('.').is_some_and(|(a, b)| name(a) && name(b)) {
            return Err(bad());
        }
        let duration = Parser::duration_literal(duration)
            .filter(|ms| *ms > 0)
            .ok_or_else(bad)?;
        Ok(Self {
            operation: op.into(),
            duration,
            first: BTreeSet::new(),
            retries: BTreeSet::new(),
            checked: false,
        })
    }
}

// None means "before the first issue". Some(empty) means a request
// was issued and we have no evidence that any field retains its cutoff.
type Copies = BTreeSet<String>;
type History = Option<Copies>;

impl Window {
    fn transfer(&mut self, before: &History, route: &Route) -> Result<History, Problem> {
        let op = &self.operation;
        let mut issues = route.sends.iter().filter(|s| *s == op);
        if issues.next().is_some() {
            let Some((sent, line)) = route.deadlines.get(op) else {
                return Err((
                    route.line,
                    format!("{op} needs a safe_until for the requested window"),
                ));
            };
            if issues.next().is_some() {
                return Err((
                    *line,
                    format!("cannot separate multiple {op} issues on this transition"),
                ));
            }
            if let Some(known) = before {
                if !matches!(sent, Update::Increment(src, 0) if known.contains(src)) {
                    let reason = match sent {
                        Update::After(ms) => format!("starts a new window of {}", duration(*ms)),
                        Update::Increment(f, 0) => {
                            format!("reads `{f}`, which can lose the first deadline")
                        }
                        _ => "has no confirmed copy of the first deadline".into(),
                    };
                    return Err((
                        *line,
                        format!("retry of {op} {reason}. Reuse the original safe_until"),
                    ));
                }
                self.retries.insert(*line);
            } else {
                if sent != &Update::After(self.duration) {
                    let found = match sent {
                        Update::After(n) => format!("found now + {}", duration(*n)),
                        _ => "could not establish the offset".into(),
                    };
                    return Err((
                        *line,
                        format!(
                            "first {op} needs safe_until = now + {}, {found}",
                            duration(self.duration)
                        ),
                    ));
                }
                self.first.insert(*line);
            }
        } else if before.is_none() {
            return Ok(None);
        }

        // A field may be renamed or copied into several destinations.
        // Reading `now` again on a later transition never proves equality.
        let copies = route
            .fields
            .written()
            .chain(before.iter().flatten())
            .filter(|field| match (before, route.fields.get(field)) {
                (None, Update::After(ms)) => ms == self.duration,
                (Some(known), Update::Increment(source, 0)) => known.contains(&source),
                _ => false,
            })
            .cloned()
            .collect();
        Ok(Some(copies))
    }
}

impl Checked<'_> {
    pub fn fixed_window(&self, model: &TlaOutput, rule: &mut Window) -> Result<(), Problem> {
        let init = model
            .routes
            .iter()
            .find(|r| r.from.is_none())
            .ok_or((0, "missing initial decision".into()))?;
        let mut queue = VecDeque::from([(self.graph.initial, rule.transfer(&None, init)?)]);
        let mut fresh = BTreeSet::new();
        let mut issued: BTreeMap<i64, Copies> = BTreeMap::new();
        while let Some((id, mut history)) = queue.pop_front() {
            // One graph state may be reachable both before and after an
            // issue. Keep the two cases separate. After an issue only a
            // fact common to *all* arrivals can justify a later retry.
            if let Some(incoming) = &mut history {
                if let Some(previous) = issued.get(&id) {
                    incoming.retain(|f| previous.contains(f));
                    if incoming == previous {
                        continue;
                    }
                }
                issued.insert(id, incoming.clone());
            } else if !fresh.insert(id) {
                continue;
            }
            for (label, to) in &self.graph.nodes[&id].steps {
                let next = match self.routes.get(label) {
                    Some(route) => rule.transfer(&history, route)?,
                    None => history.clone(), // clock, defer, ignore or terminal
                };
                queue.push_back((*to, next));
            }
        }
        if rule.first.is_empty() {
            return Err((
                init.line,
                format!(
                    "no reachable issue of {} for the requested window",
                    rule.operation
                ),
            ));
        }
        rule.checked = true;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::{duration, Window};
    use crate::verify::Options;

    #[test]
    fn accept_only_one_positive_duration_per_operation() {
        for bad in [
            "API",
            "API.a",
            "=1s",
            "API.a=1",
            "API.a=0s",
            "API.a=1w",
            "API.a=1h // ignored",
            "API.a=9007199254740991d",
            "API.a.b=2s",
        ] {
            assert!(Window::parse(bad).is_err(), "{bad}");
        }
        let w = Window::parse("API.a=144h").unwrap();
        assert_eq!(w.duration, 518_400_000);
        assert_eq!(duration(w.duration), "6d");
        let mut args = vec!["--fixed-window".to_string(), "API.a=6d".to_string()];
        args.extend(["--fixed-window".into(), "API.b=1s".into()]);
        assert_eq!(Options::parse(&args).unwrap().windows.len(), 2);
        args[3] = "API.a=6d".into();
        assert!(Options::parse(&args).is_err());
    }
}
