use crate::{checker::Checker, parser::Parser};

fn check(body: &str, expected: Option<&str>) {
    let source = format!(
        "module Probe
         version 1
         linear type Handle {{ id: String }}
         type Pair {{ a: Handle, b: Handle }}
         type Maybe = Option<Handle>
         type Work = Held(Handle) | Empty
         {body}"
    );
    let program = Parser::parse_source(&source).expect("probe must parse");
    let errors = Checker::check(&program);
    match expected {
        Some(code) => assert!(errors.iter().any(|e| e.code == code), "{body}: {errors:?}"),
        None => assert!(errors.is_empty(), "{body}: {errors:?}"),
    }
}

#[test]
fn match_requires_ownership_of_each_linear_payload() {
    check(
        "fn drop(h: Work) -> Bool { match h { Some => true None => false } }",
        Some("E0606"),
    );
    check(
        "fn drop(h: Handle) -> Bool { match h { Some => true None => false } }",
        Some("E0606"),
    );
    for expr in [
        "match h { Some => true None => false }",
        "match h { Some(x) => true None => false }",
        "match h { Some(x) => x.id == \"\" None => false }",
    ] {
        check(
            &format!("fn drop(h: Maybe) -> Bool {{ {expr} }}"),
            Some("E0204"),
        );
    }
    check(
        "fn drop(h: Result<String, Handle>) -> Bool { match h { Ok => true Err => false } }",
        Some("E0204"),
    );
    check(
        "fn drop(h: Work) -> Bool { match h { Held => true Empty => false } }",
        Some("E0204"),
    );
    check(
        "fn drop(h: Handle) -> Bool { match Some(h) { Some(x) => true None => false } }",
        Some("E0204"),
    );
    check(
        "fn keep(h: Maybe) -> Maybe { match h { Some(x) => Some(x) None => None } }",
        None,
    );
    check(
        "fn plain(h: Option<String>) -> Bool { match h { Some => true None => false } }",
        None,
    );
}

#[test]
fn expression_branches_must_agree_on_ownership() {
    for expr in [
        "if flag { h } else { Handle { id: \"new\" } }",
        "match m { Some => h None => Handle { id: \"new\" } }",
    ] {
        check(&format!("fn dup(h: Handle, flag: Bool, m: Option<String>) -> Pair {{ Pair {{ a: {expr}, b: h }} }}"), Some("E0205"));
    }
    check(
        "fn dup(h: Handle, flag: Bool) -> Pair { Pair { a: if flag { h } else { h }, b: h } }",
        Some("E0205"),
    );
    check(
        "fn keep(h: Handle, m: Option<String>) -> Handle { match m { Some => h None => h } }",
        None,
    );
    check(
        "fn keep(h: Handle, flag: Bool) -> Handle { if flag { let a = h a } else { h } }",
        None,
    );
}

#[test]
fn branch_results_and_locals_remain_linear() {
    check("fn drop(flag: Bool) -> Bool { let a = if flag { None } else { Some(Handle { id: \"x\" }) } true }", Some("E0204"));
    check("fn drop(flag: Bool) -> Bool { if flag { let a = Handle { id: \"x\" } true } else { false } }", Some("E0204"));
    check(
        "fn drop(h: Handle, m: Maybe) -> Maybe { match m { Some(h) => Some(h) None => Some(h) } }",
        Some("E0204"),
    );
}

#[test]
fn transition_match_keeps_moves_across_nested_blocks() {
    let machine = |arm: &str| {
        format!(
            "
        event {{ Stop }}
        states v1 {{ Running {{ item: Maybe }} terminal Done }}
        machine Example(id: String) {{
          init() => enter Running {{ item: Some(Handle {{ id: id }}) }}
          state Running(s) {{
            on Stop => match s.item {{ {arm} None => enter Done }}
          }}
        }}"
        )
    };
    check(&machine("Some => enter Done"), Some("E0204"));
    check(&machine("Some(x) => stay Running(s)"), Some("E0204"));
    check(&machine("Some(x) => stay Running { item: Some(x) }"), None);
    check(&machine("Some(x) => { let moved = x if true { stay Running { item: Some(x) } } else { stay Running { item: Some(moved) } } }"), Some("E0205"));
}

#[test]
fn tla_only_clears_the_slot_that_was_closed() {
    // Deliberately bypass the checker. A checker regression must remain visible
    // to the terminal-state invariant even if two fields have the same type.
    for tail in ["enter Done", "stay Running { left: None, right: None }"] {
        let source = format!(
            r#"
            module Probe
            version 1
            linear type Handle {{ id: String }}
            event {{ Stop }}
            states v1 {{ Running {{ left: Option<Handle>, right: Option<Handle> }} terminal Done }}
            machine Example(id: String) {{
              init() => enter Running {{ left: Some(Handle {{ id: id }}), right: Some(Handle {{ id: id }}) }}
              state Running(s) {{
                on Stop => match s.left {{
                  Some(x) => {{ let alias = x close alias {tail} }}
                  None => enter Done
                }}
              }}
            }}"#
        );
        let program = Parser::parse_source(&source).unwrap();
        let module = crate::decision::Module::lower(&program).unwrap();
        let tla = crate::codegen_tla::emit_tla(&module, "probe.gamma").unwrap().tla;
        let action = tla
            .split_once("Step_Running_Stop_0 ==")
            .unwrap()
            .1
            .split("\n\n")
            .next()
            .unwrap();
        assert!(action.contains("lin_left' = FALSE"), "{action}");
        assert!(action.contains("UNCHANGED lin_right"), "{action}");
        assert!(!tla.contains("lin_right' = FALSE"));
    }
}

#[test]
fn suspensions_and_inbound_events_cannot_discard_linear_payloads() {
    let machine = "
        event { Stop }
        states v1 { Running(Handle) terminal Done }
        machine Example(id: String) {
          init() => enter Running(Handle { id: id })
          state Running(h) { on Stop => stay Running(h) }
        }";
    check(machine, None);
    check(
        &machine.replace(
            "Running(h) { on Stop => stay Running(h)",
            "Running { on Stop => enter Done",
        ),
        Some("E0204"),
    );
    check(
        &machine.replace("event { Stop }", "event { Stop(Handle) }"),
        Some("E0204"),
    );
    let upgrade = machine.replace(
        "states v1",
        "states v1 { Old(Handle) } migrate v1 -> v2 { Old => Done } states v2",
    );
    let source =
        format!("module Upgraded\nversion 2\nlinear type Handle {{ id: String }}\n{upgrade}");
    let program = Parser::parse_source(&source).unwrap();
    assert!(Checker::check(&program).iter().any(|d| d.code == "E0204"));
}

#[test]
fn expressions_cannot_disguise_a_drop_as_a_read() {
    check(
        "fn drop(a: Handle, b: Handle) -> Bool { a == b }",
        Some("E0204"),
    );
    check(
        "fn drop(h: Handle) -> String { (if true { h } else { h }).id }",
        Some("E0204"),
    );
    check(
        "fn drop(h: Handle) -> Bool { let bogus = Bogus(h) true }",
        Some("E0105"),
    );
    check(
        "fn drop(p: Pair) -> Pair { p with { a: Handle { id: \"new\" } } }",
        Some("E0204"),
    );
    check(
        "fn keep(a: Handle) -> Handle { let ok = a.id == \"x\" a }",
        None,
    );
}

#[test]
fn a_reply_can_release_one_handle_on_each_path() {
    let pair = |body: &str| {
        format!(r#"
          external Jobs {{
            send drain(id: String, timeout: Duration)
              -> Drained closes Handle | TimedOut | UncertainCrash
          }}
          event {{}}
          states v1 {{
            Draining {{ first: Handle, second: Handle }}
            Last(Handle)
            terminal Done
          }}
          machine Two(a: String, b: String) uses Jobs {{
            init() => {{
              send Jobs.drain(a, timeout: 1s)
              enter Draining {{ first: Handle {{ id: a }}, second: Handle {{ id: b }} }}
            }}
            state Draining(s) {{
              ignore Jobs.drain::TimedOut
              ignore Jobs.drain::UncertainCrash
              on Jobs.drain::Drained => {{ {body} }}
            }}
            state Last(h) {{
              ignore Jobs.drain::TimedOut
              ignore Jobs.drain::UncertainCrash
              on Jobs.drain::Drained => {{ close h enter Done }}
            }}
          }}"#)
    };
    for body in [
        "close s.first close s.second enter Done",
        "let h = s.first close h if true { close s.second enter Done } else { enter Last(s.second) }",
        "close s.second match Some(a) { Some(x) => { close s.first enter Done } None => enter Last(s.first) }",
        "if let Some(x) = Some(a) { let h = Handle { id: x } close h } close s.first enter Last(s.second)",
        "if let None = Some(a) { } else { let h = Handle { id: b } close h } close s.first enter Last(s.second)",
    ] {
        check(&pair(body), Some("E0210"));
    }
    check(&pair("close a stay Draining(s)"), Some("E0204"));
    check(&pair("close s.first.id stay Draining(s)"), Some("E0204"));
    check(&pair("close missing stay Draining(s)"), Some("E0204"));
    check(&pair("close s.first close s.first enter Last(s.second)"), Some("E0205"));
    check(&pair("if a == b { close s.first enter Last(s.second) } else { let x = s.first close x enter Last(s.second) }"), None);
    check(&pair("match Some(a) { Some(x) => { close s.first enter Last(s.second) } None => { close s.first enter Last(s.second) } }"), None);
    // Ignoring the evidence is safe if both obligations are preserved.
    check(&pair("stay Draining(s)"), None);
}

#[test]
fn do_not_finish_while_issuing_a_command() {
    let application = |init: &str, start: &str| {
        format!(r#"
          external API {{
            send readonly read(timeout: Duration) -> Ok | TimedOut
            send write(id: String, timeout: Duration) -> Ok | TimedOut | UncertainCrash
            emit notify(id: String)
          }}
          event {{ Start }}
          states v1 {{ Ready Waiting terminal Done }}
          machine Work(id: String) uses API {{
            init() => {{ {init} }}
            state Ready {{ on Start => {{ {start} }} }}
            state Waiting {{
              ignore Start
              on API.write::{{Ok | TimedOut | UncertainCrash}} => enter Done
              on API.read::{{Ok | TimedOut}} => enter Done
            }}
          }}"#)
    };
    let read = "send API.read(timeout: 1s)";
    let write = "send API.write(id, timeout: 1s)";
    check(&application(&format!("{read} enter Done"), "enter Done"), Some("E0609"));
    for start in [
        format!("{write} enter Done"),
        format!("{write} if id == \"x\" {{ enter Done }} else {{ enter Waiting }}"),
        format!("match Some(id) {{ Some(x) => {{ {read} enter Done }} None => enter Waiting }}"),
        format!("if let Some(x) = Some(id) {{ {write} }} enter Done"),
    ] {
        check(&application("enter Ready", &start), Some("E0609"));
    }
    check(&application("enter Ready", "emit API.notify(id) enter Done"), None);
    check(&application("enter Ready", &format!("if id == \"x\" {{ enter Done }} else {{ {write} enter Waiting }}")), None);
}

#[test]
fn event_and_attempt_names_cannot_take_over_a_saved_handle() {
    let event = "
        event { Replace(String) }
        states v1 { Saved(Handle) terminal Done(String) }
        machine Example {
          init(h: Handle) => enter Saved(h)
          state Saved(job) { on Replace(job) => enter Done(job) }
        }";
    check(event, Some("E0204"));
    let two = event.replace("Replace(String)", "Replace(Handle)")
        .replace("enter Done(job)", "stay Saved(job)");
    check(&two, Some("E0204"));
    check("
        external API { send readonly read(timeout: Duration) -> OkRead | TimedOut }
        event { Go }
        states v1 { Saved(Handle) Waiting(AttemptId) }
        machine Example uses API {
          init(h: Handle) => enter Saved(h)
          state Saved(job) { on Go => { let job = send API.read(timeout: 1s) enter Waiting(job) } }
          state Waiting { ignore Go on API.read::{OkRead | TimedOut} => stay Waiting(1) }
        }", Some("E0204"));
}

#[test]
fn a_grouped_handler_binds_one_consistent_payload() {
    let group = "
        external API { send readonly read(timeout: Duration) -> One(Handle) | Two(Handle) | TimedOut }
        states v1 { Ready Holding(Handle) terminal Missing }
        machine Example uses API {
          init() => { send API.read(timeout: 1s) enter Ready }
          state Ready {
            on API.read::{One(job) | Two(job)} => enter Holding(job)
            on API.read::TimedOut => enter Missing
          }
          state Holding(h) {}
        }";
    check(group, None);
    check(&group.replace("Two(job)", "Two(other)"), Some("E0606"));
    check(&group.replace("Two(Handle)", "Two(String)"), Some("E0606"));
    check(&group.replace("Two(job)", "Two"), Some("E0606"));
}

#[test]
fn an_inert_queue_cannot_own_linear_events() {
    let source = "
        event { Add(Handle) Skip }
        states v1 { Waiting terminal Done }
        machine Example {
          init() => enter Waiting
          state Waiting { defer Add on Skip => enter Done }
        }";
    check(source, Some("E0204"));
    check(&source.replace("Add(Handle)", "Add(Option<Pair>)"), Some("E0204"));
    check(&source.replace("defer Add", "ignore Add"), Some("E0204"));
    check(&source.replace("defer Add", "on Add(_) => enter Done"), Some("E0204"));
    check(&source.replace("Add(Handle)", "Add(String)"), None);
}

#[test]
fn a_best_effort_notification_or_cancellable_send_cannot_discharge_a_handle() {
    let emit = "
        external API { emit log(item: Handle) }
        event { Skip }
        states v1 { Held(Handle) terminal Done }
        machine Example uses API {
          init(h: Handle) => enter Held(h)
          state Held(job) { on Skip => { emit API.log(job) enter Done } }
        }";
    check(emit, Some("E0204"));
    check(&emit.replace("item: Handle", "item: String")
        .replace("log(job) enter Done", "log(job.id) stay Held(job)"), None);
    let send = "
        external API { send readonly read(item: Maybe, timeout: Duration) -> Found | TimedOut }
        event { Skip }
        states v1 { Held(Handle) Waiting terminal Done }
        machine Example uses API {
          init(h: Handle) => enter Held(h)
          state Held(job) { on Skip => { send API.read(item: Some(job), timeout: 1s) enter Waiting } }
          state Waiting { on Skip => enter Done on API.read::{Found | TimedOut} => enter Done }
        }";
    check(send, Some("E0204"));
}

#[test]
fn moving_a_group_and_one_of_its_members_is_not_two_independent_moves() {
    let decl = "type Box { pair: Pair, label: String }\ntype Saved = Box\ntype Double { whole: Box, copy: Handle }";
    for body in [
        "let copy = old.pair.a Double { whole: old, copy: copy }",
        "let alias = old let copy = alias.pair.b Double { whole: alias, copy: copy }",
        "Double { whole: old, copy: old.pair.a }",
    ] {
        check(&format!("{decl} fn dup(old: Saved) -> Double {{ {body} }}"), Some("E0205"));
    }
    check(&format!("{decl} fn bad(old: Saved) -> Pair {{ let moved = old.pair.a
        let label = old.pair.a.id Pair {{ a: moved, b: old.pair.b }} }}"), Some("E0205"));
    check(&format!("{decl} fn split(old: Saved, flag: Bool) -> Pair {{
       let id = old.pair.a.id
       let first = if flag {{ old.pair.a }} else {{ old.pair.a }}
       Pair {{ a: old.pair.b, b: first }} }}"), None);
    check("fn move(p: Pair) -> Pair { let a = p.a Pair { a: a, b: p.b } }", None);
    check("fn dup(p: Pair) -> Pair { Pair { a: p.a, b: p.a } }", Some("E0205"));
    check("fn keep(p: Option<Pair>) -> Option<Pair> {
        match p { None => None Some(x) => Some(Pair { a: x.b, b: x.a }) }
    }", None);
}

#[test]
fn carrying_a_nested_state_cannot_restore_a_moved_or_overwritten_member() {
    let machine = "
        type Box { pair: Pair }
        type Saved = Box
        event { Go }
        states v1 { Start(Saved) End { old: Box, copy: Handle } }
        machine Example {
          init(b: Saved) => enter Start(b)
          state Start(s) { on Go => { let copy = s.pair.a enter End { old: s, copy: copy } } }
          state End(e) { ignore Go }
        }";
    check(machine, Some("E0205"));
    let public = machine.replace("let copy = s.pair.a", "let read = s.pair.a.id let copy = Handle { id: \"fresh\" }");
    check(&public, None);
    let fresh = "Pair { a: Handle { id: \"1\" }, b: Handle { id: \"2\" } }";
    let dropped = machine.replace("let copy = s.pair.a enter End { old: s, copy: copy }",
        &format!("stay Start(s with {{ pair: {fresh} }})"));
    check(&dropped, Some("E0204"));
    let moved = dropped.replace(fresh, "Pair { a: s.pair.b, b: s.pair.a }");
    check(&moved, None);
    let init = machine.replace("enter Start(b)", "{ let h = b.pair.a enter End { old: b, copy: h } }")
        .replace("let copy = s.pair.a enter End { old: s, copy: copy }", "stay Start(s)");
    check(&init, Some("E0205"));
}

#[test]
fn explicitly_linear_enums_cannot_be_consumed_by_reading_their_tag() {
    let tag = "linear type Ticket = Active(String) | Inactive";
    check(&format!("{tag} fn discard(t: Ticket) -> Bool {{
        match t {{ Active(id) => id == \"x\" Inactive => true }}
    }}"), Some("E0204"));
    let machine = format!("{tag}
        event {{ Skip }}
        states v1 {{ HeldTicket(Ticket) terminal Done }}
        machine Example {{
          init(h: Ticket) => enter HeldTicket(h)
          state HeldTicket(t) {{
            on Skip => match t {{ Active => enter Done Inactive => enter Done }}
          }}
        }}");
    check(&machine, Some("E0204"));
    check(&machine.replace("match t { Active => enter Done Inactive => enter Done }",
        "{ if let Active(id) = t { let observed = id } stay HeldTicket(t) }"), None);
    check("fn carry(w: Work) -> Work {
        match w { Held(h) => Held(h) Empty => Empty }
    }", None);
}

#[test]
fn aliases_inherit_qualifiers_instead_of_silently_losing_them() {
    for decl in ["linear type H = String", "sealed type T = Int where self > 0",
                 "linear sealed type U = Option<String>"] {
        let source = format!("module Probe\nversion 1\n{decl}");
        let error = Parser::parse_source(&source).unwrap_err();
        assert!(error.contains("inherits its base type"), "{error}");
    }
    check("type Alias = Handle fn drop(h: Alias) -> Bool { true }", Some("E0204"));
    check("type Alias = Handle fn carry(h: Alias) -> Handle { h }", None);
    check("sealed type T = Good(String) | Bad", None);
}

#[test]
fn a_runner_delivery_cannot_certify_external_release() {
    for (name, sig) in [
        ("read", "Found | TimedOut closes Handle"),
        ("write", "Done | TimedOut | UncertainCrash closes Handle"),
        ("late", "Done | TimedOut | Expired closes Handle"),
        ("ok", "Done closes Handle | TimedOut"),
    ] {
        let readonly = if name == "write" { "" } else { "readonly" };
        let cutoff = if name == "late" { ", safe_until: Instant" } else { "" };
        check(
            &format!(
                "external Jobs {{ send {readonly} {name}(id: String, timeout: Duration{cutoff}) -> {sig} }}"
            ),
            (name != "ok").then_some("E0207"),
        );
    }
}

#[test]
fn a_record_update_uses_its_own_payload_and_declared_refinements() {
    let base = r#"
        type Rate = Int where self > 0
        event { Tick { fee_bps: Rate } }
        states v1 { Open { feeBps: Int } terminal Done(Int) }
        machine M {
          init() => enter Open { feeBps: 0 }
          state Open(st) {
            on Tick(input) => {
              let alias = input
              let b = alias with { fee_bps: 3 }
              enter Done(b.fee_bps)
            }
          }
        }"#;
    check(base, None);
    check(&base.replace("fee_bps: 3", "feeBps: 3"), Some("E0106"));
    check(&base.replace("fee_bps: 3", "fee_bps: true"), Some("E0110"));
    check(&base.replace("fee_bps: 3", "fee_bps: 0"), Some("E0109"));
    let unit = base.replace("Open { feeBps: Int }", "Open")
        .replace("Open { feeBps: 0 }", "Open").replace("Open(st)", "Open");
    check(&unit, None);
    check(&unit.replace("fee_bps: 3", "bogus: 3"), Some("E0106"));
    check(&unit.replace("fee_bps: 3", "fee_bps: false"), Some("E0110"));
}

#[test]
fn updates_cannot_hide_a_linear_field_or_turn_a_scalar_into_an_object() {
    for ty in ["Int", "String", "Bool", "Option<Int>", "Result<Int, String>", "List<Int>", "Map<String, Int>"] {
        let body = format!("fn mutate(n: {ty}) -> {ty} {{ n with {{ other: 3 }} }}");
        check(&body, Some("E0106"));
    }
    check("type Color = Red | Blue fn mutate(c: Color) -> Color { c with { other: 3 } }", Some("E0106"));
    let event = r#"
        event { Start }
        external Jobs { send readonly make(timeout: Duration) -> New { task: Handle } | TimedOut }
        states v1 { Open Holding(Handle) }
        machine M uses Jobs {
          init() => { send Jobs.make(timeout: 5s) enter Open }
          state Open {
            ignore Start
            on Jobs.make::TimedOut => stay Open
            on Jobs.make::New(input) => {
              let b = input with { task: Handle { id: "new" } }
              enter Holding(b.task)
            }
          }
          state Holding(h) { on Start => stay Holding(h) }
        }"#;
    check(event, Some("E0204"));
    check(&event.replace(r#"input with { task: Handle { id: "new" } }"#, "input"), None);
}

#[test]
fn a_variant_update_cannot_substitute_a_fresh_job() {
    let source = r#"
        type Request = Run { job: Handle }
        event { Tick }
        states v1 { Waiting(Handle) }
        machine M {
          init(req: Request) => match req {
            Run(input) => {
              let b = input with { job: Handle { id: "other" } }
              enter Waiting(b.job)
            }
          }
          state Waiting(h) { on Tick => stay Waiting(h) }
        }"#;
    check(source, Some("E0204"));
    check(&source.replace(r#"input with { job: Handle { id: "other" } }"#, "input"), None);
}
