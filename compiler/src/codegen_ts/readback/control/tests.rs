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
