//! A control path can reach a terminal state even when the generated
//! decision cannot commit. Keep both results when that happens.
use super::*;
use crate::json::string;
use std::io::Write;
use std::process::{Command, Stdio};

pub(super) const REQUIREMENT: &str = "Evaluations";

pub(super) struct Checks {
    status: String,
    line: usize,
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
            line,
            summary: summary.into(),
            json: json.into(),
        })
    }

    fn run(file: &str, plan: &str, rules: usize, out: Option<&Path>) -> Result<Self, String> {
        let script = Path::new(env!("CARGO_MANIFEST_DIR")).join("bin/model/verify-evaluations.mjs");
        let mut child = Command::new("node")
            .arg(script)
            .arg(std::env::current_exe().map_err(|e| e.to_string())?)
            .arg(file)
            .arg(rules.to_string())
            .args(out)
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

impl Report<'_> {
    pub(super) fn check_evaluations(&mut self, opts: &Options, module: &Module, label: &str) {
        let strict = opts.required.iter().any(|r| r == REQUIREMENT);
        if !strict && !self.claims.iter().any(|(k, _)| k.starts_with("Live_")) {
            return;
        }
        let result = crate::refine::induction_plan(module, label)
            .and_then(|p| Checks::run(self.file, &p, self.enforced.len(), opts.out.as_deref()));
        let checks = match result {
            Ok(c) => c,
            Err(e) => {
                self.control_status = Some("bounded");
                self.status = "unverified";
                self.issue("E0831", 0, e);
                return;
            }
        };
        if checks.status == "failed"
            || checks.status == "unavailable"
            || strict && checks.status != "proved"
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
