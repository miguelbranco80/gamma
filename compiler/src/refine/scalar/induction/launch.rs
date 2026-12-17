//! Exact declaration checks for launch and caller fields. The ordinary
//! induction plan can omit a refinement to overapproximate its input set.
//! Here the whole chain must translate, including evaluation failures.
use super::{aliases, components, plain_components, shape, Check, Kind, Query};
use crate::{
    codegen_ts,
    decision::Module,
    json::{string, strings},
};
use std::collections::BTreeMap;

pub(crate) fn plan(module: &Module, label: &str) -> Check<String> {
    declarations(module, label, false)
}

pub(crate) fn inputs(module: &Module, label: &str) -> Check<String> {
    declarations(module, label, true)
}

fn declarations(module: &Module, label: &str, all_inputs: bool) -> Check<String> {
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
    // The launch-only query still selects unconditional named arguments.
    // For input validation keep constructor markers on conditional leaves.
    // The independent wire inventory counts any omissions at a projection
    // limit and requires a valid complete value with that arm selected.
    let roots = start.chain(init).collect::<Vec<_>>();
    let mut fields = if all_inputs {
        components(p, roots, 0)
    } else {
        plain_components(p, &roots, 0)
    };
    if all_inputs {
        for event in &p.events {
            fields.extend(shape(p, &format!("event.{}", event.tag), &event.payload));
        }
    }
    for (path, ty) in fields {
        if all_inputs || (!path.contains('#') && ty != aliases::base(p, &ty)) {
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

#[cfg(test)]
mod tests {
    use super::{inputs, plan, Module};
    use crate::{checker::Checker, parser::Parser};

    #[test]
    fn conditional_caller_predicates_stay_separate_from_launch() {
        let p = Parser::parse_source(
            "module Auction
             version 1
             type Bid = Nat where self <= 15
             event { Quote { price: Option<Bid> } }
             states v1 { Open terminal Done }
             machine Auction(limit: Int) { init() => enter Open
               state Open { on Quote(q) => enter Done } }",
        )
        .unwrap();
        assert!(Checker::check(&p).is_empty());
        let module = Module::lower(&p).unwrap();
        let launch = plan(&module, "test.gamma").unwrap();
        assert!(launch.contains(r#""checks":[]"#));
        let all = inputs(&module, "test.gamma").unwrap();
        assert!(all.contains(r#""paths":["start.limit"]"#));
        assert!(all.contains(r#""paths":["event.Quote.price.#Some"]"#));
        assert!(all.contains("(<= x0 15)"));
    }
}
