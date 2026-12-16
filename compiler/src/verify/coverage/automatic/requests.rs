//! Exact maximum over all finite prefixes of the checked control graph.
//! A request is counted when queued, before any host delivery. No requested
//! bound, chosen counter cap, fairness or terminal destination is required.
use super::graph::{Example, Graph};
use super::{progress, Checked, TlaOutput};
use crate::ast::{ExternalOp, Program};
use std::collections::{BTreeMap, VecDeque};

pub(super) struct Bound {
    pub operation: String,
    pub kind: &'static str,
    pub issues: BTreeMap<String, usize>,
    pub maximum: Option<usize>,
    // Remaining requests at each state, in ascending signed TLC fingerprint
    // order. A certificate can be checked against the saved Control.dot.
    pub remaining: Option<Vec<usize>>,
    pub witness: Example,
    pub after_loss: Option<Example>,
}

pub(super) struct Components {
    parts: Vec<Vec<usize>>,
    owner: Vec<usize>,
}

impl Components {
    pub(super) fn new(g: &Graph) -> Self {
        let mut net = progress::cycles::Graph::new(g.steps.len());
        for (s, steps) in g.steps.iter().enumerate() {
            for e in steps {
                net.step(s, e.to, std::iter::empty());
            }
        }
        // Kosaraju visits the components in topological order.
        let parts = net.components(&vec![true; g.steps.len()]);
        let mut owner = vec![0; g.steps.len()];
        for (i, part) in parts.iter().enumerate() {
            for &s in part {
                owner[s] = i;
            }
        }
        Self { parts, owner }
    }

    pub(super) fn bound(
        &self,
        g: &Graph,
        issues: impl Fn(&str) -> usize,
    ) -> (Option<Vec<usize>>, Example) {
        let mut remaining = vec![0; g.steps.len()];
        for (i, part) in self.parts.iter().enumerate().rev() {
            let mut best = 0;
            for &s in part {
                for (index, e) in g.steps[s].iter().enumerate() {
                    let weight = issues(e.label);
                    if self.owner[e.to] == i {
                        if weight > 0 {
                            // Reach this edge, take it and return to the
                            // identical snapshot. Repeating the loop yields
                            // arbitrarily large finite counts.
                            let mut path = g.example(s, Some(index));
                            path.cycle_start = Some(path.trace.len() - 2);
                            g.extend_trace(&mut path.trace, e.to, |u| u == s, |_, _| true);
                            return (None, path);
                        }
                    } else {
                        debug_assert!(self.owner[e.to] > i);
                        best = best.max(weight + remaining[e.to]);
                    }
                }
            }
            for &s in part {
                remaining[s] = best;
            }
        }
        // Only follow tight edges. Stopping at remaining=0 gives a shortest
        // witness achieving the upper bound, even through zero-cost cycles.
        let root = *g
            .initial
            .keys()
            .max_by_key(|&&i| remaining[i] + issues(&g.initial[&i]))
            .unwrap();
        let mut path = g.example(root, None);
        g.extend_trace(
            &mut path.trace,
            root,
            |u| remaining[u] == 0,
            |s, e| remaining[s] == issues(e.label) + remaining[e.to],
        );
        (Some(remaining), path)
    }
}

// A timeout or an abandoned write can leave the recipient's state unknown.
// Ask whether the operation can be issued again, even through intervening
// lookups, timers, cancellations or a fresh round of caller input.
fn reissue(g: &Graph, op: &str, sends: &BTreeMap<String, usize>) -> Option<Example> {
    let n = g.steps.len();
    let mut todo = VecDeque::from_iter(g.initial.keys().copied());
    let mut parents = vec![None; 2 * n];
    while let Some(u) = todo.pop_front() {
        let s = u % n;
        for (i, e) in g.steps[s].iter().enumerate() {
            let lost = u >= n
                || matches!(e.event.split_once("::"),
                Some((name, "TimedOut" | "UncertainCrash")) if name == op);
            if lost && sends.contains_key(e.label) {
                let prefix = Graph::path(u, &parents);
                let root = prefix.first().map_or(u, |e| e.0) % n;
                let mut path = g.example(root, None);
                for (a, b) in prefix {
                    path.trace.push(g.point(a % n, b));
                }
                path.trace.push(g.point(s, i));
                return Some(path);
            }
            let v = e.to + if lost { n } else { 0 };
            if !g.initial.contains_key(&v) && parents[v].is_none() {
                parents[v] = Some((u, i));
                todo.push_back(v);
            }
        }
    }
    None
}

pub(super) fn analyze(g: &Graph, checked: &Checked, p: &Program, m: &TlaOutput) -> Vec<Bound> {
    let mut results = vec![];
    let components = Components::new(g);
    for ext in &p.externals {
        for item in &ext.ops {
            let ExternalOp::Send {
                name,
                readonly,
                local,
                ..
            } = item
            else {
                continue;
            };
            let operation = format!("{}.{name}", ext.name);
            if !m.routes.iter().any(|r| r.sends.contains(&operation)) {
                continue;
            }
            // Use the full multiplicity of the operation on each
            // pre-render branch. Entry may retire all previous calls.
            let count = |sends: &[String]| sends.iter().filter(|op| **op == operation).count();
            let mut issues: BTreeMap<String, usize> = checked
                .routes
                .iter()
                .map(|(label, r)| (label.to_string(), count(&r.sends)))
                .filter(|(_, n)| *n > 0)
                .collect();
            for (&i, label) in &g.initial {
                let n = count(&g.states[i].pending);
                if n > 0 {
                    issues.insert(label.clone(), n);
                }
            }
            let (remaining, witness) =
                components.bound(g, |label| issues.get(label).copied().unwrap_or(0));
            let maximum = remaining.as_ref().and_then(|v| {
                g.initial
                    .keys()
                    .map(|&i| v[i] + count(&g.states[i].pending))
                    .max()
            });
            let kind = if *local {
                "local"
            } else if *readonly {
                "read"
            } else {
                "write"
            };
            let after_loss = if kind == "write" && maximum.is_none_or(|v| v > 1) {
                reissue(g, &operation, &issues)
            } else {
                None
            };
            results.push(Bound {
                operation,
                kind,
                issues,
                maximum,
                remaining,
                witness,
                after_loss,
            });
        }
    }
    results
}

#[cfg(test)]
mod tests {
    use super::super::{graph::Step, State};
    use super::*;

    // Compare with a separate reachability search on (snapshot, count).
    // Three requests along edges between three vertices imply a positive
    // cycle by pigeonhole. Include a distinct non-issuing edge with exactly
    // the same endpoints as every issuing edge.
    #[test]
    fn all_reachable_three_state_graphs() {
        let states: Vec<_> = (0..3)
            .map(|i| State {
                tag: i.to_string(),
                ..Default::default()
            })
            .collect();
        let labels = std::collections::BTreeSet::from(["issue".to_string()]);
        let mut tested = 0;
        for mut code in 0..3usize.pow(9) {
            let mut steps = vec![vec![], vec![], vec![]];
            for row in &mut steps {
                for to in 0..3 {
                    for label in ["wait", "issue"].into_iter().take(code % 3) {
                        row.push(Step {
                            to,
                            label,
                            event: label,
                            line: None,
                            caller: false,
                            entered: false,
                            groups: vec![],
                        });
                    }
                    code /= 3;
                }
            }
            let g = Graph::new(states.iter().collect(), steps, 1);
            let mut seen = [[false; 4]; 3];
            let mut todo = vec![(1, 0)];
            let mut highest = 0;
            while let Some((u, count)) = todo.pop() {
                if seen[u][count] {
                    continue;
                }
                seen[u][count] = true;
                highest = highest.max(count);
                for edge in &g.steps[u] {
                    todo.push((edge.to, (count + usize::from(edge.label == "issue")).min(3)));
                }
            }
            if seen.iter().any(|v| !v.contains(&true)) {
                continue;
            }
            tested += 1;
            let parts = Components::new(&g);
            // Add every nonempty subset of two more starts. The original
            // start still reaches every vertex, but another can have a
            // larger budget at creation or a different best continuation.
            for extra in [vec![0], vec![2], vec![0, 2]] {
                let starts = extra
                    .into_iter()
                    .chain([1])
                    .map(|i| (i, format!("init{i}")))
                    .collect();
                let multi = Graph::with_starts(g.states.clone(), g.steps.clone(), starts);
                let cost = |name: &str| match name {
                    "init0" => 1,
                    "init2" => 2,
                    "issue" => 1,
                    _ => 0,
                };
                let mut seen = [[false; 6]; 3];
                let mut todo: Vec<_> = multi.initial.iter().map(|(&i, s)| (i, cost(s))).collect();
                let mut high = 0;
                while let Some((s, n)) = todo.pop() {
                    if seen[s][n] {
                        continue;
                    }
                    seen[s][n] = true;
                    high = high.max(n);
                    for edge in &multi.steps[s] {
                        todo.push((edge.to, (n + cost(edge.label)).min(5)));
                    }
                }
                let (rank, witness) = parts.bound(&multi, cost);
                let first = &witness.trace[0];
                let root: usize = first.tag.parse().unwrap();
                assert_eq!(multi.initial[&root], first.label);
                // At most two initial requests and two more on a simple
                // path. Reaching five therefore implies a positive cycle.
                assert_eq!(rank.is_none(), high == 5);
                if let Some(rank) = rank {
                    assert_eq!(rank[root] + cost(&first.label), high);
                    assert_eq!(
                        witness.trace.iter().map(|p| cost(&p.label)).sum::<usize>(),
                        high
                    );
                }
            }
            let (rank, path) = parts.bound(&g, |label| usize::from(labels.contains(label)));
            let (weighted, _) = parts.bound(&g, |label| if label == "issue" { 3 } else { 0 });
            assert_eq!(
                weighted.as_ref().map(|r| r[1]),
                (highest < 3).then_some(3 * highest)
            );
            assert_eq!(
                rank.as_ref().map(|r| r[1]),
                (highest < 3).then_some(highest)
            );
            for w in path.trace.windows(2) {
                let a: usize = w[0].tag.parse().unwrap();
                let b: usize = w[1].tag.parse().unwrap();
                assert!(g.steps[a]
                    .iter()
                    .any(|e| e.to == b && e.label == w[1].label));
            }
            let issue = |p: &&super::super::graph::Point| p.label == "issue";
            if let Some(rank) = rank {
                assert_eq!(path.trace.iter().filter(issue).count(), highest);
                assert_eq!(path.cycle_start, None);
                for (s, row) in g.steps.iter().enumerate() {
                    for e in row {
                        assert!(rank[s] >= rank[e.to] + usize::from(e.label == "issue"));
                    }
                }
            } else {
                let cycle = &path.trace[path.cycle_start.unwrap()..];
                assert_eq!(cycle[0].tag, cycle.last().unwrap().tag);
                assert!(cycle.iter().skip(1).filter(issue).count() > 0);
            }
        }
        assert!(tested > 10000);
    }
}
