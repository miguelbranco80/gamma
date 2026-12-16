use super::*;

fn edge(label: &'static str, to: usize, caller: bool, groups: Vec<usize>) -> Step<'static> {
    Step {
        to,
        label,
        event: label,
        caller,
        entered: false,
        groups,
        line: None,
    }
}

fn state(i: usize) -> State {
    State {
        tag: i.to_string(),
        ..Default::default()
    }
}

// A blocked fair action and an ordinary action can have identical
// endpoints. The ordinary action must not acquire the fair label.
#[test]
fn parallel_labels_do_not_substitute_for_one_another() {
    let s = state(0);
    let g = Graph::new(
        vec![&s],
        vec![vec![
            edge("caller", 0, true, vec![0]),
            edge("ordinary", 0, false, vec![]),
        ]],
        0,
    );
    assert!(g.forever(|_| true, |e| !e.caller).is_none());
    let found = g.forever(|_| true, |_| true).unwrap();
    assert_eq!(found.example.trace.last().unwrap().event, "caller");
}

// Independent finite enumeration of all quiet fair loops on {0,1}.
// Each vertex has at most one edge per destination, so a closed walk
// using both self edges and both crossings (length four) suffices.
// Exits to 2 and caller-only steps still count toward enabledness.
#[test]
fn quiet_witnesses_agree_with_closed_walks() {
    let states = [state(0), state(1), state(2)];
    let mut checked = 0;
    for mut n in 0..6usize.pow(6) {
        let mut steps = vec![vec![], vec![], vec![]];
        for row in steps.iter_mut().take(2) {
            for (to, label) in ["a", "b", "exit"].into_iter().enumerate() {
                let kind = n % 6;
                n /= 6;
                // Absent, ordinary, group 0/1, or caller-only group 0/1.
                if kind > 0 {
                    row.push(edge(
                        label,
                        to,
                        kind >= 4,
                        (kind >= 2).then_some(kind % 2).into_iter().collect(),
                    ));
                }
            }
        }
        for to in 0..2 {
            steps[2].push(edge("start", to, true, vec![]));
        }
        let g = Graph::new(states.iter().collect(), steps, 2);
        let fair = |walk: &[usize]| {
            let links = walk.windows(2);
            let steps = |a: usize, b: usize| g.steps[a].iter().find(|e| !e.caller && e.to == b);
            links.clone().all(|p| steps(p[0], p[1]).is_some())
                && (0..2).all(|group| {
                    walk.iter()
                        .any(|&s| !g.steps[s].iter().any(|e| e.groups.contains(&group)))
                        || links
                            .clone()
                            .any(|p| steps(p[0], p[1]).unwrap().groups.contains(&group))
                })
        };
        let expected = |a: usize| {
            let b = 1 - a;
            fair(&[a])
                || fair(&[a, a])
                || fair(&[a, b, a])
                || fair(&[a, a, b, a])
                || fair(&[a, b, b, a])
                || fair(&[a, a, b, b, a])
        };
        let result = g.forever(|s| s < 2, |e| !e.caller);
        for i in 0..2 {
            assert_eq!(
                expected(i),
                result
                    .as_ref()
                    .is_some_and(|f| f.tags.contains(&i.to_string()))
            );
        }
        if let Some(f) = result {
            let cycle = &f.example.trace[f.example.cycle_start.unwrap()..];
            let walk: Vec<usize> = cycle
                .iter()
                .filter(|p| p.label != "Stutter")
                .map(|p| p.tag.parse().unwrap())
                .collect();
            assert_eq!(walk.first(), walk.last());
            assert!(fair(&walk));
            checked += 1;
        }
    }
    assert!(checked > 0 && checked < 6usize.pow(6));
}
