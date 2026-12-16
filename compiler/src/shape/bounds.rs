//! Match integer intervals only on checked comparison copies. Wire types,
//! generated assertions (including their error text) and migrations retain
//! their original definitions.
use crate::ast::*;
use std::{borrow::Cow, collections::BTreeSet};

const MAX: i64 = 9_007_199_254_740_991;

// Both integer assertions test the primitive domain before the predicate.
// Accept only total, order-based tests. In particular, never evaluate or
// discard a helper call, an arithmetic expression or a short-circuit trap.
fn interval(base: &TypeRef, guard: &Expr) -> Option<(i64, i64)> {
    fn literal(e: &Expr) -> Option<i64> {
        match e {
            Expr::IntLit(n, _) if (0..=MAX).contains(n) => Some(*n),
            Expr::UnaryOp { op, expr, .. } if op == "-" => match **expr {
                Expr::IntLit(n, _) if (0..=MAX).contains(&n) => Some(-n),
                _ => None,
            },
            _ => None,
        }
    }
    let mut lo = match (base.name.as_str(), base.args.as_slice()) {
        ("Int", []) => -MAX,
        ("Nat", []) => 0,
        _ => return None,
    };
    let mut hi = MAX;
    let mut pending = vec![guard];
    while let Some(e) = pending.pop() {
        let Expr::BinOp { op, lhs, rhs, .. } = e else {
            return None;
        };
        if op == "&&" {
            pending.extend([&**lhs, &**rhs]);
            continue;
        }
        let (n, reversed) = match (&**lhs, &**rhs) {
            (Expr::Ident { name, .. }, x) if name == "self" => (literal(x)?, false),
            (x, Expr::Ident { name, .. }) if name == "self" => (literal(x)?, true),
            _ => return None,
        };
        // The safe integer endpoints leave room for both adjustments.
        match (op.as_str(), reversed) {
            (">", false) | ("<", true) => lo = lo.max(n + 1),
            (">=", false) | ("<=", true) => lo = lo.max(n),
            ("<", false) | (">", true) => hi = hi.min(n - 1),
            ("<=", false) | (">=", true) => hi = hi.min(n),
            _ => return None,
        }
    }
    (lo <= hi).then_some((lo, hi))
}

pub(crate) fn standalone(p: &Program) -> bool {
    p.version == 1
        && p.state_versions.len() == 1
        && p.migrations.is_empty()
        && p.imported_modules.is_empty()
}

pub(crate) fn aligned<'a>(a: &Program, b: &'a Program) -> (Cow<'a, Program>, Vec<String>) {
    let mut candidate = Cow::Borrowed(b);
    let mut names = vec![];
    if !standalone(a) || !standalone(b) {
        return (candidate, names);
    }
    let code = |e: &Expr| crate::codegen_ts::emit_expr(e, &BTreeSet::new());
    for (i, (old, new)) in a.types.iter().zip(&b.types).enumerate() {
        let (
            TypeDecl::Alias {
                name,
                base,
                refinement: Some(left),
                ..
            },
            TypeDecl::Alias {
                name: other,
                base: ty,
                refinement: Some(right),
                ..
            },
        ) = (old, new)
        else {
            continue;
        };
        if name == other
            && base.name == ty.name
            && interval(base, left).is_some_and(|range| Some(range) == interval(ty, right))
            && code(left) != code(right)
        {
            // Both declarations are aliases with the same name and exact
            // primitive base. Only the test and source locations can differ.
            candidate.to_mut().types[i] = old.clone();
            names.push(name.clone());
        }
    }
    (candidate, names)
}
