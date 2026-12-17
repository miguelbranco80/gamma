//! A lexical check independent of the scalar observation hints. Keep the
//! original call, argument order and local bindings. Never evaluate an
//! expression here. Unsupported syntax has no translation.
use crate::{
    ast::{Expr, Program},
    json::{string, strings},
};

fn term(e: &Expr) -> Option<String> {
    project(e, false)
}

pub(super) fn project(e: &Expr, full: bool) -> Option<String> {
    let term = |e: &Expr| project(e, full);
    Some(match e {
        Expr::IntLit(n, _) if n.unsigned_abs() <= 9_007_199_254_740_991 => n.to_string(),
        Expr::BoolLit(b, _) => b.to_string(),
        Expr::StrLit(s, _) => string(s),
        Expr::Ident { name, .. } => format!(r#"["var",{}]"#, string(name)),
        Expr::Field { base, field, .. } => {
            format!(r#"["get",{},{}]"#, term(base)?, string(field))
        }
        Expr::RecordLit { fields, .. } => {
            let xs = fields
                .iter()
                .map(|(k, v)| Some(format!("[{},{}]", string(k), term(v)?)))
                .collect::<Option<Vec<_>>>()?;
            format!(r#"["record",[{}]]"#, xs.join(","))
        }
        Expr::If {
            cond,
            then_expr,
            else_expr,
            ..
        } => format!(
            r#"["ite",{},{},{}]"#,
            term(cond)?,
            term(then_expr)?,
            term(else_expr)?
        ),
        Expr::Block { lets, tail, .. } => {
            let xs = lets
                .iter()
                .map(|b| Some(format!("[{},{}]", string(&b.name), term(&b.value)?)))
                .collect::<Option<Vec<_>>>()?;
            format!(r#"["let",[{}],{}]"#, xs.join(","), term(tail)?)
        }
        Expr::Call {
            module: None,
            callee,
            args,
            ..
        } => {
            let args = args.iter().map(term).collect::<Option<Vec<_>>>()?;
            format!(r#"["call",{},[{}]]"#, string(callee), args.join(","))
        }
        Expr::UnaryOp { op, expr, .. } if op == "!" => {
            format!(r#"["not",{}]"#, term(expr)?)
        }
        Expr::BinOp { op, lhs, rhs, .. } => {
            let op = match op.as_str() {
                "==" => "=",
                "!=" => "distinct",
                "&&" => "and",
                "||" => "or",
                op @ ("+" | "-" | "*" | "/" | "<" | ">" | "<=" | ">=") => op,
                _ => return None,
            };
            format!(r#"["{op}",{},{}]"#, term(lhs)?, term(rhs)?)
        }
        _ if full => super::view_reads::additional(e)?,
        _ => return None,
    })
}

pub(super) fn read(p: &Program) -> String {
    let mut arms = vec![];
    for v in &p.views {
        for a in &v.arms {
            let Some(body) = term(&a.value) else { continue };
            let binding = a.binding.as_deref().map_or_else(|| "null".into(), string);
            arms.push(format!(
                r#"{{"view":{},"state":{},"line":{},"binding":{binding},"body":{body}}}"#,
                string(&v.name),
                string(&a.tag),
                a.line
            ));
        }
    }
    if arms.is_empty() {
        return String::new();
    }
    let mut functions = vec![];
    for f in &p.functions {
        let Some(body) = term(&f.body) else { continue };
        let params = f.params.iter().map(|p| p.name.clone()).collect::<Vec<_>>();
        functions.push(format!(
            r#"{{"name":{},"line":{},"params":[{}],"body":{body}}}"#,
            string(&f.name),
            f.line,
            strings(&params)
        ));
    }
    format!(
        r#""viewExpressions":{{"arms":[{}],"functions":[{}]}},"#,
        arms.join(","),
        functions.join(",")
    )
}
