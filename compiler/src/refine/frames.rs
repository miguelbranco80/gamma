//! In a lowered task every nonterminal frame is a prefix of the saved
//! bindings (task.rs). Rename by position, including all writes, reads and
//! views. A whole-frame use, shadowing or an unexpected lowering fails closed.
use super::{ensure, Check};
use crate::{ast::*, codegen_ts::to_camel};
use std::collections::{BTreeMap, BTreeSet};

type Names = BTreeMap<String, String>;

pub(super) fn canonicalize(p: &mut Program) -> Check<Vec<String>> {
    let task = p.machine.as_mut().unwrap();
    if !task.is_task {
        return Ok(vec![]);
    }
    let mut slots = Vec::new();
    let mut renamed = Names::new();
    let mut saved = BTreeSet::new();
    for state in &mut p.state_versions[0].states {
        if state.is_terminal || matches!(state.payload, VariantPayload::Unit) {
            continue;
        }
        let VariantPayload::Fields(fields) = &mut state.payload else {
            return Err("Unexpected task frame".into());
        };
        saved.insert(state.tag.clone());
        for (i, f) in fields.iter_mut().enumerate() {
            let slot = format!("gammaProofSlot{i}");
            if i == slots.len() {
                ensure(
                    !matches!(f.name.as_str(), "now" | "self" | "gammaFrame"),
                    "Reserved task binding",
                )?;
                slots.push(f.name.clone());
                renamed.insert(f.name.clone(), slot.clone());
            }
            ensure(slots[i] == f.name, "Inconsistent task frame layout")?;
            f.name = slot;
        }
    }
    let wire: BTreeSet<_> = slots.iter().map(|s| to_camel(s)).collect();
    ensure(wire.len() == slots.len(), "Saved fields overlap on the wire")?;
    if slots.is_empty() {
        return Ok(slots);
    }
    for state in &mut task.handlers {
        let frame = state.binding.as_deref();
        ensure(
            frame.is_some() == saved.contains(&state.state_tag),
            "Unexpected frame binding",
        )?;
        for reaction in &mut state.ons {
            let body = &mut reaction.body;
            let mut locals = Names::new();
            for step in &mut body.stmts {
                let scope = Scope {
                    frame,
                    fields: &renamed,
                    locals: &locals,
                };
                match step {
                    Stmt::Let { name, value, .. } => {
                        scope.expr(value)?;
                        if let Some(next) = renamed.get(name) {
                            locals.insert(name.clone(), next.clone());
                            *name = next.clone();
                        }
                    }
                    Stmt::Send { args, .. } => {
                        for (_, value) in args {
                            scope.expr(value)?;
                        }
                    }
                    _ => return Err("Unexpected task instruction".into()),
                }
            }
            let Transition::Enter { state_tag, payload, .. } = &mut body.tail else {
                return Err("Unexpected task transition".into());
            };
            let scope = Scope {
                frame,
                fields: &renamed,
                locals: &locals,
            };
            if let TransitionPayload::Fields(fields) = payload {
                ensure(saved.contains(state_tag), "Unexpected task frame write")?;
                for (name, _) in fields {
                    *name = renamed.get(name).ok_or("Unknown frame slot")?.clone();
                }
            }
            scope.payload(payload)?;
        }
    }
    for view in &mut p.views {
        for arm in &mut view.arms {
            if saved.contains(&arm.tag) {
                Scope {
                    frame: arm.binding.as_deref(),
                    fields: &renamed,
                    locals: &Names::new(),
                }
                .expr(&mut arm.value)?;
            }
        }
    }
    Ok(slots)
}

struct Scope<'a> {
    frame: Option<&'a str>,
    fields: &'a Names,
    locals: &'a Names,
}

impl Scope<'_> {
    fn payload(&self, payload: &mut TransitionPayload) -> Check<()> {
        match payload {
            TransitionPayload::Unit => {}
            TransitionPayload::Expr(e) => self.expr(e)?,
            TransitionPayload::Fields(fields) => {
                for (_, e) in fields {
                    self.expr(e)?;
                }
            }
        }
        Ok(())
    }

    fn fresh(&self, name: &str) -> Check<()> {
        ensure(
            self.frame != Some(name) && !self.locals.contains_key(name),
            "Shadowed task binding",
        )
    }

    fn expr(&self, e: &mut Expr) -> Check<()> {
        match e {
            Expr::Ident { name, .. } => {
                ensure(self.frame != Some(name), "Whole-frame use may expose private names")?;
                if let Some(new) = self.locals.get(name) {
                    *name = new.clone();
                }
            }
            Expr::Field { base, field, .. } => {
                if matches!(&**base, Expr::Ident { name, .. } if self.frame == Some(name.as_str())) {
                    *field = self.fields.get(field).ok_or("Unknown private field")?.clone();
                } else {
                    self.expr(base)?;
                }
            }
            Expr::RecordLit { fields, .. } | Expr::RecordWith { updates: fields, .. } => {
                for (_, value) in fields {
                    self.expr(value)?;
                }
                if let Expr::RecordWith { base, .. } = e {
                    self.expr(base)?;
                }
            }
            Expr::Variant { payload, .. } => self.payload(payload)?,
            Expr::Match { scrutinee, arms, .. } => {
                self.expr(scrutinee)?;
                for arm in arms {
                    if let Some(name) = &arm.binding {
                        self.fresh(name)?;
                    }
                    self.expr(&mut arm.body)?;
                }
            }
            Expr::Block { lets, tail, .. } => {
                for item in lets {
                    self.fresh(&item.name)?;
                    self.expr(&mut item.value)?;
                }
                self.expr(tail)?;
            }
            Expr::If {
                cond,
                then_expr,
                else_expr,
                ..
            } => {
                self.expr(cond)?;
                self.expr(then_expr)?;
                self.expr(else_expr)?;
            }
            Expr::UnaryOp { expr, .. } => self.expr(expr)?,
            Expr::BinOp { lhs, rhs, .. } => {
                self.expr(lhs)?;
                self.expr(rhs)?;
            }
            Expr::Call { args, .. } => {
                for arg in args {
                    self.expr(arg)?;
                }
            }
            Expr::SendExpr { .. } => return Err("Attempt allocation inside a pure task expression".into()),
            Expr::IntLit(..) | Expr::BoolLit(..) | Expr::StrLit(..) => {}
        }
        Ok(())
    }
}
