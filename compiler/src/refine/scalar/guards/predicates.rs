//! Open predicates for one checked program. A transition supplies the
//! bindings. Never copy the assertions or acceptance hypotheses of a
//! two-release comparison into a verification condition.
use super::{ensure, json, queue, Check, Env, Inputs, Query};
use crate::ast::*;
use crate::json::string;
use crate::shape::release_type;
use std::collections::BTreeSet;

fn predicate(p: &Program, operation: &str, tag: Option<&str>) -> Check<String> {
    let mut q = Query {
        validators: true,
        guard_joins: true,
        bindings: Some(vec![]),
        ..Query::default()
    };
    let source = queue::operation(p, p, operation);
    let admission = Inputs {
        p,
        q: &mut q,
        shared: &mut Env::new(),
        seen: BTreeSet::new(),
    }
    .admission(operation, tag, source)?;
    let joins = q
        .text_joins
        .iter()
        .map(|terms| format!("[{}]", json::strings(terms)))
        .collect::<Vec<_>>()
        .join(",");
    let bindings = q.bindings.ok_or("Lost exchange bindings")?;
    ensure(
        bindings.len() <= 2048,
        "Exchange expression budget exceeded",
    )?;
    Ok(format!(
        r#"{{"inputs":[{}],"bindings":[{}],"strings":[{}],"joins":[{joins}],"request":{},"answer":{},"typed":{},"rules":[{}],"queue":{}}}"#,
        q.variables.join(","),
        bindings.join(","),
        json::strings(&q.strings),
        string(&admission.request),
        string(&admission.answer),
        string(&admission.typed),
        admission.evaluations.join(","),
        source.map(string).unwrap_or_else(|| "null".into())
    ))
}

fn local(
    p: &Program,
    op: &str,
    params: &[FieldDecl],
    replies: &[ReplyVariant],
    task: bool,
) -> Check<String> {
    let ([subject], [reply]) = (params, replies) else {
        return Err("Expected one local subject and one reply".into());
    };
    let VariantPayload::Single(answer) = &reply.payload else {
        return Err("Expected one local answer".into());
    };
    if !task {
        Inputs {
            p,
            q: &mut Query::default(),
            shared: &mut Env::new(),
            seen: BTreeSet::new(),
        }
        .prefix(op)?;
    }
    Ok(format!(
        r#"{{"subject":{},"request":{},"reply":{},"answer":{}}}"#,
        string(&release_type(p, &subject.ty)),
        string(&super::to_camel(&subject.name)),
        string(&reply.tag),
        string(&release_type(p, answer))
    ))
}

pub(crate) fn inventory(p: &Program) -> Check<String> {
    let m = p.machine.as_ref().ok_or("Missing machine")?;
    let mut entries = vec![];
    for ext in p.externals.iter().filter(|ext| m.uses.contains(&ext.name)) {
        for op in &ext.ops {
            let ExternalOp::Send {
                local: is_local,
                name,
                params,
                replies,
                ..
            } = op
            else {
                continue;
            };
            let operation = format!("{}.{name}", ext.name);
            let mut targets = BTreeSet::new();
            let mut rules = vec![];
            for item in p.contract.iter().flat_map(|c| &c.items) {
                if let ContractItem::Enforce(rule) = item {
                    if rule.ext == ext.name && rule.operation == *name {
                        targets.insert(rule.reply.as_deref());
                        rules.push(rule);
                    }
                }
            }
            targets.insert(None);
            let port = if *is_local {
                targets.extend(replies.iter().map(|reply| Some(reply.tag.as_str())));
                match local(p, &operation, params, replies, m.is_task) {
                    Ok(shape) => format!(r#","port":{shape}"#),
                    Err(why) => format!(r#","portError":{}"#, string(&why)),
                }
            } else {
                String::new()
            };
            for tag in targets {
                ensure(entries.len() < 256, "Too many exchange predicates")?;
                let names = rules
                    .iter()
                    .filter(|r| r.reply.as_deref() == tag)
                    .map(|r| string(&r.name))
                    .collect::<Vec<_>>();
                let body = match predicate(p, &operation, tag) {
                    Ok(value) => format!(r#""predicate":{value}"#),
                    Err(why) => format!(r#""reason":{}"#, string(&why)),
                };
                entries.push(format!(
                    r#"{{"operation":{},"reply":{},"names":[{}],{body}{port}}}"#,
                    string(&operation),
                    tag.map(string).unwrap_or_else(|| "null".into()),
                    names.join(",")
                ));
            }
        }
    }
    Ok(format!(
        r#"{{"task":{},"entries":[{}]}}"#,
        m.is_task,
        entries.join(",")
    ))
}
