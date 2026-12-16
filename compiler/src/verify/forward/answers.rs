//! An answer names both the state that accepted it and the number of
//! further handled answers of exactly that kind. The count saturates. It
//! distinguishes two successive uses of the same operation without treating
//! all occurrences of one event as the same value.
use super::{collect_paths, Decision, Exit, Machine, Origin, Program, Site};
use crate::ast::EventPattern;
use crate::codegen_ts::to_camel;
use crate::json::{string, strings};
use std::collections::{BTreeMap, BTreeSet};

const LIMIT: usize = 8;

pub(super) fn received(event: &str, state: &str) -> Origin {
    Origin::Path(vec![
        "answer".into(),
        event.into(),
        state.into(),
        "0".into(),
    ])
}

fn later(path: &mut [String], key: &str) {
    if path[0] == "answer" && path[1] == key {
        let n = path[3].parse::<usize>().expect("internal reply distance");
        path[3] = (n + 1).min(LIMIT).to_string();
    }
}

fn advance_for(value: &mut Origin, key: &str) {
    match value {
        Origin::Path(path) => later(path, key),
        Origin::Choices(paths) => {
            for mut path in std::mem::take(paths) {
                later(&mut path, key);
                paths.insert(path);
            }
        }
        Origin::Record { fields, .. } | Origin::Cases(fields) => {
            for item in fields.values_mut() {
                advance_for(item, key);
            }
        }
        Origin::Binary(_, a, b) => {
            advance_for(a, key);
            advance_for(b, key);
        }
        _ => {}
    }
}

pub(super) fn advance(saved: &mut Origin, patterns: &[EventPattern]) {
    if let [p] = patterns {
        if p.event_key.contains("::") {
            advance_for(saved, &p.event_key);
        }
    } else if patterns.iter().any(|p| p.event_key.contains("::")) {
        // Exactly one alternative was handled. Never count all of them.
        let original = saved.clone();
        advance_for(saved, &patterns[0].event_key);
        for pattern in &patterns[1..] {
            let mut possible = original.clone();
            advance_for(&mut possible, &pattern.event_key);
            saved.join(possible);
        }
    }
}

// An entering decision cancels the prior attempts. Every request that can
// supply an answer in state S was issued by a decision entering or staying
// in S. Include all syntactic destinations, even those never reached.
pub(super) fn targets(d: &Decision, result: &mut BTreeSet<String>) {
    match &d.exit {
        Exit::Commit { target, .. } => {
            result.insert(target.tag.clone());
        }
        Exit::Branch { yes, no, .. } => {
            targets(yes, result);
            targets(no, result);
        }
        Exit::Case { arms, .. } => {
            for a in arms {
                targets(&a.body, result);
            }
        }
    }
}

fn common(uses: &[&Site], path: &str) -> Origin {
    let mut parts = path.split('.');
    let Some(param) = parts.next() else {
        return Origin::Unknown;
    };
    let get = |s: &&Site| {
        let mut field = s
            .values
            .iter()
            .find(|(k, _)| to_camel(k) == param)
            .map(|(_, value)| value.clone())
            .unwrap_or_default();
        for key in parts.clone() {
            field = field.get(key);
        }
        field
    };
    uses.iter()
        .map(get)
        .reduce(|mut l, r| {
            l.join(r);
            l
        })
        .unwrap_or_default()
}

struct Answer {
    reply: String,
    at: String,
    later: usize,
    path: Vec<String>,
}

impl Answer {
    fn read(path: &[String]) -> Option<Self> {
        let [kind, event, state, later, tail @ ..] = path else {
            return None;
        };
        if kind != "answer" {
            return None;
        }
        Some(Self {
            reply: event.clone(),
            at: state.clone(),
            later: later.parse().ok()?,
            path: tail.to_vec(),
        })
    }
    fn json(&self) -> String {
        format!(
            r#"{{"reply":{},"receivedIn":{},"later":{},"saturated":{},"path":[{}]}}"#,
            string(&self.reply),
            string(&self.at),
            self.later,
            self.later == LIMIT,
            strings(&self.path)
        )
    }
}

struct Request {
    lines: Vec<usize>,
    fields: BTreeMap<String, Origin>,
}

impl Request {
    fn read(sites: &[Site], operation: &str, state: &str) -> Self {
        let uses: Vec<_> = sites
            .iter()
            .filter(|s| s.op == operation && s.destinations.contains(state))
            .collect();
        let mut fields = BTreeMap::new();
        if let Some(first) = uses.first() {
            for (name, _) in &first.values {
                let key = to_camel(name);
                fields.insert(key.clone(), common(&uses, &key));
            }
        }
        Self {
            lines: uses.iter().map(|s| s.line).collect(),
            fields,
        }
    }
    fn json(&self, op: &str, state: &str) -> String {
        let fields = self
            .fields
            .iter()
            .map(|(name, value)| {
                let term = value.expression();
                let description = term
                    .as_ref()
                    .map(|_| value.describe())
                    .unwrap_or_else(|| "unknown".into());
                format!(
                    r#"{{"name":{},"expression":{},"term":{}}}"#,
                    string(name),
                    string(&description),
                    term.as_deref().unwrap_or("null")
                )
            })
            .collect::<Vec<_>>()
            .join(",");
        format!(
            r#"{{"operation":{},"receivedIn":{},"lines":{:?},"fields":[{fields}]}}"#,
            string(op),
            string(state),
            self.lines
        )
    }
}

#[derive(Default)]
pub(super) struct Answers {
    flows: BTreeMap<String, Vec<Answer>>,
    requests: BTreeMap<(String, String), Request>,
}

impl Answers {
    pub(super) fn read(machine: &Machine, p: &Program, fields: &[String]) -> Self {
        let mut result = Self::default();
        if fields.is_empty() {
            return result;
        }
        // This second pass is independent of request counting. A more
        // precise path can exceed the normal expression budget.
        let sites = collect_paths(machine, p, true);
        for field in fields {
            let Some(site) = sites
                .iter()
                .find(|s| field.starts_with(&format!("{}.", s.op)))
            else {
                continue;
            };
            let uses: Vec<_> = sites.iter().filter(|s| s.op == site.op).collect();
            let value = common(&uses, &field[site.op.len() + 1..]);
            let answers: Option<Vec<_>> = match value {
                Origin::Path(path) => Answer::read(&path).map(|a| vec![a]),
                Origin::Choices(paths) => paths.iter().map(|p| Answer::read(p)).collect(),
                _ => None,
            };
            if let Some(answers) = answers {
                for a in &answers {
                    let op = a.reply.split_once("::").unwrap().0;
                    result
                        .requests
                        .entry((op.into(), a.at.clone()))
                        .or_insert_with(|| Request::read(&sites, op, &a.at));
                }
                result.flows.insert(field.clone(), answers);
            }
        }
        result
    }

    pub(super) fn json(&self) -> String {
        let flows = self
            .flows
            .iter()
            .map(|(name, answers)| {
                let values = answers
                    .iter()
                    .map(Answer::json)
                    .collect::<Vec<_>>()
                    .join(",");
                format!(r#"{{"field":{},"sources":[{values}]}}"#, string(name))
            })
            .collect::<Vec<_>>()
            .join(",");
        let requests = self
            .requests
            .iter()
            .map(|((op, state), r)| r.json(op, state))
            .collect::<Vec<_>>()
            .join(",");
        format!(r#""replyOrigins":[{flows}],"replyRequests":[{requests}]"#)
    }

    pub(super) fn print(&self) {
        for (field, sources) in &self.flows {
            for a in sources {
                let ordinal = match a.later {
                    0 => "latest".into(),
                    LIMIT => format!("at least {LIMIT} later answers of this kind"),
                    k => format!("{k} later answer(s) of this kind"),
                };
                println!("    {field} from {} in {} ({ordinal})", a.reply, a.at);
            }
        }
    }
}
