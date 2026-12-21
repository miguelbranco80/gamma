use super::*;
use crate::json::string;
use crate::codegen_tla::{MAX_DEFERRED, MAX_DEFERRED_TIMERS};

const LIMITS: &[&str] = &[
    "One machine instance. Outbox entries use operation names and counts. The model tracks up to four Boolean inputs per reply and selected saved fields. Other payloads and request identity are abstracted.",
    "At most one persisted cutoff. Selected saved fields use thresholds through 64. Other data guards may take either branch. Elapsed time is abstract.",
    "Timer progress assumes continuous eligibility. Same-state reentry starts a new timer.",
    "Without a state timer, an uninterrupted remote attempt assumes some reply while continuously eligible. A particular reply requires explicit fairness.",
    "Local replies are environmental inputs. Queue ownership, external answers, storage, adapters and upgrades need separate checks.",
];

fn list(items: impl Iterator<Item = String>) -> String {
    format!("[{}]", items.collect::<Vec<_>>().join(","))
}
fn optional(s: Option<&str>) -> String {
    s.map_or_else(|| "null".into(), string)
}

impl Report<'_> {
    fn snippet(&self, line: usize) -> Option<&str> {
        let (_, n, source) = self.origin(line);
        source.lines().nth(n.checked_sub(1)?).map(str::trim)
    }

    pub(super) fn trace_json(&self, trace: &[super::Trace]) -> String {
        list(trace.iter().map(|s| {
            let line = s.location.as_ref().map(|l| l.line);
            format!(
                r#"{{"action":{},"event":{},"state":{},"line":{},"source":{}{}}}"#,
                string(&s.action),
                optional(s.location.as_ref().map(|l| l.event.as_str())),
                optional(s.state.as_deref()),
                line.map_or("null".into(), |l| l.to_string()),
                optional(line.and_then(|l| self.snippet(l))),
                self.projection.readings(s)
            )
        }))
    }

    fn send_check(&self, name: &str) -> (&'static str, Option<&forward::Agreement>) {
        if !self.requested_sends.contains(name) { return ("not-requested", None); }
        match self.agreements.iter().find(|a| a.name.strip_prefix("Send_") == Some(name)) {
            Some(a) => ("matched", Some(a)),
            None => ("unverified", None),
        }
    }

    pub(super) fn json(&self) -> String {
        let claims = list(self.claims.iter().map(|(name, line)| {
            let status = if self.failed.as_ref() == Some(name) {
                "violated"
            } else if self.control_status.unwrap_or(self.status) == "bounded" {
                "bounded"
            } else {
                "unverified"
            };
            let (file, line, _) = self.origin(*line);
            let extra = if status == "violated" && name.starts_with("Inv_") {
                let mut extra = match &self.violation {
                    Some((predicate, sample)) => format!(r#","term":{predicate},"execution":{}"#, sample.json),
                    None => r#","execution":{"status":"unavailable","summary":"SQLite sampling unavailable"}"#.into(),
                };
                if let Some(source) = &self.violation_source {
                    extra.push_str(&format!(r#","sourceCheck":{}"#, source.json()));
                }
                extra
            } else { String::new() };
            format!(
                r#"{{"name":{},"file":{},"line":{line},"status":"{status}"{extra}}}"#,
                string(name), string(file)
            )
        }));
        // Schema 1 callers use runtimeOnly for all executable rules outside TLC.
        // Preserve those rows exactly. runtimeChecks also records the source comparison.
        let enforced = |legacy| list(self.enforced.iter().map(|(name, target, line)| {
            let extra = if legacy { String::new() } else {
                format!(r#","sendCheck":{}"#, string(self.send_check(name).0))
            };
            format!(r#"{{"name":{},"target":{},"line":{line}{extra}}}"#, string(name), string(target))
        }));
        let assumptions = list(self.assumptions.iter().map(|(name, text, line)| {
            format!(
                r#"{{"name":{},"text":{},"line":{line}}}"#,
                string(name),
                string(text)
            )
        }));
        let diagnostics = list(self.diagnostics.iter().map(|d| {
            let (file, line, _) = self.origin(d.line);
            format!(
                r#"{{"code":{},"file":{},"line":{},"message":{},"help":{},"source":{}}}"#,
                string(d.code), string(file), line,
                string(&d.message),
                optional(d.help.as_deref()),
                optional(self.snippet(d.line))
            )
        }));
        let windows = list(self.windows.iter().map(|w| {
            let status = if w.checked { "bounded" } else { "unverified" };
            format!(
                r#"{{"operation":{},"durationMs":{},"status":"{status}","firstLines":{},"retryLines":{}}}"#,
                string(&w.operation), w.duration, list(w.first.iter().map(usize::to_string)),
                list(w.retries.iter().map(usize::to_string))
            )
        }));
        let trace = self.trace_json(&self.trace);
        let bounds = if self.deferred_timers {
            format!(r#"{{"instances":1,"maxDeferred":{},"maxDeferredCallers":{MAX_DEFERRED},"maxDeferredTimers":{MAX_DEFERRED_TIMERS}}}"#,
                MAX_DEFERRED + MAX_DEFERRED_TIMERS)
        } else {
            format!(r#"{{"instances":1,"maxDeferred":{MAX_DEFERRED}}}"#)
        };
        let witnesses = list(self.witnesses.iter().map(|w| {
            let (file, line, _) = self.origin(w.line);
            let mut extra = w.source_check.as_ref().map_or(String::new(), |c| format!(
                r#","modelStatus":"reached","sourceCheck":{}"#, c.json()));
            if w.require_example { extra.push_str(r#","exampleRequired":true"#); }
            if w.status == "reached" {
                let execution = w.sample.as_ref().map_or(r#"{"status":"unavailable","summary":"SQLite sampling unavailable"}"#, |s| s.json.as_str());
                extra.push_str(&format!(r#","execution":{execution}"#));
            }
            format!(
                r#"{{"name":{},"file":{},"line":{},"status":{},"trace":{}{}}}"#,
                string(&w.name), string(file), line, string(w.status), self.trace_json(&w.trace), extra
            )
        }));
        format!(
            concat!(
                r#"{{"schema":1,"file":{},"policy":{},"status":{},"claims":{},"diagnostics":{},"trace":{},"#,
                r#""witnesses":{},"runtimeOnly":{},"runtimeChecks":{},"sendAgreements":{},"assumptions":{},"weakFairness":{},"bounds":{},"#,
                r#""limitations":{},"distinctStates":{},"inputCoverage":{},"requestWindows":{},"policyPreservation":{},"projection":{},"tlc":{},"replay":{},"controlStatus":{},"outcomes":{}{}{}{}{}{}}}"#
            ),
            string(self.file),
            optional(self.policy.as_ref().map(|p| p.file.as_str())),
            string(self.status),
            claims,
            diagnostics,
            trace,
            witnesses,
            enforced(true),
            enforced(false),
            list(self.agreements.iter().map(|a| a.json())),
            assumptions,
            list(self.fairness.iter().map(|s| string(s))),
            bounds,
            list(LIMITS.iter().map(|s| string(s))),
            self.distinct.map_or("null".into(), |n| n.to_string()),
            self.coverage.as_ref().map_or_else(|| "null".into(), |c| format!(
                r#"{{"states":{},"edges":{},"inputs":{}{},"invariantChecks":{},"progressChecks":{},"witnessSteps":{},"openGuards":{}}}"#,
                c.states, c.edges, c.inputs,
                if c.initial_paths > 1 { format!(r#","initialPaths":{},"initialStates":{}"#, c.initial_paths, c.initial_states) }
                else { String::new() },
                c.invariant_checks, c.progress_checks, c.witness_steps,
                list(c.open_guards.iter().map(|line| format!(
                    r#"{{"line":{},"source":{}}}"#, line, optional(self.snippet(*line))
                ))))),
            windows,
            self.preservation.as_ref().map_or_else(|| "null".into(), |p| p.json()),
            self.projection.json(),
            optional(self.tlc.as_deref()),
            string(&self.replay),
            optional(self.control_status),
            self.outcome_json.as_deref().unwrap_or("null"),
            self.items.as_ref().map_or_else(String::new, |i| format!(r#","items":{i}"#)),
            self.commit_checks.as_ref().map_or_else(String::new, |c| format!(r#","commitChecks":{c}"#)),
            self.lineage.as_ref().map_or_else(String::new, |a| format!(r#","requestSources":{}"#, a.json())),
            self.automatic.as_ref().map_or_else(String::new, |a| format!(r#","automatic":{}"#, a.json())),
            self.evaluations.as_ref().map_or_else(String::new, |e| format!(r#","evaluations":{}"#, e.json))
        )
    }

    pub(super) fn print(&self) {
        println!("{}  {}", self.status.to_uppercase(), self.file);
        if let Some(summary) = &self.outcome_summary { println!("  {summary}"); }
        if let Some(e) = &self.evaluations {
            if self.status == "bounded" { println!("  {}", e.summary); }
        }
        if let Some(status) = self.control_status {
            if self.outcome_json.is_some() {
                println!("  Outcome scope: one order per example, one delayed request, trusted recipient.");
            }
            println!("  Control model: {status}");
        }
        for d in &self.diagnostics {
            let (file, line, _) = self.origin(d.line);
            let located = Diagnostic { line, ..d.clone() };
            if line == 0 {
                println!("  error[{}] {}", d.code, d.message);
            } else {
                println!("{file}:{line}  {located}");
            }
            if let Some(code) = self.snippet(d.line) {
                println!("  {code}");
            }
        }
        for step in &self.trace {
            let state = self.projection.label(step);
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
        for op in &self.projection.independent {
            println!("  {op}::Expired can occur independently of any saved cutoff in this model.");
        }
        if let Some(n) = self.distinct {
            println!("{n} distinct states explored");
        }
        if let Some(c) = &self.coverage {
            println!("{} eligible inputs checked across {} labelled transitions", c.inputs, c.edges);
            if self.automatic.is_none() {
                println!("{} invariant evaluations, {} progress rules and {} witness snapshots checked from source", c.invariant_checks, c.progress_checks, c.witness_steps);
            }
            for line in &c.open_guards {
                println!("  L{line} data choice left open  {}", self.snippet(*line).unwrap_or(""));
            }
        }
        if let Some(p) = &self.preservation { p.print(); }
        if let Some(facts) = &self.lineage { facts.print(); }
        if let Some(report) = &self.automatic { report.print(); }
        for w in self.windows.iter().filter(|w| w.checked) {
            println!("  {}", w.summary());
        }
        for (name, line) in &self.claims {
            let (file, local, _) = self.origin(*line);
            if file == self.file { println!("  L{line} {name}"); }
            else { println!("  {file}:{local} {name}"); }
        }
        if let Some((_, sample)) = &self.violation {
            println!("  {}", sample.summary);
        } else if self.failed.as_ref().is_some_and(|n| n.starts_with("Inv_")) {
            println!("  SQLite sampling unavailable. The model violation remains unconfirmed.");
        }
        if self.violation.as_ref().is_some_and(|(_, s)| s.observed) ||
            self.witnesses.iter().any(|w| w.sample.as_ref().is_some_and(|s| s.observed)) {
            println!("  SQLite samples use simulated time and external replies. Printed paths come from the model. See --json for actual steps.");
        }
        for w in &self.witnesses {
            let (file, line, _) = self.origin(w.line);
            let suffix = match w.source_check.as_ref() {
                _ if w.sample.as_ref().is_some_and(|s| s.observed) => " · bounded model",
                Some(c) if c.status == "refuted" => " · model only, excluded by source induction",
                Some(c) if c.status == "unavailable" => " · model only, source check unavailable",
                Some(c) if !c.trace_exclusions.is_empty() => " · model only, source excludes this trace. Other matching states remain open.",
                Some(_) => " · model only, no execution established",
                None => "",
            };
            println!("  {file}:{line} {} ({}){suffix}", w.name, w.status);
            if let Some(sample) = &w.sample {
                println!("    {}", sample.summary);
            } else if w.status == "reached" {
                println!("    SQLite sampling unavailable");
            }
            for step in &w.trace {
                println!("    {} -> {}", step.location.as_ref().map_or(&step.action, |l| &l.event),
                    self.projection.label(step));
            }
        }
        let assumed: BTreeSet<_> = self.witnesses.iter()
            .filter_map(|w| w.source_check.as_ref())
            .chain(self.violation_source.iter())
            .flat_map(|check| &check.assumed_rules)
            .collect();
        for (name, target, line) in &self.enforced {
            let (status, checked) = self.send_check(name);
            let premise = if assumed.contains(name) { ", assumed by source induction" } else { "" };
            let send = if target.contains("::") && status == "not-requested" {
                String::new()
            } else {
                format!(", Send check {}", status.replace('-', " "))
            };
            println!("  L{line} {name} on {target} (runtime rule{premise}{send})");
            if let Some(agreement) = checked {
                println!("    {}", agreement.summary());
            }
        }
        for (name, text, _) in &self.assumptions {
            println!("  Assumes {name}  {text}");
        }
        if self.deferred_timers {
            println!("  {} weak fairness clauses (see --json). One FIFO with up to {MAX_DEFERRED} caller inputs and {MAX_DEFERRED_TIMERS} fired timers.", self.fairness.len());
        } else if !self.fairness.is_empty() {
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
