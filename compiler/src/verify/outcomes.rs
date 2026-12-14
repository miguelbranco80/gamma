//! The normal control check runs first. The second pass executes the
//! compiled client on SQLite and checks the recipient product with TLC.
use super::{Options, Report};
use std::path::Path;
use std::process::Command;

impl Report<'_> {
    pub(super) fn check_outcomes(&mut self, opts: &Options) -> Result<(), String> {
        let Some(file) = opts.outcomes.as_ref() else {
            return Ok(());
        };
        let script = Path::new(env!("CARGO_MANIFEST_DIR")).join("bin/outcomes.mjs");
        let dir = opts.out.as_ref().map(|p| p.join("outcomes")).unwrap_or_default();
        let output = Command::new("node")
            .arg("--disable-warning=ExperimentalWarning")
            .arg(script)
            .arg(std::env::current_exe().map_err(|e| e.to_string())?)
            .arg(self.file)
            .arg(file)
            .arg(dir)
            .args(opts.required.iter().filter(|s| s.starts_with("Outcome_")))
            .output()
            .map_err(|e| format!("cannot start the outcome verifier with Node 24: {e}"))?;

        let text = String::from_utf8_lossy(&output.stderr).trim().to_string();
        let result = String::from_utf8(output.stdout).map_err(|e| e.to_string())?;
        let status = match output.status.code() {
            Some(0) => "bounded",
            Some(11) => "counterexample",
            Some(12) => "invalid",
            Some(13) => "unverified",
            _ => return Err(format!("outcome verifier did not finish. {text}")),
        };
        // Std-only compiler. Only accept the single JSON object produced
        // by our bundled reader and its matching verdict.
        let data = result.trim();
        if !data.starts_with(r#"{"schema":1,"file":"#) || !data.ends_with('}')
            || data.lines().count() != 1 || !data.contains(&format!(r#""status":"{status}""#)) {
            return Err("missing outcome report or inconsistent verdict".into());
        }
        self.outcome_json = Some(data.into());
        if status == "bounded" {
            self.outcome_summary = Some(text);
        } else {
            if self.status == "bounded" || status == "counterexample" {
                self.status = status;
            }
            self.issue("E0816", 0, text);
        }
        Ok(())
    }
}
