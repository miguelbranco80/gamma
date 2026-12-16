//! Only local, unambiguous helpers participate in the projection.
//! Discovery of reply inputs and evaluation of an actual input use the same
//! code and the same limits. Nothing here changes the reply split budget.
use super::booleans::{schema, Slot};
use super::values::Value;
use crate::ast::{FnDecl, Program, VariantPayload};
use crate::codegen_ts::to_lower_camel;
use std::collections::{BTreeMap, BTreeSet};
use std::rc::Rc;

#[derive(Clone, Debug, Default)]
pub(super) struct Helpers(Rc<BTreeMap<String, FnDecl>>);

// Boolean expressions and terminal constructors have different projections
// but share the generated function namespace, regardless of arity or result.
pub(super) fn local(p: &Program) -> impl Iterator<Item = &FnDecl> {
    let mut counts = BTreeMap::new();
    for f in &p.functions {
        *counts.entry(to_lower_camel(&f.name)).or_insert(0) += 1;
    }
    p.functions.iter().filter(move |f| {
        let wire = to_lower_camel(&f.name);
        let mut params = BTreeSet::new();
        !wire.is_empty()
            && counts[&wire] == 1
            && f.params
                .iter()
                .all(|a| a.name != "now" && params.insert(&a.name))
    })
}

impl Helpers {
    pub fn new(p: &Program) -> Self {
        let helpers = local(p)
            .filter(|f| {
                schema(p, &VariantPayload::Single(f.ret_ty.clone())).contains(&Slot::Scalar)
            })
            .map(|f| (f.name.clone(), f.clone()))
            .collect();
        Self(Rc::new(helpers))
    }

    pub fn get(&self, name: &str, arity: usize) -> Option<&FnDecl> {
        self.0.get(name).filter(|f| f.params.len() == arity)
    }
}

// Bound both deep call chains and repeated sibling calls. An exhausted or
// recursive expansion invalidates the entire outer call. The surrounding
// decision can still depend on another, independently known operand.
#[derive(Default)]
pub(super) struct Expansion {
    active: BTreeSet<String>,
    left: Option<usize>,
}

impl Expansion {
    pub fn inside(&self) -> bool {
        !self.active.is_empty()
    }

    pub fn visit(&mut self, depth: usize) -> bool {
        self.left = self
            .left
            .filter(|_| depth < 32)
            .and_then(|n| n.checked_sub(1));
        self.left.is_some()
    }

    pub fn call(&mut self, name: &str, body: impl FnOnce(&mut Self) -> Value) -> Value {
        if !self.inside() {
            self.left = Some(256);
        }
        if !self.active.insert(name.into()) {
            self.left = None;
            return Value::Unknown;
        }
        let result = body(self);
        self.active.remove(name);
        match result {
            Value::Flag(_) | Value::Bit(_) if self.left.is_some() => result,
            _ => Value::Unknown,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::super::values::Bindings;
    use super::Value::{self, Flag, Unknown};
    use crate::parser::Parser;

    // Deliberately include declarations the checker normally rejects.
    // A failed lookup must not turn into a successful call by spelling.
    fn evaluate(declarations: &str, call: &str) -> Value {
        let p = Parser::parse_source(&format!(
            "module Example version 1\n{declarations}\nfn entry() -> Bool {{ {call} }}"
        ))
        .unwrap();
        let mut vars = Bindings::initial(&p);
        vars.bind("caller", Flag(true));
        vars.eval(&p.functions.last().unwrap().body)
    }

    #[test]
    fn takes_arguments_in_the_caller_but_reads_only_the_callee_scope() {
        let f = "fn allow(v: Bool) -> Bool { !v }";
        assert_eq!(evaluate(f, "allow(allow(caller))"), Flag(true));
        for (code, call) in [
            ("fn allow() -> Bool { caller }", "allow()"),
            (f, "Foreign.allow(true)"),
            (f, "absent(true)"),
            (f, "allow()"),
            (f, "allow(true, false)"),
            (
                "fn allow(x: Bool, x: Bool) -> Bool { x }",
                "allow(false, true)",
            ),
            ("fn ok() -> Bool { true } fn ok() -> Bool { false }", "ok()"),
            (
                "fn is_ok() -> Bool { true } fn isOk(n: Int) -> Int { n }",
                "is_ok()",
            ),
        ] {
            assert_eq!(evaluate(code, call), Unknown, "{code} / {call}");
        }
    }

    #[test]
    fn a_replaced_field_cannot_retain_the_old_bit() {
        let code = r#"
            type Flags { allowed: Bool, active: Bool }
            fn word(data: Bool) -> String { if data { "yes" } else { "no" } }
            fn read(v: Flags) -> Bool {
                let v = v with { allowed: v.active }
                v.allowed
            }
        "#;
        let call = "read(Flags { allowed: true, active: false })";
        assert_eq!(evaluate(code, call), Flag(false));
        let opaque = code.replace("allowed: v.active", "allowed: word(v.active) == \"yes\"");
        assert_eq!(evaluate(&opaque, call), Unknown);
    }

    #[test]
    fn recursive_and_large_expansions_cannot_claim_a_decision() {
        for code in [
            "fn f() -> Bool { f() }",
            "fn f() -> Bool { g() } fn g() -> Bool { let ignored = f() true }",
        ] {
            assert_eq!(evaluate(code, "f()"), Unknown);
        }
        // Bound depth separately from repeated work at small depth.
        let mut chain = "fn f0() -> Bool { true }".to_string();
        let mut tree = chain.clone();
        for i in 1..=40 {
            let prior = format!("f{}()", i - 1);
            chain.push_str(&format!("\nfn f{i}() -> Bool {{ {prior} }}"));
            tree.push_str(&format!("\nfn f{i}() -> Bool {{ {prior} && {prior} }}"));
        }
        assert_eq!(evaluate(&chain, "f10()"), Flag(true));
        assert_eq!(evaluate(&chain, "f40()"), Unknown);
        assert_eq!(evaluate(&tree, "f4()"), Flag(true));
        assert_eq!(evaluate(&tree, "f10()"), Unknown);
        assert_eq!(evaluate(&tree, "false && f40()"), Flag(false));
    }
}
