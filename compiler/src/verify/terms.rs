//! Expression trees for the proof consumer. Preserve the operands and
//! their order. Reject constructs we cannot represent before generating
//! any evidence. No executable helper is replaced by a guessed value.
use crate::ast::{CommitCheck, Expr, FnDecl, FnLet, LocalStep};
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
        Call {
            module: None,
            callee,
            args,
            ..
        } => match (callee.as_str(), args.as_slice()) {
            ("$sorted", [xs]) => format!(r#""sorted",{}"#, expression(xs)?),
            ("$index", [xs, i]) => format!(r#""index",{},{}"#, expression(xs)?, expression(i)?),
            ("$forall", [Ident { name, .. }, lo, hi, test]) => format!(
                r#""forall",{},{},{},{}"#,
                string(name),
                expression(lo)?,
                expression(hi)?,
                expression(test)?
            ),
            _ => return Err(format!("unsupported call at line {line}")),
        },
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

fn array<T>(items: &[T], encode: impl Fn(&T) -> Result<String, String>) -> Result<String, String> {
    let rows = items.iter().map(encode).collect::<Result<Vec<_>, _>>()?;
    Ok(format!("[{}]", rows.join(",")))
}

fn binding(kind: &str, value: &FnLet) -> Result<String, String> {
    Ok(format!(
        r#"{{"kind":"{kind}","name":{},"value":{}}}"#,
        string(&value.name),
        expression(&value.value)?
    ))
}

fn step(s: &LocalStep) -> Result<String, String> {
    match s {
        LocalStep::Let(l) => binding("let", l),
        LocalStep::Assign(l) => binding("assign", l),
        LocalStep::If { condition, yes, no } => Ok(format!(
            r#"{{"kind":"if","condition":{},"yes":{},"no":{}}}"#,
            expression(condition)?,
            array(yes, step)?,
            array(no, step)?
        )),
    }
}

pub(super) fn loops(functions: &[FnDecl]) -> Result<String, String> {
    array(functions, |f| {
        let it = f.iteration.as_ref().ok_or("expected a loop")?;
        let params = array(&f.params, |p| {
            let ty = &p.ty;
            let element = ty
                .args
                .first()
                .map(|t| string(&t.name))
                .unwrap_or_else(|| "null".into());
            Ok(format!(
                r#"{{"name":{},"type":{},"element":{element}}}"#,
                string(&p.name),
                string(&ty.name)
            ))
        })?;
        Ok(format!(
            concat!(
                r#"{{"name":{},"line":{},"params":{},"resultType":{},"requires":{},"ensures":{},"#,
                r#""initial":{},"condition":{},"invariants":{},"decreases":{},"steps":{},"result":{}}}"#
            ),
            string(&f.name),
            f.line,
            params,
            string(&f.ret_ty.name),
            array(&it.requires, expression)?,
            array(&it.ensures, expression)?,
            array(&it.initial, |l| binding("var", l))?,
            expression(&it.condition)?,
            array(&it.invariants, expression)?,
            expression(&it.decreases)?,
            array(&it.steps, step)?,
            expression(&f.body)?
        ))
    })
}
