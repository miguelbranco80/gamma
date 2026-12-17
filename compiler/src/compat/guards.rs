//! Independent of the release gate. Match runtime enforcement on retained
//! remote operations, including predicates introduced or removed on one side.
use super::{checked, compare, validators::plan::generated};
use crate::ast::*;
use crate::json::string;
use crate::refine::guard_query;
use std::collections::BTreeSet;

pub(crate) fn build(previous: &str, candidate: &str) -> Result<String, String> {
    inventory(previous, candidate, false)
}

// A payload refinement runs even when an operation has no enforce rule.
// Keep the two-release guard comparison on its original guarded subset.
pub(crate) fn requests(path: &str) -> Result<String, String> {
    inventory(path, path, true)
}

fn inventory(previous: &str, candidate: &str, all_requests: bool) -> Result<String, String> {
    let a = checked(previous).map_err(|_| "Invalid previous release")?;
    let b = checked(candidate).map_err(|_| "Invalid candidate release")?;
    if !compare(&a, &b).is_empty() {
        return Err("Guard comparison requires structural compatibility".into());
    }
    let uses = &a.machine.as_ref().unwrap().uses;
    let mut checks = vec![];
    for ext in a.externals.iter().filter(|e| uses.contains(&e.name)) {
        for op in &ext.ops {
            let ExternalOp::Send {
                local: false,
                name,
                readonly,
                replies,
                ..
            } = op
            else {
                continue;
            };
            let operation = format!("{}.{name}", ext.name);
            let expiry = replies.iter().any(|r| r.tag == "Expired");
            let mut targets = BTreeSet::new();
            if all_requests {
                targets.insert(None);
            }
            for p in [&a, &b] {
                for item in p.contract.iter().flat_map(|c| &c.items) {
                    if let ContractItem::Enforce(rule) = item {
                        if rule.ext == ext.name && rule.operation == *name {
                            targets.insert(None);
                            targets.insert(rule.reply.as_deref());
                        }
                    }
                }
            }
            for tag in targets {
                if checks.len() >= 64 {
                    return Err("Too many guarded exchanges".into());
                }
                let result = match guard_query(&a, &b, &operation, tag) {
                    Ok(query) => format!(r#""query":{query}"#),
                    Err(why) => format!(r#""reason":{}"#, string(&why)),
                };
                checks.push(format!(
                    r#"{{"operation":{},"reply":{},"readonly":{readonly},"expiry":{expiry},{result}}}"#,
                    string(&operation),
                    tag.map(string).unwrap_or_else(|| "null".into()),
                ));
            }
        }
    }
    Ok(format!(
        r#"{{"before":{},"after":{},"versions":[{},{}],"checks":[{}]}}"#,
        generated(&a, previous)?,
        generated(&b, candidate)?,
        a.version,
        b.version,
        checks.join(",")
    ))
}
