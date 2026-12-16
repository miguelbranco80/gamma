//! Which decisions must have happened on *every* way to a request or
//! completion? Keep earlier decisions separate from the triggering event.
//! A dequeue is a handler only when the checked edge has a source route.
use super::{Checked, Graph, Tags, TlaOutput};
use std::collections::{BTreeMap, VecDeque};

#[derive(Clone, Default, Debug, PartialEq, Eq)]
struct Seen {
    events: BTreeMap<String, usize>,
    operations: Tags,
}

impl Seen {
    fn take(&mut self, step: &Edge) {
        if let Some(event) = step.handled {
            *self.events.entry(event.to_owned()).or_default() += 1;
        }
        self.operations.extend(step.issues.iter().cloned());
    }

    // Componentwise minima across prefixes. Missing means zero. Each
    // strict update removes a prerequisite or reduces an integer, so
    // discovering another trip round a cycle cannot keep this running.
    fn merge(&mut self, next: &Self) -> bool {
        let mut changed = false;
        self.events.retain(|event, count| {
            let lower = next.events.get(event).copied().unwrap_or(0);
            if lower < *count {
                changed = true;
                *count = lower;
            }
            *count != 0
        });
        let n = self.operations.len();
        self.operations.retain(|x| next.operations.contains(x));
        changed || self.operations.len() < n
    }
}

struct Edge<'a> {
    to: usize,
    handled: Option<&'a str>,
    issues: &'a [String],
}

fn entering<'a>(
    rows: &[Vec<Edge>],
    starts: impl IntoIterator<Item = (usize, &'a [String])>,
) -> Vec<Option<Seen>> {
    let mut before = vec![None; rows.len()];
    let mut todo = VecDeque::new();
    for (start, init) in starts {
        before[start] = Some(Seen {
            events: BTreeMap::new(),
            operations: init.iter().cloned().collect(),
        });
        todo.push_back(start);
    }
    let mut queued = vec![false; rows.len()];
    while let Some(from) = todo.pop_front() {
        queued[from] = false;
        for edge in &rows[from] {
            let mut through = before[from].as_ref().unwrap().clone();
            through.take(edge);
            let changed = if let Some(old) = &mut before[edge.to] {
                old.merge(&through)
            } else {
                before[edge.to] = Some(through);
                true
            };
            if changed && !queued[edge.to] {
                todo.push_back(edge.to);
                queued[edge.to] = true;
            }
        }
    }
    before
}

pub(super) struct History {
    pub kind: &'static str,
    pub name: String,
    pub triggers: Tags,
    pub handled: BTreeMap<String, usize>,
    pub issued: Tags,
}

pub(super) fn analyze(g: &Graph, c: &Checked, _m: &TlaOutput, terminals: &Tags) -> Vec<History> {
    let rows: Vec<Vec<_>> = g
        .steps
        .iter()
        .map(|row| {
            row.iter()
                .map(|e| {
                    let route = c.routes.get(e.label);
                    Edge {
                        to: e.to,
                        handled: route.map(|_| e.event),
                        issues: route.map_or(&[][..], |r| &r.sends),
                    }
                })
                .collect()
        })
        .collect();
    let before = entering(
        &rows,
        g.initial
            .keys()
            .map(|&i| (i, g.states[i].pending.as_slice())),
    );
    let mut entries = BTreeMap::<(&'static str, String), (Tags, Seen)>::new();
    let mut visit = |to: usize, trigger: &str, issues: &[String], past: Seen| {
        let mut observe = |kind, name: &String| {
            let (triggers, common) = entries
                .entry((kind, name.clone()))
                .or_insert_with(|| (Tags::new(), past.clone()));
            triggers.insert(trigger.to_owned());
            common.merge(&past);
        };
        for op in issues {
            observe("request", op);
        }
        let tag = &g.states[to].tag;
        if terminals.contains(tag) {
            observe("terminal", tag);
        }
    };
    for &i in g.initial.keys() {
        visit(i, "Init", &g.states[i].pending, Seen::default());
    }
    for (i, row) in rows.iter().enumerate() {
        for edge in row {
            let Some(input) = edge.handled else { continue };
            let mut past = before[i].as_ref().expect("only reached snapshots").clone();
            *past.events.entry(input.to_owned()).or_default() += 1;
            // Commands in one decision are committed together. No one
            // of them establishes prior delivery or precedes the others.
            visit(edge.to, input, edge.issues, past);
        }
    }
    entries
        .into_iter()
        .map(|((kind, name), (triggers, common))| History {
            kind,
            name,
            triggers,
            handled: common.events,
            issued: common.operations,
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeSet;

    // The minimum along all walks is attained on a simple path. Visit
    // 0, 1 and 2 edges directly in all 3^9 no-edge / free / costly graphs.
    #[test]
    fn minimum_event_count_agrees_with_all_short_paths() {
        for mut code in 0..3usize.pow(9) {
            let mut rows: Vec<Vec<Edge>> = (0..3).map(|_| vec![]).collect();
            for row in &mut rows {
                for to in 0..3 {
                    let kind = code % 3;
                    code /= 3;
                    if kind > 0 {
                        row.push(Edge {
                            to,
                            handled: (kind == 2).then_some("Ready"),
                            issues: &[],
                        });
                    }
                }
            }
            let actual = entering(&rows, [(0, &[][..])]);
            let mut want = [Some(0usize), None, None];
            let mut todo = vec![(0usize, 0usize, 0usize)];
            while let Some((s, spent, distance)) = todo.pop() {
                if distance == 2 {
                    continue;
                }
                for e in &rows[s] {
                    let n = spent + usize::from(e.handled.is_some());
                    want[e.to] = Some(want[e.to].map_or(n, |old| old.min(n)));
                    todo.push((e.to, n, distance + 1));
                }
            }
            for (i, seen) in actual.iter().enumerate() {
                assert_eq!(
                    seen.as_ref().map(|v| *v.events.get("Ready").unwrap_or(&0)),
                    want[i]
                );
            }
        }
    }

    #[test]
    fn history_agrees_with_all_paths_in_the_product_graph() {
        // 4 choices per edge on a 2-state graph. The oracle remembers
        // every distinct input/send history, including return to start.
        let op = ["read".to_owned()];
        for mut code in 0..256 {
            let mut rows = vec![Vec::new(), Vec::new()];
            for row in &mut rows {
                for to in 0..2 {
                    let kind = code % 4;
                    code /= 4;
                    if kind > 0 {
                        row.push(Edge {
                            to,
                            handled: (kind == 2).then_some("ok"),
                            issues: if kind == 3 { &op } else { &[] },
                        });
                    }
                }
            }
            for initial in [false, true] {
                let computed = entering(&rows, [(0, if initial { &op[..] } else { &[] })]);
                let mut seen = BTreeSet::new();
                let mut todo = vec![(0, false, initial)];
                while let Some((at, hit, sent)) = todo.pop() {
                    if seen.insert((at, hit, sent)) {
                        for e in &rows[at] {
                            todo.push((
                                e.to,
                                hit || e.handled.is_some(),
                                sent || !e.issues.is_empty(),
                            ));
                        }
                    }
                }
                for (i, actual) in computed.iter().enumerate() {
                    let mut paths = seen.iter().filter(|(at, _, _)| *at == i).peekable();
                    assert_eq!(paths.peek().is_some(), actual.is_some());
                    if let Some(f) = actual {
                        assert_eq!(
                            paths.clone().all(|(_, hit, _)| *hit),
                            f.events.contains_key("ok")
                        );
                        assert_eq!(
                            paths.all(|(_, _, sent)| *sent),
                            f.operations.contains("read")
                        );
                    }
                }
            }
        }
    }
}
