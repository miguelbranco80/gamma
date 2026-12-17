//! What a reply could address, independent of candidate tables, successful
//! projections and reachable paths. Keep named types compact, including
//! shared subrecords. A view field stops at the outermost sum or container.
use crate::{
    ast::{ExternalOp, MachineDecl, Program, TypeDecl},
    checker::Checker,
    codegen_ts::modules::libraries,
    json::string,
};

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
    for block in &m.handlers {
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
        r#"{{"task":{},"views":[{}],"types":[{}],"operations":[{}],"pending":[{}],"ignored":[{}]}}"#,
        m.is_task,
        views.join(","),
        types.join(","),
        operations.join(","),
        pending.join(","),
        ignored.join(",")
    )
}
