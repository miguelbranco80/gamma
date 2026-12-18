use super::*;
use crate::{checker::Checker, parser::Parser};

const ROUTE: &str = r#"module Parcel
version 1
external Lift {
  send move(pickup: Int, dropoff: Int, timeout: Duration) -> Ok | TimedOut | UncertainCrash
}
states v1 { Waiting terminal Done }
machine Parcel(lane: Int) uses Lift {
  init() => {
    send Lift.move(dropoff: lane, pickup: 7, timeout: 1s)
    enter Waiting
  }
  state Waiting {
    on Lift.move::{Ok | TimedOut | UncertainCrash} => enter Done
  }
}"#;

fn checked(source: &str) -> Program {
    let p = Parser::parse_source(source).unwrap();
    let errors = Checker::check(&p);
    assert!(errors.is_empty(), "{errors:?}");
    p
}

fn mutation(source: &str, edit: impl FnOnce(&mut Machine<'_>), text: &str) {
    let p = checked(source);
    let mut module = Module::lower(&p).unwrap();
    edit(module.machine.as_mut().unwrap());
    let error = validate(&p, module.machine.as_ref()).unwrap_err();
    assert_eq!(error.code, "E0801");
    assert!(error.message.contains(text), "{error:?}");
}

#[test]
fn all_fifteen_valid_call_orders_resolve_the_declared_parameters() {
    let mut calls = 0;
    let mut wrong = 0;
    for order in [
        [0, 1, 2],
        [0, 2, 1],
        [1, 0, 2],
        [1, 2, 0],
        [2, 0, 1],
        [2, 1, 0],
    ] {
        for positional in 0..=2 {
            if positional == 2
                && order.iter().position(|&x| x == 0) > order.iter().position(|&x| x == 1)
            {
                continue;
            }
            let names = ["pickup", "dropoff", "timeout"];
            let values = ["7", "lane", "1s"];
            let args = order.map(|i| {
                if i < positional {
                    values[i].to_string()
                } else {
                    format!("{}: {}", names[i], values[i])
                }
            });
            let p =
                checked(&ROUTE.replace("dropoff: lane, pickup: 7, timeout: 1s", &args.join(", ")));
            let mut module = Module::lower(&p).unwrap();
            let m = module.machine.as_mut().unwrap();
            let Step::Send { args, .. } = &mut m.initial.steps[0] else {
                panic!()
            };
            let resolved: Vec<_> = args.iter().map(|x| x.param.name.as_str()).collect();
            assert_eq!(resolved, order.map(|i| names[i]));
            calls += 1;
            if positional == 0 && order != [0, 1, 2] {
                // The executable and solver used to agree on this broken
                // association when fed the same deliberately altered tree.
                let ExternalOp::Send { params, .. } = &p.externals[0].ops[0] else {
                    panic!()
                };
                for (a, param) in args.iter_mut().zip(params) {
                    a.param = param;
                }
                let error = validate(&p, Some(m)).unwrap_err();
                assert_eq!(error.line, 9);
                assert!(error.message.contains("of Lift.move"));
                wrong += 1;
            }
        }
    }
    assert_eq!((calls, wrong), (15, 5));
}

#[test]
fn same_signature_does_not_establish_operand_identity_or_effect_mode() {
    mutation(
        ROUTE,
        |m| {
            let Step::Send { args, .. } = &mut m.initial.steps[0] else {
                panic!()
            };
            args[0].value = args[1].value;
        },
        "argument 1",
    );
    mutation(
        ROUTE,
        |m| {
            let Step::Send { args, .. } = &mut m.initial.steps[0] else {
                panic!()
            };
            args[0].refined = true;
        },
        "refinement",
    );
    mutation(
        ROUTE,
        |m| {
            let Step::Send { readonly, .. } = &mut m.initial.steps[0] else {
                panic!()
            };
            *readonly = true;
        },
        "operation kind",
    );
    mutation(
        ROUTE,
        |m| m.states[0].reactions[0].patterns = &[],
        "event binding",
    );
    mutation(ROUTE, |m| m.initial.steps.clear(), "step count");
}

#[test]
fn preserve_guard_and_arm_identity_even_with_the_same_line_and_destination() {
    let source = r#"module Decision
version 1
states v1 { terminal Done(Int) }
machine Decision(x: Int) {
  init() => if x > 0 { enter Done(x + 1) } else { enter Done(0) }
}"#;
    mutation(
        source,
        |m| {
            let Exit::Branch { yes, no, .. } = &mut m.initial.exit else {
                panic!()
            };
            std::mem::swap(yes, no);
        },
        "commit",
    );
    mutation(
        source,
        |m| {
            let Exit::Branch { cond, .. } = &mut m.initial.exit else {
                panic!()
            };
            let Expr::BinOp { lhs, .. } = *cond else {
                panic!()
            };
            *cond = lhs;
        },
        "guard",
    );
}

#[test]
fn validate_the_implicit_timer_and_the_entry_bit() {
    let source = r#"module Wake
version 1
event { Reset }
states v1 { Waiting terminal Done }
machine Wake() {
  init() => enter Waiting
  state Waiting after 30ms => Elapsed {
    on Reset => stay Waiting
    on Elapsed => enter Done
  }
}"#;
    mutation(
        source,
        |m| {
            let Exit::Commit { timer, .. } = &mut m.initial.exit else {
                panic!()
            };
            *timer = None;
        },
        "timer",
    );
    mutation(
        source,
        |m| {
            let Exit::Commit { entered, .. } = &mut m.states[0].reactions[0].body.exit else {
                panic!()
            };
            *entered = true;
        },
        "commit",
    );
}

#[test]
fn close_order_is_the_order_of_source_occurrences_even_on_one_line() {
    let source = r#"module Crate
version 1
linear type Label { mark: String }
external Dock { send load(mark: String, timeout: Duration) -> Loaded closes Label | TimedOut | UncertainCrash }
states v1 { Waiting(Label) terminal Done }
machine Crate(flag: Bool) uses Dock {
  init() => {
    let label = Label { mark: "A" }
    send Dock.load(label.mark, timeout: 1s)
    enter Waiting(label)
  }
  state Waiting(l) {
    on Dock.load::Loaded => if flag { close l enter Done } else { close l enter Done }
    on Dock.load::{TimedOut | UncertainCrash} => stay Waiting(l)
  }
}"#;
    mutation(
        source,
        |m| {
            let Exit::Branch { no, .. } = &mut m.states[0].reactions[0].body.exit else {
                panic!()
            };
            let Step::Close { ordinal, .. } = &mut no.steps[0] else {
                panic!()
            };
            assert_eq!(*ordinal, 2);
            *ordinal = 1;
        },
        "close",
    );
}
