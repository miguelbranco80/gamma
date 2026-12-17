//! Keep a binding while any read of the same spelling remains. Counting
//! a shadowed read as well can cost a rewrite, but cannot erase the value
//! of an outer binding still needed in a branch.
use crate::ast::*;

pub(super) fn remaining(name: &str, stmts: &[Stmt], tail: &Transition) -> bool {
    if statements(name, stmts) {
        return true;
    }
    let block = |b: &Block| remaining(name, &b.stmts, &b.tail);
    match tail {
        Transition::Enter { payload, .. } | Transition::Stay { payload, .. } => data(name, payload),
        Transition::If {
            cond,
            then_block,
            else_block,
            ..
        } => read(name, cond) || block(then_block) || block(else_block),
        Transition::Match {
            scrutinee, arms, ..
        } => read(name, scrutinee) || arms.iter().any(|a| block(&a.block)),
    }
}

fn statements(name: &str, stmts: &[Stmt]) -> bool {
    stmts.iter().any(|s| match s {
        Stmt::Reply { subject, value, .. } => read(name, subject) || read(name, value),
        Stmt::Let { value, .. } => read(name, value),
        Stmt::Emit { args, .. } | Stmt::Send { args, .. } => {
            args.iter().any(|(_, e)| read(name, e))
        }
        Stmt::Cancel { attempt_expr, .. } => read(name, attempt_expr),
        Stmt::Close { target, .. } => read(name, target),
        Stmt::IfLet {
            scrutinee,
            then_stmts,
            else_stmts,
            ..
        } => read(name, scrutinee) || statements(name, then_stmts) || statements(name, else_stmts),
    })
}

fn data(name: &str, payload: &TransitionPayload) -> bool {
    match payload {
        TransitionPayload::Unit => false,
        TransitionPayload::Expr(e) => read(name, e),
        TransitionPayload::Fields(fields) => fields.iter().any(|(_, e)| read(name, e)),
    }
}

pub(super) fn read(name: &str, expr: &Expr) -> bool {
    let used = |e: &Expr| read(name, e);
    match expr {
        Expr::Ident { name: id, .. } => name == id,
        Expr::IntLit(..) | Expr::BoolLit(..) | Expr::StrLit(..) => false,
        Expr::Field { base, .. } => used(base),
        Expr::RecordLit { fields, .. } => fields.iter().any(|(_, e)| used(e)),
        Expr::RecordWith { base, updates, .. } => {
            used(base) || updates.iter().any(|(_, e)| used(e))
        }
        Expr::Variant { payload, .. } => data(name, payload),
        Expr::Match {
            scrutinee, arms, ..
        } => used(scrutinee) || arms.iter().any(|a| used(&a.body)),
        Expr::If {
            cond,
            then_expr,
            else_expr,
            ..
        } => used(cond) || used(then_expr) || used(else_expr),
        Expr::Block { lets, tail, .. } => lets.iter().any(|v| used(&v.value)) || used(tail),
        Expr::UnaryOp { expr, .. } => used(expr),
        Expr::BinOp { lhs, rhs, .. } => used(lhs) || used(rhs),
        Expr::Call { args, .. } => args.iter().any(used),
        Expr::SendExpr { args, .. } => args.iter().any(|(_, e)| used(e)),
    }
}
