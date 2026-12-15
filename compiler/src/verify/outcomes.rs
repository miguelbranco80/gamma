//! The normal control check runs first. The second pass executes the
//! compiled client on SQLite and checks the recipient product with TLC.
use super::{Options, Report};
use crate::{codegen_ts, decision::Module, json::string};
use std::io::Write;
use std::path::Path;
use std::process::{Command, Stdio};

pub(super) fn requirement(name: &str) -> bool {
    name.starts_with("Outcome_") || name.starts_with("Resume_")
}

fn strings(items: &[String]) -> String {
    items
        .iter()
        .map(|s| string(s))
        .collect::<Vec<_>>()
        .join(",")
}

fn routes_json(routes: &[crate::codegen_tla::Route]) -> String {
    let items = routes
        .iter()
        .map(|r| {
            format!(
                r#"{{"from":{},"to":{},"events":[{}],"line":{},"sends":[{}]}}"#,
                r.from.as_ref().map_or_else(|| "null".into(), |s| string(s)),
                string(&r.to),
                strings(&r.events),
                r.line,
                strings(&r.sends)
            )
        })
        .collect::<Vec<_>>();
    format!("[{}]", items.join(","))
}

// Keep declarations even in states that the concrete setup never reaches.
fn timers_json(machine: &crate::decision::Machine) -> String {
    let items = machine
        .states
        .iter()
        .filter_map(|s| {
            let timer = s.source.timer.as_ref()?;
            Some(format!(
                r#"{{"state":{},"event":{},"afterMs":{},"line":{}}}"#,
                string(&s.source.state_tag),
                string(&timer.event_name),
                timer.duration_ms,
                timer.line
            ))
        })
        .collect::<Vec<_>>();
    format!("[{}]", items.join(","))
}

impl Report<'_> {
    pub(super) fn check_outcomes(
        &mut self,
        opts: &Options,
        module: &Module,
        file_name: &str,
        routes: &[crate::codegen_tla::Route],
    ) -> Result<(), String> {
        let Some(file) = opts.outcomes.as_ref() else {
            return Ok(());
        };
        let script = Path::new(env!("CARGO_MANIFEST_DIR")).join("bin/outcomes.mjs");
        let dir = opts
            .out
            .as_ref()
            .map(|p| p.join("outcomes"))
            .unwrap_or_default();
        // Send both products of the same checked decision tree. Reopening
        // the source here could verify different edits in the two passes.
        let machine = module.machine.as_ref().ok_or("missing outcome machine")?;
        let client = codegen_ts::emit_typescript(module, file_name, "@gamma/runtime");
        let input = format!(
            r#"{{"client":{},"origins":{},"routes":{},"timers":{}}}"#,
            string(&client),
            super::forward::sites(machine),
            routes_json(routes),
            timers_json(machine)
        );
        let mut child = Command::new("node")
            .arg("--disable-warning=ExperimentalWarning")
            .arg(script)
            .arg(file)
            .arg(dir)
            .args(opts.required.iter().filter(|s| requirement(s)))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| format!("cannot start the outcome verifier with Node 24: {e}"))?;
        let sent = child
            .stdin
            .take()
            .ok_or("missing verifier pipe")?
            .write_all(input.as_bytes());
        let output = child.wait_with_output().map_err(|e| e.to_string())?;
        sent.map_err(|e| format!("could not send outcome model: {e}"))?;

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
        if !data.starts_with(r#"{"schema":1,"file":"#)
            || !data.ends_with('}')
            || data.lines().count() != 1
            || !data.contains(&format!(r#""status":"{status}""#))
        {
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
