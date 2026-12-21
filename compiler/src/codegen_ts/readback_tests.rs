use super::{emit_variant_value, readback::Reader, scoped_expr};
use crate::{
    ast::{Expr, TransitionPayload},
    checker::Checker,
    parser::Parser,
};
use std::collections::BTreeSet;

#[test]
fn a_changed_source_and_a_changed_printer_are_different() {
    let tree = |op: &str| {
        let source = format!(
            "module Fee\nversion 1\nfn net(gross: Int, fee: Int) -> Int {{ gross {op} fee }}"
        );
        let program = Parser::parse_source(&source).unwrap();
        let errors = Checker::check(&program);
        assert!(errors.is_empty(), "{errors:?}");
        program.functions.into_iter().next().unwrap().body
    };
    let sealed = BTreeSet::new();
    let subtract = tree("-");
    let add = tree("+");
    let text = scoped_expr(&add, &sealed, None);
    assert!(Reader::new(&text, &sealed, None).expression(&add));
    assert!(!Reader::new(&text, &sealed, None).expression(&subtract));
}

// Feed actual renderer output back with one change per probe. These cover
// expression syntax in isolation, separately from declaration checking.
#[test]
fn reject_wrong_operand_binding_test_constructor_or_helper() {
    let sealed = BTreeSet::from(["Proof".into()]);
    for (body, old, changed) in [
        ("a / b", "g$a, g$b", "g$b, g$a"),
        ("a * b", "$arith", "unchecked"),
        ("-a", "0, ", "1, "),
        ("a == b", "$same(g$a, g$b)", "g$a === g$b"),
        ("a != b", "!$same", "$same"),
        ("!a || b && c", "&&", "||"),
        ("now <= due", "nowMs", "g$due"),
        ("if a < b { a } else { b }", " < ", " >= "),
        ("if a { 1 } else { 2 }", "(1) : (2)", "(2) : (1)"),
        ("let x = a let x = x + b x", " = $let1", " = $let0"),
        ("v.receipt_id", ".receiptId", ".requestId"),
        ("v with { id: b }", "...g$v", "...g$b"),
        ("Proof { id: a }", " as Proof", ""),
        ("Some(a)", "\"Some\"", "\"None\""),
        ("match v { Some(x) => x, None => b }", "_m.value", "g$b"),
        (
            "Net.take_fee(a, b)",
            "$lib$Outer$Net.takeFee",
            "$lib$Net.takeFee",
        ),
        ("net(a, b)", "g$a, g$b", "g$b, g$a"),
    ] {
        let source = format!("module Test\nversion 1\nfn test() -> Int {{ {body} }}");
        let program = Parser::parse_source(&source).unwrap();
        let expr = &program.functions[0].body;
        let owner = Some("Outer");
        let actual = scoped_expr(expr, &sealed, owner);
        let altered = actual.replacen(old, changed, 1);
        assert_ne!(actual, altered, "{body}");
        assert!(
            !Reader::new(&altered, &sealed, owner).expression(expr),
            "{body}"
        );
        assert!(!Reader::new(&(actual + " || true"), &sealed, owner).expression(expr));
    }
}

#[test]
fn state_tag_payload_and_field_spelling_are_checked_together() {
    let sealed = BTreeSet::new();
    let payload = TransitionPayload::Fields(vec![("net_cents".into(), Expr::IntLit(495, 1))]);
    let text = emit_variant_value("Paying", &payload, &sealed, None);
    let valid = |s: &str| Reader::new(s, &sealed, None).state("Paying", &payload);
    assert!(valid(&text));
    for (old, wrong) in [
        ("Paying", "Paid"),
        ("netCents", "grossCents"),
        ("495", "505"),
    ] {
        assert!(!valid(&text.replace(old, wrong)));
    }
}

#[test]
fn decode_literals_without_the_printers_escaping_function() {
    let sealed = BTreeSet::new();
    let expr = Expr::StrLit("α😀\0\r\n\t\\\"".into(), 1);
    let actual = scoped_expr(&expr, &sealed, None);
    for (old, wrong) in [
        ("\\u0000", "\\u0010"),
        ("\\n", "n"),
        ("😀", "🙂"),
        ("\\\"", "\""),
    ] {
        assert!(!Reader::new(&actual.replace(old, wrong), &sealed, None).expression(&expr));
    }
}

#[test]
fn iteration_checks_statements_including_the_destination_of_an_assignment() {
    let source = r#"module Walk
version 1
fn last(xs: List<Nat>) -> Nat
  requires sorted(xs)
  ensures result <= xs.length
{
  var offset = 0
  var last = xs.length
  while offset < last
    invariant offset <= last
    decreases last - offset
  {
    let x = xs[offset]
    if x == 0 { last = offset } else { offset = offset + 1 }
  }
  return offset
}"#;
    let p = Parser::parse_source(source).unwrap();
    assert!(Checker::check(&p).is_empty());
    let iter = p.functions[0].iteration.as_ref().unwrap();
    let sealed = BTreeSet::new();
    let mut code = String::new();
    super::iteration::emit(&mut code, iter, 2, &sealed);
    assert!(Reader::new(&code, &sealed, None).iteration(iter));
    for (from, to) in [
        ("g$last = g$offset", "g$offset = g$offset"),
        ("g$offset < g$last", "g$offset <= g$last"),
        ("$at(g$xs, g$offset)", "$at(g$xs, g$last)"),
        ("$sorted(g$xs)", "true"),
        ("while", "if"),
    ] {
        let bad = code.replacen(from, to, 1);
        assert_ne!(bad,code);
        assert!(!Reader::new(&bad, &sealed, None).iteration(iter));
    }
}
