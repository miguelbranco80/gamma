//! The storage protocol checks the primitive and *every* refinement
//! along a chain of scalar aliases. Preserve that distinction between
//! arbitrary primitive inputs and a value admitted by the protocol.
//! Replacement and guard equivalence retain their own, narrower domains.
use super::{and, Check, Kind, Query, Value};
use crate::ast::{Expr, Program, TypeDecl};

struct Chain<'a> {
    base: &'a str,
    predicates: Vec<(&'a Program, &'a Expr)>,
}

fn chain<'a>(mut p: &'a Program, mut name: &'a str) -> Option<Chain<'a>> {
    let mut predicates = vec![];
    for _ in 0..=12 {
        if matches!(
            name,
            "String" | "Int" | "Nat" | "Bool" | "Instant" | "Duration" | "AttemptId"
        ) {
            return Some(Chain {
                base: name,
                predicates,
            });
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
