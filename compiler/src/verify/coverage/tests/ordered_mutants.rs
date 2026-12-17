use super::{check, run, Checker, Module, Parser};

const SOURCE: &str = r#"
module Offers
version 1
external API { send put(timeout: Duration) -> Ok | TimedOut | UncertainCrash }
states v1 { Waiting terminal Done }
machine Offers uses API {
  init() => { send API.put(timeout: 1s) send API.put(timeout: 2s) enter Waiting }
  state Waiting {
    on API.put::Ok => enter Done
    on API.put::{TimedOut | UncertainCrash} => { send API.put(timeout: 1s) stay Waiting }
  }
}
"#;

#[test]
#[ignore = "uses TLC"]
fn equal_routes_still_need_every_position_and_ordered_fairness() {
    let p = Parser::parse_source(SOURCE).unwrap();
    assert!(Checker::check(&p).is_empty());
    let module = Module::lower(&p).unwrap();
    let mut m = crate::codegen_tla::projected(&module, "test.gamma", true, true).unwrap();
    let (raw, n, total) = run(&m);
    let valid = check(&p, &m, &raw, n, total).unwrap();
    assert_eq!(valid.summary.inputs, 54);
    // Both traces are paths around a genuine cycle. Only a reply
    // retiring the head can discharge the continuous service condition.
    fn cycle(g: &super::Checked<'_>, slot: u8) -> Vec<crate::verify::Trace> {
        use crate::verify::Trace;
        let label = format!("Step_Waiting_API_put__TimedOut__Slot{slot}");
        let mut at = *g.graph.initial.first().unwrap();
        let mut seen = std::collections::BTreeMap::new();
        let mut result = vec![];
        loop {
            if let Some(i) = seen.insert(at, result.len() + 1) {
                result.push(Trace {
                    action: format!("Back to state {i}: <{label} line 1>"),
                    location: None,
                    state: None,
                    snapshot: None,
                });
                break;
            }
            let n = &g.graph.nodes[&at];
            result.push(Trace {
                action: if result.is_empty() {
                    "Init".into()
                } else {
                    label.clone()
                },
                location: None,
                state: Some(n.state.tag.clone()),
                snapshot: Some(n.state.clone()),
            });
            at = n.steps[&label.as_str()];
        }
        result
    }
    let mut head = cycle(&valid, 1);
    assert!(valid.confirm_loop(&m, &head).is_ok());
    assert!(valid.confirm_loop(&m, &cycle(&valid, 2)).is_err());
    head[1].snapshot.as_mut().unwrap().pending.pop();
    assert!(valid.confirm_loop(&m, &head).is_err());

    let original = m.tla.clone();
    // Each mutation still completes the primary TLC safety run.
    for (from, to, why) in [
        (
            "  \\/ Step_Waiting_API_put__TimedOut__Slot2\n",
            "",
            "no Step",
        ),
        (
            "RemoveAt(outbox, 2)",
            "RemoveAt(outbox, 1)",
            "ordered queue",
        ),
        (
            "WF_vars(Step_Waiting_API_put__Ok__Slot1",
            "WF_vars(Step_Waiting_API_put__TimedOut__Slot2 \\/ Step_Waiting_API_put__Ok__Slot1",
            "head fairness",
        ),
        (
            "WF_vars(Step_Waiting_API_put__Ok__Slot1 \\/ Step_Waiting_API_put__Ok__Slot2",
            "WF_vars(Step_Waiting_API_put__Ok__Slot1",
            "head fairness",
        ),
        (
            r#"batchAction' = "Step_Waiting_API_put__TimedOut__Slot2""#,
            r#"batchAction' = "Step_Waiting_API_put__TimedOut__Slot1""#,
            "ordered queue",
        ),
    ] {
        assert!(original.contains(from), "{from}");
        m.tla = original.replacen(from, to, 1);
        let (raw, n, total) = run(&m);
        let reason = check(&p, &m, &raw, n, total).unwrap_err().1;
        assert!(reason.contains(why), "{reason}");
    }
}
