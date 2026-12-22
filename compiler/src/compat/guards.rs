//! Independent of the release gate. Match runtime enforcement on retained
//! remote operations, including predicates introduced or removed on one side.
//! A single task can also check the calculations on its local exchange.
use super::{checked, compare};
use crate::{ast::*, codegen_ts, decision::Module, json::string, refine::guard_query};
use std::collections::BTreeSet;
use std::path::Path;

fn generated(p: &Program, path: &str) -> Result<String, String> {
    let label = Path::new(path)
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or("Invalid source name")?;
    let machine = Module::lower(p).map_err(|e| e.to_string())?;
    Ok(string(&codegen_ts::emit_typescript(
        &machine,
        label,
        "@gamma/runtime",
    )))
}

#[derive(PartialEq)]
enum Scope {
    Retained,
    Requests,
    Calculations,
}

pub(crate) fn build(previous: &str, candidate: &str) -> Result<String, String> {
    inventory(previous, candidate, Scope::Retained)
}

// A task checks its local request and the return from its Writer.
// These rules do not describe remote transport or release compatibility.
pub(crate) fn calculations(path: &str) -> Result<String, String> {
    inventory(path, path, Scope::Calculations)
}

// A payload refinement runs even when an operation has no enforce rule.
// Keep the two-release guard comparison on its original guarded subset.
pub(crate) fn requests(path: &str) -> Result<String, String> {
    inventory(path, path, Scope::Requests)
}

fn inventory(previous: &str, candidate: &str, scope: Scope) -> Result<String, String> {
    let all_requests = scope == Scope::Requests;
    let a = checked(previous).map_err(|_| "Invalid previous release")?;
    let b = checked(candidate).map_err(|_| "Invalid candidate release")?;
    if !compare(&a, &b).is_empty() {
        return Err("Guard comparison requires structural compatibility".into());
    }
    let machine = a.machine.as_ref().unwrap();
    let mut checks = vec![];
    let mut calls = vec![];
    for ext in a
        .externals
        .iter()
        .filter(|e| machine.uses.contains(&e.name))
    {
        for op in &ext.ops {
            let ExternalOp::Send {
                local,
                name,
                readonly,
                replies,
                ..
            } = op
            else {
                continue;
            };
            let operation = format!("{}.{name}", ext.name);
            if *local && (!machine.is_task || scope == Scope::Retained) {
                continue;
            }
            let expiry = replies.iter().any(|r| r.tag == "Expired");
            let mut targets = BTreeSet::new();
            if all_requests {
                targets.insert(None);
            }
            for p in [&a, &b] {
                for item in p.contract.iter().flat_map(|c| &c.items) {
                    if let ContractItem::Enforce(rule) = item {
                        if (!*local || scope == Scope::Calculations)
                            && rule.ext == ext.name && rule.operation == *name
                        {
                            targets.insert(None);
                            targets.insert(rule.reply.as_deref());
                        }
                    }
                }
            }
            for tag in targets {
                // A local subject has no outbox row, timeout or transport.
                // Keep local checks separate from remote APIs.
                let target = if *local { &mut calls } else { &mut checks };
                if target.len() >= 64 {
                    return Err("Too many guarded exchanges".into());
                }
                let result = match guard_query(&a, &b, &operation, tag) {
                    Ok(query) => format!(r#""query":{query}"#),
                    Err(why) => format!(r#""reason":{}"#, string(&why)),
                };
                target.push(format!(
                    r#"{{"operation":{},"reply":{},"readonly":{readonly},"expiry":{expiry},{result}}}"#,
                    string(&operation),
                    tag.map(string).unwrap_or_else(|| "null".into()),
                ));
            }
        }
    }
    let local = if calls.is_empty() {
        String::new()
    } else if scope == Scope::Calculations {
        format!(r#","localChecks":[{}]"#, calls.join(","))
    } else {
        format!(r#","localRequests":[{}]"#, calls.join(","))
    };
    Ok(format!(
        r#"{{"before":{},"after":{},"versions":[{},{}],"checks":[{}]{local}}}"#,
        generated(&a, previous)?,
        generated(&b, candidate)?,
        a.version,
        b.version,
        checks.join(",")
    ))
}

// Check each old reply predicate separately. Never re-bind its expression
// against candidate helpers. The shared base is the candidate's accepted
// request and the prior request *type*. Previous request enforcement has
// its own independent comparison.
pub(crate) fn prior_reply_plan(previous: &str, candidate: &str) -> Result<String, String> {
    let a = checked(previous).map_err(|_| "Invalid previous release")?;
    let b = checked(candidate).map_err(|_| "Invalid candidate release")?;
    if !compare(&a, &b).is_empty() {
        return Err("Reply comparison requires structural compatibility".into());
    }
    let mut checks = vec![];
    let mut isolated = a.clone();
    for item in a.contract.iter().flat_map(|c| &c.items) {
        let ContractItem::Enforce(rule) = item else {
            continue;
        };
        let Some(reply) = &rule.reply else {
            continue;
        };
        if checks.len() >= 64 {
            return Err("Too many prior reply predicates".into());
        }
        let operation = format!("{}.{}", rule.ext, rule.operation);
        isolated.contract.as_mut().unwrap().items = vec![item.clone()];
        // Reverse the arguments deliberately. oldTyped and oldAccepts
        // are the candidate's type and guards. newAccepts is the goal.
        let result = match guard_query(&b, &isolated, &operation, Some(reply)) {
            Ok(query) => format!(r#""query":{query}"#),
            Err(why) => format!(r#""reason":{}"#, string(&why)),
        };
        checks.push(format!(
            r#"{{"operation":{},"reply":{},"name":{},"line":{},{result}}}"#,
            string(&operation),
            string(reply),
            string(&rule.name),
            rule.line,
        ));
    }
    Ok(format!(
        r#"{{"before":{},"after":{},"checks":[{}]}}"#,
        generated(&a, previous)?,
        generated(&b, candidate)?,
        checks.join(",")
    ))
}
