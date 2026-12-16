//! A reply tag may advance the machine even if no decision or view uses
//! its data. Follow plain aliases and complete copies into same-typed states.
//! Union the top-level fields mentioned on every branch and in every view.
//! A whole-record use, even on a branch that cannot run, stops the claim.
use super::identity::record_fields;
use super::{Decision, Exit, Machine, Program, Step};
use crate::ast::{Expr, ExternalOp, TransitionPayload, TypeDecl, TypeRef, VariantPayload};
use crate::json::{string, strings};
use std::collections::{BTreeMap, BTreeSet};

type Names = BTreeSet<String>;

fn direct(e: &Expr, names: &Names) -> bool {
    matches!(e, Expr::Ident { name, .. } if names.contains(name))
}

fn same_type(a: &TypeRef, b: &TypeRef) -> bool {
    a.name == b.name
        && a.args.len() == b.args.len()
        && a.args.iter().zip(&b.args).all(|(l, r)| same_type(l, r))
}

fn same_payload(a: &VariantPayload, b: &VariantPayload) -> bool {
    match (a, b) {
        (VariantPayload::Single(l), VariantPayload::Single(r)) => same_type(l, r),
        (VariantPayload::Fields(l), VariantPayload::Fields(r)) => {
            l.len() == r.len()
                && l.iter()
                    .zip(r)
                    .all(|(x, y)| x.name == y.name && same_type(&x.ty, &y.ty))
        }
        _ => false,
    }
}

#[derive(Default)]
struct Flow {
    whole: bool,
    fields: Names,
    copies: Names,
    writes: BTreeSet<(String, usize)>,
}

impl Flow {
    fn bind(&mut self, name: &str, value: &Expr, refined: bool, names: &mut Names) {
        if !refined && direct(value, names) {
            names.insert(name.to_owned());
        } else {
            self.read(value, names);
            names.remove(name);
        }
    }

    fn payload(&mut self, p: &TransitionPayload, names: &Names) {
        match p {
            TransitionPayload::Unit => {}
            TransitionPayload::Expr(e) => self.read(e, names),
            TransitionPayload::Fields(fs) => fs.iter().for_each(|(_, e)| self.read(e, names)),
        }
    }

    // Reading r.item.code uses item. Passing r to any function can use
    // every field, regardless of the implementation of that function.
    fn read(&mut self, e: &Expr, names: &Names) {
        if self.whole || names.is_empty() {
            return;
        }
        match e {
            Expr::Ident { name, .. } => self.whole |= names.contains(name),
            Expr::Field { base, field, .. } if direct(base, names) => {
                self.fields.insert(field.clone());
            }
            Expr::Field { base, .. } | Expr::UnaryOp { expr: base, .. } => self.read(base, names),
            Expr::BinOp { lhs, rhs, .. } => {
                self.read(lhs, names);
                self.read(rhs, names);
            }
            Expr::Call { args, .. } => args.iter().for_each(|e| self.read(e, names)),
            Expr::SendExpr { args, .. } => args.iter().for_each(|(_, e)| self.read(e, names)),
            Expr::RecordLit { fields, .. } => fields.iter().for_each(|(_, e)| self.read(e, names)),
            Expr::RecordWith { base, updates, .. } => {
                self.read(base, names);
                updates.iter().for_each(|(_, e)| self.read(e, names));
            }
            Expr::Variant { payload, .. } => self.payload(payload, names),
            Expr::Match {
                scrutinee, arms, ..
            } => {
                self.read(scrutinee, names);
                for arm in arms {
                    let mut inner = names.clone();
                    if let Some(b) = &arm.binding {
                        inner.remove(b);
                    }
                    self.read(&arm.body, &inner);
                }
            }
            Expr::If {
                cond,
                then_expr,
                else_expr,
                ..
            } => {
                self.read(cond, names);
                self.read(then_expr, names);
                self.read(else_expr, names);
            }
            Expr::Block { lets, tail, .. } => {
                let mut inner = names.clone();
                for l in lets {
                    self.bind(&l.name, &l.value, false, &mut inner);
                }
                self.read(tail, &inner);
            }
            Expr::IntLit(..) | Expr::BoolLit(..) | Expr::StrLit(..) => {}
        }
    }

    fn steps(&mut self, steps: &[Step], names: &mut Names) {
        for step in steps {
            match step {
                Step::Let {
                    name,
                    value,
                    refinement,
                } => self.bind(name, value, refinement.is_some(), names),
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
                    args.iter().for_each(|a| self.read(a.value, names));
                    if let Some(b) = bind {
                        names.remove(*b);
                    }
                }
                Step::Emit { args, .. } => args.iter().for_each(|a| self.read(a.value, names)),
                Step::Reply { subject, value, .. } => {
                    self.read(subject, names);
                    self.read(value, names);
                }
                Step::Cancel { attempt, .. } => self.read(attempt, names),
                Step::Close { target, .. } => self.read(target, names),
                Step::Borrow {
                    binding,
                    scrutinee,
                    yes,
                    no,
                    ..
                } => {
                    self.read(scrutinee, names);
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

    fn decision(&mut self, d: &Decision, ty: &VariantPayload, mut names: Names) {
        self.steps(&d.steps, &mut names);
        match &d.exit {
            Exit::Commit {
                target, payload, ..
            } => {
                if let TransitionPayload::Expr(e) = payload {
                    if direct(e, &names) && same_payload(ty, &target.payload) {
                        self.copies.insert(target.tag.clone());
                        return;
                    }
                }
                self.payload(payload, &names);
            }
            Exit::Branch { cond, yes, no } => {
                self.read(cond, &names);
                self.decision(yes, ty, names.clone());
                self.decision(no, ty, names);
            }
            Exit::Case {
                scrutinee, arms, ..
            } => {
                self.read(scrutinee, &names);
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
    fn storage(
        self,
        nodes: &BTreeMap<&str, (&VariantPayload, Flow)>,
    ) -> Option<(Vec<String>, Names)> {
        if self.whole {
            return None;
        }
        let mut fields = self.fields;
        let mut pending = self.copies;
        let mut seen = Names::new();
        while let Some(state) = pending.pop_first() {
            let (_, flow) = nodes.get(state.as_str())?;
            if flow.whole {
                return None;
            }
            fields.extend(flow.fields.iter().cloned());
            seen.insert(state);
            pending.extend(flow.copies.difference(&seen).cloned());
        }
        Some((seen.into_iter().collect(), fields))
    }
}

struct Handler {
    reply: String,
    state: String,
    line: usize,
    saved: Vec<String>,
}

impl Handler {
    fn location(&self) -> String {
        format!(
            r#""reply":{},"receivedIn":{},"line":{},"savedIn":[{}]"#,
            string(&self.reply),
            string(&self.state),
            self.line,
            strings(&self.saved)
        )
    }
}

struct PartialRead {
    handler: Handler,
    read: Vec<String>,
    unused: Vec<String>,
}

#[derive(Default)]
pub(super) struct ReplyData {
    examined: usize,
    rows: Vec<Handler>,
    records_examined: usize,
    partial: Vec<PartialRead>,
    writes: Vec<(String, String, usize)>,
    views: Vec<(String, String, usize, String)>,
}

impl ReplyData {
    pub(super) fn read(m: &Machine, p: &Program, types: &BTreeMap<&str, &TypeDecl>) -> Self {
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
                if !matches!(state.payload, VariantPayload::Unit) {
                    nodes.insert(state.tag.as_str(), (&state.payload, Flow::default()));
                }
            }
        }
        for view in &p.views {
            for arm in &view.arms {
                if let Some((_, flow)) = nodes.get_mut(arm.tag.as_str()) {
                    flow.read(&arm.value, &arm.binding.iter().cloned().collect());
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
                    if !matches!(variant.payload, VariantPayload::Unit) {
                        replies.insert(
                            format!("{}.{name}::{}", ext.name, variant.tag),
                            &variant.payload,
                        );
                    }
                }
            }
        }
        for state in &m.states {
            for reaction in &state.reactions {
                for pattern in reaction.patterns {
                    let Some(&ty) = replies.get(&pattern.event_key) else {
                        continue;
                    };
                    // Preserve the original whole-value check's population.
                    // The field check also understands inline records.
                    let single = matches!(ty, VariantPayload::Single(_));
                    result.examined += usize::from(single);
                    let fields = match ty {
                        VariantPayload::Single(t) if t.args.is_empty() => {
                            record_fields(types, &t.name)
                        }
                        VariantPayload::Fields(fs) => Some(fs.as_slice()),
                        _ => None,
                    };
                    result.records_examined += usize::from(fields.is_some());
                    let mut flow = Flow::default();
                    flow.decision(
                        &reaction.body,
                        ty,
                        pattern.binding.iter().cloned().collect(),
                    );
                    let Some((saved, used)) = flow.storage(&nodes) else {
                        continue;
                    };
                    let handler = Handler {
                        reply: pattern.event_key.clone(),
                        state: state.source.state_tag.clone(),
                        line: pattern.line,
                        saved,
                    };
                    if used.is_empty() && single {
                        result.rows.push(handler);
                    } else if let Some(fields) = fields {
                        let (read, unused): (Vec<_>, Vec<_>) = fields
                            .iter()
                            .map(|f| f.name.clone())
                            .partition(|name| used.contains(name));
                        if !unused.is_empty() {
                            result.partial.push(PartialRead {
                                handler,
                                read,
                                unused,
                            });
                        }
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
            .map(|r| format!("{{{}}}", r.location()))
            .collect::<Vec<_>>()
            .join(",");
        let partial = self
            .partial
            .iter()
            .map(|r| {
                format!(
                    r#"{{{},"read":[{}],"unused":[{}]}}"#,
                    r.handler.location(),
                    strings(&r.read),
                    strings(&r.unused)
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
        let field_scope = concat!(
            "Top-level fields of partially read reply records and completely unused inline records. ",
            "A read is a source reference on any branch or in any declared view, even if unreachable. ",
            "A possible whole-record use, including passing it to a helper, suppresses the finding. ",
            "The same copy rules and exclusions apply as for onlyCopies."
        );
        format!(
            r#"{{"examined":{},"onlyCopies":[{rows}],"writesInStorageStates":[{writes}],"terminalLiterals":[{views}],"scope":{},"recordsExamined":{},"unusedFields":[{partial}],"fieldScope":{}}}"#,
            self.examined,
            string(scope),
            self.records_examined,
            string(field_scope)
        )
    }
}
