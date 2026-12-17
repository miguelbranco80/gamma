use crate::{
    ast::Program,
    parser::Parser,
    refine::{checked, normalize::common},
};

// Valid inputs can still overflow, or produce a negative result that
// fails the final validator. Neither situation licenses deleting the let.
const SOURCE: &str = r#"
module Reserve
version 1
type Request { available: Int, used: Int, limit: Int }
type Offer { start: Int, amount: Nat }
fn quote(r: Request) -> Offer {
  let balance = r.available - r.used
  let units = if balance < r.limit { balance } else { r.limit }
  Offer { start: r.used, amount: units }
}
event { Ask(Request) }
external Desk { send readonly check(offer: Offer, timeout: Duration) -> Accepted | TimedOut }
states v1 { Idle Pending(Offer) terminal Done }
machine Reserve() uses Desk {
  init() => enter Idle
  state Idle {
    on Ask(r) => {
      let offer = quote(r)
      send Desk.check(offer, timeout: 2s)
      enter Pending(offer)
    }
  }
  state Pending(offer) {
    ignore Ask
    on Desk.check::{Accepted | TimedOut} => enter Done
  }
}
"#;
const MIN: &str = "if balance < r.limit { balance } else { r.limit }";
const MAX: &str = "if balance > r.limit { balance } else { r.limit }";
const FIELDS: &str = "start: r.used, amount: units";
const REVERSED: &str = "amount: units, start: r.used";

fn program(text: &str) -> Program {
    let p = Parser::parse_source(text).unwrap();
    checked(&p).unwrap();
    p
}

fn same(left: &str, right: &str) {
    let (a, b) = (program(left), program(right));
    let forward = common(&a, &b).unwrap();
    let reverse = common(&b, &a).unwrap();
    assert_eq!(forward.source, reverse.source);
    assert_eq!(forward.rules, reverse.rules);
}

fn different(left: &str, right: &str) {
    let (a, b) = (program(left), program(right));
    assert!(common(&a, &b).is_none());
    assert!(common(&b, &a).is_none());
}

#[test]
fn either_order_of_integer_reads_selects_the_same_extremum_on_a_tie() {
    for (base, cmp) in [(MIN, "<"), (MAX, ">")] {
        let first = SOURCE.replace(MIN, base);
        for (x, y) in [("balance", "r.limit"), ("r.limit", "balance")] {
            for op in ["<", "<=", ">", ">="] {
                let (a, b) = if op.starts_with(cmp) { (x, y) } else { (y, x) };
                let choice = format!("if {x} {op} {y} {{ {a} }} else {{ {b} }}");
                if choice != base {
                    same(&first, &SOURCE.replace(MIN, &choice));
                }
            }
        }
    }
    different(SOURCE, &SOURCE.replace(MIN, MAX));
}

#[test]
fn ordered_lets_and_result_checks_survive_a_record_permutation() {
    let left = SOURCE.replace("r.limit", "43");
    let right = left.replace(FIELDS, REVERSED);
    same(&left, &right);
    same(
        &left,
        &right.replace(
            "balance < 43 { balance } else { 43 }",
            "balance > 43 { 43 } else { balance }",
        ),
    );
    let with_division = |s: &str| s.replace("r.available - r.used", "r.available / r.used");
    same(&with_division(&left), &with_division(&right));
    different(&left, &with_division(&right));
    different(&left, &right.replace("start: r.used", "start: r.available"));
    different(&left, &right.replace("timeout: 2s", "timeout: 3s"));
}

#[test]
fn changing_a_branch_or_its_binding_is_not_a_tie() {
    for changed in [
        "if balance <= r.limit { r.used } else { r.limit }",
        "if balance >= r.limit { r.limit } else { balance + 1 }",
        "if balance < r.limit { let balance = r.used balance } else { r.limit }",
    ] {
        different(
            SOURCE,
            &SOURCE.replace(MIN, changed).replace(FIELDS, REVERSED),
        );
    }
    let tied = SOURCE.replace(MIN, "if balance < r.limit { r.used } else { r.available }");
    different(
        &tied,
        &tied
            .replace("balance <", "balance <=")
            .replace(FIELDS, REVERSED),
    );
}

#[test]
fn partial_initializers_cannot_move_past_one_another() {
    let left = SOURCE.replace(FIELDS, "start: 1 / r.used, amount: r.available + 1");
    let right = SOURCE.replace(FIELDS, "amount: r.available + 1, start: 1 / r.used");
    different(&left, &right);
    let calls = |s: &str| {
        s.replace("fn quote", "fn positive(x: Int) -> Nat { x }\nfn quote")
            .replace("1 / r.used", "positive(r.used)")
    };
    different(&calls(&left), &calls(&right));
}

#[test]
fn fresh_helper_match_keeps_saved_work_and_incoming_migrations_separate() {
    use crate::refine::plan;
    use std::{env, fs, process};
    let next = SOURCE
        .replace("version 1", "version 2")
        .replace(FIELDS, REVERSED)
        .replace(
            "machine Reserve",
            "states v2 { Idle Pending(Offer) terminal Done }
         migrate v1 -> v2 { Idle => Idle Pending(x) => Pending(x) Done => Done }
         machine Reserve",
        );
    let altered = next.replace(
        "=> Pending(x)",
        "=> Pending(Offer { start: x.start + 1, amount: x.amount })",
    );
    let dir = env::temp_dir().join(format!("gamma-helper-releases-{}", process::id()));
    fs::create_dir(&dir).unwrap();
    let write = |name: &str, source: &str| {
        let path = dir.join(name);
        fs::write(&path, source).unwrap();
        path.into_os_string().into_string().unwrap()
    };
    let first = write("before.gamma", SOURCE);
    let second = write("after.gamma", &next);
    let changed = write("changed.gamma", &altered);
    let good = plan(&first, &second);
    let bad = plan(&first, &changed);
    let incoming = plan(&second, &changed);
    for file in [first, second, changed] {
        fs::remove_file(file).unwrap();
    }
    fs::remove_dir(dir).unwrap();
    let (good, bad) = (good.unwrap(), bad.unwrap());
    for row in [&good, &bad] {
        assert!(row.contains(
            r#""normalizations":["record fields initialized by evaluated scalar reads"],"queries":[]"#
        ));
        assert!(!row.contains(r#""guardedCommon":null"#));
    }
    assert!(good.contains(r#""migration":{"from":1,"to":2,"status":"proved""#));
    assert!(bad.contains(r#""migration":{"from":1,"to":2,"status":"unverified""#));
    assert!(incoming
        .unwrap()
        .contains(r#""incomingMigration":{"status":"unverified""#));
}
