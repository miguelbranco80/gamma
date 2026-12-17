//! Keep labels even when two actions have the same endpoints. Only one
//! might answer a request, replace a timer, or consume a queued event.
use super::{progress, Checked, Program, State, TlaOutput};
use crate::codegen_tla::reply_inputs::Assignment;
use std::collections::{BTreeMap, BTreeSet, VecDeque};

#[derive(Clone, Debug)]
pub(super) struct Step<'a> {
    pub to: usize,
    pub label: &'a str,
    pub event: &'a str,
    pub line: Option<usize>,
    pub caller: bool,
    pub entered: bool,
    pub(super) groups: Vec<usize>,
}

impl Step<'_> {
    pub fn reply(&self) -> Option<&str> {
        self.event.split_once("::").map(|(op, _)| op)
    }
}

#[derive(Debug)]
pub(super) struct Point {
    pub tag: String,
    pub label: String,
    pub event: String,
    pub line: Option<usize>,
    pub reply_inputs: Assignment,
    pub batch_position: Option<usize>,
}

#[derive(Debug)]
pub(super) struct Example {
    pub trace: Vec<Point>,
    // Repeat the actions strictly after this snapshot, including the
    // final action which returns to that exact snapshot.
    pub cycle_start: Option<usize>,
}

#[derive(Debug)]
pub(super) struct Finding {
    pub tags: BTreeSet<String>,
    pub example: Example,
}

// A step is identified by the node it leaves and its index in that row.
type Edge = (usize, usize);

pub(super) struct Graph<'a> {
    pub states: Vec<&'a State>,
    pub steps: Vec<Vec<Step<'a>>>,
    pub(super) initial: BTreeMap<usize, String>,
    joint_inputs: BTreeMap<&'a str, &'a Assignment>,
    order: Vec<usize>,
    parents: Vec<Option<Edge>>,
}

impl<'a> Graph<'a> {
    pub fn read(c: &'a Checked, p: &Program, m: &'a TlaOutput) -> Self {
        let states: Vec<_> = c.graph.nodes.values().map(|n| &n.state).collect();
        let callers: BTreeSet<_> = p.events.iter().map(|e| e.tag.as_str()).collect();
        let mut steps: Vec<_> = states.iter().map(|_| Vec::new()).collect();
        progress::labelled(p, m, &c.graph, &c.routes, |from, to, label, groups| {
            let loc = m.locations.get(label);
            let event = loc.map_or(label, |loc| loc.event.as_str());
            steps[from].push(Step {
                to,
                label,
                event,
                line: loc.map(|l| l.line),
                caller: !states[from].replay && callers.contains(event),
                entered: c.routes.get(label).is_some_and(|r| r.entered),
                groups,
            });
        });
        // A singleton has always been Init. With multiple roots, use
        // the exact predicate when it is unique. For a merged snapshot,
        // name its signed-fingerprint index without claiming which of
        // several source branches actually supplied the input.
        let mut cases: BTreeMap<_, Vec<_>> = BTreeMap::new();
        for (i, (id, _)) in c.starts.iter().enumerate() {
            cases.entry(id).or_default().push(i);
        }
        let initial = c
            .graph
            .nodes
            .keys()
            .enumerate()
            .filter_map(|(i, id)| {
                let label = match cases.get(id)?.as_slice() {
                    _ if cases.len() == 1 => "Init".into(),
                    [n] => format!("InitialCase_{n}"),
                    _ => format!("Init_{i}"),
                };
                Some((i, label))
            })
            .collect();
        let mut graph = Self::with_starts(states, steps, initial);
        // Request-count and loop examples also guide executable replay.
        // Preserve joint assignments even on edges with equal endpoints.
        graph.joint_inputs = m
            .locations
            .iter()
            .filter(|(_, at)| at.reply_inputs.len() > 1)
            .map(|(label, at)| (label.as_str(), &at.reply_inputs))
            .collect();
        graph
    }

    #[cfg(test)]
    pub(super) fn new(states: Vec<&'a State>, steps: Vec<Vec<Step<'a>>>, initial: usize) -> Self {
        Self::with_starts(states, steps, BTreeMap::from([(initial, "Init".into())]))
    }

    pub(super) fn with_starts(
        states: Vec<&'a State>,
        steps: Vec<Vec<Step<'a>>>,
        initial: BTreeMap<usize, String>,
    ) -> Self {
        let mut order: Vec<_> = initial.keys().copied().collect();
        let mut parents = vec![None; states.len()];
        let mut next = 0;
        while let Some(&s) = order.get(next) {
            next += 1;
            for (i, e) in steps[s].iter().enumerate() {
                if !initial.contains_key(&e.to) && parents[e.to].is_none() {
                    parents[e.to] = Some((s, i));
                    order.push(e.to);
                }
            }
        }
        Self {
            states,
            steps,
            initial,
            joint_inputs: BTreeMap::new(),
            order,
            parents,
        }
    }

    pub(super) fn path(mut at: usize, parents: &[Option<Edge>]) -> Vec<Edge> {
        let mut path = vec![];
        while let Some(edge) = parents[at] {
            path.push(edge);
            at = edge.0;
        }
        path.reverse();
        path
    }

    pub(super) fn example(&self, at: usize, last: Option<usize>) -> Example {
        let path = Self::path(at, &self.parents);
        let root = path.first().map_or(at, |e| e.0);
        let mut trace = vec![Point {
            tag: self.states[root].tag.clone(),
            label: self.initial[&root].clone(),
            event: "Init".into(),
            batch_position: None,
            line: None,
            reply_inputs: Assignment::new(),
        }];
        for (s, i) in path.into_iter().chain(last.map(|i| (at, i))) {
            trace.push(self.point(s, i));
        }
        Example {
            trace,
            cycle_start: None,
        }
    }

    pub(super) fn point(&self, s: usize, i: usize) -> Point {
        let e = &self.steps[s][i];
        Point {
            tag: self.states[e.to].tag.clone(),
            label: e.label.into(),
            event: e.event.into(),
            line: e.line,
            batch_position: self.states[s].batch_action.as_ref()
                .and_then(|_| e.label.rsplit_once("__Slot")?.1.parse().ok()),
            reply_inputs: self
                .joint_inputs
                .get(e.label)
                .copied()
                .cloned()
                .unwrap_or_default(),
        }
    }

    // Breadth-first continuation restricted to admissible edges. The caller
    // already established that the goal can be reached.
    pub(super) fn extend_trace(
        &self,
        path: &mut Vec<Point>,
        start: usize,
        target: impl Fn(usize) -> bool,
        allowed: impl Fn(usize, &Step) -> bool,
    ) {
        let mut todo = VecDeque::from([start]);
        let mut parents = vec![None; self.steps.len()];
        while let Some(s) = todo.pop_front() {
            if target(s) {
                for (u, i) in Graph::path(s, &parents) {
                    path.push(self.point(u, i));
                }
                return;
            }
            for (i, edge) in self.steps[s].iter().enumerate() {
                if edge.to != start && parents[edge.to].is_none() && allowed(s, edge) {
                    parents[edge.to] = Some((s, i));
                    todo.push_back(edge.to);
                }
            }
        }
        unreachable!("reachable goal in a checked component")
    }

    // Existential reachability. This is distinct from eventual progress
    // for every fair execution, and says nothing about elapsed time.
    pub fn backward(&self, target: impl Fn(usize) -> bool) -> Vec<bool> {
        let mut prev = vec![vec![]; self.states.len()];
        for (s, row) in self.steps.iter().enumerate() {
            for e in row {
                prev[e.to].push(s);
            }
        }
        let mut todo: Vec<_> = (0..self.states.len()).filter(|&s| target(s)).collect();
        let mut reached = vec![false; self.states.len()];
        while let Some(s) = todo.pop() {
            if !reached[s] {
                reached[s] = true;
                todo.extend(&prev[s]);
            }
        }
        reached
    }

    // Report all affected source tags and one shortest prefix.
    pub fn nodes(&self, test: impl Fn(usize) -> bool) -> Option<Finding> {
        self.find(|s| test(s).then_some(None))
    }

    pub fn edges(&self, test: impl Fn(&State, &Step) -> bool) -> Option<Finding> {
        self.find(|s| {
            self.steps[s]
                .iter()
                .position(|e| test(self.states[s], e))
                .map(Some)
        })
    }

    fn find(&self, test: impl Fn(usize) -> Option<Option<usize>>) -> Option<Finding> {
        let mut found = None;
        for &s in &self.order {
            if let Some(last) = test(s) {
                let f = found.get_or_insert_with(|| Finding {
                    tags: BTreeSet::new(),
                    example: self.example(s, last),
                });
                f.tags.insert(self.states[s].tag.clone());
            }
        }
        found
    }

    /// Is there a fair infinite suffix confined to 'allowed', taking
    /// only steps selected by 'keep'? The finite prefix is unrestricted.
    pub fn forever(
        &self,
        allowed: impl Fn(usize) -> bool,
        keep: impl Fn(&Step) -> bool,
    ) -> Option<Finding> {
        let allowed: Vec<_> = (0..self.states.len()).map(allowed).collect();
        let fair = self.fair_components(&allowed, |_, e| keep(e));
        self.witness(&fair, |_, e| keep(e), |_, _| vec![])
    }

    pub(super) fn fair_components(
        &self,
        allowed: &[bool],
        keep: impl Fn(usize, &Step) -> bool,
    ) -> Vec<Vec<usize>> {
        if !allowed.contains(&true) {
            return vec![];
        }
        let mut net = progress::cycles::Graph::new(allowed.len());
        for (s, row) in self.steps.iter().enumerate().filter(|(s, _)| allowed[*s]) {
            for e in row {
                net.observe(s, e.to, &e.groups, keep(s, e));
            }
        }
        let mut inside = vec![false; allowed.len()];
        let mut accepting = vec![];
        for part in net.components(allowed) {
            for &s in &part {
                inside[s] = true;
            }
            let fair = net.fair(&part, &inside);
            for &s in &part {
                inside[s] = false;
            }
            if fair {
                accepting.push(part);
            }
        }
        accepting
    }

    // A conditional check may require visiting additional edges in
    // the chosen component. The ordinary weak fairness search needs none.
    pub(super) fn witness(
        &self,
        accepting: &[Vec<usize>],
        keep: impl Fn(usize, &Step) -> bool,
        extra: impl Fn(&[usize], &[bool]) -> Vec<Edge>,
    ) -> Option<Finding> {
        let mut component = vec![None; self.states.len()];
        for (i, part) in accepting.iter().enumerate() {
            for &s in part {
                component[s] = Some(i);
            }
        }
        let mut found = self.nodes(|s| component[s].is_some())?;
        let start = *self.order.iter().find(|&&s| component[s].is_some())?;
        let part = &accepting[component[start].unwrap()];
        let mut inside = vec![false; self.states.len()];
        for &s in part {
            inside[s] = true;
        }
        // A fair loop visits one disabling snapshot or one actual
        // discharge for every obligation enabled at the loop entrance.
        // All other obligations are disabled at the entrance itself.
        let mut visits = BTreeSet::new();
        for group in self.steps[start].iter().flat_map(|e| &e.groups) {
            let visit = part.iter().find_map(|&s| {
                let mut enabled = false;
                for (i, e) in self.steps[s].iter().enumerate() {
                    if e.groups.contains(group) {
                        enabled = true;
                        if inside[e.to] && keep(s, e) {
                            return Some((s, Some(i)));
                        }
                    }
                }
                (!enabled).then_some((s, None))
            });
            visits.insert(visit.expect("fair component has a visit for every group"));
        }
        visits.extend(extra(part, &inside).into_iter().map(|(s, i)| (s, Some(i))));
        let trace = &mut found.example.trace;
        let begin = trace.len() - 1;
        found.example.cycle_start = Some(begin);
        let mut at = start;
        for (goal, edge) in visits.into_iter().chain([(start, None)]) {
            if at != goal {
                self.extend_trace(trace, at, |s| s == goal, |s, e| inside[e.to] && keep(s, e));
                at = goal;
            }
            if let Some(i) = edge {
                trace.push(self.point(at, i));
                at = self.steps[at][i].to;
            }
        }
        if trace.len() == begin + 1 {
            trace.push(Point {
                tag: self.states[start].tag.clone(),
                label: "Stutter".into(),
                event: "Stutter".into(),
                batch_position: None,
                line: None,
                reply_inputs: Assignment::new(),
            });
        }
        Some(found)
    }
}

#[cfg(test)]
mod tests;
