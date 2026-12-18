//! Original assignments and argument order for the independent scalar check.
//! Never recover a call's parameters from the lowered decision.
use super::{expression, string, Inputs};
use crate::ast::*;

pub(super) fn record(fields: &[(String, Expr)]) -> String {
    let fields = fields
        .iter()
        .map(|(name, value)| format!("[{},{}]", string(name), term(value)))
        .collect::<Vec<_>>();
    format!(r#"["record",[{}]]"#, fields.join(","))
}

// A missing expression leaves the affected assignment path open.
fn term(e: &Expr) -> String {
    expression(e).unwrap_or_else(|| "null".into())
}

pub(super) fn saved(payload: &TransitionPayload) -> String {
    match payload {
        TransitionPayload::Unit => "null".into(),
        TransitionPayload::Expr(e) => term(e),
        TransitionPayload::Fields(fs) => record(fs),
    }
}

fn name(value: &Option<String>) -> String {
    value
        .as_deref()
        .map(string)
        .unwrap_or_else(|| "null".into())
}

// Keep statements in lexical order. Borrowed names never escape an arm.
// An unknown expression still hides a previous use of the same name.
pub(super) fn steps(p: &Program, block: &[Stmt]) -> String {
    let mut actions = Vec::new();
    for stmt in block {
        actions.push(match stmt {
            Stmt::Let {
                name,
                annotation,
                value,
                ..
            } => {
                let mut decl = String::new();
                if let Some(ty) = annotation {
                    let mut fields = Inputs::default();
                    decl = if fields.scalar(p, "local", ty, 0, &mut vec![]).is_some() {
                        format!(r#","type":[{}]"#, fields.declarations.join(","))
                    } else {
                        r#","type":null"#.into()
                    };
                }
                format!(
                    r#"{{"let":{},"value":{}{decl}}}"#,
                    string(name),
                    term(value)
                )
            }
            Stmt::Send {
                external,
                op,
                args,
                line,
                ..
            }
            | Stmt::Emit {
                external,
                op,
                args,
                line,
            } => {
                let args = args
                    .iter()
                    .map(|(label, expr)| format!("[{},{}]", name(label), term(expr)))
                    .collect::<Vec<_>>();
                let operation = string(&format!("{external}.{op}"));
                let action = if let Stmt::Send { bind, .. } = stmt {
                    format!(r#""bind":{}"#, name(bind))
                } else {
                    r#""emit":true"#.into()
                };
                format!(
                    r#"{{{action},"operation":{operation},"line":{line},"args":[{}]}}"#,
                    args.join(",")
                )
            }
            Stmt::Reply {
                external,
                op,
                subject,
                value,
                ..
            } => {
                let key = string(&format!("{external}.{op}"));
                format!(
                    r#"{{"reply":{key},"evaluate":[{},{}]}}"#,
                    term(subject),
                    term(value)
                )
            }
            Stmt::Close { target, .. } => format!(r#"{{"evaluate":[{}]}}"#, term(target)),
            Stmt::Cancel { attempt_expr, .. } => {
                format!(r#"{{"evaluate":[{}]}}"#, term(attempt_expr))
            }
            Stmt::IfLet {
                tag,
                binding,
                scrutinee,
                then_stmts,
                else_stmts,
                line,
            } => format!(
                r#"{{"borrow":{},"bind":{},"subject":{},"yes":{},"no":{},"line":{line}}}"#,
                string(tag),
                name(binding),
                term(scrutinee),
                steps(p, then_stmts),
                steps(p, else_stmts)
            ),
        });
    }
    format!("[{}]", actions.join(","))
}

// Use the declaration as the expected result type for a constructor.
// Keep both the declaration order and the names for mixed calls.
pub(super) fn schemas(p: &Program) -> String {
    let mut states = Vec::new();
    if let Some(v) = p.state_versions.iter().find(|v| v.version == p.version) {
        for s in &v.states {
            let mut fields = Inputs::default();
            if fields.payload(p, "saved", &s.payload).is_some() {
                states.push(format!(
                    "[{},[{}]]",
                    string(&s.tag),
                    fields.declarations.join(",")
                ));
            }
        }
    }
    let immediately_checked = std::iter::once(p)
        .chain(&p.imported_modules)
        .flat_map(|module| &module.types)
        .filter_map(|ty| match ty {
            TypeDecl::Alias {
                name,
                refinement: Some(_),
                ..
            } => Some(name),
            _ => None,
        })
        .collect::<std::collections::BTreeSet<_>>();
    let mut sends = Vec::new();
    for ext in &p.externals {
        for op in &ext.ops {
            let (name, params, kind) = match op {
                ExternalOp::Send {
                    name,
                    params,
                    local,
                    readonly,
                    ..
                } => (
                    name,
                    params,
                    if *local {
                        "local"
                    } else if *readonly {
                        "read"
                    } else {
                        "write"
                    },
                ),
                ExternalOp::Emit { name, params, .. } => (name, params, "emit"),
            };
            let key = string(&format!("{}.{name}", ext.name));
            let mut fields = Inputs::default();
            if fields.fields(p, "sent", params, 0).is_none() {
                continue;
            }
            let names = params.iter().map(|f| string(&f.name)).collect::<Vec<_>>();
            // A directly refined parameter is asserted while constructing
            // the argument. Indirect and nested constraints are checked
            // by the store only after the decision has selected its exit.
            let immediate = params
                .iter()
                .filter(|f| immediately_checked.contains(&f.ty.name))
                .map(|f| string(&f.name))
                .collect::<Vec<_>>();
            // A local reply checks both the original subject and its
            // evidence. Keep those constraints out of branch selection.
            let mut reply = String::new();
            if let ExternalOp::Send {
                local: true,
                replies,
                ..
            } = op
            {
                let mut answer = Inputs::default();
                if let [r] = replies.as_slice() {
                    if answer.payload(p, "reply", &r.payload).is_some() {
                        reply = format!(r#","reply":[{}]"#, answer.declarations.join(","));
                    }
                }
            }
            sends.push(format!(
                r#"[{key},{{"names":[{}],"kind":"{kind}","fields":[{}],"immediate":[{}]{reply}}}]"#,
                names.join(","),
                fields.declarations.join(","),
                immediate.join(",")
            ));
        }
    }
    format!(
        r#"{{"saved":[{}],"sent":[{}]}}"#,
        states.join(","),
        sends.join(",")
    )
}
