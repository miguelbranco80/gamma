//! A control path can reach a terminal state even when the generated
//! decision cannot commit. Keep both results when that happens.
use super::*;
use crate::ast::Formula;
use crate::json::string;
use std::io::Write;
use std::process::{Command, Stdio};

pub(super) const REQUIREMENT: &str = "Evaluations";

pub(super) struct Checks {
    status: String,
    line: usize,
    closed: Option<String>,
    reached: bool,
    pub summary: String,
    pub json: String,
}

// A strict success must account for every listed check exactly once.
// The bridge serializes the count fields in this fixed order.
fn complete_counts(json: &str) -> Option<bool> {
    let (_, rest) = json.split_once(r#","counts":{"#)?;
    let (fields, suffix) = rest.split_once('}')?;
    if suffix != "}" && suffix != r#","archive":"evaluations/checks.json"}"# {
        return None;
    }
    let mut pairs = fields.split(',');
    let mut take = |name: &str| -> Option<u32> {
        let value = pairs.next()?.strip_prefix(&format!("\"{name}\":"))?;
        let count = value.parse::<u32>().ok()?;
        (count <= 2048 && count.to_string() == value).then_some(count)
    };
    let total = take("total")?;
    let accounted =
        take("proved")? + take("excluded")? + take("afterAdmission")? + take("outsideStore")?;
    let gaps = take("conditional")? + take("open")? + take("unsupported")?;
    Some(total > 0 && total == accounted && gaps == 0 && pairs.next().is_none())
}

impl Checks {
    fn read(text: &str) -> Option<Self> {
        let mut fields = text.strip_suffix('\n')?.split('\t');
        let status = fields.next()?;
        let line = fields.next()?.parse::<usize>().ok()?;
        let summary = fields.next()?;
        let json = fields.next()?;
        // An optional closure names the exact final evidence field. A state
        // mentioned inside a trace or an arbitrary payload has no effect.
        let mut reached = false;
        let closed = if let Some(state) = fields.next() {
            let proof = fields.next()?;
            if status != "incomplete"
                || state.is_empty()
                || !state.chars().all(|c| c == '_' || c.is_alphanumeric())
                || proof.len() != 64
                || !proof.bytes().all(|b| b.is_ascii_hexdigit())
            {
                return None;
            }
            let prefix = if let Some(hash) = fields.next() {
                if hash.len() != 64 || !hash.bytes().all(|b| b.is_ascii_hexdigit()) {
                    return None;
                }
                reached = true;
                format!(r#","prefix":{}"#, string(hash))
            } else {
                String::new()
            };
            let suffix = format!(
                r#","blockedExit":{{"state":{},"proof":{}{prefix}}}}}"#,
                string(state),
                string(proof)
            );
            if !json.ends_with(&suffix) {
                return None;
            }
            Some(state.to_owned())
        } else {
            None
        };
        let prefix = format!(
            r#"{{"status":{},"summary":{},"#,
            string(status),
            string(summary)
        );
        if fields.next().is_some()
            || !matches!(
                status,
                "proved" | "incomplete" | "failed" | "unavailable" | "empty"
            )
            || summary.is_empty()
            || summary.chars().any(char::is_control)
            || json.contains(['\r', '\n'])
            || !json.starts_with(&prefix)
            || !json.ends_with('}')
        {
            return None;
        }
        if status != "unavailable" {
            let (digest, _) = json
                .strip_prefix(&prefix)?
                .strip_prefix("\"digest\":\"")?
                .split_once('"')?;
            if digest.len() != 64 || !digest.bytes().all(|b| b.is_ascii_hexdigit()) {
                return None;
            }
        }
        if status == "proved" && (line != 0 || complete_counts(json) != Some(true)) {
            return None;
        }
        if status == "failed"
            && (!json.contains(r#""failure":{"#) || !json.contains(r#""replayed":true"#))
        {
            return None;
        }
        Some(Self {
            status: status.into(),
            closed,
            reached,
            line,
            summary: summary.into(),
            json: json.into(),
        })
    }

    fn run(
        file: &str,
        plan: &str,
        rules: usize,
        out: Option<&Path>,
        targets: &[&str],
    ) -> Result<Self, String> {
        let script = Path::new(env!("CARGO_MANIFEST_DIR")).join("bin/model/verify-evaluations.mjs");
        let mut child = Command::new("node")
            .arg(script)
            .arg(std::env::current_exe().map_err(|e| e.to_string())?)
            .arg(file)
            .arg(rules.to_string())
            .arg(out.unwrap_or_else(|| Path::new("")))
            .arg(targets.join(","))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| format!("cannot run decision checks with Node ({e})"))?;
        let sent = child.stdin.take().unwrap().write_all(plan.as_bytes());
        let reply = child.wait_with_output().map_err(|e| e.to_string())?;
        if sent.is_ok() && reply.status.success() {
            if let Some(checks) = std::str::from_utf8(&reply.stdout).ok().and_then(Self::read) {
                return Ok(checks);
            }
        }
        Err(
            "decision checks returned no usable report. Check Node, Z3 and the output directory."
                .into(),
        )
    }
}

// Once a committed run reaches a tag with no possible change of tag,
// every successful decision stays in that nonterminal state. Values in
// that state, event history and pending work may still change.
fn fixed_truth(formula: &Formula, state: &str) -> Option<bool> {
    use Formula::*;
    let truth = |f: &Formula| fixed_truth(f, state);
    match formula {
        InState(name, _) => Some(name == state),
        IsTerminal(_) => Some(false),
        Not(f, _) => Some(!truth(f)?),
        And(a, b, _) => Some(truth(a)? && truth(b)?),
        Or(a, b, _) => Some(truth(a)? || truth(b)?),
        Implies(a, b, _) => Some(!truth(a)? || truth(b)?),
        _ => None,
    }
}

fn needs_exit(formula: &Formula, state: &str) -> bool {
    matches!(formula, Formula::LeadsTo(a, b, _)
        if fixed_truth(a, state) == Some(true) && fixed_truth(b, state) == Some(false))
}

// Only look for a later obstruction to an actual promise. A text assumption
// may exclude a proposed history. Weak fairness constrains the continuation
// but cannot make an impossible state change commit.
fn required_exits<'a>(module: &'a Module<'_>) -> Vec<&'a str> {
    let Some(contract) = &module.program.contract else {
        return vec![];
    };
    if contract
        .items
        .iter()
        .any(|item| matches!(item, ContractItem::Assumes { .. }))
    {
        return vec![];
    }
    let required = |tag: &str| {
        contract.items.iter().any(|item| {
            matches!(item, ContractItem::Liveness { formula, .. } if needs_exit(formula, tag))
        })
    };
    module
        .program
        .state_versions
        .iter()
        .filter(|v| v.version == module.program.version)
        .flat_map(|v| &v.states)
        .filter(|s| !s.is_terminal && required(&s.tag))
        .map(|s| s.tag.as_str())
        .collect()
}

impl Report<'_> {
    pub(super) fn check_evaluations(&mut self, opts: &Options, module: &Module, label: &str) {
        let strict = opts.required.iter().any(|r| r == REQUIREMENT);
        if !strict && !self.claims.iter().any(|(k, _)| k.starts_with("Live_")) {
            return;
        }
        let targets = required_exits(module);
        let result = crate::refine::induction_plan(module, label).and_then(|p| {
            Checks::run(
                self.file,
                &p,
                self.enforced.len(),
                opts.out.as_deref(),
                &targets,
            )
        });
        let checks = match result {
            Ok(c) => c,
            Err(e) => {
                self.control_status = Some("bounded");
                self.status = "unverified";
                self.issue("E0831", 0, e);
                return;
            }
        };
        if let Some(state) = &checks.closed {
            let current = module
                .program
                .state_versions
                .iter()
                .find(|v| v.version == module.program.version);
            if (checks.reached && !targets.contains(&state.as_str()))
                || !current
                    .is_some_and(|v| v.states.iter().any(|s| s.tag == *state && !s.is_terminal))
            {
                self.control_status = Some("bounded");
                self.status = "unverified";
                self.issue(
                    "E0831",
                    0,
                    "The exit check named an ineligible state.".into(),
                );
                return;
            }
            for item in module.program.contract.iter().flat_map(|c| &c.items) {
                if let ContractItem::Liveness {
                    name,
                    formula,
                    line,
                } = item
                {
                    if needs_exit(formula, state) {
                        self.control_status = Some("bounded");
                        self.status = "unverified";
                        let entry = if checks.reached {
                            format!("A fresh SQLite run reaches {state}. From there")
                        } else {
                            format!("After a fresh launch in {state}")
                        };
                        self.issue("E0832", *line, format!(
                            "Live_{name} requires leaving {state}. {entry}, no successful decision can leave it. The control model passed. See evaluations.blockedExit."
                        ));
                    }
                }
            }
        }
        if self.status == "bounded"
            && (checks.status == "failed"
                || checks.status == "unavailable"
                || strict && checks.status != "proved")
        {
            self.control_status = Some("bounded");
            self.status = "unverified";
            let code = if checks.status == "failed" {
                "E0830"
            } else {
                "E0831"
            };
            self.issue(code, checks.line, checks.summary.clone());
        }
        self.evaluations = Some(checks);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_closed_exit_requires_matching_evidence() {
        let id = "1".repeat(64);
        let json = r#"{"status":"incomplete","summary":"open","digest":"HASH","blockedExit":{"state":"Live","proof":"HASH"}}"#.replace("HASH", &id);
        let record = format!("incomplete\t9\topen\t{json}\tLive\t{id}\n");
        assert_eq!(
            Checks::read(&record).unwrap().closed.as_deref(),
            Some("Live")
        );
        for bad in [
            record.replace("\tLive\t", "\tDone\t"),
            record.replace("blockedExit", "trace"),
            record.replace(&id, "0"),
            record.replace("incomplete", "empty"),
            record.replace(&format!("\t{id}\n"), "\n"),
        ] {
            assert!(Checks::read(&bad).is_none());
        }
    }

    #[test]
    fn a_reached_exit_binds_a_separate_prefix() {
        let proof = "1".repeat(64);
        let prefix = "2".repeat(64);
        let json = r#"{"status":"incomplete","summary":"open","digest":"HASH","blockedExit":{"state":"Live","proof":"HASH","prefix":"TRACE"}}"#
            .replace("HASH", &proof).replace("TRACE", &prefix);
        let record = format!("incomplete\t9\topen\t{json}\tLive\t{proof}\t{prefix}\n");
        assert!(Checks::read(&record).unwrap().reached);
        for bad in [
            record.replace(&format!("\t{prefix}\n"), "\n"),
            record.replace(&format!("\t{prefix}\n"), &format!("\t{proof}\n")),
            record.replace(&prefix, "0"),
            record.replace("prefix", "launch"),
        ] {
            assert!(Checks::read(&bad).is_none());
        }
    }

    #[test]
    fn closed_progress_must_depend_on_the_state_tag() {
        use Formula::*;
        let left = || Box::new(InState("Live".into(), 1));
        let check = |a, b| needs_exit(&LeadsTo(a, Box::new(b), 1), "Live");
        assert!(check(left(), IsTerminal(1)));
        assert!(check(left(), Not(left(), 1)));
        assert!(!check(left(), InState("Live".into(), 1)));
        assert!(!check(left(), Seen("Edit".into(), 1)));
        assert!(!check(Box::new(IsTerminal(1)), Not(left(), 1)));
    }

    #[test]
    fn strict_results_require_a_nonempty_complete_inventory() {
        let id = "0".repeat(64);
        let valid = format!(
            "proved\t0\tsafe\t{}\n",
            r#"{"status":"proved","summary":"safe","digest":"DIGEST","scope":"listed","counts":{"total":4,"proved":1,"excluded":1,"afterAdmission":1,"outsideStore":1,"conditional":0,"open":0,"unsupported":0}}"#
                .replace("DIGEST", &id)
        );
        assert!(Checks::read(&valid).is_some());
        for broken in [
            valid.replace("total\":4", "total\":0"),
            valid.replace("total\":4", "total\":3"),
            valid.replace("open\":0", "open\":1"),
            valid.replace("outsideStore\":1", "outsideStore\":11"),
            valid.replace(&id, "123"),
            valid.replace("\t0\t", "\t1\t"),
            valid.replacen("proved", "incomplete", 1),
            format!("{valid}\n{valid}"),
        ] {
            assert!(Checks::read(&broken).is_none());
        }
    }
}
