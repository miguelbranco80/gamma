//! Keep input alternatives, stored bits and lifetime history independent.
use super::{check, compile, run};
use crate::codegen_tla::booleans::Slot;

const SOURCE: &str = r#"
module Offers
version 1
type Decision { valid: Bool, logged: Bool }
external Desk { send readonly lookup(timeout: Duration) -> Found(Decision) | TimedOut }
event { Finish }
states v1 { Waiting Saved(Bool) terminal Granted terminal Refused }
machine Offers uses Desk {
  init() => { send Desk.lookup(timeout: 2s) enter Waiting }
  state Waiting {
    ignore Finish
    on Desk.lookup::Found(r) => enter Saved(r.valid)
    on Desk.lookup::TimedOut => enter Refused
  }
  state Saved(b) {
    on Finish => if b { enter Granted } else { enter Refused }
  }
}
"#;

const REPLY: &str = "Desk.lookup::Found";

#[test]
fn select_only_used_fields_of_the_right_reply() {
    for (update, selected) in [
        ("r.valid", vec!["valid"]),
        ("!r.logged", vec!["logged"]),
        ("r.valid == r.valid", vec![]),
        ("r.valid || r.logged", vec!["logged", "valid"]),
        ("false", vec![]),
    ] {
        let (_, model) = compile(&SOURCE.replace("Saved(r.valid)", &format!("Saved({update})")));
        assert!(model.flags.is_empty());
        assert_eq!(
            model
                .reply_inputs
                .get(REPLY)
                .into_iter()
                .flatten()
                .map(Slot::input_name)
                .collect::<Vec<_>>(),
            selected
        );
    }
    let (_, unused) = compile(&SOURCE.replace("if b", "if true"));
    assert!(unused.reply_inputs.is_empty());
}

pub(super) fn audit() {
    joint_inputs();
    let (p, mut m) = compile(SOURCE);
    let original = m.tla.clone();
    let (raw, states, edges) = run(&m);
    let clean = check(&p, &m, &raw, states, edges).unwrap();
    assert!(clean.summary.open_guards.is_empty());
    assert!(clean
        .graph
        .nodes
        .values()
        .all(|v| !v.state.seen.contains(REPLY)));
    for (from, to, why) in [
        (
            "  \\/ Step_Waiting_Desk_lookup__Found_1\n",
            "",
            "missing input Desk.lookup::Found.valid=true",
        ),
        ("bit_value' = 1", "bit_value' = 0", "saved Boolean"),
        ("(bit_value /= 0)", "(bit_value /= 2)", "branch"),
        ("UNCHANGED seen", r#"seen' = {"Finish"}"#, "event history"),
    ] {
        assert!(original.contains(from));
        m.tla = original.replacen(from, to, 1);
        let (changed, n, total) = run(&m);
        let reason = check(&p, &m, &changed, n, total).unwrap_err().1;
        assert!(reason.contains(why), "{from}: {reason}");
    }
    m.tla = original;
    m.reply_inputs
        .insert(REPLY.to_string(), [Slot::Field("unrelated".into())].into());
    let reason = check(&p, &m, &raw, states, edges).unwrap_err().1;
    assert!(reason.contains("declared Boolean fields"), "{reason}");
    m.reply_inputs
        .insert(REPLY.to_string(), [Slot::Field("logged".into())].into());
    let reason = check(&p, &m, &raw, states, edges).unwrap_err().1;
    assert!(reason.contains("trace observation differs"), "{reason}");
}

fn joint_inputs() {
    let (p, mut m) = compile(&SOURCE.replace("Saved(r.valid)", "Saved(r.valid && r.logged)"));
    let (raw, states, edges) = run(&m);
    let clean = check(&p, &m, &raw, states, edges).unwrap();
    assert!(clean.summary.open_guards.is_empty());

    // Dropping just (false, true) leaves every vertex and both values of
    // each field reachable. Even TLC's ordinary invariants still pass.
    let label = "Step_Waiting_Desk_lookup__Found_1";
    let entry = format!("  \\/ {label}\n");
    let original = m.tla.clone();
    assert_eq!(original.matches(&entry).count(), 1);
    m.tla = original.replace(&entry, "");
    let (changed, n, count) = run(&m);
    assert_eq!((n, count), (states, edges - 1));
    let reason = check(&p, &m, &changed, n, count).unwrap_err().1;
    assert!(
        reason.contains(
            "missing input Desk.lookup::Found.logged=false, Desk.lookup::Found.valid=true"
        ),
        "{reason}"
    );

    // The saved result is false on both off-diagonal inputs. Swapping
    // the label must still break the comparison to the actual route.
    m.tla = original;
    m.locations
        .get_mut(label)
        .unwrap()
        .reply_inputs
        .values_mut()
        .for_each(|b| *b = !*b);
    let reason = check(&p, &m, &raw, states, edges).unwrap_err().1;
    assert!(reason.contains("trace observation differs"), "{reason}");
}
