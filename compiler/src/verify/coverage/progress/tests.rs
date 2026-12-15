use super::*;
use Formula::*;

fn state(i: usize) -> State {
    State {
        tag: i.to_string(),
        ..Default::default()
    }
}

fn at(i: usize) -> Formula {
    InState(i.to_string(), 1)
}
fn responds(a: Formula, b: Formula) -> Formula {
    LeadsTo(Box::new(a), Box::new(b), 1)
}

// Every graph has three reachable states before the obligation is
// raised. The target is the third. A violation beginning at 0 stays
// entirely within {0,1}. Ignoring finite stuttering, it must stay at 0,
// stop at 1, or alternate between them. A fair self-step cannot change
// the state and imposes no obligation.
#[test]
fn all_three_state_responses() {
    let c = Claims::default();
    let states = [state(0), state(1), state(2)];
    let refs: Vec<_> = states.iter().collect();
    let response = responds(at(0), at(2));
    let mut failures = 0;
    for code in 0..4096 {
        let mut net = cycles::Graph::new(3);
        let mut value = code;
        let mut edge = [[0; 3]; 3];
        for (u, row) in edge.iter_mut().enumerate() {
            for (v, e) in row.iter_mut().enumerate() {
                if u == v {
                    net.step(u, v, [1, 2].into_iter());
                    continue;
                }
                // 0 absent, 1 ordinary, 2 and 3 two separate promises.
                *e = value % 4;
                value /= 4;
                if *e != 0 {
                    net.step(u, v, (*e > 1).then_some(*e).into_iter());
                }
            }
        }
        let can_stop = |s: usize| edge[s].iter().all(|&e| e < 2);
        let alternate = edge[0][1] != 0
            && edge[1][0] != 0
            && [2, 3].into_iter().all(|g| {
                !edge[0].contains(&g) || !edge[1].contains(&g) || edge[0][1] == g || edge[1][0] == g
            });
        let expected = can_stop(0) || (edge[0][1] != 0 && can_stop(1)) || alternate;
        let violation = clause(&response, &c, &refs, &net).unwrap();
        assert_eq!(violation.is_some(), expected, "{edge:?}");
        // The returned suffix may start before the offending trigger.
        if let Some(s) = violation {
            assert!(
                s == 0 || edge[s][0] != 0 || (0..3).any(|t| edge[s][t] != 0 && edge[t][0] != 0),
                "{edge:?} from {s}"
            );
        }
        failures += usize::from(expected);
    }
    assert!(failures > 0 && failures < 4096);
}

// Separate semantics on a concrete infinite path with a known repeating
// suffix. A response at j may be satisfied at j itself. Once in the
// cycle, all positions in that cycle are reachable again.
fn value(f: &Formula, path: &[usize], cycle: usize, i: usize) -> bool {
    let eval = |test: &Formula, j: usize| value(test, path, cycle, j);
    match f {
        InState(tag, _) => path[i].to_string() == *tag,
        Not(a, _) => !eval(a, i),
        And(a, b, _) => eval(a, i) && eval(b, i),
        Or(a, b, _) => eval(a, i) || eval(b, i),
        Implies(a, b, _) => !eval(a, i) || eval(b, i),
        LeadsTo(a, b, _) => (i.min(cycle)..path.len())
            .all(|j| !eval(a, j) || (j.min(cycle)..path.len()).any(|k| eval(b, k))),
        _ => panic!("unexpected atom"),
    }
}

#[test]
fn nested_response_semantics_on_functional_graphs() {
    let c = Claims::default();
    let states = [state(0), state(1), state(2)];
    let refs: Vec<_> = states.iter().collect();
    let neg = |a| Not(Box::new(a), 1);
    let either = |a, b| Or(Box::new(a), Box::new(b), 1);
    let both = |a, b| And(Box::new(a), Box::new(b), 1);
    let implies = |a, b| Implies(Box::new(a), Box::new(b), 1);
    let tests = [
        responds(at(0), at(0)),
        neg(responds(at(0), at(1))),
        responds(at(0), responds(at(1), at(2))),
        responds(responds(at(1), at(2)), at(0)),
        either(responds(at(0), at(1)), responds(at(1), at(2))),
        implies(responds(at(0), at(1)), responds(at(1), at(0))),
        implies(at(0), responds(at(1), at(0))),
        both(at(0), responds(at(1), at(2))),
        responds(neg(responds(at(1), at(2))), either(at(0), at(2))),
        either(neg(responds(at(0), at(1))), neg(responds(at(2), at(1)))),
        responds(responds(at(0), at(1)), responds(at(2), at(0))),
    ];
    for n in 0..27 {
        let next = [n % 3, n / 3 % 3, n / 9];
        let mut graph = cycles::Graph::new(3);
        for (s, t) in next.into_iter().enumerate() {
            graph.step(s, t, [s].into_iter());
        }
        for f in &tests {
            let expected = (0..3).any(|mut s| {
                let mut path = Vec::new();
                while !path.contains(&s) {
                    path.push(s);
                    s = next[s];
                }
                let cycle = path.iter().position(|&i| i == s).unwrap();
                !value(f, &path, cycle, 0)
            });
            let observed = clause(f, &c, &refs, &graph).unwrap().is_some();
            assert_eq!(observed, expected, "{f:?} on {next:?}");
        }
    }
}

#[test]
fn progress_budget_never_wraps_or_grants_a_pass() {
    for bits in [17, u32::MAX] {
        let g = cycles::Graph::new(1);
        assert!(g.violation(bits, |_, _| panic!("must stop first")).is_err());
    }
}
