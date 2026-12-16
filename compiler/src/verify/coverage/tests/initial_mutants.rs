//! Mutate only the exported initial relation. Each control still satisfies
//! its exported properties in TLC. The independent graph audit must reject.
use super::*;

const STARTS: &str = r#"
module Offers
version 1
external API { send readonly a(timeout: Duration) -> Ok | TimedOut }
event { Stop }
states v1 { Open(Bool) terminal Won terminal Lost }
machine Offers(x: Int) uses API {
  init() => {
    if x > 0 { send API.a(timeout: 1s) enter Open(true) }
    else {
      if x == 0 { send API.a(timeout: 1s) send API.a(timeout: 1s) enter Open(false) }
      else { enter Won }
    }
  }
  state Open(ok) after 1s => Deadline {
    on Stop => enter Won
    on Deadline => stay Open(ok)
    on API.a::{Ok | TimedOut} => { if ok { enter Won } else { enter Lost } }
  }
}
"#;
const OBSERVE: &str = r#"
contract {
  invariant terminal_clear: always (is_terminal ==> !pending(API.a))
  invariant stopped: always (seen(Stop) ==> is_terminal)
}
"#;

pub(super) fn audit() {
    let source = STARTS.to_owned() + OBSERVE;
    let (p, mut m) = compile(&source);
    let (raw, n, total) = run(&m);
    {
        let valid = check(&p, &m, &raw, n, total).unwrap();
        assert_eq!(valid.starts.len(), 3);
        assert_eq!(valid.graph.initial.len(), 3);
        assert_eq!(valid.summary.edges + 3, total);
        let id = valid.starts[2].0;
        // Won remains reachable via a successful reply if its filled
        // marker is lost. Reachability alone must never justify this.
        let line = raw
            .lines()
            .find(|s| s.starts_with(&format!("{id} [")))
            .unwrap();
        let changed = raw.replace(line, &line.replace(",style = filled]", "];"));
        let err = check(&p, &m, &changed, n, total).unwrap_err().1;
        assert!(err.contains("initial control state"), "{err}");
        println!("lost initial marker: {err}");
    }
    let original = m.tla.clone();
    for (what, from, to, expected) in [
        (
            "omitted root",
            "  \\/ InitialCase_2\n",
            "",
            "inconsistent labelled",
        ),
        (
            "duplicate root",
            "  \\/ InitialCase_2\n",
            "  \\/ InitialCase_1\n",
            "initial control state",
        ),
        (
            "lost startup work",
            r#"outbox = {"API.a", "API.a#2"}"#,
            r#"outbox = {"API.a"}"#,
            "initial control state",
        ),
        (
            "wrong startup fact",
            "bit_value = 0\n",
            "bit_value = 1\n",
            "initial control state",
        ),
        (
            "lost initial timer",
            "timerTurn = 1\n  /\\ bit_value = 0",
            "timerTurn = 0\n  /\\ bit_value = 0",
            "initial control state",
        ),
        (
            "invented history",
            "seen = {}\n\nInit ==",
            "seen = {\"Stop\"}\n\nInit ==",
            "initial event history",
        ),
    ] {
        assert_eq!(original.matches(from).count(), 1, "{what}\n{original}");
        m.tla = original.replace(from, to);
        let (dump, states, generated) = run(&m);
        let err = check(&p, &m, &dump, states, generated).unwrap_err().1;
        assert!(err.contains(expected), "{what}: {err}");
        println!("{what}: {err}");
    }
    m.tla = original;
    // An attachment bug exchanges the two Open startup decisions. All
    // original and extended snapshots and successor sets still exist.
    let (q, base) = compile(STARTS);
    let (dot, n_base, generated) = run(&base);
    let plain = check(&q, &base, &dot, n_base, generated).unwrap();
    let observed = check(&p, &m, &raw, n, total).unwrap();
    plain.compare_policy(&base, &observed, &m).unwrap();
    let swapped = source
        .replace("send API.a(timeout: 1s) enter Open(true)", "FIRST")
        .replace(
            "send API.a(timeout: 1s) send API.a(timeout: 1s) enter Open(false)",
            "send API.a(timeout: 1s) enter Open(true)",
        )
        .replace(
            "FIRST",
            "send API.a(timeout: 1s) send API.a(timeout: 1s) enter Open(false)",
        );
    let (edited, mutant) = compile(&swapped);
    let (dump, n2, total2) = run(&mutant);
    assert_eq!((n2, total2), (n, total));
    let wrong = check(&edited, &mutant, &dump, n2, total2).unwrap();
    let err = plain.compare_policy(&base, &wrong, &mutant).unwrap_err();
    assert!(err.contains("differs from ordinary"), "{err}");
    println!("crossed initial choices: {err}");

    // Ignore a disconnected component by weakening the exported target.
    // A fair nonterminal execution is possible only in the second root.
    let (p, mut m) = compile(
        r#"
        module Offers version 1
        event { Quit }
        states v1 { Wait terminal Done }
        machine Offers(flag: Bool) {
            init() => { if flag { enter Done } else { enter Wait } }
            state Wait { on Quit => enter Done }
        }
        contract { liveness finish: always (in Wait ~> is_terminal) }
    "#,
    );
    let target = r#"~> (state \in TerminalStates)"#;
    assert_eq!(m.tla.matches(target).count(), 1);
    m.tla = m.tla.replace(target, r#"~> (state = "Wait")"#);
    let (dump, states, count) = run(&m);
    let err = check(&p, &m, &dump, states, count).unwrap_err().1;
    assert!(err.contains("admits a fair violation"), "{err}");
    println!("second-root progress: {err}");
}
