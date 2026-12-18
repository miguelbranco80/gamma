//! TLC may take a branch that no value can select. An inductive proof
//! excluding every matching state or terminal result refutes a witness.
//! A solver or proof gap never establishes reachability.
use super::{Module, Options, Report};
use crate::ast::{ContractItem, Formula, StateVariantDecl, VariantPayload};
use crate::codegen_tla::views::{Answer, Views};
use crate::json::{string, strings};
use std::collections::{BTreeMap, BTreeSet};
use std::io::Write;
use std::path::Path;
use std::process::{Command, Stdio};

// Overapproximate the tags satisfying the formula independently of the
// model path. Keep both answers for unknown history, counters and slots.
// For negation, reverse the requested truth instead of complementing an
// overapproximation. Each projected view of one terminal snapshot must
// agree on the same result constructor, even under negation.
fn possible(
    f: &Formula,
    want: bool,
    state: &StateVariantDecl,
    views: &Views,
    result: Option<&str>,
) -> bool {
    use Formula::*;
    let can = |p, b| possible(p, b, state, views, result);
    match f {
        InState(tag, _) => (tag == &state.tag) == want,
        IsTerminal(_) => state.is_terminal == want,
        ViewIs(path, value, _) => match views.answers.get(path).and_then(|m| m.get(&state.tag)) {
            Some(Answer::Literal(v)) => (v == value) == want,
            Some(Answer::Cases(c)) => match result {
                Some(name) => c.get(name).is_none_or(|v| (v == value) == want),
                None => c.values().any(|v| (v == value) == want),
            },
            None => true,
        },
        Not(p, _) => can(p, !want),
        And(a, b, _) if want => can(a, true) && can(b, true),
        And(a, b, _) => can(a, false) || can(b, false),
        Or(a, b, _) if want => can(a, true) || can(b, true),
        Or(a, b, _) => can(a, false) && can(b, false),
        Implies(a, b, _) if want => can(a, false) || can(b, true),
        Implies(a, b, _) => can(a, true) && can(b, false),
        _ => true,
    }
}

struct Proof {
    digest: String,
    certificate: String,
    excluded: BTreeSet<String>,
    assumed_rules: BTreeSet<String>,
}

fn read(text: &str, tags: &BTreeSet<&str>) -> Option<Proof> {
    let mut lines = text.lines();
    let hash =
        |s: &str| (s.len() == 64 && s.bytes().all(|c| c.is_ascii_hexdigit())).then(|| s.to_owned());
    let digest = hash(lines.next()?)?;
    let certificate = hash(lines.next()?)?;
    let mut seen = BTreeSet::new();
    let mut excluded = BTreeSet::new();
    let mut assumed_rules = BTreeSet::new();
    for line in lines {
        if let Some(name) = line.strip_prefix("@enforce ") {
            if !seen.is_empty() || name.is_empty() || !assumed_rules.insert(name.to_owned()) {
                return None;
            }
            continue;
        }
        let (tag, status) = line.split_once(' ')?;
        if !seen.insert(tag) {
            return None;
        }
        match status {
            "excluded" => {
                excluded.insert(tag.to_owned());
            }
            "open" => (),
            _ => return None,
        }
    }
    // Excluding a terminal also excludes every result within it.
    if seen.iter().any(|tag| {
        tag.split_once('.')
            .is_some_and(|(state, _)| excluded.contains(state) && !excluded.contains(*tag))
    }) {
        return None;
    }
    (&seen == tags).then_some(Proof {
        digest,
        certificate,
        excluded,
        assumed_rules,
    })
}

fn prove(
    opts: &Options,
    module: &Module,
    label: &str,
    states: &[StateVariantDecl],
    results: &BTreeMap<String, Vec<String>>,
) -> Option<Proof> {
    let labels: Vec<_> = results
        .iter()
        .flat_map(|(tag, names)| names.iter().map(move |name| format!("{tag}.{name}")))
        .collect();
    let tags = states
        .iter()
        .map(|s| s.tag.as_str())
        .chain(labels.iter().map(String::as_str))
        .collect();
    let plan = crate::refine::witness_plan(module, label, results).ok()?;
    let script = Path::new(env!("CARGO_MANIFEST_DIR")).join("bin/model/witness-exclusions.mjs");
    let mut child = Command::new("node")
        .arg(script)
        .args(opts.out.iter())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let sent = child.stdin.take()?.write_all(plan.as_bytes());
    let out = child.wait_with_output().ok()?;
    if sent.is_err() || !out.status.success() {
        return None;
    }
    let proof = read(std::str::from_utf8(&out.stdout).ok()?, &tags)?;
    let enforced: BTreeSet<_> = module
        .program
        .contract
        .iter()
        .flat_map(|contract| &contract.items)
        .filter_map(|item| match item {
            ContractItem::Enforce(rule) => Some(&rule.name),
            _ => None,
        })
        .collect();
    proof.assumed_rules.iter().all(|k| enforced.contains(k)).then_some(proof)
}

pub(super) struct Check {
    pub status: &'static str,
    candidates: Vec<String>,
    excluded: Vec<String>,
    candidate_results: Vec<String>,
    excluded_results: Vec<String>,
    pub trace_exclusions: Vec<String>,
    pub assumed_rules: Vec<String>,
    proof_exclusions: Option<Vec<String>>,
    proof: Option<(String, String)>,
}

impl Check {
    pub fn digest(&self) -> Option<&str> {
        self.proof.as_ref().map(|(digest, _)| digest.as_str())
    }

    pub fn json(&self) -> String {
        let mut proof = self
            .proof
            .as_ref()
            .map_or(String::new(), |(digest, certificate)| {
                format!(
                    r#","digest":{},"certificate":{}"#,
                    string(digest),
                    string(certificate)
                )
            });
        if !self.assumed_rules.is_empty() {
            proof.push_str(&format!(r#","assumedRules":[{}]"#, strings(&self.assumed_rules)));
        }
        if let Some(labels) = &self.proof_exclusions {
            proof.push_str(&format!(r#","proofExclusions":[{}]"#, strings(labels)));
        }
        format!(
            r#"{{"status":{},"candidateStates":[{}],"excludedStates":[{}],"candidateResults":[{}],"excludedResults":[{}],"traceExclusions":[{}]{},"scope":"State and named terminal result exclusions on successful steps from fresh starts. A model trace alone cannot establish an execution."}}"#,
            string(self.status),
            strings(&self.candidates),
            strings(&self.excluded),
            strings(&self.candidate_results),
            strings(&self.excluded_results),
            strings(&self.trace_exclusions),
            proof,
        )
    }

    // Compute one proof table per model. A witness seeks a true
    // predicate. A violated invariant seeks a false one.
    pub fn for_module<'a>(
        opts: &Options,
        module: &Module<'a>,
        label: &str,
        views: &'a Views,
    ) -> impl Fn(&Formula, bool, &[super::Trace]) -> (Self, Vec<String>) + 'a {
        let p = module.program;
        let states = &p
            .state_versions
            .iter()
            .find(|v| v.version == p.version)
            .unwrap()
            .states;
        // Enumerate all declared results for each requested terminal
        // projection, even those absent from the first model trace.
        let enums = crate::projection::enums(p);
        let results: BTreeMap<_, _> = states
            .iter()
            .filter_map(|s| {
                let VariantPayload::Single(ty) = &s.payload else {
                    return None;
                };
                if !s.is_terminal
                    || !views
                        .answers
                        .values()
                        .any(|m| matches!(m.get(&s.tag), Some(Answer::Cases(_))))
                {
                    return None;
                }
                Some((s.tag.clone(), enums.get(&ty.name)?.clone()))
            })
            .collect();
        let proof = prove(opts, module, label, states, &results);
        move |formula, want, trace| {
            let absent = |key: &String| proof.as_ref().is_some_and(|p| p.excluded.contains(key));
            let mut candidates = vec![];
            let mut candidate_results = vec![];
            let mut targets = vec![];
            for state in states {
                if let Some(names) = results.get(&state.tag) {
                    let before = candidate_results.len();
                    for name in names {
                        if possible(formula, want, state, views, Some(name)) {
                            let key = format!("{}.{name}", state.tag);
                            targets.push(key.clone());
                            candidate_results.push(key);
                        }
                    }
                    if candidate_results.len() > before {
                        candidates.push(state.tag.clone());
                    }
                } else if possible(formula, want, state, views, None) {
                    candidates.push(state.tag.clone());
                    targets.push(state.tag.clone());
                }
            }
            let excluded = candidates.iter().filter(|s| absent(s)).cloned().collect();
            let excluded_results = candidate_results
                .iter()
                .filter(|s| absent(s))
                .cloned()
                .collect();
            let target = |t: &super::Trace| {
                let tag = t.state.as_ref()?;
                if !results.contains_key(tag) {
                    return Some(tag.clone());
                }
                let name = t.snapshot.as_ref()?.slots.get(views.slot.as_ref()?)?;
                Some(format!("{tag}.{name}"))
            };
            let trace_exclusions: Vec<_> = trace
                .iter()
                .filter_map(|t| {
                    let tag = t.state.as_ref()?;
                    if absent(tag) {
                        Some(tag.clone())
                    } else {
                        target(t).filter(absent)
                    }
                })
                .collect();
            let endpoint = trace.last().and_then(target);
            let status =
                if proof.is_none() || !endpoint.as_ref().is_some_and(|s| targets.contains(s)) {
                    "unavailable"
                } else if targets.iter().all(absent) {
                    if want {
                        "refuted"
                    } else {
                        "all-excluded"
                    }
                } else if !want && endpoint.as_ref().is_some_and(absent) {
                    "endpoint-excluded"
                } else if !want && !trace_exclusions.is_empty() {
                    "path-excluded"
                } else {
                    "not-excluded"
                };
            let check = Check {
                status,
                candidates,
                excluded,
                candidate_results,
                excluded_results,
                trace_exclusions,
                assumed_rules: proof
                    .as_ref()
                    .map(|p| p.assumed_rules.iter().cloned().collect())
                    .unwrap_or_default(),
                // A different violating path can also visit a state outside
                // the candidate endpoints and the original model trace.
                proof_exclusions: proof
                    .as_ref()
                    .filter(|_| !want)
                    .map(|p| p.excluded.iter().cloned().collect()),
                proof: proof
                    .as_ref()
                    .map(|p| (p.digest.clone(), p.certificate.clone())),
            };
            (check, targets)
        }
    }
}

impl Report<'_> {
    pub(super) fn check_witnesses(
        &mut self,
        opts: &Options,
        module: &Module,
        label: &str,
        views: &Views,
    ) {
        if !self.witnesses.iter().any(|w| w.status == "reached") {
            return;
        }
        let p = module.program;
        let endpoints = Check::for_module(opts, module, label, views);
        let mut failed = vec![];
        for w in self.witnesses.iter_mut().filter(|w| w.status == "reached") {
            let formula = p
                .contract
                .as_ref()
                .unwrap()
                .items
                .iter()
                .find_map(|i| match i {
                    ContractItem::Witness { name, formula, .. }
                        if w.name.strip_prefix("Reach_") == Some(name) =>
                    {
                        Some(formula)
                    }
                    _ => None,
                })
                .unwrap();
            let (check, targets) = endpoints(formula, true, &w.trace);
            if check.status == "refuted" {
                failed.push((w.line, format!(
                    "TLC reached {} only in the model. No fresh execution can reach a matching state or result ({}).",
                    w.name, targets.join(", "))));
                w.status = "refuted";
            }
            w.source_check = Some(check);
        }
        for (line, message) in failed {
            if self.status == "bounded" {
                self.control_status = Some("bounded");
                self.status = "unverified";
            }
            self.issue("E0827", line, message);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reject_partial_or_malformed_proof_tables() {
        let h = "0".repeat(64);
        let tags = BTreeSet::from(["A", "B"]);
        let result = |body| read(&format!("{h}\n{h}\n{body}"), &tags);
        assert!(result("A excluded\nB open").is_some());
        let proof = result("@enforce same\nA excluded\nB open").unwrap();
        assert!(proof.assumed_rules.contains("same"));
        assert!(result("@enforce same\nA open").is_none());
        assert!(result("@enforce same\n@enforce same\nA open\nB open").is_none());
        assert!(result("A open\n@enforce same\nB open").is_none());
        let projected = BTreeSet::from(["A", "A.Yes", "A.No"]);
        assert!(read(
            &format!("{h}\n{h}\nA excluded\nA.No excluded\nA.Yes open"),
            &projected
        )
        .is_none());
        assert!(read(&format!("{h}\n{h}\nA open\nA.No excluded"), &projected).is_none());
        assert!(read(
            &format!("{h}\n{h}\nA open\nA.No excluded\nA.Yes open"),
            &projected
        )
        .is_some());
        for body in [
            "A excluded",
            "A excluded\nA open\nB open",
            "A wrong\nB open",
            "A open\nC open",
        ] {
            assert!(result(body).is_none());
        }
    }
}
