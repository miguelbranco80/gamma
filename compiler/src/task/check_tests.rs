use super::Task;
use crate::{
    ast::*,
    parser::{lex, Parser, TokKind},
};

const STARTER: &str = include_str!("../../starter/main.gamma");

// Pair independently parsed task syntax with the same public parser
// output that would otherwise go to the checker and code generators.
fn pair(source: &str) -> (Task, MachineDecl, StateVersionDecl) {
    let mut p = Parser::parse_source(source).unwrap();
    let toks = lex(source).unwrap();
    let pos = toks
        .iter()
        .position(|t| matches!(&t.kind, TokKind::Ident(s) if s == "task"))
        .unwrap();
    let task = Parser { toks, pos }.parse_task().unwrap();
    (
        task,
        p.machine.take().unwrap(),
        p.state_versions.pop().unwrap(),
    )
}

fn arm<'a>(m: &'a mut MachineDecl, state: &str, event: &str) -> &'a mut Block {
    let h = m
        .handlers
        .iter_mut()
        .find(|h| h.state_tag == state)
        .unwrap();
    &mut h
        .ons
        .iter_mut()
        .find(|on| on.patterns[0].event_key == event)
        .unwrap()
        .body
}

#[test]
fn a_deliberate_reuse_is_legal_but_introducing_one_while_lowering_is_not() {
    let (task, original, schema) = pair(STARTER);
    let (reuse, other, changed) =
        pair(&STARTER.replace("Found(code) => resume code", "Found(code) => resume item"));
    task.check_lowering(1, &original, &schema).unwrap();
    reuse.check_lowering(1, &other, &changed).unwrap();
    let err = task.check_lowering(1, &other, &changed).unwrap_err();
    assert!(
        err.contains("Recovering on Desk.lookup::Found · resume label"),
        "{err}"
    );
    assert!(reuse.check_lowering(1, &original, &schema).is_err());
}

#[test]
fn a_checkpoint_must_save_and_restore_each_prior_result() {
    let source = STARTER.replace(
        "  return label",
        r#"  let marked: String = await Desk.check(label, timeout: 5s) as Archiving {
    ignore Cancel
    Ready => resume label
    Missing => return item
    TimedOut => retry
  }
  return marked"#,
    );
    let (task, original, schema) = pair(&source);
    for (state, event) in [
        ("Printing", "Desk.issue::Printed"),
        ("Recovering", "Desk.lookup::Found"),
        ("Archiving", "Desk.check::TimedOut"),
    ] {
        let mut wrong = original.clone();
        let Transition::Enter {
            payload: TransitionPayload::Fields(fs),
            ..
        } = &mut arm(&mut wrong, state, event).tail
        else {
            panic!()
        };
        // Same type, valid name, wrong source.
        fs[1].1 = fs[0].1.clone();
        assert!(task
            .check_lowering(1, &wrong, &schema)
            .unwrap_err()
            .contains(state));
    }
    let mut wrong = original.clone();
    let Stmt::Let {
        value: Expr::Field { field, .. },
        ..
    } = &mut arm(&mut wrong, "Archiving", "Desk.check::Ready").stmts[1]
    else {
        panic!()
    };
    *field = "item".into();
    assert!(task
        .check_lowering(1, &wrong, &schema)
        .unwrap_err()
        .contains("restore label"));
    let mut missing = schema.clone();
    let archiving = missing
        .states
        .iter_mut()
        .find(|s| s.tag == "Archiving")
        .unwrap();
    let VariantPayload::Fields(fs) = &mut archiving.payload else {
        panic!()
    };
    fs.pop();
    assert!(task.check_lowering(1, &original, &missing).is_err());
}

#[test]
fn the_original_arguments_bind_each_new_attempt_and_recovery() {
    let (task, _, _) = pair(STARTER);
    for (before, after) in [
        ("Desk.check(parcel,", "Desk.check(operation,"),
        ("Desk.issue(operation, item,", "Desk.issue(item, operation,"),
        ("Desk.lookup(operation,", "Desk.lookup(item,"),
        ("timeout: 5s) as Recovering", "timeout: 6s) as Recovering"),
        (
            "on Cancel => return \"Cancelled\"",
            "on Cancel => return parcel",
        ),
        ("return label", "return item"),
        (
            "Printed(code) => resume code",
            "Printed(code) => resume item",
        ),
    ] {
        let (_, m, s) = pair(&STARTER.replace(before, after));
        assert!(task.check_lowering(1, &m, &s).is_err(), "{before}");
    }
    let nested = STARTER.replace(
        "      TimedOut => retry",
        r#"      TimedOut => await Desk.lookup(operation, timeout: 9s) as Confirming {
        ignore Cancel
        Found(fresh) => resume fresh
        TimedOut => retry
      }"#,
    );
    let (task, mut m, s) = pair(&nested);
    let retry = arm(&mut m, "Confirming", "Desk.lookup::TimedOut");
    let Stmt::Send { args, .. } = retry.stmts.last_mut().unwrap() else {
        panic!()
    };
    args[0].1 = Expr::Ident {
        name: "item".into(),
        line: args[0].1.line(),
    };
    assert!(task
        .check_lowering(1, &m, &s)
        .unwrap_err()
        .contains("Confirming"));
}

#[test]
fn neither_a_lost_reply_nor_an_extra_effect_can_hide_in_a_checkpoint() {
    let (task, original, s) = pair(STARTER);
    let mut m = original.clone();
    m.handlers[0].ons.pop();
    assert!(task.check_lowering(1, &m, &s).is_err());
    let mut m = original.clone();
    m.init.body.stmts.push(m.init.body.stmts[0].clone());
    assert!(task.check_lowering(1, &m, &s).is_err());
    let mut m = original.clone();
    m.service_key = Some("parcel".into());
    assert!(task.check_lowering(1, &m, &s).is_err());
    let mut m = original;
    m.handlers.push(m.handlers[0].clone());
    assert!(task.check_lowering(1, &m, &s).is_err());
}
