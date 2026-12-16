//! Counterfactual only. Can active work persist after callers stop if
//! repeated losses on each route imply repeated adapter replies there?
//! A local wait gets a separate weak fairness hypothesis. Neither changes
//! the checked model, existing claims, nor default fairness.
use super::graph::Step;
use super::{Attempt, Evidence, ExternalOp, Graph, Program, Tags};
use std::collections::{BTreeMap, BTreeSet};

pub(super) struct Progress {
    pub routes: Routes,
    pub remote_loop: bool,
    pub local_loop: bool,
    pub combined: Evidence,
    pub continuable: bool,
    pub sufficient: Option<Tags>,
}

#[derive(Default)]
pub(super) struct Routes {
    pub local: Tags,
    pub remote: Tags,
    pub unavailable: Tags,
    pub loss: Tags,
    pub answer: Tags,
}

impl Routes {
    fn read(p: &Program, attempts: &BTreeMap<String, Attempt>) -> Self {
        let mut routes = Routes::default();
        for ext in &p.externals {
            for item in &ext.ops {
                let ExternalOp::Send {
                    name,
                    local,
                    readonly,
                    replies,
                    ..
                } = item
                else {
                    continue;
                };
                let op = format!("{}.{name}", ext.name);
                if !attempts.contains_key(&op) {
                    continue;
                }
                if *local {
                    routes.local.insert(op);
                    continue;
                }
                let mut real = false;
                for r in replies {
                    let event = format!("{op}::{}", r.tag);
                    // Mirror checker::check_runner_replies. Readonly
                    // recovery resets a row without fabricating a reply.
                    match r.tag.as_str() {
                        "Expired" => continue,
                        "TimedOut" => {
                            routes.loss.insert(event);
                        }
                        "UncertainCrash" if !readonly => {
                            routes.loss.insert(event);
                        }
                        _ => {
                            routes.answer.insert(event);
                            real = true;
                        }
                    }
                }
                if real {
                    routes.remote.insert(op);
                } else {
                    // Never make a loss-only protocol disappear by requiring
                    // a reply outside its alphabet.
                    routes.unavailable.insert(op);
                }
            }
        }
        routes
    }
}

// Equivalent to the source's fair Local.operation at each waiting
// checkpoint, across all branches of the handled reply.
fn with_local<'a>(g: &Graph<'a>, selected: &Tags) -> Graph<'a> {
    let mut steps = g.steps.clone();
    let first = steps
        .iter()
        .flatten()
        .flat_map(|e| &e.groups)
        .max()
        .map_or(0, |id| id + 1);
    let mut ids = BTreeMap::new();
    for (s, row) in steps.iter_mut().enumerate() {
        for e in row {
            if e.label.starts_with("Step_") && e.reply().is_some_and(|op| selected.contains(op)) {
                let next = first + ids.len();
                e.groups
                    .push(*ids.entry((&g.states[s].tag, e.event)).or_insert(next));
            }
        }
    }
    Graph::with_starts(g.states.clone(), steps, g.initial.clone())
}

// For each selected remote route the hypothesis is GF(loss) => GF(answer).
// Both events retire a nonexpired call. A timer, expiry or an enter that
// cancels or replaces a request contributes to neither side. No attempt
// identifier, business key or physical dispatch is inferred.
struct Search<'a, 'g> {
    g: &'g Graph<'a>,
    routes: &'g Routes,
    selected: &'g Tags,
    removed: Vec<Tags>,
}

type Edge = (usize, usize);

impl<'a, 'g> Search<'a, 'g> {
    fn new(g: &'g Graph<'a>, routes: &'g Routes, selected: &'g Tags) -> Self {
        Self {
            g,
            routes,
            selected,
            removed: vec![Tags::new(); g.steps.len()],
        }
    }

    fn keep(&self, s: usize, e: &Step) -> bool {
        !e.caller && !self.removed[s].contains(e.event)
    }

    // One internal answer edge (if any) per route with an internal loss.
    fn obligations(&self, part: &[usize], inside: &[bool]) -> BTreeMap<&'a str, Option<Edge>> {
        let mut losses = BTreeSet::new();
        let mut answers = BTreeMap::new();
        for &s in part {
            for (i, e) in self.g.steps[s].iter().enumerate() {
                let Some((op, _)) = e.event.split_once("::") else {
                    continue;
                };
                if !inside[e.to] || !self.keep(s, e) || !self.selected.contains(op) {
                    continue;
                }
                if self.routes.loss.contains(e.event) {
                    losses.insert(op);
                } else if self.routes.answer.contains(e.event) {
                    answers.entry(op).or_insert((s, i));
                }
            }
        }
        losses
            .into_iter()
            .map(|op| (op, answers.remove(op)))
            .collect()
    }

    fn components(&mut self, allowed: &[bool]) -> Vec<Vec<usize>> {
        let mut inside = vec![false; allowed.len()];
        loop {
            let parts = self.g.fair_components(allowed, |s, e| self.keep(s, e));
            let mut changed = false;
            for part in &parts {
                for &s in part {
                    inside[s] = true;
                }
                for (op, answer) in self.obligations(part, &inside) {
                    if answer.is_some() {
                        continue;
                    }
                    // No matching answer inside. Every accepting suffix
                    // here eventually avoids these losses. Removing only
                    // their edges may expose a smaller fair loop. Keep
                    // original enabledness, even for the removed edges.
                    for &s in part {
                        for e in &self.g.steps[s] {
                            if inside[e.to]
                                && e.reply() == Some(op)
                                && self.routes.loss.contains(e.event)
                            {
                                changed |= self.removed[s].insert(e.event.to_owned());
                            }
                        }
                    }
                }
                for &s in part {
                    inside[s] = false;
                }
            }
            if !changed {
                return parts;
            }
        }
    }

    fn witness(mut self, active: &[bool]) -> Evidence {
        let parts = self.components(active);
        if parts.is_empty() {
            return None;
        }
        // Prefer a stronger illustration with no recurring losses at all
        // when one exists. Keep the full conditional analysis's tag set.
        if let Some(mut example) = self.g.forever(
            |i| active[i],
            |e| !e.caller && !self.routes.loss.contains(e.event),
        ) {
            example.tags = parts
                .iter()
                .flatten()
                .map(|&s| self.g.states[s].tag.clone())
                .collect();
            return Some(example);
        }
        self.g.witness(
            &parts,
            |s, e| self.keep(s, e),
            |part, inside| {
                // The return paths may themselves take losses. Visit an
                // actual answer for every triggered route in this component.
                self.obligations(part, inside)
                    .into_values()
                    .map(Option::unwrap)
                    .collect()
            },
        )
    }

    // A finite prefix may use any noncaller step, including losses
    // pruned from recurrent behavior. Require a fair continuation
    // from every reachable snapshot before offering sufficient assumptions.
    fn continuable(mut self) -> bool {
        let n = self.g.steps.len();
        let mut work: Vec<_> = self
            .components(&vec![true; n])
            .into_iter()
            .flatten()
            .collect();
        let mut prev = vec![vec![]; n];
        for (s, row) in self.g.steps.iter().enumerate() {
            for e in row.iter().filter(|e| !e.caller) {
                prev[e.to].push(s);
            }
        }
        let mut seen = vec![false; n];
        while let Some(s) = work.pop() {
            if !seen[s] {
                seen[s] = true;
                work.extend(&prev[s]);
            }
        }
        seen.into_iter().all(|x| x)
    }
}

pub(super) fn analyze(
    g: &Graph,
    p: &Program,
    attempts: &BTreeMap<String, Attempt>,
    active: impl Fn(usize) -> bool,
) -> Progress {
    let routes = Routes::read(p, attempts);
    let active: Vec<_> = (0..g.steps.len()).map(active).collect();
    let locals = with_local(g, &routes.local);
    let remote_loop = !Search::new(g, &routes, &routes.remote)
        .components(&active)
        .is_empty();
    let local_loop = !locals.fair_components(&active, |_, e| !e.caller).is_empty();
    let combined = Search::new(&locals, &routes, &routes.remote).witness(&active);
    let continuable = Search::new(&locals, &routes, &routes.remote).continuable();
    let sufficient = (combined.is_none() && continuable).then(|| {
        // Adding promises only restricts executions. One pass therefore
        // gives an inclusion-minimal set, not necessarily the smallest.
        let mut chosen = &routes.remote | &routes.local;
        for op in chosen.clone() {
            chosen.remove(&op);
            let g = with_local(g, &(&chosen & &routes.local));
            if !Search::new(&g, &routes, &chosen)
                .components(&active)
                .is_empty()
            {
                chosen.insert(op);
            }
        }
        chosen
    });
    Progress {
        routes,
        remote_loop,
        local_loop,
        combined,
        continuable,
        sufficient,
    }
}

#[cfg(test)]
mod tests;
