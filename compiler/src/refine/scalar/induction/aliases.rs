//! The storage protocol checks the primitive and *every* refinement
//! along a chain of aliases. Preserve that distinction between
//! arbitrary primitive inputs and a value admitted by the protocol.
//! Replacement and guard equivalence retain their own input domains.
use super::{and, copy, Check, Env, Kind, Query, Value};
use crate::ast::{Expr, FieldDecl, Program, TypeDecl, TypeRef};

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

// A plain alias can name an Option or Result. Resolve its complete
// argument list before projecting the tag and payloads. A refinement on
// the sum itself would need its own admission test, so leave it opaque.
pub(super) fn generic<'a>(p: &'a Program, ty: &'a TypeRef) -> Option<&'a TypeRef> {
    let mut current = ty;
    for _ in 0..=12 {
        match (current.name.as_str(), current.args.as_slice()) {
            ("Option", [_]) | ("Result", [_, _]) => return Some(current),
            ("Int" | "Nat" | "Instant" | "Duration" | "String" | "Bool" | "AttemptId", _) => {
                return None
            }
            (_, []) => {}
            _ => return None,
        }
        let mut definitions = std::iter::once(p)
            .chain(&p.imported_modules)
            .flat_map(|m| &m.types)
            .filter(|d| match d {
                TypeDecl::Record { name, .. }
                | TypeDecl::Enum { name, .. }
                | TypeDecl::Alias { name, .. } => name == &current.name,
            });
        let (
            Some(TypeDecl::Alias {
                base,
                refinement: None,
                ..
            }),
            None,
        ) = (definitions.next(), definitions.next())
        else {
            return None;
        };
        current = base;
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
    let Chain { base, predicates } = record_type(p, name)?;
    let TypeDecl::Record { fields, .. } = base else {
        return None;
    };
    Some(Chain {
        base: fields,
        predicates,
    })
}

// Complete value comparisons need the declaration as well as its
// members so ownership restrictions survive intervening aliases.
pub(super) fn record_type<'a>(p: &'a Program, name: &'a str) -> Option<Chain<'a, &'a TypeDecl>> {
    follow(p, name, |owner, n| match super::declaration(owner, n)? {
        decl @ TypeDecl::Record { name, .. } if name == n => Some(decl),
        _ => None,
    })
}

// A predicate sees the final members under self, never caller bindings.
// Direct projections and arithmetic use the scalar evaluator below.
// Require its safety condition as well as the predicate. A throwing
// subtraction or division cannot admit a record.
fn simple(e: &Expr) -> bool {
    match e {
        Expr::Field { base, .. } => matches!(&**base, Expr::Ident { name, .. } if name == "self"),
        Expr::Ident { .. } => false,
        Expr::UnaryOp { op, expr, .. } if op == "!" || op == "-" => simple(expr),
        Expr::BinOp { op, lhs, rhs, .. } => {
            matches!(
                op.as_str(),
                "&&" | "||" | "==" | "!=" | "<" | ">" | "<=" | ">=" | "+" | "-" | "*" | "/"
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

#[cfg(test)]
mod tests {
    use super::super::{shape, SLOT_LIMIT};
    use crate::parser::Parser;

    #[test]
    fn a_plain_imported_alias_exposes_both_tags_and_active_input_fields() {
        let mut app =
            Parser::parse_source("module App\nversion 1\ntype Claim = Gate\nevent { Ask(Claim) }")
                .unwrap();
        let lib = Parser::parse_source(
            "module Types\nversion 1\ntype Ticket = Option<Int>\ntype Gate = Result<Ticket, String>"
        ).unwrap();
        app.imported_modules.push(lib);
        let slots = shape(&app, "input", &app.events[0].payload);
        assert_eq!(slots["input.#isOk"], "Bool");
        assert_eq!(slots["input.#Ok.#isSome"], "Bool");
        assert_eq!(slots["input.#Ok.#Some"], "Int");
        assert_eq!(slots["input.#Err"], "String");
        let other =
            Parser::parse_source("module Other\nversion 1\ntype Gate = Option<Bool>").unwrap();
        app.imported_modules.push(other);
        assert!(shape(&app, "input", &app.events[0].payload).is_empty());
    }

    #[test]
    fn opaque_sums_and_unsupported_aliases_never_turn_into_plain_tags() {
        for declarations in [
            "type X = Option<Int> where match self { Some(n) => n > 0 None => false }",
            "type X = List<Int>",
            "type X = Y\ntype Y = X",
        ] {
            let app = Parser::parse_source(&format!(
                "module App\nversion 1\n{declarations}\nevent {{ Ask(X) }}"
            ))
            .unwrap();
            assert!(shape(&app, "input", &app.events[0].payload).is_empty());
        }
    }

    #[test]
    fn a_revisited_parent_tag_uses_no_extra_slots() {
        let fields = (0..SLOT_LIMIT - 5)
            .map(|i| format!("v{i}: Nat"))
            .collect::<Vec<_>>()
            .join(", ");
        let app = Parser::parse_source(&format!(
            "module App\nversion 1\ntype Alias = Option<Int>\ntype Choice = East(Alias) | North | West\n\
            event {{ Ask {{ pick: Choice, {fields} }} }}"
        ))
        .unwrap();
        let slots = shape(&app, "input", &app.events[0].payload);
        assert_eq!(slots.len(), SLOT_LIMIT);
        assert_eq!(slots["input.pick.#as_East.#isSome"], "Bool");
        assert_eq!(slots["input.pick.#as_East.#Some"], "Int");
    }

    #[test]
    fn wide_aliases_only_fill_spare_capacity() {
        let fields = (0..SLOT_LIMIT)
            .map(|i| format!("v{i}: Nat"))
            .collect::<Vec<_>>()
            .join(", ");
        let app = Parser::parse_source(&format!(
            "module App\nversion 1\ntype Wide {{ {fields} }}\ntype Alias = Option<Wide>\n\
            type Level = Low | High\nevent {{ Ask {{ first: Alias, keep: Int, flag: Level }} }}"
        ))
        .unwrap();
        let slots = shape(&app, "input", &app.events[0].payload);
        assert_eq!(slots.len(), SLOT_LIMIT);
        assert_eq!(slots["input.keep"], "Int");
        assert_eq!(slots["input.flag.#is_Low"], "Bool");
        assert_eq!(slots["input.flag.#is_High"], "Bool");
        assert_eq!(slots["input.first.#isSome"], "Bool");
        assert_eq!(slots["input.first.#Some.v0"], "Nat");
    }
}
