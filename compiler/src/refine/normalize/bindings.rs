//! The name bound to state.value is local to a handler. Rename only its
//! lexical reads, never field names, task slots, view or migration binders.
use super::Rules;
use crate::ast::*;

// '$' cannot occur in a Gamma identifier. The emitter keeps local names
// distinct and prefixes them with 'g$', so neither side can capture this.
const FRESH: &str = "$state";

pub(super) fn align(machine: &mut MachineDecl, other: &MachineDecl, rules: &mut Rules) {
    for (state, peer) in machine.handlers.iter_mut().zip(&other.handlers) {
        if state.state_tag != peer.state_tag || state.binding == peer.binding || peer.binding.is_none() {
            continue;
        }
        let Some(name) = &mut state.binding else { continue };
        let rename = Rename(name);
        for on in &mut state.ons {
            if !on.patterns.iter().any(|p| rename.shadowed(&p.binding)) {
                rename.block(&mut on.body);
            }
        }
        *name = FRESH.into();
        rules.insert("a local state binding");
    }
}

struct Rename<'a>(&'a str);

impl Rename<'_> {
    fn shadowed(&self, binding: &Option<String>) -> bool {
        binding.as_deref() == Some(self.0)
    }

    fn block(&self, block: &mut Block) {
        if !self.statements(&mut block.stmts) {
            return;
        }
        match &mut block.tail {
            Transition::Enter { payload, .. } | Transition::Stay { payload, .. } => self.payload(payload),
            Transition::If {
                cond,
                then_block,
                else_block,
                ..
            } => {
                self.expr(cond);
                self.block(then_block);
                self.block(else_block);
            }
            Transition::Match { scrutinee, arms, .. } => {
                self.expr(scrutinee);
                for arm in arms {
                    if !self.shadowed(&arm.binding) {
                        self.block(&mut arm.block);
                    }
                }
            }
        }
    }

    // Return whether the state binding remains in scope. A let initializer
    // and send arguments see the old name. A borrow shadows only its arm.
    fn statements(&self, steps: &mut [Stmt]) -> bool {
        for step in steps {
            match step {
                Stmt::Let { value, .. } => self.expr(value),
                Stmt::Send { args, .. } | Stmt::Emit { args, .. } => self.fields(args),
                Stmt::Reply { subject, value, .. } => {
                    self.expr(subject);
                    self.expr(value);
                }
                Stmt::Cancel { attempt_expr, .. } => self.expr(attempt_expr),
                Stmt::Close { target, .. } => self.expr(target),
                Stmt::IfLet {
                    binding,
                    scrutinee,
                    then_stmts,
                    else_stmts,
                    ..
                } => {
                    self.expr(scrutinee);
                    if !self.shadowed(binding) {
                        self.statements(then_stmts);
                    }
                    self.statements(else_stmts);
                }
            }
            if matches!(step, Stmt::Let { name, .. } | Stmt::Send { bind: Some(name), .. } if name == self.0)
            {
                return false;
            }
        }
        true
    }

    fn fields<K>(&self, fields: &mut [(K, Expr)]) {
        for (_, value) in fields {
            self.expr(value);
        }
    }

    fn payload(&self, payload: &mut TransitionPayload) {
        match payload {
            TransitionPayload::Unit => (),
            TransitionPayload::Expr(e) => self.expr(e),
            TransitionPayload::Fields(fields) => self.fields(fields),
        }
    }

    fn expr(&self, e: &mut Expr) {
        match e {
            Expr::Ident { name, .. } => {
                if name == self.0 {
                    *name = FRESH.into();
                }
            }
            Expr::Field { base, .. } | Expr::UnaryOp { expr: base, .. } => self.expr(base),
            Expr::RecordLit { fields, .. } => self.fields(fields),
            Expr::RecordWith { base, updates, .. } => {
                self.expr(base);
                self.fields(updates);
            }
            Expr::Variant { payload, .. } => self.payload(payload),
            Expr::Match { scrutinee, arms, .. } => {
                self.expr(scrutinee);
                for arm in arms {
                    if !self.shadowed(&arm.binding) {
                        self.expr(&mut arm.body);
                    }
                }
            }
            Expr::Block { lets, tail, .. } => {
                for item in lets {
                    self.expr(&mut item.value);
                    if item.name == self.0 {
                        return;
                    }
                }
                self.expr(tail);
            }
            Expr::If {
                cond,
                then_expr,
                else_expr,
                ..
            } => {
                self.expr(cond);
                self.expr(then_expr);
                self.expr(else_expr);
            }
            Expr::BinOp { lhs, rhs, .. } => {
                self.expr(lhs);
                self.expr(rhs);
            }
            Expr::Call { args, .. } => args.iter_mut().for_each(|arg| self.expr(arg)),
            Expr::SendExpr { args, .. } => self.fields(args),
            Expr::IntLit(..) | Expr::BoolLit(..) | Expr::StrLit(..) => (),
        }
    }
}
