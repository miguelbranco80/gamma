//! TLC can accept a type-correct but miscompiled bit. Render a modified
//! relation and require the independent graph pass to reject what it did.
use super::{check, compile, run};

const TOGGLE: &str = r#"
module Offers
version 1
event { Toggle Finish }
states v1 { Open(Bool) terminal Ready terminal Off }
machine Offers {
  init() => enter Open(false)
  state Open(enabled) {
    on Toggle => stay Open(!enabled)
    on Finish => if enabled { enter Ready } else { enter Off }
  }
}
"#;

pub(super) fn audit() {
    let (p, mut model) = compile(TOGGLE);
    let original = model.tla.clone();
    let (raw, n, total) = run(&model);
    let checked = check(&p, &model, &raw, n, total).unwrap();
    let values: std::collections::BTreeSet<_> = checked
        .graph
        .nodes
        .values()
        .map(|v| (v.state.tag.as_str(), v.state.bits["value"]))
        .collect();
    assert_eq!(
        values,
        std::collections::BTreeSet::from([
            ("Open", Some(false)),
            ("Open", Some(true)),
            ("Ready", None),
            ("Off", None),
        ])
    );
    assert!(checked.summary.open_guards.is_empty());
    for (from, to, why) in [
        ("bit_value = 0", "bit_value = 1", "initial control state"),
        (
            "bit_value' = BitNot(bit_value)",
            "bit_value' = bit_value",
            "saved Boolean",
        ),
        ("(bit_value /= 0)", "(bit_value /= 2)", "branch"),
        (
            "BitNot(a) == IF a = 2 THEN 2 ELSE 1 - a",
            "BitNot(a) == a",
            "saved Boolean",
        ),
    ] {
        assert_eq!(original.matches(from).count(), 1, "{from}");
        model.tla = original.replace(from, to);
        let (raw, n, total) = run(&model);
        let reason = check(&p, &model, &raw, n, total).unwrap_err().1;
        assert!(reason.contains(why), "{from}: {reason}");
    }
    let source = TOGGLE.replace(
        "init() => enter Open(false)",
        "init(flag: Bool) => enter Open(flag)",
    );
    let (p, mut model) = compile(&source);
    let (raw, n, total) = run(&model);
    let checked = check(&p, &model, &raw, n, total).unwrap();
    assert_eq!(checked.summary.open_guards.len(), 1);
    model.tla = model.tla.replace("(bit_value /= 0)", "(bit_value = 1)");
    let (raw, n, total) = run(&model);
    let reason = check(&p, &model, &raw, n, total).unwrap_err().1;
    assert!(reason.contains("missing branch"), "{reason}");
}

#[test]
fn refuse_to_fold_unrelated_or_partial_values() {
    let src = TOGGLE.replace("machine Offers {", "machine Offers(n: Int, other: Int) {");
    for (condition, leaves) in [
        ("n == n", 1),
        ("n != n", 1),
        ("n > n", 1),
        ("n <= n", 1),
        ("n == other", 2),
        ("n / other == n / other", 2),
    ] {
        let (_, m) = compile(&src.replace("if enabled", &format!("if {condition}")));
        let choices: Vec<_> = m.routes.iter().filter(|r| r.events == ["Finish"]).collect();
        assert_eq!(choices.len(), leaves, "{condition}");
        if leaves == 2 {
            assert!(choices
                .iter()
                .all(|r| matches!(r.guards.as_slice(), [crate::codegen_tla::Guard::Open(_)])));
        }
    }
}
