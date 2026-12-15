use super::*;
use crate::{
    checker::Checker, codegen_tla::emit_tla, decision::Module, parser::Parser, verify::tlc,
};
use std::path::PathBuf;

// Ok and TimedOut have precisely the same abstract result. Go can be
// queued twice, then replayed. Deadline can retire without leaving Open.
const OFFERS: &str = r#"
module Offers
version 1
external API { send readonly a(timeout: Duration) -> Ok | TimedOut }
event { Go Stop }
states v1 { Open Review terminal Done }
machine Offers uses API {
  init() => { send API.a(timeout: 1s) enter Open }
  state Open after 1s => Deadline {
    defer Go
    on Stop => enter Done
    on Deadline => stay Open
    on API.a::{Ok | TimedOut} => enter Review
  }
  state Review {
    on Go => enter Done
    on Stop => enter Done
  }
}
contract { invariant clear: always (is_terminal ==> !pending(API.a)) }
"#;

fn model() -> (Program, TlaOutput) {
    let p = Parser::parse_source(OFFERS).unwrap();
    let errors = Checker::check(&p);
    assert!(errors.is_empty(), "{errors:?}");
    let module = Module::lower(&p).unwrap();
    let model = emit_tla(&module, "test.gamma").unwrap();
    (p, model)
}

#[test]
fn queue_bound_reply_variants_and_timer_lifetime() {
    let (p, m) = model();
    let mut s = State {
        tag: "Open".into(),
        pending: vec!["API.a".into()],
        queue: vec!["Go".into()],
        timer: Some(1),
        sent: Default::default(),
        numbers: Default::default(),
        past: true,
        replay: false,
    };
    let inputs = |s: &State| {
        expected(&p, s, &m.clock_states)
            .unwrap()
            .into_keys()
            .collect::<Vec<_>>()
    };
    assert_eq!(
        inputs(&s),
        [
            "Defer_Open_Go",
            "Step_Open_API_a__Ok",
            "Step_Open_API_a__TimedOut",
            "Step_Open_Deadline",
            "Step_Open_Stop"
        ]
    );
    s.queue.push("Go".into());
    s.timer = Some(0);
    assert_eq!(
        inputs(&s),
        [
            "Step_Open_API_a__Ok",
            "Step_Open_API_a__TimedOut",
            "Step_Open_Stop"
        ]
    );
    s.tag = "Review".into();
    s.pending.clear();
    assert!(expected(&p, &s, &m.clock_states).is_err());
    s.replay = true;
    assert_eq!(inputs(&s), ["Replay_Review_Go"]);
}

fn run(m: &TlaOutput) -> (String, usize, usize) {
    let jar = std::env::var_os("TLC_JAR")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("../tools/tla2tools.jar"))
        .canonicalize()
        .unwrap();
    let workspace = tlc::Workspace::new().unwrap();
    let result = workspace.run(&jar, "Offers", m, None).unwrap();
    assert!(
        result.complete,
        "control must still pass ordinary TLC: {}",
        result.log
    );
    (
        workspace.control(None).unwrap(),
        result.distinct.unwrap(),
        result.generated.unwrap(),
    )
}

// The ordinary cargo suite needs only Rust. The repository's verification
// gate explicitly runs these experiments with the same jar as the CLI.
#[test]
#[ignore = "uses TLC in npm run verify"]
fn mutate_exported_relation() {
    let (p, mut m) = model();
    let (raw, n, generated) = run(&m);
    let checked = check(&p, &m, &raw, n, generated).unwrap();
    assert_eq!(checked.edges + 1, generated);
    println!(
        "baseline: {n} states, {} edges, {} eligible inputs",
        checked.edges, checked.inputs
    );
    assert!(check(&p, &m, &raw, n + 1, generated).is_err());
    assert!(check(&p, &m, &raw, n, generated - 1).is_err());
    let renamed = raw.replacen("Step_Open_API_a__Ok", "Step_Open_API_a__Maybe", 1);
    assert!(check(&p, &m, &renamed, n, generated)
        .unwrap_err()
        .1
        .contains("unexpected action"));
    let original = m.tla.clone();
    for (old, new, key) in [
        ("  \\/ Step_Open_API_a__Ok\n", "", "Step_Open_API_a__Ok"),
        (
            "Step_Open_API_a__Ok ==\n",
            "Step_Open_API_a__Ok ==\n  /\\ Len(deferred) = 0\n",
            "Step_Open_API_a__Ok",
        ),
        ("  \\/ Step_Open_Deadline\n", "", "Step_Open_Deadline"),
        ("  \\/ Defer_Open_Go\n", "", "Defer_Open_Go"),
        ("  \\/ ClockAdvancePastSafe\n", "", "ClockAdvancePastSafe"),
    ] {
        assert_eq!(original.matches(old).count(), 1);
        m.tla = original.replace(old, new);
        assert!(m.tla.contains(&format!("{key} ==")));
        let (dump, states, count) = run(&m);
        if key.ends_with("__Ok") {
            assert_eq!(states, n);
            assert!(count < generated);
        }
        let (_, reason) = check(&p, &m, &dump, states, count).unwrap_err();
        assert!(reason.contains(&format!("no {key} successor")), "{reason}");
        println!("{key}: {states} states, {} edges, {reason}", count - 1);
    }
    for (key, old, new) in [
        ("Init", r#"outbox = "API.a""#, r#"outbox = "NONE""#),
        ("Step_Open_Deadline", "timerTurn' = 0", "timerTurn' = 1"),
        (
            "Step_Open_Deadline",
            "UNCHANGED outbox",
            r#"outbox' = "NONE""#,
        ),
        (
            "Step_Open_API_a__Ok",
            r#"state' = "Review""#,
            r#"state' = IF Len(deferred) = 0 THEN "Done" ELSE "Review""#,
        ),
    ] {
        let start = original.find(&format!("\n{key} ==\n")).unwrap();
        let (prefix, tail) = original.split_at(start);
        assert!(tail.split_once("\n\n").unwrap().0.contains(old), "{tail}");
        m.tla = format!("{prefix}{}", tail.replacen(old, new, 1));
        let (dump, states, count) = run(&m);
        let (_, reason) = check(&p, &m, &dump, states, count).unwrap_err();
        println!("{key}: {states} states, {} edges, {reason}", count - 1);
        let expected = match key {
            "Init" => "initial control state",
            "Step_Open_Deadline" if old == "UNCHANGED outbox" => "outbox",
            "Step_Open_Deadline" => "timer generation",
            _ => "destination",
        };
        assert!(reason.contains(expected), "{reason}");
    }
}
