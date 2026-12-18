//! Whole-read inventory. Keep every arm, including an explicit null for
//! unsupported syntax. Arguments and results are separate checked boundaries.
use crate::{
    ast::{Expr, Program, TransitionPayload, TypeRef},
    json::string,
};

fn term(e: &Expr) -> Option<String> {
    super::view_expressions::project(e, true)
}

fn binding(name: Option<&str>) -> String {
    name.map_or_else(|| "null".into(), string)
}

fn shape(t: &TypeRef) -> String {
    if t.args.is_empty() {
        return string(&t.name);
    }
    let args = t.args.iter().map(shape).collect::<Vec<_>>().join(",");
    format!("[{},{args}]", string(&t.name))
}

pub(super) fn additional(e: &Expr) -> Option<String> {
    match e {
        Expr::Variant { tag, payload, .. } => {
            let tag = string(tag);
            let value = match payload {
                TransitionPayload::Unit => return Some(format!(r#"["variant",{tag}]"#)),
                TransitionPayload::Expr(x) => term(x)?,
                TransitionPayload::Fields(fields) => {
                    let pairs = fields
                        .iter()
                        .map(|(k, v)| Some(format!("[{},{}]", string(k), term(v)?)))
                        .collect::<Option<Vec<_>>>()?;
                    format!(r#"["record",[{}]]"#, pairs.join(","))
                }
            };
            Some(format!(r#"["variant",{tag},{value}]"#))
        }
        Expr::Match {
            scrutinee, arms, ..
        } => {
            let cases = arms
                .iter()
                .map(|a| {
                    Some(format!(
                        "[{},{},{}]",
                        string(&a.tag),
                        binding(a.binding.as_deref()),
                        term(&a.body)?
                    ))
                })
                .collect::<Option<Vec<_>>>()?;
            Some(format!(
                r#"["match",{},[{}]]"#,
                term(scrutinee)?,
                cases.join(",")
            ))
        }
        _ => None,
    }
}

pub(super) fn read(p: &Program) -> String {
    if p.views.is_empty() {
        return String::new();
    }
    let body = |e: &Expr| term(e).unwrap_or_else(|| "null".into());
    let mut views = Vec::new();
    for v in &p.views {
        let arms = v
            .arms
            .iter()
            .map(|a| {
                format!(
                    r#"{{"state":{},"line":{},"binding":{},"body":{},"source":{}}}"#,
                    string(&a.tag),
                    a.line,
                    binding(a.binding.as_deref()),
                    body(&a.value),
                    crate::decision::guards::views::source(p, v, a)
                        .unwrap_or_else(|| "null".into())
                )
            })
            .collect::<Vec<_>>();
        views.push(format!(
            r#"{{"view":{},"result":{},"arms":[{}]}}"#,
            string(&v.name),
            shape(&v.result),
            arms.join(",")
        ));
    }
    let functions = p
        .functions
        .iter()
        .map(|f| {
            let args = f
                .params
                .iter()
                .map(|x| format!("[{},{}]", string(&x.name), shape(&x.ty)))
                .collect::<Vec<_>>();
            format!(
                r#"{{"name":{},"params":[{}],"result":{},"body":{}}}"#,
                string(&f.name),
                args.join(","),
                shape(&f.ret_ty),
                body(&f.body)
            )
        })
        .collect::<Vec<_>>();
    format!(
        r#""viewReads":{{"views":[{}],"functions":[{}]}},"#,
        views.join(","),
        functions.join(",")
    )
}
