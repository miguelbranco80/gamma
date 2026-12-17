use super::*;
use crate::json::{string, strings};

fn names(names: &Tags) -> String {
    format!("[{}]", strings(&names.iter().cloned().collect::<Vec<_>>()))
}

fn counts(map: &BTreeMap<String, usize>) -> String {
    let parts = map.iter().map(|(k, n)| format!("{}:{n}", string(k))).collect::<Vec<_>>();
    format!("{{{}}}", parts.join(","))
}

fn example(f: &Evidence) -> String {
    let Some(f) = f else { return "null".into() };
    path_json(&f.example, &f.tags)
}

fn path_json(path: &graph::Example, tags: &Tags) -> String {
    let num = |n: Option<usize>| n.map_or_else(|| "null".into(), |n| n.to_string());
    let trace = path
        .trace
        .iter()
        .map(|p| {
            format!(
                r#"{{"state":{},"action":{},"event":{},"line":{}{}{}}}"#,
                string(&p.tag),
                string(&p.label),
                string(&p.event),
                num(p.line),
                p.batch_position.map_or_else(String::new, |i| format!(r#","batchPosition":{i}"#)),
                crate::verify::projection::reply_json(&p.reply_inputs)
            )
        })
        .collect::<Vec<_>>()
        .join(",");
    format!(
        r#"{{"tags":{},"trace":[{trace}],"cycleStart":{}}}"#,
        names(tags),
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
    pub(in crate::verify) fn batch_terminates(&self) -> Option<bool> {
        self.batch.then_some(self.busy.is_none())
    }

    pub(in crate::verify) fn json(&self) -> String {
        let batch = self.batch_terminates().map_or_else(String::new, |done| format!(
            r#""orderedWrites":{{"allFairRunsTerminate":{done},"fairness":"oldest-or-entry","slotBase":1,"terminalCheck":"TLC and graph","assumption":"The oldest live request eventually gets a reply or is cancelled on entry. Timeouts count as replies.","scope":"Successful decisions from a fresh start. Slots track queue order. Delivery, timing, recipient effects and the identity of a closed handle require separate evidence."}},"#));
        let histories = self.history.iter().map(|h| format!(
            r#"{{"kind":{},"name":{},"triggeredBy":{},"alwaysHandled":{},"minimumHandled":{},"alwaysQueuedEarlier":{}}}"#,
            string(h.kind), string(&h.name), names(&h.triggers), names(&h.handled.keys().cloned().collect()), counts(&h.handled), names(&h.issued)
        )).collect::<Vec<_>>().join(",");
        let requests = self.requests.iter().map(|b| {
            let example = |e: &graph::Example| path_json(e, &e.trace.iter().map(|p| p.tag.clone()).collect());
            let maximum = b.maximum.map_or_else(|| "null".into(), |v| v.to_string());
            let labels = b.issues.keys().cloned().collect();
            let weights = counts(&b.issues);
            let rank = b.remaining.as_ref().map_or_else(|| "null".into(), |v| format!("{v:?}"));
            let lost = b.after_loss.as_ref().map_or_else(|| "null".into(), example);
            let route = match b.operation.rsplit_once('.') {
                Some((method, lane)) if method.contains('.') =>
                    format!(r#","method":{},"lane":{}"#, string(method), string(lane)),
                _ => String::new(),
            };
            format!(
                r#"{{"operation":{}{route},"kind":{},"issueActions":{},"issueCounts":{weights},"maxSends":{maximum},"remaining":{rank},"witness":{},"reissueAfterLoss":{lost}}}"#,
                string(&b.operation), string(b.kind), names(&labels), example(&b.witness)
            )
        }).collect::<Vec<_>>().join(",");
        let ignored = rows(&self.ignored, |state, events| {
            format!(r#"{{"state":{state},"events":{}}}"#, names(events))
        });
        let operations = rows(&self.attempts, |op, a| {
            format!(
                concat!(
                    r#"{{"operation":{},"local":{},"maxPending":{},"handledReplies":{},"ignoredReplies":{},"#,
                    r#""ignore":{},"cancelBeforeReply":{},"replaceBeforeReply":{},"sameAttemptForever":{}}}"#
                ),
                op,
                a.local,
                a.peak,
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
                r#"{{"state":{tag},"event":{},"consumedInPlace":{},"cancelBeforeFiring":{},"resetBeforeFiring":{},"postponedForever":{}}}"#,
                string(&t.event),
                example(&t.consumed),
                example(&t.cancelled),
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
                r#"{{{}"omittedContractItems":{},"omittedRuntimeRules":{},"ownerEnforcementAssumed":false,"openGuards":{},"declaredTerminals":{},"unreached":{},"activeSnapshots":{},"callerWaits":{},"#,
                r#""noStateExit":{},"noTerminalRoute":{},"fairActiveLoop":{},"fairActiveLoopWithoutNewCallers":{},"#,
                r#""conditionalProgress":{},"#,
                r#""ignoredInputs":{},"operations":{},"timers":{},"deferred":{},"requests":[{}],"recipientWrites":{},"timing":{},"history":[{}],"obligations":{{"liveIn":{},"neverEmpty":{},"noRouteToEmpty":{}}}}}"#
            ),
            batch,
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
            self.service.json(),
            ignored,
            operations,
            timers,
            deferred,
            requests,
            self.recipients.json(),
            self.timing.json(),
            histories,
            names(&self.live),
            example(&self.occupied),
            example(&self.no_empty)
        )
    }

    pub(in crate::verify) fn print(&self) {
        let tags = |t: &Tags| t.iter().cloned().collect::<Vec<_>>().join(", ");
        println!("  Control paths under default weak fairness. No owner claims checked.");
        if let Some(done) = self.batch_terminates() {
            println!("  Ordered writes assume the oldest live request eventually receives a reply or is cancelled on entry.");
            println!("  Only successful decisions count. Positions start at one. No delivery or request body is proved.");
            println!("  {}", if done { "Every fair model run reaches a terminal." } else { "A fair model run can avoid completion." });
        }
        if self.omitted.0 > 0 {
            println!(
                "  Omitted {} contract items, including {} runtime rules.",
                self.omitted.0, self.omitted.1
            );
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
        let explain = |path: &graph::Example| {
            let mut display = path.trace[0].tag.clone();
            for (i, pt) in path.trace.iter().enumerate().skip(1) {
                if path.cycle_start == Some(i - 1) {
                    display.push_str(" [repeat");
                }
                let line = pt.line.map_or_else(String::new, |n| format!(" L{n}"));
                let slot = pt.batch_position.map_or_else(String::new, |i| format!(" at position {i}"));
                display.push_str(&format!(" --{}{slot}{line}--> {}", pt.event, pt.tag));
            }
            if path.cycle_start.is_some() {
                display.push(']');
            }
            println!("    {display}");
        };
        let show = |name: &str, f: &Evidence| {
            let Some(f) = f else { return };
            println!("  {name}  {}", tags(&f.tags));
            explain(&f.example);
        };
        for h in &self.history {
            if h.handled.is_empty() && h.triggers.len() < 2 {
                continue;
            }
            let verb = if h.kind == "request" {
                "Queue"
            } else {
                "Finish in"
            };
            if !h.handled.is_empty() {
                println!(
                    "  {verb} {} only after handling  {}",
                    h.name,
                    h.handled.iter().map(|(k, n)| if *n == 1 {
                        k.clone()
                    } else {
                        format!("{k} at least {n} times")
                    }).collect::<Vec<_>>().join(", ")
                );
            } else {
                println!("  {verb} {} from one of  {}", h.name, tags(&h.triggers));
            }
        }
        if !self.live.is_empty() {
            println!(
                "  Some linear obligation can be live in  {}",
                tags(&self.live)
            );
            show("No path to zero obligations", &self.no_empty);
            show(
                "Can keep at least one obligation live forever (identity may change)",
                &self.occupied,
            );
        }
        if !self.requests.is_empty() {
            println!("  Requests queued per instance in this model, before delivery");
        }
        for b in &self.requests {
            let max = b
                .maximum
                .map_or_else(|| "no finite limit".into(), |n| format!("at most {n}"));
            if let Some((method, _)) = b.operation.rsplit_once('.').filter(|(m, _)| m.contains('.')) {
                if b.kind == "write" {
                    println!("    {} (write)  {max} on this lane. See {method} below for all lanes.", b.operation);
                } else {
                    println!("    {} ({})  {max} on this lane. The total for {method} is not checked.", b.operation, b.kind);
                }
            } else {
                println!("    {} ({})  {max}", b.operation, b.kind);
            }
            if let Some(e) = &b.after_loss {
                println!(
                    "    Another {} can follow an uncertain answer.",
                    b.operation
                );
                explain(e);
            }
        }
        self.recipients.print();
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
            if a.peak > 1 {
                println!("  Up to {} {op} calls share the same reply handlers.", a.peak);
            }
            show(&format!("{op} reply ignored"), &a.ignore);
            show(&format!("{op} cancelled before reply"), &a.cancelled);
            show(&format!("{op} replaced before reply"), &a.replaced);
            show(
                &format!("{op} same attempt can remain forever"),
                &a.retained,
            );
        }
        self.timing.print();
        for t in self.timers.values() {
            show(
                &format!("{} consumed without rearming", t.event),
                &t.consumed,
            );
            show(
                &format!("{} cancelled on exit before firing", t.event),
                &t.cancelled,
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
        if self.quiet.is_some() {
            let p = &self.service;
            if !p.routes.unavailable.is_empty() {
                println!(
                    "  No adapter reply declared for  {}",
                    tags(&p.routes.unavailable)
                );
            }
            if !p.routes.remote.is_empty() || !p.routes.local.is_empty() {
                println!("  What if services make progress after callers stop?");
                if !p.routes.remote.is_empty() {
                    println!("    Assume repeated losses forever on a route imply repeated adapter replies there.");
                    println!("    Timeouts and abandoned writes count as losses. Expiry and cancellation do not.");
                    println!("    Any adapter reply counts, including negative answers.");
                }
                if !p.routes.local.is_empty() {
                    println!("    Assume each continuously enabled local reply arrives.");
                }
                if let Some(chosen) = &p.sufficient {
                    println!("  One sufficient set to end active work  {}", tags(chosen));
                } else {
                    show("Can still stay active under these assumptions", &p.combined);
                }
                if !p.continuable {
                    println!("  Some snapshots have no fair continuation under these assumptions.");
                }
            }
        }
    }
}

impl service::Progress {
    fn json(&self) -> String {
        let r = &self.routes;
        let sufficient = self
            .sufficient
            .as_ref()
            .map_or_else(|| "null".into(), names);
        format!(
            concat!(
                r#"{{"remoteRoutes":{},"localCalls":{},"noAdapterReply":{},"#,
                r#""lossEvents":{},"adapterEvents":{},"allSnapshotsHaveFairContinuation":{},"#,
                r#""activeLoopWithRemoteOnly":{},"activeLoopWithLocalOnly":{},"#,
                r#""activeLoopWithBoth":{},"oneMinimalSetToEndActiveWork":{}}}"#,
            ),
            names(&r.remote),
            names(&r.local),
            names(&r.unavailable),
            names(&r.loss),
            names(&r.answer),
            self.continuable,
            self.remote_loop,
            self.local_loop,
            example(&self.combined),
            sufficient
        )
    }
}
