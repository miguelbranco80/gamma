//! Optional execution evidence for a witness or failed invariant. Supply the same
//! formula and generated program as verification, never a report on disk.
//! No positive sample can discharge a new universal obligation.
use super::{Module, Report};
use crate::ast::{ContractItem, Formula, ViewValue};
use crate::json::string;
use std::io::Write;
use std::path::Path;
use std::process::{Command, Stdio};

pub(super) fn term(f: &Formula) -> String {
    use Formula::*;
    let binary = |op, a, b| format!(r#"["{op}",{},{}]"#, term(a), term(b));
    let atom = |op, arg: &str| format!(r#"["{op}",{}]"#, string(arg));
    match f {
        InState(s, _) => atom("state", s),
        IsTerminal(_) => r#"["terminal"]"#.to_string(),
        ViewIs(p, v, _) => {
            let val = match v {
                ViewValue::Flag(b) => b.to_string(),
                ViewValue::Text(s) => string(s),
            };
            format!(r#"["view",{},{}]"#, string(&p.label()), val)
        }
        Seen(event, _) => atom("seen", event),
        SeenFlag {
            event,
            field,
            value,
            ..
        } => format!(r#"["flag",{},{},{}]"#, string(event), string(field), value),
        SeenSince(event, reset, _) => format!(r#"["since",{},{}]"#, string(event), string(reset)),
        Pending(ext, op, _) => atom("pending", &format!("{ext}.{op}")),
        Sent {
            external,
            operation,
            op,
            limit,
            ..
        } => format!(
            r#"["sent",{}, {},{limit}]"#,
            string(&format!("{external}.{operation}")),
            string(op)
        ),
        Not(p, _) => format!(r#"["not",{}]"#, term(p)),
        And(a, b, _) => binary("and", a, b),
        Or(a, b, _) => binary("or", a, b),
        Implies(a, b, _) => binary("implies", a, b),
        LinearLive(_) => r#"["linear"]"#.to_owned(),
        Holds(tag, field, _) => format!(r#"["holds",{},{}]"#, string(tag), string(field)),
        LeadsTo(..) => r#"["unsupported"]"#.to_owned(),
    }
}

pub(super) struct Sample {
    pub json: String,
    pub summary: String,
    digest: String,
    pub observed: bool,
    disagrees: bool,
}

impl Sample {
    fn read(name: &str, line: &str) -> Option<Self> {
        let mut parts = line.splitn(4, '\t');
        if parts.next()? != name {
            return None;
        }
        let status = parts.next()?;
        let observed = match status {
            "replayed" | "other-execution" => true,
            "unreplayed" | "unsupported" | "unavailable" | "disagreement" => false,
            _ => return None,
        };
        let summary = parts.next()?;
        let data = parts.next()?;
        let prefix = format!(
            r#"{{"status":{},"summary":{},"digest":""#,
            string(status),
            string(summary)
        );
        let (digest, tail) = data.strip_prefix(&prefix)?.split_once('"')?;
        let proof = if name.starts_with("Inv_") {
            r#""proof":{"holds":false,"atoms":["#
        } else {
            r#""proof":{"holds":true,"atoms":["#
        };
        if digest.len() != 64
            || !digest.bytes().all(|c| c.is_ascii_hexdigit())
            || !tail.starts_with(',')
            || !data.ends_with('}')
            || summary.chars().any(char::is_control)
            || observed && !data.contains(proof)
        {
            return None;
        }
        Some(Self {
            json: data.into(),
            summary: summary.into(),
            digest: digest.into(),
            observed,
            disagrees: status == "disagreement",
        })
    }
}

impl Report<'_> {
    // A finite run can violate a state invariant. It cannot establish
    // failure of liveness. Keep this evidence separate from witnesses.
    pub(super) fn sample_violation(
        &mut self,
        opts: &super::Options,
        module: &Module,
        label: &str,
        views: &crate::codegen_tla::views::Views,
    ) -> Option<(String, Sample)> {
        let key = self.failed.as_deref()?;
        let id = key.strip_prefix("Inv_")?;
        let items = &module.program.contract.as_ref()?.items;
        let (formula, line) = items.iter().find_map(|item| match item {
            ContractItem::Invariant { name, formula, line } if name == id => Some((formula, *line)),
            _ => None,
        })?;
        let endpoints = super::witness_source::Check::for_module(opts, module, label, views);
        let (source, _) = endpoints(formula, false, &self.trace);
        let predicate = term(formula);
        let query = format!(
            r#"{{"name":{},"status":"violated","term":{},"trace":{},"sourceCheck":{}}}"#,
            string(key),
            predicate,
            self.trace_json(&self.trace),
            source.json()
        );
        self.violation_source = Some(source);
        let result = self.sample(module, label, &query)?;
        let mut lines = result.lines();
        let sample = Sample::read(key, lines.next()?)?;
        if lines.next().is_some() {
            return None;
        }
        let check = self.violation_source.as_ref()?;
        if check.digest().is_some_and(|digest| digest != sample.digest) {
            self.violation_source = None;
            self.issue("E0829", line, format!("Source proof and replay have different builds for {key}."));
            return None;
        }
        if sample.disagrees {
            self.issue("E0829", line, format!("Committed example contradicts the source exclusion for {key}."));
        }
        Some((predicate, sample))
    }

    // An explicitly required example is an additional, existential
    // check on the existing predicate. No model verdict can replace it.
    pub(super) fn check_examples(&mut self) {
        for w in self.witnesses.iter().filter(|w| w.status == "reached") {
            let (code, message) = if w.sample.as_ref().is_some_and(|s| s.disagrees) {
                ("E0829", format!("Committed example contradicts the source exclusion for {}.", w.name))
            } else if w.require_example && !w.sample.as_ref().is_some_and(|s| s.observed) {
                let name = w.name.strip_prefix("Reach_").unwrap();
                ("E0828", format!("Example_{name} requires a committed SQLite execution. The model reached {} but execution is unconfirmed.", w.name))
            } else {
                continue;
            };
            if self.status == "bounded" {
                self.control_status = Some("bounded");
                self.status = "unverified";
            }
            self.diagnostics.push(crate::checker::Diagnostic { code, line: w.line, message, help: None });
        }
    }

    pub(super) fn sample_witnesses(&mut self, module: &Module, label: &str) {
        let reached: Vec<_> = self
            .witnesses
            .iter()
            .filter(|w| w.status == "reached")
            .collect();
        if reached.is_empty() {
            return;
        }
        let queries: Vec<_> = reached
            .iter()
            .map(|w| {
                let source = w
                    .source_check
                    .as_ref()
                    .map_or_else(|| "null".into(), |c| c.json());
                format!(
                    r#"{{"name":{},"status":"reached","term":{},"trace":{},"sourceCheck":{}}}"#,
                    string(&w.name),
                    w.term,
                    self.trace_json(&w.trace),
                    source
                )
            })
            .collect();
        let Some(output) = self.sample(module, label, &queries.join(",")) else {
            return;
        };
        let mut lines = output.lines();
        let results: Option<Vec<_>> = reached
            .iter()
            .map(|w| Sample::read(&w.name, lines.next()?))
            .collect();
        let Some(results) = results else {
            return;
        };
        if lines.next().is_some() {
            return;
        }
        for (w, sample) in self
            .witnesses
            .iter_mut()
            .filter(|w| w.status == "reached")
            .zip(results)
        {
            w.sample = Some(sample);
        }
    }

    fn sample(&self, module: &Module, label: &str, queries: &str) -> Option<String> {
        let client = crate::codegen_ts::emit_typescript(module, label, "@gamma/runtime");
        // Runtime types retain the original names, but linear annotations
        // are erased. Export the names alone. Infer presence on the saved
        // value independently of the model's linear_live and lin_* bits.
        let linear: Vec<_> = crate::projection::linear_types(module.program)
            .into_iter()
            .collect();
        let input = format!(
            r#"{{"client":{},"linear":[{}],"witnesses":[{queries}]}}"#,
            string(&client),
            crate::json::strings(&linear),
        );
        run(self.file, &input)
    }
}

fn run(file: &str, input: &str) -> Option<String> {
    let script = Path::new(env!("CARGO_MANIFEST_DIR")).join("bin/model/witness-replay.mjs");
    let mut child = Command::new("node")
        .arg(script)
        .arg(std::env::current_exe().ok()?)
        .arg(file)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let sent = child.stdin.take()?.write_all(input.as_bytes());
    let out = child.wait_with_output().ok()?;
    if sent.is_err() || !out.status.success() {
        return None;
    }
    String::from_utf8(out.stdout).ok()
}
