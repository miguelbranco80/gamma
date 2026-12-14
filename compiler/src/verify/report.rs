use super::*;
use crate::codegen_tla::MAX_DEFERRED;
use std::fmt::Write;

const LIMITS: &[&str] = &[
    "One machine instance. Outbox entries use operation names. Event payloads and request identity are abstracted.",
    "At most one persisted cutoff. Numeric limits, elapsed durations and unmodeled guards may take either branch.",
    "Local replies are environmental inputs. Queue ownership, external answers, storage, adapters and upgrades need separate checks.",
];

// The compiler is std-only. Escape every source-derived string, including
// control characters that Rust's Debug formatting would render as \u{..}.
fn string(s: &str) -> String {
    let mut out = String::from("\"");
    for ch in s.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if c < ' ' => {
                let _ = write!(out, "\\u{:04x}", c as u32);
            }
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

fn list(items: impl Iterator<Item = String>) -> String {
    format!("[{}]", items.collect::<Vec<_>>().join(","))
}
fn optional(s: Option<&str>) -> String {
    s.map_or_else(|| "null".into(), string)
}

impl Report<'_> {
    fn snippet(&self, line: usize) -> Option<&str> {
        self.source.lines().nth(line.checked_sub(1)?).map(str::trim)
    }

    pub(super) fn json(&self) -> String {
        let claims = list(self.claims.iter().map(|(name, line)| {
            let status = if self.failed.as_ref() == Some(name) {
                "violated"
            } else if self.status == "bounded" {
                "bounded"
            } else {
                "unverified"
            };
            format!(
                r#"{{"name":{},"line":{line},"status":"{status}"}}"#,
                string(name)
            )
        }));
        let assumptions = list(self.assumptions.iter().map(|(name, text, line)| {
            format!(
                r#"{{"name":{},"text":{},"line":{line}}}"#,
                string(name),
                string(text)
            )
        }));
        let diagnostics = list(self.diagnostics.iter().map(|d| {
            format!(
                r#"{{"code":{},"line":{},"message":{},"help":{},"source":{}}}"#,
                string(d.code),
                d.line,
                string(&d.message),
                optional(d.help.as_deref()),
                optional(self.snippet(d.line))
            )
        }));
        let trace = list(self.trace.iter().map(|s| {
            let line = s.location.as_ref().map(|l| l.line);
            format!(
                r#"{{"action":{},"event":{},"state":{},"line":{},"source":{}}}"#,
                string(&s.action),
                optional(s.location.as_ref().map(|l| l.event.as_str())),
                optional(s.state.as_deref()),
                line.map_or("null".into(), |l| l.to_string()),
                optional(line.and_then(|l| self.snippet(l)))
            )
        }));
        format!(
            concat!(
                r#"{{"schema":1,"file":{},"status":{},"claims":{},"diagnostics":{},"trace":{},"#,
                r#""assumptions":{},"weakFairness":{},"bounds":{{"instances":1,"maxDeferred":{}}},"#,
                r#""limitations":{},"distinctStates":{},"tlc":{},"replay":{}}}"#
            ),
            string(self.file),
            string(self.status),
            claims,
            diagnostics,
            trace,
            assumptions,
            list(self.fairness.iter().map(|s| string(s))),
            MAX_DEFERRED,
            list(LIMITS.iter().map(|s| string(s))),
            self.distinct.map_or("null".into(), |n| n.to_string()),
            optional(self.tlc.as_deref()),
            string(&self.replay)
        )
    }

    pub(super) fn print(&self) {
        println!("{}  {}", self.status.to_uppercase(), self.file);
        for d in &self.diagnostics {
            println!("{}:{}  {d}", self.file, d.line);
            if let Some(code) = self.snippet(d.line) {
                println!("  {code}");
            }
        }
        for step in &self.trace {
            let state = step.state.as_deref().unwrap_or("");
            if let Some(l) = &step.location {
                println!(
                    "  {}:{}  {} -> {}  {}",
                    self.file,
                    l.line,
                    l.event,
                    state,
                    self.snippet(l.line).unwrap_or("")
                );
            } else {
                println!("  {}  {state}", step.action);
            }
        }
        if let Some(n) = self.distinct {
            println!("{n} distinct states explored");
        }
        for (name, line) in &self.claims {
            println!("  L{line} {name}");
        }
        for (name, text, _) in &self.assumptions {
            println!("  Assumes {name}  {text}");
        }
        if !self.fairness.is_empty() {
            println!(
                "  {} weak fairness clauses (see --json). Up to {MAX_DEFERRED} deferred events.",
                self.fairness.len()
            );
        }
        for limit in LIMITS {
            println!("  {limit}");
        }
        println!("Replay with {}", self.replay);
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn json_escapes_user_text() {
        assert_eq!(super::string("a\"\\\u{1}\nγ"), "\"a\\\"\\\\\\u0001\\nγ\"");
    }
}
