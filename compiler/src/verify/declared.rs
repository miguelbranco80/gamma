//! Candidate requirements come from the very AST sent to the bounded
//! verifier. Include grouping, names and literal values, ignore locations.
//! These are structural descriptions. Logical equivalence is a separate
//! question, as is the behavior of executable `enforce` predicates.
use crate::ast::{ContractDecl, ContractItem, Formula, ViewValue};
use crate::json::string;

fn formula(f: &Formula) -> String {
    use Formula::*;
    let binary =
        |a: &Formula, op: &str, b: &Formula| format!("({} {op} {})", formula(a), formula(b));
    match f {
        ViewIs(path, value, _) => {
            let value = match value {
                ViewValue::Text(s) => string(s),
                ViewValue::Flag(b) => b.to_string(),
            };
            format!("view({}) == {value}", path.label())
        }
        InState(state, _) => format!("in {state}"),
        IsTerminal(_) => "is_terminal".into(),
        LinearLive(_) => "linear_live".into(),
        Seen(event, _) => format!("seen({event})"),
        SeenFlag {
            event,
            field,
            value,
            ..
        } => format!("seen({event} where {field} == {value})"),
        SeenSince(event, reset, _) => format!("seen_since({event}, {reset})"),
        Holds(state, field, _) => format!("holds({state}.{field})"),
        Pending(ext, op, _) => format!("pending({ext}.{op})"),
        Sent {
            external,
            operation,
            op,
            limit,
            ..
        } => format!("sent({external}.{operation}) {op} {limit}"),
        Not(inner, _) => format!("!({})", formula(inner)),
        And(a, b, _) => binary(a, "&&", b),
        Or(a, b, _) => binary(a, "||", b),
        Implies(a, b, _) => binary(a, "==>", b),
        LeadsTo(a, b, _) => binary(a, "~>", b),
    }
}

pub(super) fn inventory(contract: Option<&ContractDecl>) -> String {
    rows(contract, false)
}

pub(super) fn terms(contract: Option<&ContractDecl>) -> String {
    rows(contract, true)
}

fn rows(contract: Option<&ContractDecl>, include_terms: bool) -> String {
    use ContractItem::*;
    let mut rows = vec![];
    for item in contract.into_iter().flat_map(|c| &c.items) {
        let (kind, name, body, line) = match item {
            Invariant {
                name,
                formula: f,
                line,
            } => ("invariant", name, formula(f), line),
            Liveness {
                name,
                formula: f,
                line,
            } => ("liveness", name, formula(f), line),
            Witness {
                name,
                formula: f,
                line,
            } => ("witness", name, formula(f), line),
            Assumes { name, text, line } => ("assumes", name, text.clone(), line),
            FairCall { operation, line } => ("fair", operation, operation.clone(), line),
            Enforce(_) => continue,
        };
        let term = match item {
            Invariant { formula, .. } | Witness { formula, .. } | Liveness { formula, .. }
                if include_terms => {
                    format!(r#","term":{}"#, super::witness_replay::term(formula))
                }
            _ => String::new(),
        };
        rows.push(format!(
            r#"{{"kind":"{kind}","name":{},"body":{},"line":{line}{term}}}"#,
            string(name),
            string(&body)
        ));
    }
    format!("[{}]", rows.join(","))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::parser::Parser;

    fn serialize(source: &str) -> String {
        let p = Parser::parse_source(&format!(
            "module Inventory\nversion 1\ncontract {{ liveness p: always ({source}) }}"
        ))
        .unwrap();
        let contract = p.contract.unwrap();
        let ContractItem::Liveness { formula: tree, .. } = &contract.items[0] else {
            panic!("expected a liveness clause");
        };
        formula(tree)
    }

    #[test]
    fn keep_both_sides_of_temporal_claims_in_core_plans() {
        let p = Parser::parse_source(
            "module Flow\nversion 1\ncontract { liveness done: always ((in A || in B) ~> is_terminal) }",
        )
        .unwrap();
        let encoded = terms(p.contract.as_ref());
        assert!(encoded.contains(
            r#""term":["leads",["or",["state","A"],["state","B"]],["terminal"]]"#
        ));
        assert!(!inventory(p.contract.as_ref()).contains(r#""term""#));
    }

    #[test]
    fn keep_grouping_limits_qualified_names_and_literal_types() {
        let examples = [
            "((in A || in B) && !linear_live) ~> is_terminal",
            "(in A || (in B && !linear_live)) ~> is_terminal",
            "holds(A.first) ==> pending(Desk.check.left)",
            "holds(A.first) ==> pending(Desk.check.right)",
            "sent(Desk.check) <= 2",
            "sent(Desk.check) < 2",
            "seen(Desk.check::Done where ok == true)",
            "seen(Desk.check::Done where ok == false)",
            "seen_since(Desk.check::Done, Reopen)",
            "seen(Desk.check::Done)",
            "view(v1.end) == true",
            r#"view(v1.end) == "true""#,
            r#"view(v1) != "left \"quoted\" \n right""#,
        ];
        let keys: std::collections::BTreeSet<_> = examples.iter().map(|s| serialize(s)).collect();
        assert_eq!(keys.len(), examples.len());
        for key in keys {
            assert_eq!(key, serialize(&key));
        }
        assert_eq!(
            serialize("view(v1) != false"),
            serialize("!(view(v1) == false)")
        );
    }
}
