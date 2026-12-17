//! Ask the very same question for legacy declarations. A discovered
//! equality describes a program. Only a declared key also guards recovery.
use super::{
    affix::Affix, continuity::Site, risk::Risk, ExternalOp, Flow, Machine, Program, Rule, Tracking,
    TypeDecl,
};
use crate::ast::TypeRef;
use crate::json::string;
use std::collections::BTreeMap;

type Types<'a> = BTreeMap<&'a str, &'a TypeDecl>;

pub(in crate::verify::forward) struct Subject {
    reply: String,
    resource: String,
    sites: Vec<Site>,
    initial_pair: Option<String>,
    // (handle field, operation argument, checked again on delivery)
    links: Vec<(String, String, bool)>,
    derived: Vec<(String, String, Affix)>,
    risks: Vec<Risk>,
    truncated: bool,
}

fn scalar(t: &TypeRef, types: &Types, depth: usize) -> Option<&'static str> {
    if depth > 20 || !t.args.is_empty() {
        return None;
    }
    match t.name.as_str() {
        "Int" | "Nat" | "Duration" | "Instant" | "AttemptId" => Some("integer"),
        "Bool" => Some("bool"),
        "String" => Some("string"),
        name => match types.get(name) {
            Some(TypeDecl::Alias { base, .. }) => scalar(base, types, depth + 1),
            _ => None,
        },
    }
}

impl Subject {
    pub(in crate::verify::forward) fn read(p: &Program, m: &Machine, types: &Types) -> Vec<Self> {
        let mut flow = None;
        let mut handles = None;
        let mut facts = vec![];
        for ext in &p.externals {
            for op in &ext.ops {
                let ExternalOp::Send {
                    name,
                    replies,
                    params,
                    ..
                } = op
                else {
                    continue;
                };
                let op = format!("{}.{name}", ext.name);
                for r in replies {
                    let Some(resource) = &r.closes_type else {
                        continue;
                    };
                    let reply = format!("{op}::{}", r.tag);
                    let flow =
                        flow.get_or_insert_with(|| Flow::read(p, m, Tracking::InferredFields));
                    let closes = flow
                        .releases
                        .iter()
                        .filter(|c| c.reply == reply)
                        .collect::<Vec<_>>();
                    if closes.is_empty() {
                        continue;
                    }
                    let mut links = vec![];
                    let mut derived = vec![];
                    let mut risks = vec![];
                    // Include a declared key even for a deep chain of aliases.
                    if let Some((k, v)) = &r.closes_key {
                        links.push((k.clone(), v.clone(), true));
                    }
                    let mut attempts = 0;
                    if let Some(TypeDecl::Record {
                        fields,
                        is_linear: true,
                        ..
                    }) = types.get(resource.as_str())
                    {
                        'fields: for f in fields {
                            let Some(kind) = scalar(&f.ty, types, 0) else {
                                continue;
                            };
                            for param in params {
                                if matches!(param.name.as_str(), "timeout" | "safe_until")
                                    || scalar(&param.ty, types, 0) != Some(kind)
                                    || r.closes_key
                                        .as_ref()
                                        .is_some_and(|(k, v)| k == &f.name && v == &param.name)
                                {
                                    continue;
                                }
                                attempts += 1;
                                if attempts > 256 {
                                    break 'fields;
                                }
                                let rule = Rule {
                                    reply: reply.clone(),
                                    op: op.clone(),
                                    ty: resource.clone(),
                                    field: f.name.clone(),
                                    param: param.name.clone(),
                                };
                                let mut proven = true;
                                for close in &closes {
                                    let Err(gap) = flow.infer(close, &rule, |r, h| r == h) else {
                                        continue;
                                    };
                                    let first_gap = proven;
                                    proven = false;
                                    if r.closes_key.is_some() {
                                        break;
                                    }
                                    if first_gap && kind == "string" {
                                        if let Some(form) = Affix::prove(flow, &closes, &rule) {
                                            derived.push((
                                                f.name.clone(),
                                                param.name.clone(),
                                                form,
                                            ));
                                            // Keep the direct comparison visible when
                                            // the two declarations use the same name.
                                            if f.name != param.name {
                                                break;
                                            }
                                        }
                                    }
                                    if let Some(risk) = Risk::read(flow, &closes, close, &rule, gap)
                                    {
                                        // A close in one branch need not execute in
                                        // another, even on the same source line.
                                        risks.push(risk);
                                    }
                                }
                                if proven {
                                    links.push((f.name.clone(), param.name.clone(), false));
                                }
                            }
                        }
                    }
                    let handles =
                        handles.get_or_insert_with(|| Flow::read(p, m, Tracking::WholeHandle));
                    let sites = handles
                        .releases
                        .iter()
                        .filter(|c| c.reply == reply)
                        .map(|c| Site::read(handles, m, c, &op))
                        .collect();
                    let initial_pair = if r.closes_key.is_none()
                        && matches!(r.payload, super::VariantPayload::Unit)
                    {
                        super::initial_pair::proof(m, handles, &op, &reply)
                    } else {
                        None
                    };
                    // Another established match may explain this field or
                    // argument. Don't claim a discrepancy between arbitrary
                    // combinations of compatible fields.
                    risks.retain(|risk| attempts <= 256 && risk.plausible(attempts, &links));
                    facts.push(Self {
                        reply,
                        resource: resource.clone(),
                        sites,
                        initial_pair,
                        links,
                        derived,
                        risks,
                        truncated: attempts > 256,
                    });
                }
            }
        }
        facts.sort_by(|a, b| a.reply.cmp(&b.reply));
        facts
    }

    pub(in crate::verify::forward) fn json(&self) -> String {
        let lines = self.sites.iter().map(|s| s.line).collect::<Vec<_>>();
        let sites = self
            .sites
            .iter()
            .map(Site::json)
            .collect::<Vec<_>>()
            .join(",");
        let links = self
            .links
            .iter()
            .map(|(field, param, guarded)| {
                format!(
                    r#"{{"field":{},"argument":{},"guarded":{guarded}}}"#,
                    string(field),
                    string(param)
                )
            })
            .collect::<Vec<_>>()
            .join(",");
        let derived = self
            .derived
            .iter()
            .map(|(field, param, form)| form.json(field, param))
            .collect::<Vec<_>>()
            .join(",");
        let risks = self
            .risks
            .iter()
            .map(Risk::json)
            .collect::<Vec<_>>()
            .join(",");
        let pair = self
            .initial_pair
            .as_ref()
            .map(|p| format!(r#","initialPair":{p}"#))
            .unwrap_or_default();
        format!(
            r#"{{"reply":{},"resource":{},"lines":{lines:?},"sites":[{sites}],"links":[{links}],"derived":[{derived}],"risks":[{risks}],"truncated":{}{pair}}}"#,
            string(&self.reply),
            string(&self.resource),
            self.truncated
        )
    }

    pub(in crate::verify::forward) fn print(&self) {
        let head = format!("{} closes {}", self.reply, self.resource);
        if self.links.is_empty() && self.derived.is_empty() {
            println!("    {head}  no direct field match established");
        }
        for (f, p, guarded) in &self.links {
            let scope = if *guarded {
                "checked again on delivery"
            } else {
                "inferred on fresh starts"
            };
            println!("    {head}.{f} = request.{p}  ({scope})");
        }
        for (field, param, form) in &self.derived {
            let equation = form.describe(
                format!("{}.{field}", self.resource),
                format!("request.{param}"),
            );
            println!(
                "    {} closes {equation}  (inferred on fresh starts)",
                self.reply
            );
        }
        for risk in self.risks.iter().take(4) {
            risk.print(&self.resource);
        }
        for site in self.sites.iter().take(4) {
            match &site.proof {
                Ok(proof) => {
                    println!(
                        "    If {head} at L{}, the handle was saved when the request was queued.",
                        site.line
                    );
                    for (arg, field) in proof.from_handle.iter().take(4) {
                        println!("      The request took {arg} from this handle's {field} field.");
                    }
                }
                Err((line, why)) => println!(
                    "    {head} at L{} · cannot trace the whole handle through L{line}. {why}",
                    site.line
                ),
            }
        }
        if self.truncated {
            println!("    Stopped after 256 candidate field pairs.");
        }
    }
}
