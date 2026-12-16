//! Distinguish a fixed offset from equality to an opaque first cutoff.
//! Only an actual fixed_window success gets the former classification.
//! No assumption about a remote key-retention interval is made here.
use super::{Checked, Graph, Program, TlaOutput};
use crate::ast::ExternalOp;
use crate::codegen_tla::{numbers::Update, Route};
use crate::verify::coverage::Window;
use std::collections::{BTreeMap, BTreeSet, VecDeque};

type Copies = BTreeSet<String>;

#[derive(Default)]
pub(super) struct Observation {
    pub operation: String,
    pub common: Option<String>,
    pub first: BTreeSet<usize>,
    pub repeated: BTreeSet<usize>,
    pub offset: Option<u64>,
    pub status: &'static str,
    pub gap: Option<(usize, &'static str)>,
}

impl Observation {
    // A Bound id is unique within one decision path only. Compare the
    // submitted argument with stores on that same path. Across paths
    // require a surviving saved-field copy, never the same id or name.
    fn step(&mut self, before: &Option<Copies>, r: &Route) -> Option<Copies> {
        let mut issues = r.sends.iter().filter(|op| *op == &self.operation);
        if issues.next().is_some() {
            let Some((value, line)) = r.deadlines.get(&self.operation) else {
                self.gap.get_or_insert((r.line, "missing cutoff"));
                return Some(Copies::new());
            };
            if issues.next().is_some() {
                self.gap.get_or_insert((*line, "multiple issues on one edge"));
                return Some(Copies::new());
            }
            if let Some(known) = before {
                self.repeated.insert(*line);
                if self.common.is_none() && !matches!(value, Update::Increment(f, 0) if known.contains(f)) {
                    let reason = match value {
                        Update::After(_) => "reads the clock again",
                        Update::Increment(_, 0) => "saved copy not established on every path",
                        _ => "no proven copy of the first cutoff",
                    };
                    self.gap.get_or_insert((*line, reason));
                }
            } else {
                let offset = match value {
                    Update::After(n) => Some(*n),
                    _ => None,
                };
                if self.first.is_empty() {
                    self.offset = offset;
                } else if self.offset != offset {
                    self.offset = None;
                }
                self.first.insert(*line);
                let mut copies = Copies::new();
                if *value != Update::Unknown {
                    let source = match value {
                        Update::Increment(f, 0) => Some(f),
                        _ => None,
                    };
                    for name in r.fields.written().chain(source) {
                        if r.fields.get(name) == *value {
                            copies.insert(name.clone());
                        }
                    }
                }
                return Some(copies);
            }
        }
        let known = before.as_ref()?;
        Some(
            r.fields
                .written()
                .chain(known)
                .filter(|f| matches!(r.fields.get(f), Update::Increment(src, 0) if known.contains(&src)))
                .cloned()
                .collect(),
        )
    }

    fn inspect(g: &Graph, c: &Checked, m: &TlaOutput, operation: String, source: &super::timers::Source) -> Self {
        let mut result = Self {
            common: source.common(&operation),
            operation,
            ..Self::default()
        };
        let indices: BTreeMap<_, _> = c
            .graph
            .nodes
            .keys()
            .enumerate()
            .map(|(i, &k)| (k, i))
            .collect();
        let mut queue = VecDeque::new();
        for &(id, init) in &c.starts {
            queue.push_back((indices[&id], result.step(&None, init)));
        }
        let mut fresh = BTreeSet::new();
        let mut issued = BTreeMap::<usize, Copies>::new();
        while let Some((id, mut history)) = queue.pop_front() {
            // Preserve the before/after distinction even when a TLC snapshot
            // can be reached both ways. A join can only remove known copies.
            if let Some(incoming) = &mut history {
                if let Some(prev) = issued.get(&id) {
                    incoming.retain(|name| prev.contains(name));
                    if incoming == prev {
                        continue;
                    }
                }
                issued.insert(id, incoming.clone());
            } else if !fresh.insert(id) {
                continue;
            }
            for edge in &g.steps[id] {
                let next = match c.routes.get(edge.label) {
                    Some(route) => result.step(&history, route),
                    None => history.clone(),
                };
                queue.push_back((edge.to, next));
            }
        }
        result.status = if result.gap.is_some() {
            "unverified"
        } else if result.first.is_empty() {
            "unreached"
        } else if let Some(duration) = result.offset.filter(|n| *n > 0) {
            let mut rule = Window {
                operation: result.operation.clone(),
                duration,
                first: BTreeSet::new(),
                retries: BTreeSet::new(),
                checked: false,
            };
            match c.fixed_window(m, &mut rule) {
                Ok(()) => "fixed",
                Err((line, _)) => {
                    result.gap = Some((line, "fixed-window check inconclusive"));
                    "unverified"
                }
            }
        } else if result.repeated.is_empty() {
            "once"
        } else {
            "reused"
        };
        result
    }
}

pub(super) fn analyze(
    g: &Graph,
    c: &Checked,
    p: &Program,
    m: &TlaOutput,
    source: &super::timers::Source,
) -> Vec<Observation> {
    let mut result = vec![];
    for ext in &p.externals {
        for item in &ext.ops {
            if let ExternalOp::Send {
                name,
                params,
                local: false,
                ..
            } = item
            {
                if params.iter().any(|arg| arg.name == "safe_until") {
                    result.push(Observation::inspect(g, c, m, format!("{}.{name}", ext.name), source));
                }
            }
        }
    }
    result
}
