use super::*;
use crate::verify::coverage::State;

fn state(i: usize) -> State {
    State {
        tag: i.to_string(),
        ..Default::default()
    }
}

fn routes() -> Routes {
    let set = |events: &[&str]| events.iter().map(|&x| x.to_owned()).collect();
    Routes {
        local: set(&["L"]),
        remote: set(&["A", "B"]),
        unavailable: Tags::new(),
        loss: set(&["A::TimedOut", "B::UncertainCrash"]),
        answer: set(&["A::Ok", "B::No"]),
    }
}

fn step(kind: usize, to: usize) -> Step<'static> {
    let (event, groups) = match kind {
        1 => ("A::TimedOut", vec![0]),
        2 => ("A::Ok", vec![0]),
        3 => ("B::UncertainCrash", vec![1]),
        4 => ("B::No", vec![1]),
        5 => ("Tick", vec![2]),
        6 => ("L::Ack", vec![]),
        7 => ("Caller", vec![0]),
        8 => ("Move", vec![]),
        9 => ("Start", vec![]),
        _ => unreachable!(),
    };
    Step {
        to,
        label: if kind == 6 { "Step_Ack" } else { event },
        event,
        line: None,
        caller: matches!(kind, 7 | 9),
        entered: false,
        groups,
    }
}

// Independent finite product. Never use the solver's SCCs, pruning,
// reply classification or injected local fairness groups. On a closed
// walk the remaining obligations are precisely the groups enabled at
// every visited state and never discharged by an edge of the walk.
fn group(s: usize, e: &Step) -> u8 {
    match e.event {
        "A::TimedOut" | "A::Ok" | "Caller" => 1,
        "B::UncertainCrash" | "B::No" => 2,
        "Tick" => 4,
        "L::Ack" => 8 << s,
        _ => 0,
    }
}

fn enabled(g: &Graph, s: usize) -> u8 {
    g.steps[s].iter().fold(0, |bits, e| bits | group(s, e))
}

#[derive(Clone, Copy, Eq, PartialEq, Ord, PartialOrd)]
struct Product {
    at: usize,
    owed: u8,
    loss: u8,
    answer: u8,
}

impl Product {
    fn start(g: &Graph, at: usize) -> Self {
        Self {
            at,
            owed: enabled(g, at),
            loss: 0,
            answer: 0,
        }
    }

    fn take(mut self, g: &Graph, e: &Step) -> Self {
        self.owed &= !group(self.at, e) & enabled(g, e.to);
        match e.event {
            "A::TimedOut" => self.loss |= 1,
            "B::UncertainCrash" => self.loss |= 2,
            "A::Ok" => self.answer |= 1,
            "B::No" => self.answer |= 2,
            _ => {}
        }
        self.at = e.to;
        self
    }

    fn accepts(self, start: usize) -> bool {
        self.at == start && self.owed == 0 && self.loss & !self.answer == 0
    }
}

fn fair_walk(g: &Graph, start: usize) -> bool {
    let mut todo = vec![Product::start(g, start)];
    let mut visited = BTreeSet::new();
    while let Some(p) = todo.pop() {
        if p.accepts(start) {
            return true;
        } // includes implicit stuttering
        if visited.insert(p) {
            for e in &g.steps[p.at] {
                if e.to < 2 && !e.caller {
                    todo.push(p.take(g, e));
                }
            }
        }
    }
    false
}

fn check(g: &Graph, routes: &Routes) {
    let local = with_local(g, &routes.local);
    let result = Search::new(&local, routes, &routes.remote).witness(&[true, true, false]);
    for start in 0..2 {
        assert_eq!(
            fair_walk(g, start),
            result
                .as_ref()
                .is_some_and(|f| f.tags.contains(&start.to_string())),
            "{:?}",
            g.steps
        );
    }
    if let Some(f) = result {
        let begin = f.example.cycle_start.unwrap();
        let path = &f.example.trace;
        let mut at: usize = path[0].tag.parse().unwrap();
        assert!(g.initial.contains_key(&at));
        let start: usize = path[begin].tag.parse().unwrap();
        let mut product = Product::start(g, start);
        assert!(path.len() > begin + 1);
        for (i, point) in path.iter().enumerate().skip(1) {
            let to: usize = point.tag.parse().unwrap();
            if point.event == "Stutter" {
                assert_eq!(to, at);
                continue;
            }
            let e = g.steps[at]
                .iter()
                .find(|e| e.to == to && e.event == point.event)
                .unwrap();
            if i > begin {
                assert!(to < 2 && !e.caller);
                product = product.take(g, e);
            }
            at = to;
        }
        assert!(product.accepts(start), "{:?} {f:?}", g.steps);
    }
}

#[test]
fn independent_product_checks_every_accepted_tag_and_loop() {
    let states = [state(0), state(1), state(2)];
    let routes = routes();
    // 9 choices on each self edge and each crossing (including absent).
    // Independently choose an exit per state. Exits and caller steps still
    // enable groups, even though they cannot occur in the recurring suffix.
    for mut n in 0..9usize.pow(4) * 4 * 4 {
        let mut steps = vec![vec![], vec![], vec![step(9, 0), step(9, 1)]];
        for row in steps.iter_mut().take(2) {
            for to in 0..2 {
                let k = n % 9;
                n /= 9;
                if k != 0 {
                    row.push(step(k, to));
                }
            }
            let out = [0, 2, 4, 6][n % 4];
            n /= 4;
            if out != 0 {
                row.push(step(out, 2));
            }
        }
        check(&Graph::new(states.iter().collect(), steps, 2), &routes);
    }
}

#[test]
fn parallel_answer_labels_and_nonvacuous_progress() {
    let states = [state(0), state(1), state(2)];
    let routes = routes();
    let graph = |row| {
        Graph::new(
            states.iter().collect(),
            vec![row, vec![step(5, 2)], vec![step(9, 0), step(9, 1)]],
            2,
        )
    };
    // B's answer cannot cover A's loss even at identical endpoints.
    let stuck = graph(vec![step(1, 0), step(4, 0)]);
    check(&stuck, &routes);
    assert!(!Search::new(&stuck, &routes, &routes.remote).continuable());
    let exit = graph(vec![step(1, 0), step(4, 0), step(2, 2)]);
    check(&exit, &routes);
    assert!(Search::new(&exit, &routes, &routes.remote).continuable());
    check(&graph(vec![step(1, 0), step(2, 0), step(4, 0)]), &routes);
}
