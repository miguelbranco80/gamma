use super::*;
use crate::{checker::Checker, codegen_ts::emit_typescript, decision::Module, parser::Parser};

// Each fixture has just one outgoing action. Change the actual TypeScript,
// keeping the parser, validated decision and expression reader untouched.
fn mutations(source: &str, edits: &[(&str, &str)]) {
    let p = Parser::parse_source(source).unwrap();
    let errors = Checker::check(&p);
    assert!(errors.is_empty(), "{errors:?}");
    let module = Module::lower(&p).unwrap();
    let machine = module.machine.as_ref().unwrap();
    let step = machine
        .initial
        .steps
        .iter()
        .chain(
            machine
                .states
                .iter()
                .flat_map(|s| &s.reactions)
                .flat_map(|r| &r.body.steps),
        )
        .find(|s| {
            matches!(
                s,
                Step::Emit { .. } | Step::Reply { .. } | Step::Send { .. } | Step::Cancel { .. }
            )
        })
        .unwrap();
    let ts = emit_typescript(&module, "test.gamma", "@gamma/runtime");
    let push = ts
        .lines()
        .find(|s| {
            [
                "emits.push(",
                "transfers.push(",
                "outboxCmds.push(",
                "cancelledAttempts.push(",
            ]
            .iter()
            .any(|prefix| s.trim_start().starts_with(prefix))
        })
        .unwrap();
    let valid = |s: &str| mismatch(s, step, &BTreeSet::new(), None, 0, 0, false).is_none();
    assert!(valid(push));
    assert!(!valid(""));
    assert!(!valid(&format!("{push}\n{push}")));
    for (from, to) in edits {
        let changed = push.replacen(from, to, 1);
        assert_ne!(changed, push, "{from}");
        assert!(!valid(&changed), "{changed}");
    }
}

#[test]
fn out_of_order_labels_include_refinements_and_transport_metadata() {
    mutations(
        r#"
module Dispatch
version 1
type Id = String where self != ""
type Wait = Duration where self > 0
external Desk {
  send ship(payer_id: Id, recipient_id: Id, timeout: Wait, safe_until: Instant)
    -> Posted | Expired | TimedOut | UncertainCrash
}
event {}
states v1 { Pending terminal Done }
machine Dispatch uses Desk {
  init(a: Id, b: Id) => {
    let partner = b
    send Desk.ship(recipient_id: partner, safe_until: 9s, timeout: 2s, payer_id: a)
    enter Pending
  }
  state Pending {
    on Desk.ship::Posted | Desk.ship::Expired | Desk.ship::TimedOut | Desk.ship::UncertainCrash => { enter Done }
  }
}"#,
        &[
            ("Desk.ship", "Desk.cancel"),
            ("recipientId", "payerId"),
            ("g$partner", "g$a"),
            ("assertId(g$a)", "g$a"),
            ("assertWait(2000)", "assertWait(9000)"),
            (", safeUntilMs: 9000", ""),
            ("readonly: false", "readonly: true"),
            ("allocAttemptId()", "1"),
        ],
    );
}

#[test]
fn an_emit_keeps_transport_like_labels_in_its_payload() {
    mutations(
        r#"
module Notify
version 1
external Desk { emit notify(timeout: Duration, safe_until: Instant) }
event {}
states v1 { terminal Done }
machine Notify uses Desk {
    init() => { emit Desk.notify(safe_until: 9s, timeout: 2s) enter Done }
}"#,
        &[
            ("Desk.notify", "Desk.update"),
            ("timeout: 2000", "timeoutMs: 2000"),
            ("safeUntil: 9000", "safeUntil: 2000"),
        ],
    );
}

#[test]
fn a_local_call_and_reply_have_distinct_roles_even_with_same_typed_values() {
    mutations(
        r#"
module Insert
version 1
external Items { call store(item: String) -> Stored(String) }
task Insert(item: String) -> String uses Items {
    let result: String = await Items.store(item) as Waiting {
        Stored(answer) => resume answer
    }
    return result
}"#,
        &[
            ("Items.store", "Items.fetch"),
            ("subject:", "value:"),
            ("allocAttemptId()", "1"),
        ],
    );
    mutations(
        r#"
module Writer
version 1
external Items { call store(item: String) -> Stored(String) }
event { Confirm(String) }
states v1 { Holding(String) terminal Done }
machine Writer uses Items {
    init(item: String) => enter Holding(item)
    state Holding(s) {
        on Confirm(n) => { reply Items.store(s, n) enter Done }
    }
}"#,
        &[
            ("reply", "call"),
            ("Items.store", "Items.fetch"),
            ("subject: g$s, value: g$n", "subject: g$n, value: g$s"),
        ],
    );
}

#[test]
fn an_observed_command_keeps_the_pre_send_alias_and_the_new_attempt() {
    let p = Parser::parse_source(
        r#"
module Dispatch
version 1
type Route { payer: String, recipient: String }
external Desk {
  send readonly inspect(payer_id: String, recipient_id: String, timeout: Duration)
    -> Found | TimedOut
}
event {}
states v1 { Pending(AttemptId) terminal Done }
machine Dispatch uses Desk {
  init(route: Route) => {
    let contact = route.recipient
    let contact = send Desk.inspect(recipient_id: contact, timeout: 2s, payer_id: route.payer)
    enter Pending(contact)
  }
  state Pending(id) {
    on Desk.inspect::Found | Desk.inspect::TimedOut => { enter Done }
  }
}
"#,
    )
    .unwrap();
    assert!(Checker::check(&p).is_empty());
    let module = Module::lower(&p).unwrap();
    let step = &module.machine.as_ref().unwrap().initial.steps[1];
    let ts = crate::codegen_ts::emit_release_probe(&module, "test.gamma", "@gamma/runtime");
    let push = ts
        .lines()
        .find(|s| s.trim_start().starts_with("outboxCmds.push("))
        .unwrap();
    let indent = push.len() - push.trim_start().len();
    let mut reads = Reads::default();
    reads
        .aliases
        .insert("contact".into(), format!("$read{indent}_0"));
    let valid =
        |s: &str| mismatch(s, step, &BTreeSet::new(), Some(&reads), indent, 1, true).is_none();
    assert!(valid(push));
    assert!(!valid(&push.replace("\"recipientId\"", "\"payerId\"")));
    assert!(!valid(&push.replace("g$contact", "g$route.payer")));
    assert!(!valid(
        &push.replace(&format!("$attempt{indent}"), "g$contact")
    ));
}

#[test]
fn cancellation_uses_the_requested_attempt() {
    mutations(
        r#"
module Stop
version 1
event { Withdraw(AttemptId) }
states v1 { Ready terminal Done }
machine Stop {
    init() => enter Ready
    state Ready {
        on Withdraw(attempt) => { cancel attempt enter Done }
    }
}"#,
        &[("cancelledAttempts", "outboxCmds"), ("g$attempt", "1")],
    );
}
