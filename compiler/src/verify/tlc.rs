//! Keep TLC output separate from Gamma's report. A successful process by
//! itself is insufficient (a launcher can swallow a missing jar or crash).
use super::Trace;
use crate::codegen_tla::TlaOutput;
use std::fs::{self, File};
use std::io;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

mod ordered;

pub struct Workspace {
    dir: PathBuf,
}
impl Workspace {
    pub fn new() -> io::Result<Self> {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        Self::with_nonce(nonce)
    }

    fn with_nonce(nonce: u128) -> io::Result<Self> {
        // Two checks in one process can read the very same timestamp.
        // Never join another check's directory on a collision.
        static NEXT: AtomicUsize = AtomicUsize::new(0);
        let sequence = NEXT.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "gamma-verify-{}-{nonce}-{sequence}",
            std::process::id()
        ));
        fs::create_dir(&dir)?;
        Ok(Self { dir })
    }

    pub fn run(
        &self,
        jar: &Path,
        name: &str,
        model: &TlaOutput,
        output: Option<&Path>,
    ) -> io::Result<Outcome> {
        fs::write(self.dir.join(format!("{name}.tla")), &model.tla)?;
        fs::write(self.dir.join(format!("{name}.cfg")), &model.cfg)?;
        let mut full = self.invoke(jar, name, name)?;
        if let Some(out) = output {
            fs::write(out.join("tlc.log"), &full.log)?;
        }

        // TLC 2.19 gives an anonymous temporal failure. Reproduce it with
        // one candidate enabled and use that candidate's own trace. Never
        // replace the full verdict with a passing focused run.
        if full.anonymous() {
            for property in model
                .cfg
                .lines()
                .filter_map(|l| l.strip_prefix("PROPERTY "))
            {
                let cfg = model
                    .cfg
                    .lines()
                    .filter(|l| {
                        !l.starts_with("PROPERTY ") || l.strip_prefix("PROPERTY ") == Some(property)
                    })
                    .collect::<Vec<_>>()
                    .join("\n")
                    + "\n";
                fs::write(self.dir.join("focus.cfg"), &cfg)?;
                let focused = self.invoke(jar, name, "focus")?;
                if focused.anonymous() {
                    if let Some(out) = output {
                        fs::write(out.join("focus.cfg"), cfg)?;
                        fs::write(out.join("focus.log"), &focused.log)?;
                    }
                    full = focused;
                    full.failure =
                        Some(format!("Temporal property {property} failed in isolation."));
                    break;
                }
            }
        }
        Ok(full)
    }

    /// A witness is established only by a trace violating its own negation.
    /// A full successful search here establishes absence instead.
    pub fn reach(
        &self, jar: &Path, name: &str, model: &TlaOutput, key: &str, output: Option<&Path>,
    ) -> Result<Vec<Trace>, String> {
        let config = format!("{name}.{key}");
        fs::write(self.dir.join(format!("{config}.cfg")), &model.witnesses[key])
            .map_err(|e| e.to_string())?;
        let run = self.invoke(jar, name, &config).map_err(|e| e.to_string())?;
        if let Some(dir) = output {
            fs::write(dir.join(format!("{key}.log")), &run.log).map_err(|e| e.to_string())?;
        }
        if run.complete { return Ok(vec![]); }
        let trace = run.trace(model);
        let ordinary = format!("Invariant Never_{key} is violated.");
        let initial = format!("Invariant Never_{key} is violated by the initial state:");
        let matches = run.failure.as_ref().is_some_and(|s|
            (s == &ordinary && run.distinct.is_some_and(|n| n > 0)) ||
            (s == &initial && trace.len() == 1));
        if !run.success && matches && trace.first().is_some_and(|s| s.action == "Init")
            && trace.iter().all(|s| s.state.is_some()) {
            return Ok(trace);
        }
        Err(format!("unconfirmed witness {key}. {}", run.error()))
    }

    pub fn control(&self, out: Option<&Path>) -> io::Result<String> {
        let graph = fs::read_to_string(self.dir.join("Control.dot"))?;
        if let Some(out) = out {
            fs::write(out.join("Control.dot"), &graph)?;
        }
        Ok(graph)
    }

    fn invoke(&self, jar: &Path, name: &str, config: &str) -> io::Result<Outcome> {
        let path = self.dir.join("tlc.log");
        let file = File::create(&path)?;
        // TLC 2.19 extracts built-in modules under fixed names in java.io.tmpdir.
        // A concurrent checker must not truncate or remove this run's modules.
        let modules = self.dir.join("modules");
        fs::create_dir_all(&modules)?;
        let mut temp = std::ffi::OsString::from("-Djava.io.tmpdir=");
        temp.push(modules);
        let mut child = Command::new("java")
            .arg(temp)
            .args(["-XX:+UseParallelGC", "-Xmx1g", "-cp"])
            .arg(jar)
            .args([
                "tlc2.TLC",
                "-workers",
                "1",
                "-fp",
                "0",
                "-seed",
                "1",
                "-cleanup",
            ])
            // Require the temporal pass to see the full reachable graph,
            // even when the smallest loop is found near the start.
            .args(if config.ends_with(".BatchTerminal") {
                &["-lncheck", "final"][..]
            } else {
                &[]
            })
            // Focused liveness and witness runs must never replace the
            // labelled relation from the complete model.
            .args(if config == name {
                &["-dump", "dot,actionlabels", "Control.dot"][..]
            } else {
                &[]
            })
            .args([
                "-config",
                &format!("{config}.cfg"),
                name,
            ])
            .current_dir(&self.dir)
            .stdin(Stdio::null())
            .stderr(file.try_clone()?)
            .stdout(file)
            .spawn()
            .map_err(|e| io::Error::new(e.kind(), format!("could not start java: {e}")))?;
        let started = Instant::now();
        let exit = loop {
            if let Some(status) = child.try_wait()? {
                break status;
            }
            if started.elapsed() > Duration::from_secs(180) {
                let _ = child.kill();
                let _ = child.wait();
                return Err(io::Error::new(
                    io::ErrorKind::TimedOut,
                    "TLC exceeded 180 seconds",
                ));
            }
            std::thread::sleep(Duration::from_millis(30));
        };
        if config.ends_with(".BatchTerminal") && !matches!(exit.code(), Some(0 | 13)) {
            return Err(io::Error::other(format!("unexpected TLC exit for BatchTerminal: {exit}")));
        }
        Ok(Outcome::read(exit.success(), fs::read_to_string(path)?))
    }
}

impl Drop for Workspace {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.dir);
    }
}

#[derive(Debug)]
pub struct Outcome {
    success: bool,
    pub log: String,
    pub complete: bool,
    pub failure: Option<String>,
    pub distinct: Option<usize>,
    pub generated: Option<usize>,
}

impl Outcome {
    fn read(success: bool, log: String) -> Self {
        // Progress reports also include a queue count. Only the final summary
        // following the completion message can establish exhaustion.
        let mut lines = log.lines().rev();
        let summary = lines.find(|line| line.contains(" distinct states found"));
        let generated = summary.and_then(|line| {
            line.split_once(" states generated, ")?.0.replace(',', "").parse().ok()
        });
        let distinct = summary.and_then(|line| {
            let (before, _) = line.split_once(" distinct states found")?;
            before
                .split_whitespace()
                .last()?
                .replace(',', "")
                .parse()
                .ok()
        });
        let error = log.lines().find_map(|l| l.strip_prefix("Error: "));
        let complete = success
            && error.is_none()
            && distinct.is_some_and(|n| n > 0)
            && summary
                .and_then(|l| l.strip_suffix(" distinct states found, 0 states left on queue."))
                .and_then(|l| l.split_once(" states generated, "))
                .is_some_and(|(generated, found)| {
                    [generated, found].iter().all(|n| {
                        !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit() || b == b',')
                    })
                })
            && lines.any(|line| line == "Model checking completed. No error has been found.");
        let failure = error
            .filter(|l| {
                l.starts_with("Invariant ") && l.contains("violated")
                    || l.starts_with("Temporal propert") && l.contains("violated")
                    || l.starts_with("Deadlock reached")
            })
            .map(str::to_owned);
        Self {
            success,
            log,
            complete,
            failure,
            distinct,
            generated,
        }
    }
    fn anonymous(&self) -> bool {
        self.failure.as_deref() == Some("Temporal properties were violated.")
    }
    pub fn error(&self) -> String {
        if self.log.contains("java.rmi.server.ExportException: Listen failed") {
            let cause = self.log.lines().map(str::trim)
                .find(|line| line.starts_with("java.net.")).unwrap_or("Listen failed");
            return format!("TLC could not open its Java RMI listener ({cause}). Run verification in a permitted environment or CI. Use --out NEW_DIR to retain tlc.log.");
        }
        let message = self
            .log
            .lines()
            .find(|l| l.starts_with("Error: "))
            .or_else(|| self.log.lines().rev().find(|l| l.contains(" distinct states found")))
            .or_else(|| self.log.lines().next_back())
            .unwrap_or("no output");
        format!("TLC did not finish successfully. {message}")
    }

    pub fn trace(&self, model: &TlaOutput) -> Vec<Trace> {
        let mut trace = Vec::new();
        if self.failure.as_deref().is_some_and(|m| m.ends_with("violated by the initial state:")) {
            trace.push(Trace {
                action: "Init".into(), location: model.locations.get("Init").cloned(), state: None, snapshot: None,
            });
        }
        let mut lines = self.log.lines().peekable();
        while let Some(line) = lines.next() {
            if let Some(rest) = line.strip_prefix("State ") {
                let Some((_, label)) = rest.split_once(": ") else {
                    continue;
                };
                let action = if label.starts_with("<Initial predicate") {
                    "Init"
                } else {
                    label
                        .trim_start_matches('<')
                        .split_whitespace()
                        .next()
                        .unwrap_or("")
                        .trim_end_matches('>')
                };
                trace.push(Trace {
                    action: action.to_owned(),
                    location: model.locations.get(action).cloned(),
                    state: None, snapshot: None,
                });
            } else if line.starts_with("/\\ ") {
                // TLC wraps sets over several indented lines. Preserve
                // every variable including timers and private observers.
                let mut body = line.to_owned();
                while let Some(next) = lines.next_if(|s| s.starts_with("/\\ ") || s.starts_with(' ')) {
                    body.push(' ');
                    body.push_str(next.trim());
                }
                if let Some(step) = trace.last_mut() {
                    step.snapshot = super::coverage::State::read(&body);
                    step.state = step.snapshot.as_ref().map(|s| s.tag.clone());
                }
            } else if line.starts_with("Back to state ") {
                trace.push(Trace {
                    action: line.to_owned(),
                    location: None,
                    state: None, snapshot: None,
                });
            }
        }
        trace
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn simultaneous_checks_with_the_same_timestamp_own_separate_models() {
        let first = Workspace::with_nonce(1).unwrap();
        let second = Workspace::with_nonce(1).unwrap();
        let a = first.dir.join("Model.tla");
        let b = second.dir.join("Model.tla");
        fs::write(&a, "first").unwrap();
        fs::write(&b, "second").unwrap();
        assert_eq!(fs::read_to_string(&a).unwrap(), "first");
        drop(first);
        assert!(!a.exists());
        assert_eq!(fs::read_to_string(b).unwrap(), "second");
    }

    #[test]
    fn explain_listener_failure_without_claiming_a_counterexample() {
        let result = Outcome::read(false, "Error: TLC threw an unexpected exception.\n: java.rmi.server.ExportException: Listen failed on port: 0\n\tjava.net.SocketException: Operation not permitted".into());
        assert!(!result.complete && result.failure.is_none());
        assert!(result.error().contains("Operation not permitted"));
        assert!(result.error().contains("--out NEW_DIR"));
    }

    #[test]
    fn incomplete_or_crashed_runs_never_pass() {
        let good = "Model checking completed. No error has been found.\n4 states generated, 2 distinct states found, 0 states left on queue.";
        assert!(Outcome::read(true, good.into()).complete);
        let unfinished = good.replace(", 0 states left", ", 10 states left");
        assert!(!Outcome::read(true, unfinished.clone()).complete);
        assert!(!Outcome::read(true, format!("{good}\n{unfinished}")).complete);
        let (done, summary) = good.split_once('\n').unwrap();
        for truncated in [
            format!("Progress(1): {summary}\n{done}"),
            format!("{done}\nProgress(1): {summary}"),
            format!("{good}\n5 states generated, 3 distinct states found"),
        ] {
            assert!(!Outcome::read(true, truncated).complete);
        }
        let counterexample = Outcome::read(false, unfinished);
        assert_eq!(counterexample.distinct, Some(2));
        assert!(counterexample.error().contains("10 states left on queue."));
        assert!(!Outcome::read(false, good.into()).complete);
        assert!(!Outcome::read(true, String::new()).complete);
        assert!(!Outcome::read(true, format!("{good}\nError: Java exception")).complete);
        assert!(
            Outcome::read(false, "Error: TLC threw an unexpected exception.".into())
                .failure
                .is_none()
        );
    }
}
