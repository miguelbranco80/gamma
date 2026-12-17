//! Exact declaration checks for individual launch arguments. The ordinary
//! induction plan can omit a refinement to overapproximate its input set.
//! Here the whole chain must translate, including evaluation failures.
use super::{aliases, components, Check, Kind, Query};
use crate::{
    codegen_ts,
    decision::Module,
    json::{string, strings},
};
use std::collections::BTreeMap;

pub(crate) fn plan(module: &Module, label: &str) -> Check<String> {
    let p = module.program;
    let m = module.machine.as_ref().ok_or("Expected a machine")?.decl;
    let start = m
        .params
        .iter()
        .map(|f| (format!("start.{}", f.name), &f.ty));
    let init = m
        .init
        .params
        .iter()
        .map(|f| (format!("init.{}", f.name), &f.ty));
    let mut paths = BTreeMap::<String, Vec<String>>::new();
    // components descends through plain records and transparent aliases.
    // Conditional payloads and refined records never give independent leaves.
    for (path, ty) in components(p, start.chain(init).collect(), 0) {
        if !path.contains('#') && ty != aliases::base(p, &ty) {
            paths.entry(ty).or_default().push(path);
        }
    }
    let mut checks = vec![];
    let mut hints = vec![];
    for (name, fields) in paths {
        let base = aliases::base(p, &name);
        let kind = aliases::kind(p, &name)?;
        let mut q = Query {
            validators: true,
            ..Query::default()
        };
        let x = q.variable(kind, "value");
        let result = q.admitted(p, &name, &x);
        if kind != Kind::Number {
            // A rare string literal may be needed for a valid sibling.
            hints.extend(q.strings);
            continue;
        }
        let body = match result {
            Ok(test) => {
                let text = format!("{}(define-fun admitted () Bool {test})\n", q.lines);
                format!(r#""smt":{}"#, string(&text))
            }
            Err(reason) => format!(r#""reason":{}"#, string(&reason)),
        };
        checks.push(format!(
            r#"{{"name":{},"base":{},"paths":[{}],{body}}}"#,
            string(&name),
            string(base),
            strings(&fields)
        ));
    }
    let source = codegen_ts::emit_typescript(module, label, "@gamma/runtime");
    Ok(format!(
        r#"{{"source":{},"checks":[{}],"strings":[{}]}}"#,
        string(&source),
        checks.join(","),
        strings(&hints)
    ))
}
