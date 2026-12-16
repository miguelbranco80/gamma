//! Infinite suffixes in a finite graph with implicit stuttering and
//! weak fairness on source obligations. See the study in
//! 02-studies/verification-coverage.md, "Infinite paths in a finite graph".
use std::collections::{BTreeMap, BTreeSet};

#[derive(Default)]
pub(in crate::verify::coverage) struct Graph {
    next: Vec<Vec<usize>>,
    prev: Vec<Vec<usize>>,
    // A changing successor or real retirement can satisfy a promise. Keep all
    // successors here, including exits from the component being tested.
    enabled: Vec<BTreeMap<usize, BTreeSet<usize>>>,
}

impl Graph {
    pub fn new(n: usize) -> Self {
        Self {
            // Spec allows stuttering at every state, even when Next has
            // no explicit self-loop. It cannot discharge weak fairness.
            next: (0..n).map(|i| vec![i]).collect(),
            prev: (0..n).map(|i| vec![i]).collect(),
            enabled: vec![BTreeMap::new(); n],
        }
    }

    pub fn step(&mut self, from: usize, to: usize, groups: impl Iterator<Item = usize>) {
        if from == to {
            return;
        }
        self.next[from].push(to);
        self.prev[to].push(from);
        for group in groups {
            self.enabled[from].entry(group).or_default().insert(to);
        }
    }

    // A source-level delivery or replacement can retire an obligation
    // even if a faulty export forgets to change the generation bit. A
    // genuine labelled event is distinct from implicit stuttering.
    pub fn retire(&mut self, at: usize, group: usize) {
        self.enabled[at].entry(group).or_default().insert(at);
    }

    // A forbidden edge still enables its original fairness groups, but
    // cannot discharge one on a path restricted to the remaining edges.
    pub fn observe(&mut self, from: usize, to: usize, groups: &[usize], allowed: bool) {
        if !allowed {
            for &group in groups {
                self.enabled[from].entry(group).or_default();
            }
        } else if from == to {
            for &group in groups {
                self.retire(from, group);
            }
        } else {
            self.step(from, to, groups.iter().copied());
        }
    }

    // Iterative Kosaraju. Restrict the search to states consistent with
    // the current set of future facts, but retain full enabledness above.
    pub fn components(&self, allowed: &[bool]) -> Vec<Vec<usize>> {
        let mut visited = vec![false; allowed.len()];
        let mut order = Vec::new();
        for start in 0..allowed.len() {
            if !allowed[start] || visited[start] {
                continue;
            }
            visited[start] = true;
            let mut stack = vec![(start, 0)];
            while let Some((s, i)) = stack.last_mut() {
                if let Some(&t) = self.next[*s].get(*i) {
                    *i += 1;
                    if allowed[t] && !visited[t] {
                        visited[t] = true;
                        stack.push((t, 0));
                    }
                } else {
                    order.push(*s);
                    stack.pop();
                }
            }
        }
        let mut components = Vec::new();
        while let Some(start) = order.pop() {
            if !visited[start] {
                continue;
            }
            let mut members = vec![];
            let mut work = vec![start];
            visited[start] = false;
            while let Some(s) = work.pop() {
                members.push(s);
                for &t in &self.prev[s] {
                    if visited[t] {
                        visited[t] = false;
                        work.push(t);
                    }
                }
            }
            components.push(members);
        }
        components
    }

    // If some promise is continuously enabled throughout the component
    // and can only leave, no fair suffix can stay. Otherwise one closed
    // walk can visit every required edge and every disabling state.
    pub fn fair(&self, part: &[usize], inside: &[bool]) -> bool {
        self.enabled[part[0]].keys().all(|group| {
            part.iter().any(|&s| {
                self.enabled[s]
                    .get(group)
                    .is_none_or(|choices| choices.iter().any(|&t| inside[t]))
            })
        })
    }

    /// A set bit denotes F p (p holds now or later). Each valuation
    /// returns the rule's truth and the set of targets p true now.
    /// Every state is reachable. Finding a fair suffix falsifying the
    /// rule anywhere refutes the enclosing "always".
    pub fn violation(
        &self,
        bits: u32,
        mut evaluate: impl FnMut(usize, usize) -> Option<(bool, usize)>,
    ) -> Result<Option<usize>, &'static str> {
        // Cross-check cost is exponential in the number of nested or
        // combined responses. Never report success after exhausting it.
        const LIMIT: &str =
            "temporal audit exceeded its work budget. Split independent progress rules";
        let n = self.next.len();
        let count = 1usize.checked_shl(bits).ok_or(LIMIT)?;
        let edges: usize = self.next.iter().map(Vec::len).sum();
        if count > 65536 || count.saturating_mul(edges) > 8_000_000 {
            return Err(LIMIT);
        }
        let mut budget = 32_000_000usize;
        let mut possible: Vec<Vec<bool>> = Vec::with_capacity(count);
        for mask in 0..count {
            let mut truth = vec![false; n];
            let mut now = vec![0; n];
            let mut allowed = vec![false; n];
            for s in 0..n {
                (truth[s], now[s]) = evaluate(s, mask).ok_or("incomplete temporal state")?;
                allowed[s] = now[s] & !mask == 0;
            }
            let mut good = vec![false; n];
            let mut inside = vec![false; n];
            for part in self.components(&allowed) {
                // An eventuality cannot remain true forever unless its
                // target recurs. This excludes circular justifications.
                if part.iter().fold(0, |v, &s| v | now[s]) != mask {
                    continue;
                }
                for &s in &part {
                    inside[s] = true;
                }
                let accepting = self.fair(&part, &inside);
                for s in part {
                    inside[s] = false;
                    good[s] = accepting;
                }
            }

            // F p now = p now OR F p at the successor. Hence each
            // future bit can only disappear, and only at its target.
            // Strictly smaller masks are already solved.
            for s in 0..n {
                if !allowed[s] || good[s] {
                    continue;
                }
                let mut drop = now[s];
                while drop != 0 {
                    budget = budget.checked_sub(self.next[s].len()).ok_or(LIMIT)?;
                    if self.next[s].iter().any(|&t| possible[mask ^ drop][t]) {
                        good[s] = true;
                        break;
                    }
                    drop = (drop - 1) & now[s];
                }
            }
            // Prefix within the same valuation.
            let mut work: Vec<_> = (0..n).filter(|&s| good[s]).collect();
            while let Some(s) = work.pop() {
                if !truth[s] {
                    return Ok(Some(s));
                }
                for &t in &self.prev[s] {
                    if allowed[t] && !good[t] {
                        good[t] = true;
                        work.push(t);
                    }
                }
            }
            possible.push(good);
        }
        Ok(None)
    }
}
