//! Observe relative times without asserting that they serve one purpose.
//! Graph facts refer to enqueued attempts, never provider delivery.
mod timers;
mod windows;

use super::{Checked, Graph, Program, TlaOutput};
use crate::json::string;

pub(super) struct Timing {
    windows: Vec<windows::Observation>,
    guards: Vec<timers::Comparison>,
    races: Vec<timers::Race>,
}

pub(super) fn analyze(g: &Graph, c: &Checked, p: &Program, m: &TlaOutput) -> Timing {
    let source = timers::Source::collect(p);
    let windows = windows::analyze(g, c, p, m, &source);
    let (guards, races) = timers::analyze(g, p, m, &source);
    Timing { windows, guards, races }
}

fn number(n: Option<u64>) -> String {
    n.map_or_else(|| "null".into(), |v| v.to_string())
}

impl Timing {
    pub(super) fn json(&self) -> String {
        let windows = self.windows.iter().map(|w| {
            let gap = w.gap.map_or_else(|| "null".into(), |(line, reason)| {
                format!(r#"{{"line":{line},"reason":{}}}"#, string(reason))
            });
            format!(
                r#"{{"operation":{},"status":{},"firstOffsetMs":{},"constantSource":{},"firstLines":{:?},"repeatLines":{:?},"gap":{gap}}}"#,
                string(&w.operation), string(w.status), number(w.offset), w.common.as_deref().map_or_else(|| "null".into(), string),
                w.first.iter().collect::<Vec<_>>(), w.repeated.iter().collect::<Vec<_>>()
            )
        }).collect::<Vec<_>>().join(",");
        let guards = self.guards.iter().map(|g| format!(
            r#"{{"state":{},"timer":{},"afterMs":{},"field":{},"comparison":{},"line":{},"entryOffsetMs":{},"preservedOnStay":{},"status":{}}}"#,
            string(&g.state), string(&g.event), g.after, if g.field.is_empty() { "null".into() } else { string(&g.field) },
            string(&g.sign), g.line, number(g.offset), g.preserved, string(g.status())
        )).collect::<Vec<_>>().join(",");
        let races = self
            .races
            .iter()
            .map(|r| {
                format!(
                    r#"{{"state":{},"timer":{},"afterMs":{},"operation":{},"timeoutMs":{}}}"#,
                    string(&r.state),
                    string(&r.event),
                    r.after,
                    string(&r.operation),
                    number(r.timeout)
                )
            })
            .collect::<Vec<_>>()
            .join(",");
        format!(r#"{{"windows":[{windows}],"guards":[{guards}],"timerRetirements":[{races}]}}"#)
    }

    pub(super) fn print(&self) {
        for w in &self.windows {
            let first = w.offset.map_or_else(
                || w.common.clone().unwrap_or_else(|| "offset unknown".into()),
                |ms| format!("first issue + {ms}ms"),
            );
            let reuse = if w.repeated.is_empty() {
                "no repeated issue"
            } else {
                "repeated issue"
            };
            let gap = w
                .gap
                .map_or_else(String::new, |(line, reason)| format!(", L{line} {reason}"));
            println!("  {} cutoff {} ({first}, {reuse}{gap})", w.operation, w.status);
        }
        for g in &self.guards {
            let field = if g.field.is_empty() { "state value" } else { &g.field };
            let offset = g
                .offset
                .map_or_else(|| "unknown entry offset".into(), |ms| format!("entry + {ms}ms"));
            println!(
                "  {} L{} now {} {} ({offset}), {} after {}ms, offsets {}",
                g.state,
                g.line,
                g.sign,
                field,
                g.event,
                g.after,
                g.status()
            );
        }
        for r in &self.races {
            let timeout = r.timeout.map_or_else(
                || "no single literal timeout".into(),
                |ms| format!("configured timeout {ms}ms"),
            );
            println!(
                "  {} after {}ms can retire pending {} ({timeout})",
                r.event, r.after, r.operation
            );
        }
        if !self.windows.is_empty() || !self.guards.is_empty() || !self.races.is_empty() {
            println!("  Delivery order, remote cancellation and provider retention remain external.");
        }
    }
}
