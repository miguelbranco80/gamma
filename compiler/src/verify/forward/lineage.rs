//! Per-request value facts. Join *all* constructors including those a
//! bounded control search may never exercise. Only an expression entirely
//! over immutable arguments and constants implies equality across sends.
use super::answers::Answers;
use super::identity::inferred::Subject;
use super::reply_data::ReplyData;
use super::{collect, Machine, Origin, Program};
use crate::ast::{ExternalOp, TypeDecl, TypeRef};
use crate::codegen_ts::to_camel;
use crate::json::{string, strings};
use std::collections::{BTreeMap, BTreeSet};

struct Field {
    name: String,
    at: Vec<usize>,
    value: Origin,
    term: Option<String>,
    joined: Option<String>,
}

#[derive(Default)]
pub(in crate::verify) struct Lineage {
    // Keep the complete per-site values before projecting public fields.
    pub(super) sites: Vec<super::Site>,
    fields: Vec<Field>,
    shared: Vec<Vec<String>>,
    releases: Vec<Subject>,
    answers: Answers,
    reply_data: ReplyData,
    truncated: bool,
}

pub(super) fn types(p: &Program) -> BTreeMap<&str, &TypeDecl> {
    let mut all = BTreeMap::new();
    let libraries = crate::codegen_ts::modules::libraries(p);
    for t in p
        .types
        .iter()
        .chain(libraries.iter().flat_map(|l| &l.program.types))
    {
        match t {
            TypeDecl::Alias { name, .. } | TypeDecl::Record { name, .. } => {
                all.insert(name.as_str(), t);
            }
            _ => {}
        }
    }
    all
}

impl Lineage {
    pub(in crate::verify) fn read(machine: &Machine, p: &Program) -> Self {
        let types = types(p);
        let mut result = Self {
            sites: Vec::new(),
            releases: Subject::read(p, machine, &types),
            answers: Answers::default(),
            reply_data: ReplyData::read(machine, p, &types),
            fields: Vec::new(),
            shared: Vec::new(),
            truncated: false,
        };
        let sites = collect(machine, p);
        result.requests(p, &types, &sites);
        let reply = |path: &[String]| path[0] == "input" && path[1].contains("::");
        let targets = result
            .fields
            .iter()
            .filter(|f| match &f.value {
                Origin::Path(p) => reply(p),
                Origin::Choices(ps) => ps.iter().all(|p| reply(p)),
                _ => false,
            })
            .map(|f| f.name.clone())
            .collect::<Vec<_>>();
        result.answers = Answers::read(machine, p, &targets);
        result.sites = sites;
        result.fields.sort_by(|a, b| a.name.cmp(&b.name));
        let mut groups = BTreeMap::<&str, Vec<String>>::new();
        for f in &result.fields {
            if let Some(e) = &f.term {
                groups.entry(e).or_default().push(f.name.clone());
            }
        }
        result.shared = groups.into_values().filter(|g| g.len() > 1).collect();
        result
    }

    fn requests(&mut self, p: &Program, types: &BTreeMap<&str, &TypeDecl>, sites: &[super::Site]) {
        for ext in &p.externals {
            for op in &ext.ops {
                let ExternalOp::Send {
                    name,
                    params,
                    local,
                    ..
                } = op
                else {
                    continue;
                };
                let key = format!("{}.{name}", ext.name);
                let uses = sites.iter().filter(|s| s.op == key).collect::<Vec<_>>();
                if uses.is_empty() {
                    continue;
                }
                let at: Vec<_> = uses.iter().map(|u| u.line).collect();
                for param in params {
                    if !local && matches!(param.name.as_str(), "timeout" | "safe_until") {
                        continue;
                    }
                    let common = uses
                        .iter()
                        .map(|s| {
                            s.values
                                .iter()
                                .find(|(k, _)| k == &param.name)
                                .map(|(_, v)| v.clone())
                                .unwrap_or_default()
                        })
                        .reduce(|mut a, b| {
                            a.join(b);
                            a
                        })
                        .unwrap_or_default();
                    let name = format!("{key}.{}", to_camel(&param.name));
                    self.expand(types, name, &param.ty, common, &at, 0);
                }
            }
        }
    }

    fn expand(
        &mut self,
        types: &BTreeMap<&str, &TypeDecl>,
        name: String,
        ty: &TypeRef,
        value: Origin,
        at: &[usize],
        depth: usize,
    ) {
        if depth > 12 || self.fields.len() >= 2048 {
            self.truncated = true;
            return;
        }
        if ty.args.is_empty() {
            match types.get(ty.name.as_str()) {
                Some(TypeDecl::Alias { base, .. }) => {
                    self.expand(types, name, base, value, at, depth + 1);
                    return;
                }
                Some(TypeDecl::Record { fields, .. }) => {
                    for field in fields {
                        let v = value.clone().get(&field.name);
                        let child = format!("{name}.{}", to_camel(&field.name));
                        self.expand(types, child, &field.ty, v, at, depth + 1);
                        if self.fields.len() >= 2048 {
                            self.truncated = true;
                            return;
                        }
                    }
                }
                _ => {}
            }
        }
        // Only String + is concatenation. Keep the term when it uses
        // an input reply too, without assuming every response agrees.
        let joined = if ty.name == "String"
            && ty.args.is_empty()
            && matches!(&value, Origin::Binary(op, _, _) if op == "+")
        {
            Some(value.term_json()).filter(|term| term != "null")
        } else {
            None
        };
        self.fields.push(Field {
            joined,
            name,
            at: at.to_vec(),
            term: value.expression(),
            value,
        });
    }

    pub(in crate::verify) fn json(&self) -> String {
        let fields = self.fields.iter().map(|f| {
            let paths = match &f.value {
                Origin::Path(p) => vec![p],
                Origin::Choices(set) => set.iter().collect(),
                _ => vec![],
            };
            let from = paths.iter().map(|p| format!("[{}]", strings(p))).collect::<Vec<_>>().join(",");
            let joined = f.joined.as_ref().map(|s| format!(r#","joined":{s}"#)).unwrap_or_default();
            format!(
                r#"{{"name":{},"lines":{:?},"expression":{},"copyFrom":[{}],"stable":{},"term":{}{joined}}}"#,
                string(&f.name), f.at, string(&f.value.describe()), from, f.term.is_some(),
                f.term.as_deref().unwrap_or("null")
            )
        }).collect::<Vec<_>>().join(",");
        let shared = self
            .shared
            .iter()
            .map(|g| format!("[{}]", strings(g)))
            .collect::<Vec<_>>()
            .join(",");
        let releases = self
            .releases
            .iter()
            .map(Subject::json)
            .collect::<Vec<_>>()
            .join(",");
        format!(
            r#"{{"fields":[{fields}],"equal":[{shared}],"releases":[{releases}],{},"replyData":{},"truncated":{}}}"#,
            self.answers.json(),
            self.reply_data.json(),
            self.truncated
        )
    }

    pub(in crate::verify) fn print(&self) {
        if !self.releases.is_empty() {
            println!("  When a handler closes a job");
            for subject in &self.releases {
                subject.print();
            }
        }
        if self.fields.is_empty() && !self.truncated {
            return;
        }
        println!("  Request values at all source sites, on fresh starts when evaluated");
        let mut unclear = 0;
        let mut printed = BTreeSet::new();
        for f in &self.fields {
            // Keep detailed record decompositions in JSON. A top-level
            // stable shared value subsumes the fields below it.
            if self.fields.iter().any(|p| {
                p.term.is_some()
                    && f.name
                        .strip_prefix(&p.name)
                        .is_some_and(|s| s.starts_with('.'))
            }) {
                continue;
            }
            if f.term.is_some() {
                let group = self.shared.iter().find(|g| g.contains(&f.name));
                // The first alphabetical member may be a field hidden
                // under a stable record. Print at the first visible member.
                if group.is_some_and(|g| !printed.insert(&g[0])) {
                    continue;
                }
                let fields = group
                    .map(|g| g.join(" = "))
                    .unwrap_or_else(|| f.name.clone());
                println!("    {fields} = {}", f.value.describe());
            } else if matches!(f.value, Origin::Path(_) | Origin::Choices(_)) {
                println!("    {} copied from {}", f.name, f.value.describe());
            } else {
                unclear += 1;
            }
        }
        self.answers.print();
        if unclear > 0 || self.truncated {
            println!("    Further fields without an equality or direct copy source  {unclear} (see --json)");
        }
        if self.truncated {
            println!("    Nested field expansion stopped at the size limit.");
        }
    }
}

// Use the very same checked module as the two-run comparison. The first
// table joins every syntactic send including retries. In the second, a
// read from the old state is unknown, even when its origin has the same
// event name. This keeps yesterday's approval distinct from today's.
pub(crate) fn exchange_terms(machine: &Machine, p: &Program) -> String {
    use super::{arguments, Env, Pass};
    let types = types(p);
    let fields = |sites: &[super::Site]| {
        let mut scan = Lineage::default();
        scan.requests(p, &types, sites);
        let entries =
            scan.fields
                .iter()
                .filter_map(|f| {
                    let term = f.joined.clone().or_else(|| f.term.clone()).or_else(|| {
                        matches!(&f.value, Origin::Path(_)).then(|| f.value.term_json())
                    })?;
                    Some(format!(
                        r#"{{"name":{},"lines":{:?},"term":{},"joined":{}}}"#,
                        string(&f.name),
                        f.at,
                        term,
                        f.joined.is_some()
                    ))
                })
                .collect::<Vec<_>>();
        format!("[{}]", entries.join(","))
    };
    let all = fields(&collect(machine, p));
    let mut direct = Vec::new();
    for state in &machine.states {
        for r in &state.reactions {
            let [pat] = r.patterns else { continue };
            let Some(binding) = &pat.binding else {
                continue;
            };
            let mut env = arguments(machine);
            if let Some(b) = &state.source.binding {
                env.remove(b);
            }
            env.insert(binding.clone(), Origin::input(&pat.event_key));
            let mut pass = Pass {
                program: p,
                entries: Env::new(),
                sends: vec![],
                collecting: true,
                trace_answers: false,
            };
            pass.decision(&r.body, env);
            if !pass.sends.is_empty() {
                direct.push(format!(
                    r#"{{"state":{},"event":{},"fields":{}}}"#,
                    string(&state.source.state_tag),
                    string(&pat.event_key),
                    fields(&pass.sends)
                ));
            }
        }
    }
    format!(r#"{{"all":{all},"direct":[{}]}}"#, direct.join(","))
}
