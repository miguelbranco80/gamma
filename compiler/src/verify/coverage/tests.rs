mod boolean_mutants;
mod initial_mutants;
mod ordered_mutants;
mod input_mutants;
mod payload_mutants;
mod policy_mutants;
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
    compile(OFFERS)
}

fn compile(source: &str) -> (Program, TlaOutput) {
    let p = Parser::parse_source(source).unwrap();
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
        seen: Default::default(),
        recent: None,
        retry_turns: None,
        batch_action: None,
        required: Some(false),
        handles: Default::default(),
        slots: Default::default(),
        tag: "Open".into(),
        pending: vec!["API.a".into()],
        queue: vec!["Go".into()],
        timer: Some(1),
        sent: Default::default(),
        numbers: Default::default(),
        bits: Default::default(),
        past: None,
        cutoff_turn: None,
        replay: false,
    };
    let inputs = |s: &State| expected(&p, s, &m).unwrap().into_keys().collect::<Vec<_>>();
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
    assert!(expected(&p, &s, &m).is_err());
    s.replay = true;
    assert_eq!(inputs(&s), ["Replay_Review_Go"]);
}

fn jar() -> PathBuf {
    std::env::var_os("TLC_JAR")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("../tools/tla2tools.jar"))
        .canonicalize()
        .unwrap()
}

fn run(m: &TlaOutput) -> (String, usize, usize) {
    let jar = jar();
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
    initial_mutants::audit();
    policy_mutants::check_projection();
    counted_reads();
    boolean_mutants::audit();
    input_mutants::audit();
    payload_mutants::audit();
    deferred_timers();
    branch_loss();
    reply_bits();
    changed_claims();
    changed_progress();
    changed_cutoffs();
    replaced_attempt();
    let (p, mut m) = model();
    let (raw, n, generated) = run(&m);
    let valid = check(&p, &m, &raw, n, generated).unwrap();
    let checked = &valid.summary;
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
            "UNCHANGED linear_live",
            "linear_live' = TRUE",
        ),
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
            "Step_Open_Deadline" if old == "UNCHANGED linear_live" => "resource presence",
            "Step_Open_Deadline" => "timer generation",
            _ => "destination",
        };
        assert!(reason.contains(expected), "{reason}");
    }
}

// A correct transition graph is insufficient if the compiler weakens
// the formula it checks. Change only the emitted text, then run real TLC.
fn reply_bits() {
    // Both answers have the very same effect. A pure existential tag
    // check stays green if one answer disappears or both record false.
    let src = OFFERS
        .replace("external API", "type Row { accepted: Bool }\nexternal API")
        .replace("-> Ok |", "-> Ok(Row) |")
        .replace("contract {", "contract { invariant present: always (seen(API.a::Ok where accepted == true) ==> seen(API.a::Ok))");
    let (p, mut m) = compile(&src);
    let original = m.tla.clone();
    let action = "  \\/ Step_Open_API_a__Ok_1\n";
    assert_eq!(original.matches(action).count(), 1);
    m.tla = original.replace(action, "");
    let (dot, n, total) = run(&m);
    let reason = check(&p, &m, &dot, n, total).unwrap_err().1;
    assert!(
        reason.contains("missing input API.a::Ok.accepted=true"),
        "{reason}"
    );
    println!("dropped answer: {reason}");

    let update = r#""API.a::Ok", "API.a::Ok.accepted=true""#;
    assert_eq!(original.matches(update).count(), 1);
    m.tla = original.replace(update, &update.replace("true", "false"));
    let (dot, n, total) = run(&m);
    let reason = check(&p, &m, &dot, n, total).unwrap_err().1;
    assert!(reason.contains("event history differs"), "{reason}");
    println!("changed answer: {reason}");
    m.locations
        .get_mut("Step_Open_API_a__Ok_1")
        .unwrap()
        .reply_inputs
        .insert(
            crate::codegen_tla::booleans::Slot::Field("accepted".into()),
            false,
        );
    let reason = check(&p, &m, &dot, n, total).unwrap_err().1;
    assert!(reason.contains("trace observation differs"), "{reason}");
    println!("wrong label: {reason}");
    m.flags.clear();
    let reason = check(&p, &m, &dot, n, total).unwrap_err().1;
    assert!(reason.contains("observed Boolean fields"), "{reason}");
    println!("missing field: {reason}");
}

fn changed_claims() {
    let returned = r#"
      module Offers
      version 1
      type Outcome = Good | Bad
      event { Stop }
      states v1 { Open terminal Done(Outcome) }
      machine Offers {
        init() => enter Open
        state Open { on Stop => enter Done(Bad) }
      }
      view v1 -> Bool {
        Open => false
        Done(x) => match x { Good => true Bad => false }
      }
      contract { invariant initial: always (view(v1) == true ==> seen(Stop)) }
    "#;
    let (p, mut m) = compile(returned);
    let assign = r#"slot_viewResult' = "Bad""#;
    assert_eq!(m.tla.matches(assign).count(), 1);
    m.tla = m.tla.replace(assign, r#"slot_viewResult' = "Good""#);
    let (dot, n, total) = run(&m);
    let reason = check(&p, &m, &dot, n, total).unwrap_err().1;
    assert!(reason.contains("saved enum"), "{reason}");
    println!("changed public result: {reason}");

    // The source announces "ready" even before the review. Substitute
    // the intended mapping in the exporter and even in its report table.
    // The original public view must remain authoritative.
    let src = OFFERS.replace(
        "contract {",
        r#"
        view v1 -> String { Open | Review => "ready" Done => "closed" }
        contract { invariant public_ready: always (view(v1) == "ready" ==> !pending(API.a))"#,
    );
    let (p, mut m) = compile(&src);
    let both = r#"(state \in {"Open", "Review"})"#;
    assert_eq!(m.tla.matches(both).count(), 1);
    m.tla = m.tla.replace(both, r#"(state \in {"Review"})"#);
    m.views.answers.values_mut().next().unwrap().insert(
        "Open".into(),
        crate::codegen_tla::views::Answer::Literal(crate::ast::ViewValue::Text("pending".into())),
    );
    let (dot, n, total) = run(&m);
    let reason = check(&p, &m, &dot, n, total).unwrap_err().1;
    assert!(
        reason.contains("source invariant Inv_public_ready"),
        "{reason}"
    );
    println!("{reason}");

    let src = OFFERS.replace(
        "contract {",
        "contract { invariant twice: always (sent(API.a) == 2)",
    );
    let (p, mut m) = compile(&src);
    let wrong = "sent_3_API_a = 2";
    assert_eq!(m.tla.matches(wrong).count(), 1);
    m.tla = m.tla.replace(wrong, "sent_3_API_a = 1");
    let (dot, n, total) = run(&m);
    let reason = check(&p, &m, &dot, n, total).unwrap_err().1;
    assert!(reason.contains("source invariant Inv_twice"), "{reason}");
    println!("{reason}");

    let src = OFFERS.replace(
        "contract {",
        "contract { witness review: in Review
        invariant history: always (seen_since(Go, Stop) ==> seen(Go))",
    );
    let (p, mut m) = compile(&src);
    let original = m.tla.clone();
    for (old, new) in [
        (
            r#"seen' = seen \cup {"Stop"}"#,
            r#"seen' = seen \cup {"Go"}"#,
        ),
        (
            r#"recent' = (recent \ {}) \cup {"Go since Stop"}"#,
            "UNCHANGED recent",
        ),
    ] {
        assert!(original.contains(old), "{old}");
        m.tla = original.replacen(old, new, 1);
        let (dot, n, total) = run(&m);
        let reason = check(&p, &m, &dot, n, total).unwrap_err().1;
        assert!(reason.contains("event history differs"), "{reason}");
        println!("{reason}");
    }

    let key = "Reach_review";
    let clause = r#"Never_Reach_review == ~((state = "Review"))"#;
    assert!(original.contains(clause));
    for (f, want) in [
        (r#"~((state = "Done"))"#, "does not hold at the end"),
        ("TRUE", "supposedly unreachable"),
        (r#"~((state = "Review"))"#, "valid"),
    ] {
        m.tla = original.replace(clause, &format!("Never_Reach_review == {f}"));
        let jar = jar();
        let w = tlc::Workspace::new().unwrap();
        let result = w.run(&jar, "Offers", &m, None).unwrap();
        assert!(result.complete);
        let dot = w.control(None).unwrap();
        let graph = check(
            &p,
            &m,
            &dot,
            result.distinct.unwrap(),
            result.generated.unwrap(),
        )
        .unwrap();
        let mut path = w.reach(&jar, "Offers", &m, key, None).unwrap();
        if want == "valid" {
            graph.confirm(key, &path).unwrap();
            let last = path.last_mut().unwrap();
            let action = std::mem::replace(&mut last.action, "Step_Open_Stop".into());
            assert!(graph
                .confirm(key, &path)
                .unwrap_err()
                .contains("control graph"));
            path.last_mut().unwrap().action = action;
            path.last_mut()
                .unwrap()
                .snapshot
                .as_mut()
                .unwrap()
                .seen
                .insert("Stop".into());
            assert!(graph
                .confirm(key, &path)
                .unwrap_err()
                .contains("control graph"));
        } else {
            let reason = graph.confirm(key, &path).unwrap_err();
            assert!(reason.contains(want), "{reason}");
            println!("{reason}");
        }
    }
}

// Removing an alternative can leave every state and event tag intact.
fn branch_loss() {
    let source = OFFERS
        .replace("-> Ok | TimedOut", "-> Ok(Bool) | Lost | TimedOut")
        .replace(
            "on API.a::{Ok | TimedOut} => enter Review",
            "
            on API.a::Ok(ready) => if ready { enter Review } else { enter Done }
            on API.a::Lost => enter Done
            on API.a::TimedOut => enter Review",
        );
    // An exact Boolean now exposes the missing input value itself. Retain
    // the independent branch test for an unprojected numeric predicate.
    omit_alternative(&source, "missing input API.a::Ok=true");
    let open = source.replace("Ok(Bool)", "Ok(Int)").replace("if ready", "if ready > 0");
    omit_alternative(&open, "missing branch Step_Open_API_a__Ok_1");
}

fn omit_alternative(source: &str, expected: &str) {
    let (p, mut m) = compile(source);
    let (raw, n, total) = run(&m);
    let baseline = check(&p, &m, &raw, n, total).unwrap().summary;
    let omit = "  \\/ Step_Open_API_a__Ok_1\n";
    assert_eq!(m.tla.matches(omit).count(), 1);
    m.tla = m.tla.replace(omit, "");
    let (dump, states, count) = run(&m);
    assert_eq!(n, states);
    assert!(count < total);
    println!(
        "alternative: {n} states, {} inputs, {} to {} edges",
        baseline.inputs,
        total - 1,
        count - 1
    );
    let checked = check(&p, &m, &dump, states, count);
    let (_, reason) = checked.unwrap_err();
    assert!(reason.contains(expected), "{reason}");
    println!("{reason}");
}

// A successful reply and a timeout are different ways to settle.
// Converting "eventually an answer" to "eventually success" makes a
// real infinite retry disappear, while leaving every edge present.
fn changed_progress() {
    let offers = r#"module Offers
version 1
external API { send readonly a(timeout: Duration) -> Ok | TimedOut }
states v1 { Open terminal Done }
machine Offers uses API {
  init() => { send API.a(timeout: 1s) enter Open }
  state Open {
    on API.a::Ok => enter Done
    on API.a::TimedOut => { send API.a(timeout: 1s) stay Open }
  }
}
contract { liveness finishes: always (in Open ~> is_terminal) }"#;
    let (p, mut m) = compile(offers);
    let original = m.tla.clone();
    let mut sizes = Vec::new();
    let probe = |name: &str, p: &Program, m: &TlaOutput| {
        let (dump, n, count) = run(m);
        let reason = check(p, m, &dump, n, count).unwrap_err().1;
        assert!(reason.contains("admits a fair violation"), "{reason}");
        println!("{name}: {n} states, {} edges, {reason}", count - 1);
        (n, count)
    };
    for (name, old, new) in [
        (
            "promotion",
            r"WF_vars(Step_Open_API_a__Ok \/ Step_Open_API_a__TimedOut)",
            "WF_vars(Step_Open_API_a__Ok)",
        ),
        (
            "target",
            r#"~> (state \in TerminalStates)"#,
            r#"~> (state = "Open")"#,
        ),
    ] {
        assert_eq!(original.matches(old).count(), 1, "{old}");
        m.tla = original.replace(old, new);
        sizes.push(probe(name, &p, &m));
    }
    let (p, mut m) = compile(&offers.replace("in Open ~> is_terminal", "in Open"));
    assert!(m.tla.contains("Live_finishes == [] "));
    m.tla = m.tla.replace("Live_finishes == [] ", "Live_finishes == ");
    sizes.push(probe("startup only", &p, &m));

    let (p, m) = compile(&offers.replace("liveness finishes", "fair API.a::Ok liveness finishes"));
    let (dump, n, count) = run(&m);
    assert!(sizes.iter().all(|size| *size == (n, count)));
    let positive = check(&p, &m, &dump, n, count).unwrap();
    assert_eq!(positive.summary.progress_checks, 1);
}

// Each changed export still passes TLC. Old clock fairness can force an
// expiry even when the program repeatedly starts a new window.
fn changed_cutoffs() {
    let source = r#"module Offers
version 1
external API { send readonly a(timeout: Duration, safe_until: Instant) -> TimedOut | Expired }
event { Extend }
states v1 { Open { limit: Instant } terminal Done }
machine Offers uses API {
  init() => {
    let deadline = now + 10s
    send API.a(timeout: 1s, safe_until: deadline)
    enter Open { limit: deadline }
  }
  state Open(s) {
    on Extend => if now >= s.limit { enter Done } else {
      let deadline = now + 10s
      send API.a(timeout: 1s, safe_until: deadline)
      enter Open { limit: deadline }
    }
    on API.a::TimedOut => if now >= s.limit { enter Done } else {
      send API.a(timeout: 1s, safe_until: s.limit)
      stay Open(s)
    }
    on API.a::Expired => enter Done
  }
}
contract { liveness deadline: always (in Open ~> in Done) }"#;
    let probe = |name: &str, app: &str, old: &str, new: &str, expected: &str| {
        let (p, mut m) = compile(app);
        assert_eq!(m.tla.matches(old).count(), 1, "{old}");
        m.tla = m.tla.replace(old, new);
        let (dump, n, total) = run(&m);
        let reason = check(&p, &m, &dump, n, total).unwrap_err().1;
        assert!(reason.contains(expected), "{name}: {reason}");
        println!("{name}: {n} states, {reason}");
    };
    probe(
        "old fairness",
        source,
        r"WF_vars(cutoffTurn = FALSE /\ ClockAdvancePastSafe)",
        "WF_vars(ClockAdvancePastSafe)",
        "source progress Live_deadline admits a fair violation",
    );
    probe(
        "lost generation",
        source,
        "cutoffTurn' = ~cutoffTurn",
        "UNCHANGED cutoffTurn",
        "cutoff differs",
    );
    let safety = source.split("contract").next().unwrap().replace(
        "on Extend => if now >= s.limit { enter Done } else",
        "on Extend =>",
    );
    probe(
        "missing clock",
        &safety,
        "  \\/ ClockAdvancePastSafe\n",
        "",
        "no ClockAdvancePastSafe successor",
    );
    probe(
        "old date",
        &safety,
        "past_safe_until' = FALSE",
        "UNCHANGED past_safe_until",
        "cutoff differs",
    );
    let separate = safety.replacen("safe_until: deadline", "safe_until: now + 1s", 1);
    probe(
        "coupled expiry",
        &separate,
        "Step_Open_API_a__Expired ==\n",
        "Step_Open_API_a__Expired ==\n  /\\ past_safe_until\n",
        "no Step_Open_API_a__Expired successor",
    );
}

fn replaced_attempt() {
    let source = r#"module Offers
version 1
external API { send readonly a(timeout: Duration) -> Ok | TimedOut }
event { Restart }
states v1 { Open terminal Done }
machine Offers uses API {
  init() => { send API.a(timeout: 1s) enter Open }
  state Open {
    on Restart => { send API.a(timeout: 1s) enter Open }
    on API.a::Ok | API.a::TimedOut => enter Done
  }
}
contract { liveness answer: always (in Open ~> is_terminal) }"#;
    let (p, mut m) = compile(source);
    let original = m.tla.clone();
    for (name, old, new, message) in [
        (
            "cancelled stream",
            r#"WF_vars("API.a" \in retryTurns /\ ("#,
            "WF_vars((",
            "source progress Live_answer admits a fair violation",
        ),
        (
            "hidden cancellation",
            r#"retryTurns' = IF "API.a" \in retryTurns
       THEN retryTurns \ {"API.a"} ELSE retryTurns \cup {"API.a"}"#,
            "UNCHANGED retryTurns",
            "retry generation differs",
        ),
    ] {
        assert_eq!(original.matches(old).count(), 1, "{old}");
        m.tla = original.replace(old, new);
        let (dump, n, total) = run(&m);
        let reason = check(&p, &m, &dump, n, total).unwrap_err().1;
        assert!(reason.contains(message), "{reason}");
        println!("{name}: {n} states, {reason}");
    }

    // Simulate a shared analysis mistake, before rendering. Remove the
    // entire generation, including the expectation in the edge checker.
    m.renewals.clear();
    m.tla = original
        .replace(",\n  retryTurns\n", "\n")
        .replace(", retryTurns>>", ">>")
        .replace(r#"WF_vars("API.a" \in retryTurns /\ ("#, "WF_vars((")
        .lines()
        .filter(|line| !line.contains("retryTurns"))
        .collect::<Vec<_>>()
        .join("\n");
    let (dump, n, total) = run(&m);
    let reason = check(&p, &m, &dump, n, total).unwrap_err().1;
    assert!(
        reason.contains("source progress Live_answer admits a fair violation"),
        "{reason}"
    );
    println!("missing analysis: {n} states, {reason}");
}

// These exports pass TLC's ordinary safety checks. The separate source
// traversal must still reject the altered queue, timer or enabledness.
fn deferred_timers() {
    let source = r#"
module Offers
version 1
event { Next Save }
states v1 { Hold Open terminal Done }
machine Offers {
  init() => enter Hold
  state Hold after 10ms => Alarm {
    defer Alarm, Save
    on Next => enter Open
  }
  state Open after 20ms => Alarm {
    on Alarm => stay Open
    on Save => stay Open
    on Next => enter Done
  }
}"#;
    let (p, mut model) = compile(source);
    let (dump, states, count) = run(&model);
    check(&p, &model, &dump, states, count).unwrap();
    let original = model.tla.clone();
    for (start, old, new, expected) in [
        (
            "Replay_Open_Alarm ==",
            "UNCHANGED timerTurn",
            "timerTurn' = 0",
            "timer generation",
        ),
        (
            "ReplayableIn_Open ==",
            r#"{"Alarm", "Save"}"#,
            r#"{"Save"}"#,
            "replay status",
        ),
        (
            "Defer_Hold_Save ==",
            "QueuedCallers(deferred)",
            "Len(deferred)",
            "no Defer_Hold_Save successor",
        ),
    ] {
        let (prefix, rest) = original.split_once(start).unwrap();
        assert!(rest.split_once("\n\n").unwrap().0.contains(old));
        model.tla = format!("{prefix}{start}{}", rest.replacen(old, new, 1));
        let (graph, states, count) = run(&model);
        let (_, reason) = check(&p, &model, &graph, states, count).unwrap_err();
        assert!(reason.contains(expected), "{reason}");
    }

    // Removing the capacity invariant must not buy a pass when a fully
    // occupied timer budget hides the only autonomous action.
    let (p, mut model) = compile(&source.replace("Next => enter Open", "Next => enter Hold"));
    model.cfg = model.cfg.replace("INVARIANT DeferredTimerCapacity\n", "");
    let (graph, states, count) = run(&model);
    let (_, reason) = check(&p, &model, &graph, states, count).unwrap_err();
    assert!(reason.contains("no room for deferred timer"), "{reason}");
}

fn counted_reads() {
    let src = OFFERS
        .replace("send API.a(timeout: 1s)", "send API.a(timeout: 1s) send API.a(timeout: 1s)")
        .replace("on API.a::{Ok | TimedOut} => enter Review",
            "on API.a::Ok => enter Review\n    on API.a::TimedOut => stay Open");
    let (p, mut m) = compile(&src);
    let (raw, n, count) = run(&m);
    check(&p, &m, &raw, n, count).unwrap();
    let original = m.tla.clone();
    // Ordinary TLC can pass its only invariant with one request missing.
    // Both the initial count and staying reply are checked separately.
    for (before, after) in [
        (r#"outbox = {"API.a", "API.a#2"}"#, r#"outbox = {"API.a"}"#),
        (r#"outbox' = outbox \ {IF "API.a#2" \in outbox THEN "API.a#2" ELSE "API.a"}"#,
         r#"outbox' = {}"#),
    ] {
        assert_eq!(original.matches(before).count(), 1);
        m.tla = original.replace(before, after);
        let (raw, n, count) = run(&m);
        assert!(check(&p, &m, &raw, n, count).is_err());
    }
}
