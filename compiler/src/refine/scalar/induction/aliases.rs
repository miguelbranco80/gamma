//! The storage protocol checks the primitive and *every* refinement
//! along a chain of aliases. Preserve that distinction between
//! arbitrary primitive inputs and a value admitted by the protocol.
//! Replacement and guard equivalence retain their own input domains.
use super::{and, copy, Check, Env, Kind, Query, Value};
use crate::ast::{Expr, FieldDecl, Program, TypeDecl};

pub(super) struct Chain<'a, T> {
    pub(super) base: T,
    predicates: Vec<(&'a Program, &'a Expr)>,
}

fn follow<'a, T>(
    mut p: &'a Program,
    mut name: &'a str,
    resolve: impl Fn(&'a Program, &'a str) -> Option<T>,
) -> Option<Chain<'a, T>> {
    let mut predicates = vec![];
    for _ in 0..=12 {
        if let Some(base) = resolve(p, name) {
            return Some(Chain { base, predicates });
        }
        let mut aliases = std::iter::once(p)
            .chain(&p.imported_modules)
            .flat_map(|m| m.types.iter().map(move |d| (m, d)))
            .filter_map(|(m, d)| match d {
                TypeDecl::Alias {
                    name: n,
                    base,
                    refinement,
                    ..
                } if n == name && base.args.is_empty() => Some((m, base, refinement)),
                _ => None,
            });
        let (Some((owner, underlying, rule)), None) = (aliases.next(), aliases.next()) else {
            return None;
        };
        if let Some(pred) = rule {
            predicates.push((owner, pred));
        }
        name = &underlying.name;
        p = owner;
    }
    None
}

fn chain<'a>(p: &'a Program, name: &'a str) -> Option<Chain<'a, &'a str>> {
    follow(p, name, |_, n| {
        matches!(
            n,
            "String" | "Int" | "Nat" | "Bool" | "Instant" | "Duration" | "AttemptId"
        )
        .then_some(n)
    })
}

pub(super) type Record<'a> = Chain<'a, &'a [FieldDecl]>;

pub(super) fn record<'a>(p: &'a Program, name: &'a str) -> Option<Record<'a>> {
    follow(p, name, |owner, n| match super::declaration(owner, n)? {
        TypeDecl::Record { name, fields, .. } if name == n => Some(fields.as_slice()),
        _ => None,
    })
}

// A predicate sees the final members under self, never caller bindings.
// Keep the scalar predicate fragment, adding direct field projections.
fn simple(e: &Expr) -> bool {
    match e {
        Expr::Field { base, .. } => matches!(&**base, Expr::Ident { name, .. } if name == "self"),
        Expr::Ident { .. } => false,
        Expr::UnaryOp { op, expr, .. } if op == "!" => simple(expr),
        Expr::BinOp { op, lhs, rhs, .. } => {
            matches!(
                op.as_str(),
                "&&" | "||" | "==" | "!=" | "<" | ">" | "<=" | ">="
            ) && simple(lhs)
                && simple(rhs)
        }
        _ => super::super::predicate(e),
    }
}

impl Record<'_> {
    pub(super) fn refined(&self) -> bool {
        !self.predicates.is_empty()
    }

    pub(super) fn check(&self, q: &mut Query, fields: &Env, key: &str) -> Option<String> {
        if self.predicates.iter().any(|(_, pred)| !simple(pred)) {
            return None;
        }
        self.admission(q, fields, key)
    }

    // Exact input checks may follow scalar helpers. Keep any failed
    // evaluation in the admission test, including eager call arguments.
    pub(super) fn admission(&self, q: &mut Query, fields: &Env, key: &str) -> Option<String> {
        let local = copy(fields, key, "self");
        let mut checks = vec![];
        for (owner, pred) in self.predicates.iter().rev() {
            let test = q.expr(owner, &local, pred, 0).ok()?;
            if test.kind != Kind::Boolean {
                return None;
            }
            checks.extend([test.ok, test.term]);
        }
        Some(and(&checks))
    }
}

pub(super) fn base<'a>(p: &'a Program, name: &'a str) -> &'a str {
    chain(p, name).map_or(name, |c| c.base)
}

pub(super) fn kind(p: &Program, name: &str) -> Check<Kind> {
    let c = chain(p, name).ok_or_else(|| format!("Unsupported scalar type {name}"))?;
    super::super::kind(p, c.base)
}

pub(super) fn narrow(p: &Program, name: &str) -> bool {
    chain(p, name).is_some_and(|c| {
        !c.predicates.is_empty() || matches!(c.base, "Nat" | "Duration" | "AttemptId")
    })
}

impl Query {
    pub(super) fn admitted(&mut self, p: &Program, name: &str, v: &Value) -> Check<String> {
        if super::super::kind(p, name).is_ok() {
            return self.domain(p, name, v);
        }
        let c = chain(p, name).ok_or_else(|| format!("Unsupported scalar type {name}"))?;
        let mut tests = vec![self.domain(p, c.base, v)?];
        for (owner, pred) in c.predicates.into_iter().rev() {
            tests.extend(self.refinement(owner, pred, v, 0)?);
        }
        Ok(and(&tests))
    }
}
