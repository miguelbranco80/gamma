//! A key can agree after replacing the entire handle. Ask a separate
//! question about the whole value. If this close commits, did the job
//! travel from the snapshot that queued this particular attempt?
use super::{substitute, Flow, Issued, Machine, Origin, Release};
use crate::json::string;
use std::collections::BTreeSet;

#[derive(Default)]
pub(super) struct Proof {
    sends: BTreeSet<(usize, String)>,
    stays: BTreeSet<(usize, String, String)>,
    pub(super) from_handle: BTreeSet<(String, String)>,
}

impl Proof {
    fn issue(&mut self, send: &Issued, slot: &str, holder: &Origin) {
        // Intersect before deduplicating. Two sends on one line can
        // read different handles and save them in the same positions.
        let reads = send
            .reads
            .iter()
            .filter(|(_, _, source)| source == holder)
            .map(|(argument, field, _)| (argument.clone(), field.clone()))
            .collect::<BTreeSet<_>>();
        if self.sends.is_empty() {
            self.from_handle = reads;
        } else {
            self.from_handle.retain(|r| reads.contains(r));
        }
        self.sends.insert((send.line, slot.to_owned()));
    }
}

pub(super) struct Site {
    state: String,
    pub(super) line: usize,
    ordinal: usize,
    pub(super) proof: Result<Proof, (usize, &'static str)>,
}

impl Site {
    pub(super) fn read(flow: &Flow, m: &Machine, close: &Release, op: &str) -> Self {
        Self {
            state: close.state.clone(),
            line: close.line,
            ordinal: close.ordinal,
            proof: check(flow, m, close, op),
        }
    }

    pub(super) fn json(&self) -> String {
        let continuity = match &self.proof {
            Err((line, reason)) => format!(
                r#"{{"status":"open","line":{line},"reason":{}}}"#,
                string(reason)
            ),
            Ok(proof) => {
                let sends = proof
                    .sends
                    .iter()
                    .map(|(line, slot)| format!(r#"{{"line":{line},"slot":{}}}"#, string(slot)))
                    .collect::<Vec<_>>()
                    .join(",");
                let stays = proof
                    .stays
                    .iter()
                    .map(|(line, from, to)| {
                        format!(
                            r#"{{"line":{line},"from":{},"to":{}}}"#,
                            string(from),
                            string(to)
                        )
                    })
                    .collect::<Vec<_>>()
                    .join(",");
                let fields = proof
                    .from_handle
                    .iter()
                    .map(|(argument, field)| {
                        format!(
                            r#"{{"argument":{},"field":{}}}"#,
                            string(argument),
                            string(field)
                        )
                    })
                    .collect::<Vec<_>>()
                    .join(",");
                format!(
                    r#"{{"status":"carried","sends":[{sends}],"stays":[{stays}],"fromHandle":[{fields}]}}"#
                )
            }
        };
        format!(
            r#"{{"state":{},"line":{},"ordinal":{},"continuity":{continuity}}}"#,
            string(&self.state),
            self.line,
            self.ordinal
        )
    }
}

fn slot(value: &Origin) -> Option<String> {
    match value {
        Origin::Path(p) if p[0] == "saved" && p.len() <= 256 => Some(p.join(".")),
        _ => None,
    }
}

fn check(
    flow: &Flow,
    m: &Machine,
    close: &Release,
    op: &str,
) -> Result<Proof, (usize, &'static str)> {
    if m.states.iter().any(|s| {
        s.source
            .defers
            .iter()
            .any(|(event, _)| event == &close.reply)
    }) {
        return Err((close.line, "A deferred reply needs a separate history"));
    }
    let edges = flow
        .incoming
        .get(&close.state)
        .map_or(&[][..], Vec::as_slice);
    // Entry cancels all older attempts. If a stay can only replace the
    // one attempt that triggered it, at most one is live on this route.
    // Keep named lanes distinct. A second send or an unrelated stay that
    // queues work would require reasoning about individual cancellations.
    let answered = |trigger: &str| {
        trigger
            .split_once("::")
            .is_some_and(|(route, _)| route == op)
    };
    let single = edges.iter().all(|edge| {
        let n = edge.sent.iter().filter(|s| s.op == op).count();
        n == 0 || (n == 1 && (!edge.stay || answered(&edge.trigger)))
    });
    let mut pending = vec![close.value.clone()];
    let mut checked = BTreeSet::new();
    let mut proof = Proof::default();
    let mut budget = 4096usize;
    while let Some(value) = pending.pop() {
        let current =
            slot(&value).ok_or((close.line, "The close may use a rebuilt or incoming handle"))?;
        if !checked.insert(current.clone()) {
            continue;
        }
        budget = budget
            .checked_sub(edges.len())
            .ok_or((close.line, "Too many ownership paths"))?;
        for edge in edges {
            let Some(prior) = substitute(&value, &edge.saved) else {
                // A known different constructor, e.g. an empty optional slot.
                continue;
            };
            // A new attempt and this state were committed together.
            // On entry all older attempts have been cancelled.
            for send in edge.sent.iter().filter(|s| s.op == op) {
                proof.issue(send, &current, &prior);
            }
            if edge.stay && !(single && answered(&edge.trigger)) {
                // Any older attempt might still answer. Require a move of
                // the complete value even if every scalar field is equal.
                let from = slot(&prior)
                    .ok_or((edge.line, "A stay may replace the handle while waiting"))?;
                proof.stays.insert((edge.line, from, current.clone()));
                pending.push(prior);
            }
        }
    }
    if proof.sends.is_empty() {
        return Err((close.line, "No matching send into the owning state"));
    }
    Ok(proof)
}
