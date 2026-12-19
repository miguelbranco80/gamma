//! What a reply could address, independent of candidate tables, successful
//! projections and reachable paths. Keep named types compact, including
//! shared subrecords. A view field stops at the outermost sum or container.
use crate::{
    ast::{ContractItem, ExternalOp, MachineDecl, Program, TypeDecl},
    checker::Checker,
    codegen_ts::modules::libraries,
    json::string,
};

// Use the checked module from verification. A second read of the source
// might see a different policy, executable or set of imports.
pub(super) fn witness_guards(p: &Program) -> String {
    let mut rules = std::collections::BTreeMap::<_, Vec<String>>::new();
    for item in p.contract.iter().flat_map(|c| &c.items) {
        let ContractItem::Enforce(rule) = item else {
            continue;
        };
        if !rule.signature(p).is_some_and(|s| !s.local) {
            continue;
        }
        let operation = format!("{}.{}", rule.ext, rule.operation);
        rules
            .entry((operation, rule.reply.as_deref()))
            .or_default()
            .push(format!(
                r#"{{"name":{},"line":{}}}"#,
                string(&rule.name),
                rule.line
            ));
        if rules.len() > 64 {
            return String::new();
        }
    }
    let mut checks = vec![];
    for ((operation, reply), names) in &rules {
        let Some(reply) = reply else { continue };
        // The two equal sides share one request, reply and context. An
        // unsupported predicate contributes no admission assumption.
        if let Ok(query) = crate::refine::guard_query(p, p, operation, Some(reply)) {
            let prior = rules.get(&(operation.clone(), None));
            let used = prior
                .into_iter()
                .flatten()
                .chain(names)
                .cloned()
                .collect::<Vec<_>>();
            checks.push(format!(
                r#"{{"operation":{},"reply":{},"rules":[{}],"query":{query}}}"#,
                string(operation),
                string(reply),
                used.join(",")
            ));
        }
    }
    format!(r#""replyGuards":[{}],"#, checks.join(","))
}

pub(super) fn read(p: &Program, m: &MachineDecl) -> String {
    let mut views = vec![];
    let mut types = vec![];
    for v in &p.views {
        views.push(format!("[{},{}]", string(&v.name), string(&v.result.name)));
    }
    // Preserve Gamma names, even when an entire record comes from a
    // helper. An alias is transparent here, including a refined alias.
    if !views.is_empty() {
        let libs = libraries(p);
        for t in p.types.iter().chain(
            libs.iter()
                .filter(|l| l.declare_types)
                .flat_map(|l| &l.program.types),
        ) {
            let (name, shape) = match t {
                TypeDecl::Alias { name, base, .. } => (name, string(&base.name)),
                TypeDecl::Enum { name, .. } => (name, "null".into()),
                TypeDecl::Record { name, fields, .. } => {
                    let members = fields
                        .iter()
                        .map(|f| format!("[{},{}]", string(&f.name), string(&f.ty.name)))
                        .collect::<Vec<_>>();
                    (name, format!("[{}]", members.join(",")))
                }
            };
            types.push(format!("[{},{}]", string(name), shape));
        }
    }
    let mut operations = vec![];
    for ext in p.externals.iter().filter(|e| m.uses.contains(&e.name)) {
        for op in &ext.ops {
            let ExternalOp::Send {
                name,
                local,
                readonly,
                replies,
                ..
            } = op
            else {
                continue;
            };
            let mode = if *local {
                "local"
            } else if *readonly {
                "read"
            } else {
                "write"
            };
            let tags = replies.iter().map(|r| string(&r.tag)).collect::<Vec<_>>();
            operations.push(format!(
                r#"{{"operation":{},"mode":"{mode}","tags":[{}]}}"#,
                string(&format!("{}.{name}", ext.name)),
                tags.join(",")
            ));
        }
    }
    let mut pending = vec![];
    for (state, sites) in Checker::collect_inflight_sends(m) {
        for operation in sites.keys() {
            pending.push(format!("[{},{}]", string(&state), string(operation)));
        }
    }
    let mut ignored = vec![];
    let mut deferred = vec![];
    for block in &m.handlers {
        for (event, line) in &block.defers {
            deferred.push(format!("[{},{},{line}]", string(&block.state_tag), string(event)));
        }
        for (event, line) in &block.ignores {
            if event.contains("::") {
                ignored.push(format!(
                    "[{},{},{line}]",
                    string(&block.state_tag),
                    string(event)
                ));
            }
        }
    }
    format!(
        r#"{{"task":{},"views":[{}],"types":[{}],"operations":[{}],"pending":[{}],"ignored":[{}],"deferred":[{}]}}"#,
        m.is_task,
        views.join(","),
        types.join(","),
        operations.join(","),
        pending.join(","),
        ignored.join(","),
        deferred.join(",")
    )
}
