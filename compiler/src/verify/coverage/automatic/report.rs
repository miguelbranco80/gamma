use super::*;
use crate::json::{string, strings};

fn names(names: &Tags) -> String {
    format!("[{}]", strings(&names.iter().cloned().collect::<Vec<_>>()))
}

fn example(f: &Evidence) -> String {
    let Some(f) = f else { return "null".into() };
    let path = &f.example;
    let num = |n: Option<usize>| n.map_or_else(|| "null".into(), |n| n.to_string());
    let trace = path
        .trace
        .iter()
        .map(|p| {
            format!(
                r#"{{"state":{},"action":{},"event":{},"line":{}}}"#,
                string(&p.tag),
                string(&p.label),
                string(&p.event),
                num(p.line)
            )
        })
        .collect::<Vec<_>>()
        .join(",");
    format!(
        r#"{{"tags":{},"trace":[{trace}],"cycleStart":{}}}"#,
        names(&f.tags),
        num(path.cycle_start)
    )
}

fn rows<T>(map: &BTreeMap<String, T>, row: impl Fn(String, &T) -> String) -> String {
    let rows = map
        .iter()
        .map(|(k, v)| row(string(k), v))
        .collect::<Vec<_>>()
        .join(",");
    format!("[{rows}]")
}

impl Automatic {
    pub(in crate::verify) fn json(&self) -> String {
        let ignored = rows(&self.ignored, |state, events| {
            format!(r#"{{"state":{state},"events":{}}}"#, names(events))
        });
        let operations = rows(&self.attempts, |op, a| {
            format!(
                concat!(
                    r#"{{"operation":{},"local":{},"handledReplies":{},"ignoredReplies":{},"#,
                    r#""ignore":{},"cancelBeforeReply":{},"replaceBeforeReply":{},"sameAttemptForever":{}}}"#
                ),
                op,
                a.local,
                names(&a.handled),
                names(&a.ignored),
                example(&a.ignore),
                example(&a.cancelled),
                example(&a.replaced),
                example(&a.retained)
            )
        });
        let timers = rows(&self.timers, |tag, t| {
            format!(
                r#"{{"state":{tag},"event":{},"consumedInPlace":{},"resetBeforeFiring":{},"postponedForever":{}}}"#,
                string(&t.event),
                example(&t.consumed),
                example(&t.reset),
                example(&t.postponed)
            )
        });
        let deferred = rows(&self.deferred, |event, d| {
            format!(
                r#"{{"event":{event},"handledIn":{},"replayIgnored":{},"atTerminal":{},"queuedForeverBeforeTerminal":{}}}"#,
                names(&d.replayed),
                example(&d.ignored),
                example(&d.stranded),
                example(&d.retained)
            )
        });
        format!(
            concat!(
                r#"{{"omittedContractItems":{},"omittedRuntimeRules":{},"ownerEnforcementAssumed":false,"openGuards":{},"declaredTerminals":{},"unreached":{},"activeSnapshots":{},"callerWaits":{},"#,
                r#""noStateExit":{},"noTerminalRoute":{},"fairActiveLoop":{},"fairActiveLoopWithoutNewCallers":{},"#,
                r#""ignoredInputs":{},"operations":{},"timers":{},"deferred":{}}}"#
            ),
            self.omitted.0,
            self.omitted.1,
            self.open,
            names(&self.terminals),
            names(&self.unreached),
            self.active,
            names(&self.waits),
            example(&self.closed),
            example(&self.no_terminal),
            example(&self.busy),
            example(&self.quiet),
            ignored,
            operations,
            timers,
            deferred
        )
    }

    pub(in crate::verify) fn print(&self) {
        let tags = |t: &Tags| t.iter().cloned().collect::<Vec<_>>().join(", ");
        println!("  Control paths under default weak fairness. No owner claims checked.");
        if self.omitted.0 > 0 {
            println!("  Omitted {} contract items, including {} runtime rules.", self.omitted.0, self.omitted.1);
        }
        println!("  Active means a pending call, armed timer or ready replay.");
        if self.open {
            println!("  Some guards are open. The paths below may depend on abstract choices.");
        }
        if !self.unreached.is_empty() {
            println!("  Unreached states  {}", tags(&self.unreached));
        }
        if !self.waits.is_empty() {
            println!("  Caller waits  {}", tags(&self.waits));
        }
        for (tag, inputs) in &self.ignored {
            println!("  {tag} ignores  {}", tags(inputs));
        }
        let show = |name: &str, f: &Evidence| {
            let Some(f) = f else {
                return;
            };
            println!("  {name}  {}", tags(&f.tags));
            let path = &f.example;
            let mut display = path.trace[0].tag.clone();
            for (i, pt) in path.trace.iter().enumerate().skip(1) {
                if path.cycle_start == Some(i - 1) {
                    display.push_str(" [repeat");
                }
                let line = pt.line.map_or_else(String::new, |n| format!(" L{n}"));
                display.push_str(&format!(" --{}{line}--> {}", pt.event, pt.tag));
            }
            if path.cycle_start.is_some() {
                display.push(']');
            }
            println!("    {display}");
        };
        show("Cannot leave this state tag", &self.closed);
        if self.terminals.is_empty() {
            println!("  No terminal declared.");
        } else if self.no_terminal.is_none() {
            println!("  Every snapshot has a route to a terminal.");
        } else {
            show("No route to a declared terminal", &self.no_terminal);
        }
        if self.active == 0 {
            println!("  No active snapshot reached.");
        } else if self.busy.is_none() {
            println!("  Every active episode returns to a caller wait or terminal.");
        } else if self.quiet.is_none() {
            show("Can stay active with continued caller input", &self.busy);
        } else {
            show("Can stay active even without new callers", &self.quiet);
        }
        for (op, a) in &self.attempts {
            show(&format!("{op} reply ignored"), &a.ignore);
            show(&format!("{op} cancelled before reply"), &a.cancelled);
            show(&format!("{op} replaced before reply"), &a.replaced);
            show(
                &format!("{op} same attempt can remain forever"),
                &a.retained,
            );
        }
        for t in self.timers.values() {
            show(
                &format!("{} consumed without rearming", t.event),
                &t.consumed,
            );
            show(&format!("{} reset before firing", t.event), &t.reset);
            show(
                &format!("{} can be postponed forever", t.event),
                &t.postponed,
            );
        }
        for (event, d) in &self.deferred {
            show(&format!("Deferred {event} ignored on replay"), &d.ignored);
            show(
                &format!("Deferred {event} still queued at terminal"),
                &d.stranded,
            );
            show(
                &format!("Deferred {event} can stay queued forever before termination"),
                &d.retained,
            );
        }
    }
}
