//! Questions the machine itself can answer, with no owner-supplied
//! claims. These are observations, not universal business requirements.
//! A server may be intended to wait forever or never enter a terminal.
mod graph;
mod history;
mod recipient;
mod report;
mod requests;
mod service;
mod timing;
use super::{progress, Checked, Program, State, TlaOutput};
use crate::ast::ExternalOp;
use graph::{Finding, Graph};
use std::collections::{BTreeMap, BTreeSet};

type Tags = BTreeSet<String>;
type Evidence = Option<Finding>;

struct Attempt {
    local: bool,
    peak: usize,
    handled: Tags,
    ignored: Tags,
    ignore: Evidence,
    cancelled: Evidence,
    replaced: Evidence,
    retained: Evidence,
}

struct Timer {
    event: String,
    consumed: Evidence,
    cancelled: Evidence,
    reset: Evidence,
    postponed: Evidence,
}

struct Deferred {
    replayed: Tags,
    ignored: Evidence,
    stranded: Evidence,
    retained: Evidence,
}

pub(in crate::verify) struct Automatic {
    omitted: (usize, usize),
    batch: bool,
    open: bool,
    terminals: Tags,
    unreached: Tags,
    active: usize,
    requests: Vec<requests::Bound>,
    timing: timing::Timing,
    recipients: recipient::Writes,
    history: Vec<history::History>,
    live: Tags,
    occupied: Evidence,
    no_empty: Evidence,
    waits: Tags,
    ignored: BTreeMap<String, Tags>,
    closed: Evidence,
    no_terminal: Evidence,
    busy: Evidence,
    quiet: Evidence,
    service: service::Progress,
    attempts: BTreeMap<String, Attempt>,
    timers: BTreeMap<String, Timer>,
    deferred: BTreeMap<String, Deferred>,
}

impl Checked<'_> {
    pub(in crate::verify) fn automatic(
        &self,
        p: &Program,
        m: &TlaOutput,
        omitted: (usize, usize),
        lineage: &crate::verify::forward::Lineage,
    ) -> Automatic {
        let g = Graph::read(self, p, m);
        let states = &g.states;
        let tags = |f: &dyn Fn(usize) -> bool| -> Tags {
            states
                .iter()
                .enumerate()
                .filter(|(i, _)| f(*i))
                .map(|(_, s)| s.tag.clone())
                .collect()
        };
        let declared = p
            .state_versions
            .iter()
            .filter(|v| v.version == p.version)
            .flat_map(|v| &v.states);
        let terminals: Tags = declared
            .clone()
            .filter(|s| s.is_terminal)
            .map(|s| s.tag.clone())
            .collect();
        let reached = tags(&|_| true);
        let unreached = declared
            .filter(|s| !reached.contains(&s.tag))
            .map(|s| s.tag.clone())
            .collect();
        let terminal = |i: usize| terminals.contains(&states[i].tag);
        let can_finish = g.backward(terminal);
        let can_leave =
            g.backward(|i| g.steps[i].iter().any(|e| states[e.to].tag != states[i].tag));

        let mut timers = BTreeMap::new();
        let mut ignored = BTreeMap::new();
        for h in &p.machine.as_ref().unwrap().handlers {
            let name = &h.state_tag;
            // Ignore of an ordinary caller has no graph edge. It is
            // observable only after priority replay has finished.
            if states.iter().any(|s| s.tag == *name && !s.replay) {
                let inputs: Tags = h
                    .ignores
                    .iter()
                    .filter(|(e, _)| p.events.iter().any(|v| v.tag == *e))
                    .map(|(e, _)| e.clone())
                    .collect();
                if !inputs.is_empty() {
                    ignored.insert(name.clone(), inputs);
                }
            }
            let Some(t) = &h.timer else { continue };
            let event = &t.event_name;
            let armed = |s: &State| s.tag == *name && s.timer != Some(0);
            if !states.iter().any(|s| armed(s)) {
                continue;
            }
            // Replaying a past firing is an ordinary input to this state.
            // It cannot discharge the timer that was armed on entry.
            let fires = |e: &graph::Step| e.event == event && !e.label.starts_with("Replay");
            timers.insert(
                name.clone(),
                Timer {
                    event: event.clone(),
                    consumed: g.edges(|s, e| armed(s) && fires(e) && !e.entered),
                    cancelled: g.edges(|s, e| {
                        armed(s) && !fires(e) && e.entered && states[e.to].tag != *name
                    }),
                    reset: g.edges(|s, e| {
                        armed(s) && !fires(e) && e.entered && states[e.to].tag == *name
                    }),
                    postponed: g.forever(|i| armed(states[i]), |e| !fires(e)),
                },
            );
        }
        // A deferred caller has no independent wake until replay is
        // eligible. A cutoff observation alone is not scheduled work.
        let active = |i: usize| {
            let s = states[i];
            !terminal(i)
                && (s.replay
                    || !s.pending.is_empty()
                    || (s.timer != Some(0) && timers.contains_key(&s.tag)))
        };
        let mut attempts = BTreeMap::new();
        for ext in &p.externals {
            for item in &ext.ops {
                let ExternalOp::Send { name, local, .. } = item else {
                    continue;
                };
                let op = format!("{}.{name}", ext.name);
                let pending = |s: &State| s.pending.contains(&op);
                if !states.iter().any(|s| pending(s)) {
                    continue;
                }
                let mut handled = Tags::new();
                let mut ignored = Tags::new();
                for e in g.steps.iter().flatten().filter(|e| e.reply() == Some(&op)) {
                    if e.label.starts_with("IgnoreReply_") {
                        ignored.insert(e.event.to_owned());
                    } else {
                        handled.insert(e.event.to_owned());
                    }
                }
                // A reply consumes one request. Entry also cancels all
                // of its siblings. Ordered stays can append a fresh
                // attempt behind the surviving head on younger replies.
                let count = |s: &State| s.pending.iter().filter(|n| **n == op).count();
                let peak = states.iter().map(|s| count(s)).max().unwrap_or(0);
                let cancels = |s: &State, e: &graph::Step| {
                    e.entered && count(s) > usize::from(e.reply() == Some(&op))
                };
                attempts.insert(
                    op.clone(),
                    Attempt {
                        local: *local,
                        peak,
                        handled,
                        ignored,
                        ignore: g.edges(|_, e| {
                            e.reply() == Some(&op) && e.label.starts_with("IgnoreReply_")
                        }),
                        cancelled: g.edges(|s, e| {
                            cancels(s, e) && !pending(states[e.to])
                        }),
                        replaced: g.edges(|s, e| {
                            cancels(s, e) && pending(states[e.to])
                        }),
                        retained: g.forever(
                            |i| pending(states[i]),
                            |e| !e.entered && (e.reply() != Some(&op) ||
                                (m.batch_capacity.is_some() && !e.label.ends_with("__Slot1"))),
                        ),
                    },
                );
            }
        }
        let mut deferred = BTreeMap::new();
        let items: BTreeSet<_> = states.iter().flat_map(|s| &s.queue).collect();
        for event in items {
            let replayed = tags(&|i| {
                g.steps[i]
                    .iter()
                    .any(|e| e.event == event && e.label.starts_with("Replay_"))
            });
            // FIFO among equal events: infinite retention of one item
            // implies a suffix with no further replay of that event.
            // Appending a fresh copy cannot save an older occurrence.
            deferred.insert(
                event.clone(),
                Deferred {
                    replayed,
                    ignored: g
                        .edges(|_, e| e.event == event && e.label.starts_with("ReplayIgnore_")),
                    stranded: g.nodes(|i| terminal(i) && states[i].queue.contains(event)),
                    retained: g.forever(
                        |i| !terminal(i) && states[i].queue.contains(event),
                        |e| e.event != event || !e.label.starts_with("Replay"),
                    ),
                },
            );
        }
        let holds = |i: usize| states[i].required == Some(true)
            || states[i].handles.values().any(|present| *present);
        let can_empty = g.backward(|i| !holds(i));
        let requests = requests::analyze(&g, self, p, m);
        Automatic {
            omitted,
            batch: m.batch_capacity.is_some(),
            history: history::analyze(&g, self, m, &terminals),
            live: tags(&holds),
            occupied: g.forever(holds, |_| true),
            no_empty: g.nodes(|i| holds(i) && !can_empty[i]),
            open: !self.summary.open_guards.is_empty(),
            unreached,
            recipients: recipient::analyze(&g, self, p, m, lineage, &requests),
            requests,
            timing: timing::analyze(&g, self, p, m),
            active: (0..states.len()).filter(|&i| active(i)).count(),
            waits: tags(&|i| !terminal(i) && !active(i)),
            ignored,
            closed: g.nodes(|i| !terminal(i) && !can_leave[i]),
            no_terminal: g.nodes(|i| !terminals.is_empty() && !can_finish[i]),
            busy: g.forever(active, |_| true),
            quiet: g.forever(active, |e| !e.caller),
            service: service::analyze(&g, p, &attempts, active),
            attempts,
            timers,
            deferred,
            terminals,
        }
    }
}
