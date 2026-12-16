//! Which decisions must have happened on *every* way to a request or
//! completion? Keep earlier decisions separate from the triggering event.
//! A dequeue is a handler only when the checked edge has a source route.
use super::{Checked, Graph, Tags, TlaOutput};
use std::collections::{BTreeMap, VecDeque};

#[derive(Clone, Default, Debug, PartialEq, Eq)]
struct Seen {
    events: Tags,
    operations: Tags,
}

impl Seen {
    fn take(&mut self, step: &Edge) {
        if let Some(event) = step.handled {
            self.events.insert(event.to_owned());
        }
        self.operations.extend(step.issues.iter().cloned());
    }

    // Meet over all prefixes seen so far. Each strict update removes
    // at least one fact. A loop can never create an earlier prerequisite.
    fn merge(&mut self, next: &Self) -> bool {
        let n = self.events.len() + self.operations.len();
        self.events.retain(|x| next.events.contains(x));
        self.operations.retain(|x| next.operations.contains(x));
        self.events.len() + self.operations.len() < n
    }
}

struct Edge<'a> {
    to: usize,
    handled: Option<&'a str>,
    issues: &'a [String],
}

fn entering(rows: &[Vec<Edge>], start: usize, init: &[String]) -> Vec<Option<Seen>> {
    let mut before = vec![None; rows.len()];
    before[start] = Some(Seen {
        events: Tags::new(),
        operations: init.iter().cloned().collect(),
    });
    let mut todo = VecDeque::from([start]);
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
    pub handled: Tags,
    pub issued: Tags,
}

pub(super) fn analyze(g: &Graph, c: &Checked, m: &TlaOutput, terminals: &Tags) -> Vec<History> {
    let init = &m.routes.iter().find(|r| r.from.is_none()).unwrap().sends;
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
    let before = entering(&rows, g.initial, init);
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
    visit(g.initial, "Init", init, Seen::default());
    for (i, row) in rows.iter().enumerate() {
        for edge in row {
            let Some(input) = edge.handled else { continue };
            let mut past = before[i].as_ref().expect("only reached snapshots").clone();
            past.events.insert(input.to_owned());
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
                let computed = entering(&rows, 0, if initial { &op } else { &[] });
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
                            f.events.contains("ok")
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
