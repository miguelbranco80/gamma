//! TLC may take a branch that no value can select. An inductive proof
//! excluding *every* compatible state refutes a witness. Excluding just
//! one trace does not. A solver or proof gap never establishes reachability.
use super::{Module, Options, Report};
use crate::ast::{ContractItem, Formula, StateVariantDecl};
use crate::codegen_tla::views::{Answer, Views};
use crate::json::{string, strings};
use std::collections::BTreeSet;
use std::io::Write;
use std::path::Path;
use std::process::{Command, Stdio};

// Overapproximate the tags satisfying the formula independently of the
// model path. Keep both answers for unknown history, counters and slots.
// For negation, reverse the requested truth instead of complementing an
// overapproximation. Never narrow a tag to just one result constructor.
fn possible(f: &Formula, want: bool, state: &StateVariantDecl, views: &Views) -> bool {
    use Formula::*;
    let can = |p, b| possible(p, b, state, views);
    match f {
        InState(tag, _) => (tag == &state.tag) == want,
        IsTerminal(_) => state.is_terminal == want,
        ViewIs(path, value, _) => match views.answers.get(path).and_then(|m| m.get(&state.tag)) {
            Some(Answer::Literal(v)) => (v == value) == want,
            Some(Answer::Cases(c)) => c.values().any(|v| (v == value) == want),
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
}

fn read(text: &str, tags: &BTreeSet<&str>) -> Option<Proof> {
    let mut lines = text.lines();
    let hash =
        |s: &str| (s.len() == 64 && s.bytes().all(|c| c.is_ascii_hexdigit())).then(|| s.to_owned());
    let digest = hash(lines.next()?)?;
    let certificate = hash(lines.next()?)?;
    let mut seen = BTreeSet::new();
    let mut excluded = BTreeSet::new();
    for line in lines {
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
    (&seen == tags).then_some(Proof {
        digest,
        certificate,
        excluded,
    })
}

fn prove(opts: &Options, module: &Module, label: &str, tags: &BTreeSet<&str>) -> Option<Proof> {
    let plan = crate::refine::induction_plan(module, label).ok()?;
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
    read(std::str::from_utf8(&out.stdout).ok()?, tags)
}

pub(super) struct Check {
    pub status: &'static str,
    candidates: Vec<String>,
    excluded: Vec<String>,
    pub trace_exclusions: Vec<String>,
    proof: Option<(String, String)>,
}

impl Check {
    pub fn json(&self) -> String {
        let proof = self
            .proof
            .as_ref()
            .map_or(String::new(), |(digest, certificate)| {
                format!(
                    r#","digest":{},"certificate":{}"#,
                    string(digest),
                    string(certificate)
                )
            });
        format!(
            r#"{{"status":{},"candidateStates":[{}],"excludedStates":[{}],"traceExclusions":[{}]{},"scope":"State exclusions on successful steps from fresh starts. A model trace is not an execution."}}"#,
            string(self.status),
            strings(&self.candidates),
            strings(&self.excluded),
            strings(&self.trace_exclusions),
            proof,
        )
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
        let states = &p
            .state_versions
            .iter()
            .find(|v| v.version == p.version)
            .unwrap()
            .states;
        let tags = states.iter().map(|s| s.tag.as_str()).collect();
        let proof = prove(opts, module, label, &tags);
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
            let candidates: Vec<_> = states
                .iter()
                .filter(|s| possible(formula, true, s, views))
                .map(|s| s.tag.clone())
                .collect();
            let absent = |s: &&String| proof.as_ref().is_some_and(|p| p.excluded.contains(*s));
            let excluded: Vec<_> = candidates.iter().filter(absent).cloned().collect();
            let trace_exclusions = w
                .trace
                .iter()
                .filter_map(|t| t.state.as_ref())
                .filter(absent)
                .cloned()
                .collect();
            let endpoint = w.trace.last().and_then(|t| t.state.as_ref());
            let status = if proof.is_none() || !endpoint.is_some_and(|s| candidates.contains(s)) {
                "unavailable"
            } else if excluded.len() == candidates.len() {
                failed.push((w.line, format!(
                    "TLC reached {} only in the model. No fresh execution can reach any matching state ({}).",
                    w.name, excluded.join(", "))));
                w.status = "refuted";
                "refuted"
            } else {
                "not-excluded"
            };
            w.source_check = Some(Check {
                status,
                candidates,
                excluded,
                trace_exclusions,
                proof: proof
                    .as_ref()
                    .map(|p| (p.digest.clone(), p.certificate.clone())),
            });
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
