//! Expression trees for the proof consumer. Preserve the operands and
//! their order. Reject constructs we cannot represent before generating
//! any evidence. No executable helper is replaced by a guessed value.
use crate::ast::{CommitCheck, Expr};
use crate::json::string;

pub(crate) fn expression(e: &Expr) -> Result<String, String> {
    use Expr::*;
    let line = e.line();
    let term = match e {
        Ident { name, .. } => format!(r#""name",{}"#, string(name)),
        Field { base, field, .. } => format!(r#""field",{},{}"#, expression(base)?, string(field)),
        IntLit(n, _) => format!(r#""int","{n}""#),
        BoolLit(b, _) => format!(r#""bool",{b}"#),
        StrLit(s, _) => format!(r#""text",{}"#, string(s)),
        If {
            cond,
            then_expr,
            else_expr,
            ..
        } => format!(
            r#""if",{},{},{}"#,
            expression(cond)?,
            expression(then_expr)?,
            expression(else_expr)?
        ),
        UnaryOp { op, expr, .. } => format!(r#""unary",{},{}"#, string(op), expression(expr)?),
        BinOp { op, lhs, rhs, .. } => format!(
            r#""binary",{},{},{}"#,
            string(op),
            expression(lhs)?,
            expression(rhs)?
        ),
        Block { lets, tail, .. } => {
            let definitions = lets
                .iter()
                .map(|l| Ok(format!("[{},{}]", string(&l.name), expression(&l.value)?)))
                .collect::<Result<Vec<_>, String>>()?;
            format!(r#""let",[{}],{}"#, definitions.join(","), expression(tail)?)
        }
        _ => return Err(format!("unsupported check expression at line {line}")),
    };
    Ok(format!("[{line},{term}]"))
}

pub(super) fn commits(items: &[CommitCheck]) -> Result<String, String> {
    let name = |value: &Option<String>| {
        value
            .as_deref()
            .map(string)
            .unwrap_or_else(|| "null".into())
    };
    let rows = items
        .iter()
        .map(|c| {
            Ok(format!(
                r#"{{"name":{},"line":{},"from":{},"event":{},"to":{},"expr":{}}}"#,
                string(&c.name),
                c.line,
                name(&c.from),
                name(&c.event),
                string(&c.to),
                expression(&c.condition)?
            ))
        })
        .collect::<Result<Vec<_>, String>>()?;
    Ok(format!("[{}]", rows.join(",")))
}
