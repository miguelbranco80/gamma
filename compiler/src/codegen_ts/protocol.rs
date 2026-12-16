//! Share one type table among pure functions and the machine. Keep named references
//! instead of recursively inlining records so recursive types stay finite.
use super::{to_camel, ts_type};
use crate::ast::*;
use std::fmt::Write;

pub(super) fn shape(t: &TypeRef) -> String {
    if t.args.is_empty() {
        return format!("{:?}", t.name);
    }
    let args = t.args.iter().map(shape).collect::<Vec<_>>().join(", ");
    format!("[{:?}, {args}]", t.name)
}

fn fields<'a>(args: impl Iterator<Item = &'a FieldDecl>) -> String {
    let pairs: Vec<_> = args
        .map(|f| format!("{}: {}", to_camel(&f.name), shape(&f.ty)))
        .collect();
    format!("{{ {} }}", pairs.join(", "))
}

fn variant(value: &VariantPayload) -> String {
    match value {
        VariantPayload::Unit => "null".into(),
        VariantPayload::Single(t) => shape(t),
        VariantPayload::Fields(fs) => format!("[\"record\", {}]", fields(fs.iter())),
    }
}

fn variants(values: &[VariantDecl]) -> String {
    let entries: Vec<_> = values
        .iter()
        .map(|v| format!("{}: {}", v.tag, variant(&v.payload)))
        .collect();
    format!("{{ {} }}", entries.join(", "))
}

pub(super) fn emit_types<'a>(out: &mut String, modules: impl Iterator<Item = &'a Program>) {
    let _ = writeln!(out, "const $values = defineValues({{");
    for module in modules {
        for t in &module.types {
            match t {
                TypeDecl::Alias {
                    name,
                    base,
                    refinement: Some(_),
                    ..
                } => {
                    let _ = writeln!(
                        out,
                        "  {name}: [\"refined\", {}, value => $where${name}(value as {})],",
                        shape(base),
                        ts_type(base)
                    );
                }
                TypeDecl::Alias { name, base, .. } => {
                    let _ = writeln!(out, "  {name}: {},", shape(base));
                }
                TypeDecl::Record {
                    name, fields: fs, ..
                } => {
                    let _ = writeln!(out, "  {name}: [\"record\", {}],", fields(fs.iter()));
                }
                TypeDecl::Enum {
                    name, variants: vs, ..
                } => {
                    let _ = writeln!(out, "  {name}: [\"variants\", {}],", variants(vs));
                }
            }
        }
    }
    let _ = writeln!(out, "}});\n");
}

pub(super) fn emit(
    out: &mut String,
    prog: &Program,
    machine: &MachineDecl,
    sealed: &std::collections::BTreeSet<String>,
) {
    let _ = writeln!(out, "  protocol: defineProtocol({{");
    let _ = writeln!(out, "    types: $values.types,");
    let _ = writeln!(
        out,
        "    args: {},",
        fields(machine.params.iter().chain(&machine.init.params))
    );
    let _ = writeln!(out, "    context: {},", fields(machine.params.iter()));
    let _ = writeln!(out, "    events: {},", variants(&prog.events));
    let _ = writeln!(out, "    states: {{");
    for schema in &prog.state_versions {
        let _ = writeln!(out, "      {}: {{", schema.version);
        for state in &schema.states {
            let _ = writeln!(out, "        {}: {},", state.tag, variant(&state.payload));
        }
        let _ = writeln!(out, "      }},");
    }
    let _ = writeln!(out, "    }},");
    let _ = writeln!(out, "    operations: {{");
    for ext in prog
        .externals
        .iter()
        .filter(|e| machine.uses.contains(&e.name))
    {
        for op in &ext.ops {
            match op {
                ExternalOp::Emit { name, params, .. } => {
                    let _ = writeln!(
                        out,
                        "      \"{}.{name}\": {{ mode: \"emit\", payload: [\"record\", {}] }},",
                        ext.name,
                        fields(params.iter())
                    );
                }
                ExternalOp::Send {
                    name,
                    params,
                    replies,
                    local,
                    readonly,
                    ..
                } => {
                    let mode = if *local {
                        "local"
                    } else if *readonly {
                        "read"
                    } else {
                        "write"
                    };
                    let payload = if *local {
                        shape(&params[0].ty)
                    } else {
                        let args = params
                            .iter()
                            .filter(|a| a.name != "timeout" && a.name != "safe_until");
                        format!("[\"record\", {}]", fields(args))
                    };
                    let results: Vec<_> = replies
                        .iter()
                        .map(|r| format!("{}: {}", r.tag, variant(&r.payload)))
                        .collect();
                    let _ = writeln!(
                        out,
                        "      \"{}.{name}\": {{ mode: \"{mode}\", payload: {payload},",
                        ext.name
                    );
                    let _ = writeln!(out, "        replies: {{ {} }} }},", results.join(", "));
                }
            }
        }
    }
    let _ = writeln!(out, "    }},");
    let rules = prog
        .contract
        .iter()
        .flat_map(|c| &c.items)
        .filter_map(|item| match item {
            ContractItem::Enforce(rule) => Some(rule),
            _ => None,
        })
        .collect::<Vec<_>>();
    if !rules.is_empty() {
        let _ = writeln!(out, "    rules: [");
        for rule in rules {
            let sig = rule.signature(prog).expect("checked boundary rule");
            let op = format!("{}.{}", rule.ext, rule.operation);
            let _ = writeln!(
                out,
                "      {{ name: {:?}, line: {}, operation: {op:?},",
                rule.name, rule.line
            );
            if let Some(tag) = &rule.reply {
                let _ = writeln!(out, "        reply: {tag:?},");
            }
            if let Some(source) = &rule.source {
                let _ = writeln!(out, "        from: {:?},", source.operation);
                let _ = writeln!(out, "        test($ctx, $request, $answer, $queue) {{");
                let ty = ts_type(rule.queued_type(prog).expect("checked local call"));
                let _ = writeln!(
                    out,
                    "          const {} = $queue!.head as {ty};",
                    super::local_ident(&source.head)
                );
                if let Some(tail) = &source.tail {
                    let _ = writeln!(
                        out,
                        "          const {} = $queue!.tail as Option<{ty}>;",
                        super::local_ident(tail)
                    );
                }
            } else {
                let _ = writeln!(out, "        test($ctx, $request, $answer) {{");
            }
            for arg in &machine.params {
                let name = to_camel(&arg.name);
                let _ = writeln!(
                    out,
                    "          const {} = ($ctx as {}Context).{name};",
                    super::local_ident(&arg.name),
                    machine.name
                );
            }
            for (binding, param) in rule.bindings.iter().zip(&sig.request) {
                let bind = super::local_ident(binding);
                let ty = ts_type(&param.ty);
                if sig.local {
                    let _ = writeln!(out, "          const {bind} = $request as {ty};");
                } else {
                    let field = to_camel(&param.name);
                    let _ = writeln!(
                        out,
                        "          const {bind} = ($request as {{ {field}: {ty} }}).{field};"
                    );
                }
            }
            if let Some(answer) = sig.answer {
                let ty = super::variant_payload_ts(answer).unwrap();
                let bind = super::local_ident(rule.bindings.last().unwrap());
                let _ = writeln!(out, "          const {bind} = $answer as {ty};");
            }
            let _ = writeln!(
                out,
                "          return {};",
                super::emit_expr(&rule.predicate, sealed)
            );
            let _ = writeln!(out, "        }} }},");
        }
        let _ = writeln!(out, "    ],");
    }
    let _ = writeln!(out, "  }}),\n");
}
