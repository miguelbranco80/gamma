//! Independently enumerate the structure a scalar proof must account for.
//! Traverse the lowered decisions directly. No SMT environments, guard
//! evaluation, term simplification or filtering by sampled execution.
use crate::decision::{Decision, Exit, Machine, Step};
use crate::json::string;

#[derive(Default, Clone)]
struct Effects {
    sends: Vec<String>,
    replies: Vec<bool>,
}

#[derive(Default)]
struct Handler {
    bind: Option<usize>,
    cancel: Option<usize>,
    commits: Vec<String>,
}

impl Handler {
    fn steps(&mut self, list: &[Step], effects: &mut Effects, guarded: bool) {
        for step in list {
            match step {
                Step::Let { .. } | Step::Emit { .. } | Step::Close { .. } => {}
                Step::Send {
                    key,
                    local,
                    readonly,
                    bind,
                    line,
                    ..
                } => {
                    if bind.is_some() {
                        self.bind.get_or_insert(*line);
                    }
                    let kind = if *local {
                        "local"
                    } else if *readonly {
                        "read"
                    } else {
                        "write"
                    };
                    effects
                        .sends
                        .push(format!(r#"[{},"{kind}",{line},{guarded}]"#, string(key)));
                }
                Step::Reply { .. } => effects.replies.push(guarded),
                Step::Cancel { line, .. } => {
                    self.cancel.get_or_insert(*line);
                }
                Step::Borrow { yes, no, .. } => {
                    // Both guarded sublists appear on the enclosing commit.
                    self.steps(yes, effects, true);
                    self.steps(no, effects, true);
                }
            }
        }
    }

    fn visit(&mut self, d: &Decision, mut prefix: Effects) {
        self.steps(&d.steps, &mut prefix, false);
        match &d.exit {
            Exit::Commit {
                target,
                entered,
                line,
                timer,
                ..
            } => {
                let armed = timer.map_or("null".into(), |t| {
                    format!("[{},{}]", string(&t.event_name), t.duration_ms)
                });
                self.commits.push(format!(
                    r#"[{},{entered},{line},[{}],[{}],{armed}]"#,
                    string(&target.tag),
                    prefix.sends.join(","),
                    prefix
                        .replies
                        .iter()
                        .map(bool::to_string)
                        .collect::<Vec<_>>()
                        .join(",")
                ));
            }
            Exit::Branch { yes, no, .. } => {
                self.visit(yes, prefix.clone());
                self.visit(no, prefix);
            }
            Exit::Case { arms, .. } => {
                for arm in arms {
                    self.visit(&arm.body, prefix.clone());
                }
            }
        }
    }
}

fn row(d: &Decision, from: &str, event: &str, line: usize) -> String {
    let mut h = Handler::default();
    h.visit(d, Effects::default());
    let show = |pos: Option<usize>| pos.map_or("null".into(), |n| n.to_string());
    format!(
        "[{from},{event},{line},{},{},[{}]]",
        show(h.bind),
        show(h.cancel),
        h.commits.join(",")
    )
}

pub(super) fn inventory(m: &Machine) -> String {
    let mut rows = vec![row(&m.initial, "null", "null", m.decl.init.line)];
    for state in &m.states {
        for r in &state.reactions {
            for pattern in r.patterns {
                rows.push(row(
                    &r.body,
                    &string(&state.source.state_tag),
                    &string(&pattern.event_key),
                    r.line,
                ));
            }
        }
    }
    format!("[{}]", rows.join(","))
}
