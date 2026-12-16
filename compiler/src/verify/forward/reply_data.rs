//! A reply tag may advance the machine even if no decision or view uses
//! its data. Follow plain aliases and complete copies into same-typed states.
//! Any other mention, even on a branch that cannot run, stops the claim.
use super::{Decision, Exit, Machine, Program, Step};
use crate::ast::{Expr, ExternalOp, TransitionPayload, TypeRef, VariantPayload};
use crate::json::{string, strings};
use std::collections::{BTreeMap, BTreeSet};

type Names = BTreeSet<String>;

fn direct(e: &Expr, names: &Names) -> bool {
    matches!(e, Expr::Ident { name, .. } if names.contains(name))
}

fn payload_reads(p: &TransitionPayload, names: &Names) -> bool {
    match p {
        TransitionPayload::Unit => false,
        TransitionPayload::Expr(e) => reads(e, names),
        TransitionPayload::Fields(fs) => fs.iter().any(|(_, e)| reads(e, names)),
    }
}

// Count a possible use inside a pure expression even under shadowing.
// In particular, no assumptions about any function's implementation.
fn reads(e: &Expr, names: &Names) -> bool {
    let used = |x| reads(x, names);
    match e {
        Expr::Ident { name, .. } => names.contains(name),
        Expr::Field { base, .. } | Expr::UnaryOp { expr: base, .. } => used(base),
        Expr::BinOp { lhs, rhs, .. } => used(lhs) || used(rhs),
        Expr::Call { args, .. } => args.iter().any(used),
        Expr::SendExpr { args, .. } => args.iter().any(|(_, e)| used(e)),
        Expr::RecordLit { fields, .. } => fields.iter().any(|(_, e)| used(e)),
        Expr::RecordWith { base, updates, .. } => {
            used(base) || updates.iter().any(|(_, e)| used(e))
        }
        Expr::Variant { payload, .. } => payload_reads(payload, names),
        Expr::Match {
            scrutinee, arms, ..
        } => used(scrutinee) || arms.iter().any(|a| used(&a.body)),
        Expr::If {
            cond,
            then_expr,
            else_expr,
            ..
        } => used(cond) || used(then_expr) || used(else_expr),
        Expr::Block { lets, tail, .. } => lets.iter().any(|s| used(&s.value)) || used(tail),
        Expr::IntLit(..) | Expr::BoolLit(..) | Expr::StrLit(..) => false,
    }
}

fn same_type(a: &TypeRef, b: &TypeRef) -> bool {
    a.name == b.name
        && a.args.len() == b.args.len()
        && a.args.iter().zip(&b.args).all(|(l, r)| same_type(l, r))
}

#[derive(Default)]
struct Flow {
    read: bool,
    copies: Names,
    writes: BTreeSet<(String, usize)>,
}

impl Flow {
    fn steps(&mut self, steps: &[Step], names: &mut Names) {
        for step in steps {
            match step {
                Step::Let {
                    name,
                    value,
                    refinement,
                } => {
                    if refinement.is_none() && direct(value, names) {
                        names.insert(name.to_string());
                    } else {
                        self.read |= reads(value, names);
                        names.remove(*name);
                    }
                }
                Step::Send {
                    key,
                    line,
                    readonly,
                    local,
                    args,
                    bind,
                } => {
                    if !readonly && !local {
                        self.writes.insert((key.clone(), *line));
                    }
                    self.read |= args.iter().any(|a| reads(a.value, names));
                    if let Some(b) = bind {
                        names.remove(*b);
                    }
                }
                Step::Emit { args, .. } => self.read |= args.iter().any(|a| reads(a.value, names)),
                Step::Reply { subject, value, .. } => {
                    self.read |= reads(subject, names) || reads(value, names)
                }
                Step::Cancel { attempt, .. } => self.read |= reads(attempt, names),
                Step::Close { target, .. } => self.read |= reads(target, names),
                Step::Borrow {
                    binding,
                    scrutinee,
                    yes,
                    no,
                    ..
                } => {
                    self.read |= reads(scrutinee, names);
                    let mut then = names.clone();
                    if let Some(b) = binding {
                        then.remove(*b);
                    }
                    self.steps(yes, &mut then);
                    self.steps(no, &mut names.clone());
                }
            }
        }
    }

    fn decision(&mut self, d: &Decision, ty: &TypeRef, mut names: Names) {
        self.steps(&d.steps, &mut names);
        match &d.exit {
            Exit::Commit {
                target, payload, ..
            } => {
                if let (TransitionPayload::Expr(e), VariantPayload::Single(next)) =
                    (payload, &target.payload)
                {
                    if direct(e, &names) && same_type(ty, next) {
                        self.copies.insert(target.tag.clone());
                        return;
                    }
                }
                self.read |= payload_reads(payload, &names);
            }
            Exit::Branch { cond, yes, no } => {
                self.read |= reads(cond, &names);
                self.decision(yes, ty, names.clone());
                self.decision(no, ty, names);
            }
            Exit::Case {
                scrutinee, arms, ..
            } => {
                self.read |= reads(scrutinee, &names);
                for arm in arms {
                    let mut inner = names.clone();
                    if let Some(b) = arm.binding {
                        inner.remove(b);
                    }
                    self.decision(&arm.body, ty, inner);
                }
            }
        }
    }

    // Close under all copies, including stays and cycles. A missing node
    // (such as a raw result or a task return) cannot establish absence.
    fn storage(self, nodes: &BTreeMap<&str, (&TypeRef, Flow)>) -> Option<Vec<String>> {
        if self.read {
            return None;
        }
        let mut pending = self.copies;
        let mut seen = Names::new();
        while let Some(state) = pending.pop_first() {
            let (_, flow) = nodes.get(state.as_str())?;
            if flow.read {
                return None;
            }
            seen.insert(state);
            pending.extend(flow.copies.difference(&seen).cloned());
        }
        Some(seen.into_iter().collect())
    }
}

struct OnlyCopies {
    reply: String,
    state: String,
    line: usize,
    saved: Vec<String>,
}

#[derive(Default)]
pub(super) struct ReplyData {
    examined: usize,
    rows: Vec<OnlyCopies>,
    writes: Vec<(String, String, usize)>,
    views: Vec<(String, String, usize, String)>,
}

impl ReplyData {
    pub(super) fn read(m: &Machine, p: &Program) -> Self {
        let mut result = Self::default();
        let mut nodes = BTreeMap::new();
        let mut terminals = Names::new();
        for schema in p.state_versions.iter().filter(|v| v.version == p.version) {
            for state in &schema.states {
                if state.is_terminal {
                    if p.views.is_empty() || m.decl.is_task {
                        continue;
                    }
                    terminals.insert(state.tag.clone());
                }
                if let VariantPayload::Single(ty) = &state.payload {
                    nodes.insert(state.tag.as_str(), (ty, Flow::default()));
                }
            }
        }
        for view in &p.views {
            for arm in &view.arms {
                if let Some((_, flow)) = nodes.get_mut(arm.tag.as_str()) {
                    flow.read |= reads(&arm.value, &arm.binding.iter().cloned().collect());
                    if let Expr::StrLit(text, _) = &arm.value {
                        if terminals.contains(&arm.tag) {
                            result.views.push((
                                arm.tag.clone(),
                                view.name.clone(),
                                arm.line,
                                text.clone(),
                            ));
                        }
                    }
                }
            }
        }
        for state in &m.states {
            let Some((ty, flow)) = nodes.get_mut(state.source.state_tag.as_str()) else {
                continue;
            };
            for reaction in &state.reactions {
                let mut names: Names = state.source.binding.iter().cloned().collect();
                for pattern in reaction.patterns {
                    if let Some(b) = &pattern.binding {
                        names.remove(b);
                    }
                }
                flow.decision(&reaction.body, ty, names);
            }
        }
        let mut replies = BTreeMap::new();
        for ext in &p.externals {
            for op in &ext.ops {
                let ExternalOp::Send {
                    name,
                    replies: variants,
                    ..
                } = op
                else {
                    continue;
                };
                for variant in variants {
                    if let VariantPayload::Single(ty) = &variant.payload {
                        replies.insert(format!("{}.{name}::{}", ext.name, variant.tag), ty);
                    }
                }
            }
        }
        for state in &m.states {
            for reaction in &state.reactions {
                for pattern in reaction.patterns {
                    let Some(ty) = replies.get(&pattern.event_key) else {
                        continue;
                    };
                    result.examined += 1;
                    let mut flow = Flow::default();
                    flow.decision(
                        &reaction.body,
                        ty,
                        pattern.binding.iter().cloned().collect(),
                    );
                    if let Some(saved) = flow.storage(&nodes) {
                        result.rows.push(OnlyCopies {
                            reply: pattern.event_key.clone(),
                            state: state.source.state_tag.clone(),
                            line: pattern.line,
                            saved,
                        });
                    }
                }
            }
        }
        // Context for the reader. A write or a literal result in a storage
        // state says nothing about which paths run or what was intended.
        let saved: BTreeSet<_> = result
            .rows
            .iter()
            .flat_map(|r| r.saved.iter().map(String::as_str))
            .collect();
        for &state in &saved {
            for (write, line) in &nodes[state].1.writes {
                result.writes.push((state.to_owned(), write.clone(), *line));
            }
        }
        result
            .views
            .retain(|(state, ..)| saved.contains(state.as_str()));
        result
    }

    pub(super) fn json(&self) -> String {
        let rows = self
            .rows
            .iter()
            .map(|r| {
                format!(
                    r#"{{"reply":{},"receivedIn":{},"line":{},"savedIn":[{}]}}"#,
                    string(&r.reply),
                    string(&r.state),
                    r.line,
                    strings(&r.saved)
                )
            })
            .collect::<Vec<_>>()
            .join(",");
        let writes = self
            .writes
            .iter()
            .map(|(state, op, line)| {
                format!(
                    r#"{{"state":{},"operation":{},"line":{line}}}"#,
                    string(state),
                    string(op)
                )
            })
            .collect::<Vec<_>>()
            .join(",");
        let views = self
            .views
            .iter()
            .map(|(state, name, line, value)| {
                format!(
                    r#"{{"state":{},"view":{},"line":{line},"value":{}}}"#,
                    string(state),
                    string(name),
                    string(value)
                )
            })
            .collect::<Vec<_>>()
            .join(",");
        let scope = concat!(
            "Reply handlers with a single typed value. No condition, effect or declared view uses a listed value. ",
            "This check follows plain aliases and same-typed state copies. Other mentions prevent a finding, ",
            "as do task returns and terminal results without views. The reply kind can matter. ",
            "Reachability, owner rules, validation, raw state access and migrations are outside this source check."
        );
        format!(
            r#"{{"examined":{},"onlyCopies":[{rows}],"writesInStorageStates":[{writes}],"terminalLiterals":[{views}],"scope":{}}}"#,
            self.examined,
            string(scope)
        )
    }
}
