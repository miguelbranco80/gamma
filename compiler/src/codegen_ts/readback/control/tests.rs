use super::*;
use crate::{
    checker::Checker,
    codegen_ts::{emit_block, emit_typescript, Scope},
    decision::Module,
    parser::Parser,
};

fn checked(source: &str) -> crate::ast::Program {
    let p = Parser::parse_source(source).unwrap();
    let diagnostics = Checker::check(&p);
    assert!(diagnostics.is_empty(), "{diagnostics:?}");
    p
}

// Reconstruct spans for these small fixtures only. Production records each
// span when its body is emitted and does not search by text or line number.
fn locate<'b, 'p>(output: &str, body: &'b Decision<'p>, indent: usize) -> Block<'b, 'p> {
    let mut text = String::new();
    let scope = Scope {
        names: BTreeSet::new(),
        local: false,
        keys: &[],
        reads: None,
    };
    let mut slot = emit_block(
        &mut text,
        body,
        indent,
        "test.gamma",
        &BTreeSet::new(),
        scope,
    );
    assert_eq!(output.matches(&text).count(), 1);
    slot.start = output.find(&text).unwrap();
    slot.end += slot.start;
    slot
}

#[test]
fn the_correct_arms_must_serve_the_correct_events_and_condition() {
    let p = checked(
        r#"
module Notice
version 1
external Desk { emit notify(who: String) }
event { Alert(Bool) Quiet Later Other }
states v1 { Open(String) terminal Done }
machine Notice uses Desk {
  init(who: String) => enter Open(who)
  state Open(name) {
    defer Later
    ignore Other
    on Alert(flag) => {
      if flag {
        emit Desk.notify(name)
        enter Done
      } else { enter Done }
    }
    on Quiet => { enter Done }
  }
}
"#,
    );
    let module = Module::lower(&p).unwrap();
    let ts = emit_typescript(&module, "test.gamma", "@gamma/runtime");
    let m = module.machine.as_ref().unwrap();
    let start = ts.find("    switch (state.tag)").unwrap();
    let output = &ts[start..ts.find("  },\n};\n").unwrap()];
    let on = &m.states[0].reactions;
    let mut pieces = [
        locate(output, &on[0].body, 12),
        locate(output, &on[1].body, 12),
    ];
    let valid = |s: &str, blocks: &[Block]| {
        dispatch(
            s,
            0,
            m,
            blocks,
            &[],
            &["\"Done\"".into()],
            &BTreeMap::from([("Alert".into(), "boolean".into())]),
        )
        .is_none()
    };
    assert!(valid(output, &pieces));
    // Equal lengths keep all recorded offsets unchanged.
    for (from, to) in [
        ("Alert", "Quiet"),
        ("Later", "Other"),
        ("Other", "Later"),
        ("event.payload", "state.payload"),
        ("state.value", "event.value"),
        ("event.kind", "state.kind"),
    ] {
        let changed = output.replacen(from, to, 1);
        assert_ne!(changed, output);
        assert!(!valid(&changed, &pieces), "{from}");
    }
    let exit = &on[0].body.exit;
    let Exit::Branch { yes, no, .. } = exit else {
        panic!()
    };
    let body = &output[pieces[0].start..pieces[0].end];
    let mut arms = [locate(body, yes, 14), locate(body, no, 14)];
    let test = |s: &str, slots: &[Block]| branch(s, 0, exit, slots, &BTreeSet::new());
    assert!(test(body, &arms));
    assert!(!test(&body.replace("g$flag", "g$name"), &arms));
    arms[0].source = no;
    assert!(!test(body, &arms));
    pieces[0].source = &on[1].body;
    assert!(!valid(output, &pieces));
}

#[test]
fn a_match_must_keep_its_scrutinee_tag_and_binding() {
    let p = checked(
        r#"
module Choice
version 1
type Side = Left(String) | Next(String)
event { Pick(Side) }
states v1 { Open terminal Done(String) }
machine Choice {
  init() => enter Open
  state Open {
    on Pick(x) => {
      match x {
        Left(a) => enter Done(a)
        Next(b) => enter Done(b)
      }
    }
  }
}
"#,
    );
    let module = Module::lower(&p).unwrap();
    let ts = emit_typescript(&module, "test.gamma", "@gamma/runtime");
    let decision = &module.machine.as_ref().unwrap().states[0].reactions[0].body;
    let slot = locate(&ts, decision, 12);
    let text = &ts[slot.start..slot.end];
    let Exit::Case { arms, .. } = &decision.exit else {
        panic!()
    };
    let blocks: Vec<_> = arms.iter().map(|a| locate(text, &a.body, 16)).collect();
    let valid = |s: &str| branch(s, 0, &decision.exit, &blocks, &BTreeSet::new());
    assert!(valid(text));
    for (from, to) in [("Left", "Next"), ("g$x", "g$y"), ("const g$a", "const g$b")] {
        assert!(!valid(&text.replacen(from, to, 1)));
    }
}

#[test]
fn two_states_may_reuse_a_timer_name_in_another_states_silent_fallback() {
    let p = checked(
        r#"
module Retry
version 1
event { Start }
states v1 { Open First Second terminal Done }
machine Retry {
  init() => enter Open
  state Open {
    on Start => { enter First }
  }
  state First after 10ms => Wake {
    ignore Start
    on Wake => { enter Second }
  }
  state Second after 20ms => Wake {
    ignore Start
    on Wake => { enter Done }
  }
}
"#,
    );
    let module = Module::lower(&p).unwrap();
    emit_typescript(&module, "test.gamma", "@gamma/runtime");
}

#[test]
fn the_previous_binding_supplies_the_initializer_but_not_the_continuation() {
    let mut names = BTreeSet::from(["selected".into()]);
    let (mut text, mut depth) = (String::new(), 4);
    crate::codegen_ts::emit_let(
        &mut text,
        &mut depth,
        &mut names,
        "selected",
        "g$selected.next",
        1,
    );
    let valid = |s: &str| declaration(s, "selected", "g$selected.next", 4, true);
    assert_eq!(depth, 6);
    assert!(valid(&text));
    assert!(!valid(text.lines().next().unwrap()));
    assert!(!valid(&text.replace("g$selected.next", "g$selected.prev")));
    assert!(!valid(&text.replace(" = $let4", " = $let2")));
    assert!(!valid(&text.replace("const g$selected", "const g$other")));
}

#[test]
fn a_return_preserves_the_enter_flag_queues_and_exact_timer() {
    let p = checked(
        r#"
module Tick
version 1
states v1 { Waiting(Int) terminal Done }
machine Tick {
    init(seed: Int) => enter Waiting(seed)
    state Waiting(n) after 4s => Wake {
        on Wake => { enter Done }
    }
}
"#,
    );
    let module = Module::lower(&p).unwrap();
    let ts = emit_typescript(&module, "test.gamma", "@gamma/runtime");
    let commit = &module.machine.as_ref().unwrap().initial.exit;
    let text = ts
        .lines()
        .map(str::trim_start)
        .find(|s| s.starts_with("return { nextState:"))
        .unwrap();
    let valid = |s: &str, local| Reader::new(s, &BTreeSet::new(), None).commit(commit, local);
    assert!(valid(text, false));
    assert!(!valid(text, true));
    assert!(valid(&text.replace("timers:", "transfers, timers:"), true));
    for (old, new) in [
        ("entered: true", "entered: false"),
        ("emits,", "emits: [],"),
        ("outboxCmds,", "outboxCmds: [],"),
        ("cancelledAttempts,", ""),
        ("Waiting", "Done"),
        ("g$seed", "0"),
        ("Wake", "Wait"),
        ("4000", "400"),
    ] {
        assert!(!valid(&text.replace(old, new), false), "{old}");
    }
}

#[test]
fn optimized_helper_arms_remain_attached_to_their_condition() {
    let p = checked(
        "module Price\nversion 1\nfn fee(flag: Bool) -> Int { if flag { 100 } else { 200 } }",
    );
    let f = &p.functions[0];
    let Expr::If {
        then_expr,
        else_expr,
        ..
    } = &f.body
    else {
        panic!()
    };
    let mut out = String::new();
    let sealed = BTreeSet::new();
    crate::codegen_ts::emit_fn_body(&mut out, f, &f.body, 0, &sealed, None, BTreeSet::new());
    let (left, right) = (out.find('\n').unwrap() + 1, out.find("} else {\n").unwrap());
    let mut spans = [
        Span {
            source: then_expr.as_ref(),
            start: left,
            end: right,
        },
        Span {
            source: else_expr.as_ref(),
            start: right + "} else {\n".len(),
            end: out.rfind("}\n").unwrap(),
        },
    ];
    assert!(helper(&out, 0, &f.body, &spans, &sealed, None));
    assert!(!helper(
        &out.replace("g$flag", "g$skip"),
        0,
        &f.body,
        &spans,
        &sealed,
        None
    ));
    spans[0].source = else_expr;
    assert!(!helper(&out, 0, &f.body, &spans, &sealed, None));
}

#[test]
fn if_let_checks_pattern_binding_and_both_action_lists() {
    let p = checked(
        r#"
module Desk
version 1
external Host { emit notice(id: String) }
event { Close }
states v1 { Open(Option<String>) terminal Done }
machine Desk uses Host {
  init(who: Option<String>) => enter Open(who)
  state Open(value) {
    on Close => {
      if let Some(recipient) = value {
        emit Host.notice(recipient)
      } else { emit Host.notice("missing") }
      enter Done
    }
  }
}"#,
    );
    let module = Module::lower(&p).unwrap();
    let steps = &module.machine.as_ref().unwrap().states[0].reactions[0]
        .body
        .steps;
    let Step::Borrow { yes, no, .. } = &steps[0] else {
        panic!()
    };
    let mut out = String::new();
    let sealed = BTreeSet::new();
    let scope = Scope {
        names: BTreeSet::new(),
        local: false,
        keys: &[],
        reads: None,
    };
    crate::codegen_ts::emit_stmts(&mut out, steps, 0, "test.gamma", &sealed, scope, None);
    let middle = out.find("} else {\n").unwrap();
    let first = Span {
        source: yes.as_slice(),
        start: out.find("  emits.").unwrap(),
        end: middle,
    };
    let last = Span {
        source: no.as_slice(),
        start: middle + "} else {\n".len(),
        end: out.rfind("}\n").unwrap(),
    };
    let valid = |s: &str| borrow(s, 0, &steps[0], &first, Some(&last), &sealed);
    assert!(valid(&out));
    assert!(!valid(&out.replace("===", "!==")));
    assert!(!valid(&out.replace("Some", "None")));
    assert!(!valid(&out.replacen("recipient", "alternate", 1)));
    assert!(!borrow(&out, 0, &steps[0], &first, None, &sealed));
}

#[test]
fn an_empty_borrowed_arm_can_be_followed_by_another_test_on_the_same_line() {
    let program = checked(
        r#"
module Desk
version 1
external Host { emit notice(id: String) }
event { Close }
states v1 { Open(Option<String>) terminal Done }
machine Desk uses Host {
  init(who: Option<String>) => enter Open(who)
  state Open(value) {
    on Close => {
      if let None = value {} else { emit Host.notice("known") } if let Some(id) = value { emit Host.notice(id) }
      enter Done
    }
  }
}"#,
    );
    let module = Module::lower(&program).unwrap();
    let ts = emit_typescript(&module, "test.gamma", "@gamma/runtime");
    assert_eq!(ts.matches("emits.push(").count(), 2);
}
