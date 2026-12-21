// Render just the pure state update of the single-state experiment.
// The view and the surrounding commit, replay and scheduling logic are outside it.
use super::*;

fn block(b: &Block, state: &str) -> String {
    let result = match &b.tail {
        Transition::Enter {
            state_tag,
            payload: TransitionPayload::Expr(v),
            ..
        }
        | Transition::Stay {
            state_tag,
            payload: TransitionPayload::Expr(v),
            ..
        } if state_tag == state => emit(v),
        Transition::If {
            cond,
            then_block,
            else_block,
            ..
        } => format!(
            "(if {} then {} else {})",
            emit(cond),
            block(then_block, state),
            block(else_block, state)
        ),
        _ => panic!("expected a pure transition in the same state"),
    };
    b.stmts.iter().rev().fold(result, |body, stmt| {
        let Stmt::Let {
            name,
            value,
            annotation: None,
            ..
        } = stmt
        else {
            panic!("expected an unannotated let")
        };
        let n = if name == "old" { "previous" } else { name };
        format!("(var {n} := {}; {body})", emit(value))
    })
}

pub fn project(p: &Program) {
    let m = p.machine.as_ref().unwrap();
    assert!(!m.is_task && m.service_key.is_none() && m.uses.is_empty() && m.init.params.is_empty());
    let [quantity] = m.params.as_slice() else {
        panic!("expected one initial quantity")
    };
    assert_eq!(ty(&quantity.ty), "G");
    let [version] = p.state_versions.as_slice() else {
        panic!("one version only")
    };
    let [s] = version.states.as_slice() else {
        panic!("one state only")
    };
    let VariantPayload::Single(t) = &s.payload else {
        panic!("one book only")
    };
    let [h] = m.handlers.as_slice() else {
        panic!("one state handler only")
    };
    assert!(
        !s.is_terminal
            && h.state_tag == s.tag
            && h.timer.is_none()
            && h.defers.is_empty()
            && h.ignores.is_empty()
    );
    for f in &p.functions {
        println!(
            "function {}({}): {} {{ {} }}",
            f.name,
            fields(&f.params),
            ty(&f.ret_ty),
            emit(&f.body)
        );
    }
    let mut events = BTreeMap::new();
    for event in &p.events {
        let VariantPayload::Fields(fs) = &event.payload else {
            panic!("expected event fields")
        };
        let n = &event.tag;
        println!("datatype {n}Args = {n}Args({})", fields(fs));
        assert!(events.insert(n, format!("{n}(arg{n}: {n}Args)")).is_none());
    }
    println!(
        "datatype Input = {}",
        events.values().cloned().collect::<Vec<_>>().join(" | ")
    );
    println!(
        "function start({}): (r: {}) ensures total(r) == {} {{ {} }}",
        fields(&m.params),
        ty(t),
        quantity.name,
        block(&m.init.body, &s.tag)
    );
    let pre = format!("  requires total({}) <= Max", h.binding.as_ref().unwrap());
    let cases = events
        .keys()
        .map(|name| format!("  case {name}(payload) =>"))
        .collect::<Vec<_>>()
        .join("\n");
    println!(
        "function step({}: {}, input: Input): {}\n{pre}\n{{ match input",
        h.binding.as_ref().unwrap(),
        ty(t),
        ty(t)
    );
    for on in &h.ons {
        let [pat] = on.patterns.as_slice() else {
            panic!("one event per handler")
        };
        events
            .remove(&pat.event_key)
            .expect("unique declared event");
        println!(
            "case {}({}) => {}",
            pat.event_key,
            pat.binding.as_ref().unwrap(),
            block(&on.body, &s.tag)
        );
    }
    assert!(events.is_empty());
    println!("}}");
    println!(
        "{}",
        include_str!("step.dfy.in")
            .replace("@State", ty(t))
            .replace("@Cases", &cases)
    );
}
