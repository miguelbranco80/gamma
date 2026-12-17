//! An opaque replacement cannot inherit the old constructor. The independent
//! graph audit must reject both invented and missing branches at reachable
//! snapshots even when ordinary TLC still passes TypeOK.
use super::{check, compile, run};

const SOURCE: &str = r#"
module Offers
version 1
type Attempt = First | Last
event { Change(Attempt) Step }
states v1 { Open(Attempt) terminal Done }
machine Offers {
  init() => enter Open(First)
  state Open(attempt) {
    on Change(attempt) => stay Open(attempt)
    on Step => {
      let saved = attempt
      match saved { First => stay Open(Last) Last => enter Done }
    }
  }
}
"#;

#[test]
fn no_column_for_an_unread_payload_or_an_enum_with_data() {
    for source in [
        SOURCE.replace(
            "match saved { First => stay Open(Last) Last => enter Done }",
            "enter Done",
        ),
        SOURCE
            .replace("First | Last", "First | Last | More(String)")
            .replace(
                "Last => enter Done",
                "Last => enter Done More(s) => enter Done",
            ),
    ] {
        let (_, m) = compile(&source);
        assert!(m.slots.is_empty());
    }
}

pub(super) fn audit() {
    let (p, mut model) = compile(SOURCE);
    let original = model.tla.clone();
    let (raw, n, total) = run(&model);
    let clean = check(&p, &model, &raw, n, total).unwrap();
    assert_eq!(clean.summary.open_guards.len(), 1);
    let guard = r#"(slot_payload = ".unknown" \/ slot_payload = "First")"#;
    for (from, to, why) in [
        (
            "slot_payload = \"First\"\n",
            "slot_payload = \"Last\"\n",
            "initial control state",
        ),
        (
            r#"slot_payload' = "Last""#,
            r#"slot_payload' = "First""#,
            "saved enum",
        ),
        (
            r#"slot_payload' = ".unknown""#,
            "UNCHANGED slot_payload",
            "saved enum",
        ),
        (guard, "TRUE", "unexpected branch"),
        (guard, r#"slot_payload = "First""#, "missing branch"),
    ] {
        assert_eq!(original.matches(from).count(), 1, "{from}");
        model.tla = original.replace(from, to);
        let (raw, n, total) = run(&model);
        let reason = check(&p, &model, &raw, n, total).unwrap_err().1;
        assert!(reason.contains(why), "{from}: {reason}");
    }
}
