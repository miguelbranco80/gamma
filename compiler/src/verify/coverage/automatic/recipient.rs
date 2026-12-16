//! Conditional consequences for one fresh instance. The control graph
//! bounds commands. Complete request origins bound distinct payloads. An
//! external commit bound needs an explicit delivery or provider assumption.
use super::{
    requests::{Bound, Components},
    Checked, Graph, Program, Tags, TlaOutput,
};
use crate::ast::{Expr, Stmt, Transition, TransitionPayload};
use crate::json::{string, strings};
use crate::verify::forward::{Lineage, Template};
use std::collections::BTreeMap;

struct Input {
    event: String,
    handled: Tags,
    sources: Tags,
    max_handled: Option<usize>,
    max_sources: Option<usize>,
}

struct Method {
    method: String,
    operations: Tags,
    queued: Option<usize>,
    templates: Vec<(Template, Option<usize>)>,
    origins: Option<usize>,
    wire: Option<usize>,
    combined: Option<usize>,
    distinct: Option<usize>,
}

pub(super) struct Writes {
    inputs: Vec<Input>,
    methods: Vec<Method>,
}

// Exclude an occurrence only when no send can use it and the commit
// saves no payload or simply passes along the old, unshadowed binding.
// Follow the exact branch positions, including branches on one line.
// An uncertain path still counts. In particular, stay can replace data.
fn discards(p: &Program, m: &TlaOutput, label: &str) -> Option<bool> {
    let location = m.locations.get(label)?;
    let path = location.choice.as_ref()?;
    let state = p
        .machine
        .as_ref()?
        .handlers
        .iter()
        .find(|h| h.state_tag == path.from)?;
    let mut handlers = state
        .ons
        .iter()
        .filter(|h| h.patterns.iter().any(|e| e.event_key == location.event));
    let (Some(handler), None) = (handlers.next(), handlers.next()) else {
        return None;
    };
    let mut saved = state.binding.as_deref();
    if handler
        .patterns
        .iter()
        .any(|e| e.binding.as_deref() == saved)
    {
        saved = None;
    }
    let mut block = &handler.body;
    let mut cursor = path.decisions.iter();
    loop {
        for step in &block.stmts {
            match step {
                Stmt::Let { name, .. } if saved == Some(name.as_str()) => saved = None,
                Stmt::Send { .. } | Stmt::IfLet { .. } => return None,
                _ => {}
            }
        }
        block = match &block.tail {
            Transition::If {
                then_block,
                else_block,
                ..
            } => match cursor.next()? {
                0 => then_block,
                1 => else_block,
                _ => return None,
            },
            Transition::Match { arms, .. } => {
                let arm = arms.get(*cursor.next()?)?;
                if arm.binding.as_deref() == saved {
                    saved = None;
                }
                &arm.block
            }
            Transition::Enter {
                state_tag,
                payload,
                line,
            }
            | Transition::Stay {
                state_tag,
                payload,
                line,
            } => {
                if cursor.next().is_some() || *line != location.line || *state_tag != path.to {
                    return None;
                }
                return Some(match payload {
                    TransitionPayload::Unit => true,
                    TransitionPayload::Expr(e) => {
                        matches!(e.as_ref(), Expr::Ident { name, .. } if Some(name.as_str()) == saved)
                    }
                    TransitionPayload::Fields(_) => false,
                });
            }
        };
    }
}

// An operation is External.method or External.method.lane. Named lanes
// route replies, but share a single host method and recipient key space.
fn method(operation: &str) -> &str {
    operation
        .rsplit_once('.')
        .map(|(head, _)| head)
        .filter(|head| head.contains('.'))
        .unwrap_or(operation)
}

fn exact(n: usize) -> Option<usize> {
    // Keep numeric JSON evidence exact for JS callers.
    ((n as u128) <= 9_007_199_254_740_991).then_some(n)
}

fn upper(a: Option<usize>, b: Option<usize>) -> Option<usize> {
    match (a, b) {
        (Some(a), Some(b)) => Some(a.min(b)),
        _ => a.or(b),
    }
}

pub(super) fn analyze(
    g: &Graph,
    checked: &Checked,
    p: &Program,
    m: &TlaOutput,
    lineage: &Lineage,
    requests: &[Bound],
) -> Writes {
    let mut groups: BTreeMap<&str, Vec<&Bound>> = BTreeMap::new();
    for b in requests.iter().filter(|b| b.kind == "write") {
        groups.entry(method(&b.operation)).or_default().push(b);
    }
    let mut methods = Vec::new();
    let mut events = Tags::new();
    for (method, routes) in groups {
        let operations = routes.iter().map(|b| b.operation.clone()).collect();
        let queued = routes
            .iter()
            .try_fold(0usize, |n, b| n.checked_add(b.maximum?))
            .and_then(exact);
        let templates = lineage.templates(p, &operations);
        for t in &templates {
            t.inputs(&mut events);
        }
        methods.push((method, operations, queued, templates));
    }
    let mut inputs = Vec::new();
    let mut limits = BTreeMap::new();
    if !events.is_empty() {
        let components = Components::new(g);
        let max = |labels: &Tags| {
            components
                .bound(g, |label| usize::from(labels.contains(label)))
                .0
                .and_then(|v| g.initial.keys().map(|&i| v[i]).max())
        };
        for event in events {
            let mut handled = Tags::new();
            let mut sources = Tags::new();
            // A deferred item contributes on handling, never at enqueue
            // time. Ignored input and ignored replay have no source route.
            for (&label, route) in &checked.routes {
                if m.locations[label].event == event {
                    handled.insert(label.to_string());
                    if !route.sends.is_empty() || discards(p, m, label) != Some(true) {
                        sources.insert(label.to_string());
                    }
                }
            }
            let max_handled = max(&handled);
            let max_sources = if handled == sources {
                max_handled
            } else {
                max(&sources)
            };
            limits.insert(event.clone(), max_sources.filter(|&n| n > 0));
            inputs.push(Input {
                event,
                handled,
                sources,
                max_handled,
                max_sources,
            });
        }
    }
    let methods = methods
        .into_iter()
        .map(|(method, operations, queued, templates)| {
            // All templates were checked against one common signature.
            // Bound each field by both its origin and its declared type.
            // An unconditional type cap also applies across all templates.
            let wire = templates.first().and_then(Template::wire_limit);
            let sum = |use_types| {
                if templates.is_empty() {
                    return None;
                }
                templates
                    .iter()
                    .try_fold(0usize, |n, t| n.checked_add(t.bound(&limits, use_types)?))
                    .and_then(exact)
            };
            let origins = sum(false);
            let combined = sum(true);
            let templates = templates
                .into_iter()
                .map(|t| {
                    let bound = t.bound(&limits, true);
                    (t, bound)
                })
                .collect();
            let distinct = upper(queued, upper(wire, combined));
            Method {
                method: method.into(),
                operations,
                queued,
                templates,
                origins,
                wire,
                combined,
                distinct,
            }
        })
        .collect();
    Writes { inputs, methods }
}

fn number(k: Option<usize>) -> String {
    k.map_or_else(|| "null".into(), |n| n.to_string())
}

fn names(list: &Tags) -> String {
    format!("[{}]", strings(&list.iter().cloned().collect::<Vec<_>>()))
}

impl Writes {
    pub(super) fn json(&self) -> String {
        let inputs = self.inputs.iter().map(|e| format!(
            r#"{{"event":{},"handledActions":{},"maxHandled":{},"possibleSourceActions":{},"maxSources":{}}}"#,
            string(&e.event), names(&e.handled), number(e.max_handled), names(&e.sources), number(e.max_sources)
        )).collect::<Vec<_>>().join(",");
        let rows = self.methods.iter().map(|m| {
            let templates = m.templates.iter().map(|(t,n)|format!(
                r#"{{"lines":{:?},"fields":{},"maxValues":{}}}"#, t.lines,t.fields_json(),number(*n)
            )).collect::<Vec<_>>().join(",");
            format!(
                concat!(
                    r#"{{"method":{},"operations":{},"maxQueued":{},"templates":[{}],"maxFromOrigins":{},"maxFromTypes":{},"maxFromTemplates":{},"maxDistinctPayloads":{},"#,
                    r#""maxCommits":{{"oncePerRequest":{},"fullPayloadDedup":{},"arbitraryRedelivery":{}}}}}"#
                ),
                string(&m.method),names(&m.operations),number(m.queued),templates,number(m.origins),number(m.wire),number(m.combined),number(m.distinct),
                number(m.queued),number(m.distinct),number(m.queued.filter(|n| *n == 0))
            )
        }).collect::<Vec<_>>().join(",");
        format!(
            concat!(
                r#"{{"scope":"Remote writes from one fresh instance in this bounded graph. Successful evaluation and unchanged, protocol-valid request payloads. Excludes timeout and safe_until metadata, upgrades and cross-instance effects. Null means no finite upper bound established.","#,
                r#""assumptions":{{"oncePerRequest":"At most one recipient commit per queued request.","#,
                r#""fullPayloadDedup":"Arbitrary redelivery. Atomic deduplication for the full lifetime by host method and entire structural payload, ignoring lane, metadata and attempt.","#,
                r#""arbitraryRedelivery":"No recipient deduplication assumed."}},"inputs":[{}],"methods":[{}]}}"#
            ),
            inputs, rows
        )
    }

    pub(super) fn print(&self) {
        if self.methods.is_empty() {
            return;
        }
        let bound =
            |n: Option<usize>| n.map_or_else(|| "unknown".into(), |v| format!("at most {v}"));
        println!("  Conditional recipient commit limits for one fresh instance");
        for input in &self.inputs {
            if let Some(n) = input
                .max_sources
                .filter(|n| *n > 0 && Some(*n) != input.max_handled)
            {
                println!(
                    "    {} can supply request or saved data at most {n} time(s).",
                    input.event
                );
            }
        }
        for m in &self.methods {
            println!("    {}  {} if each queued request commits at most once, {} with lasting deduplication by method and full payload",
                m.method,bound(m.queued),bound(m.distinct));
        }
        println!(
            "    These are assumptions about the recipient. Arbitrary redelivery alone gives no limit for reachable writes."
        );
    }
}
