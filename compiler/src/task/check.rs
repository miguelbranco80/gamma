//! Check the generated declarations while the original task still exists.
//! The next two consumers (code generation and verification) see the same
//! checkpoint machine. Agreement between them cannot catch a lost binding.
//! Recognize the current encoding directly, without generating a second one.
use super::{Action, Task, Wait, FRAME};
use crate::ast::*;
use std::collections::BTreeMap;

fn returned(stmts: &[Stmt], tail: &Transition, expected: &Expr) -> bool {
    stmts.is_empty()
        && matches!(tail,
        Transition::Enter { state_tag, payload: TransitionPayload::Expr(e), .. }
        if state_tag == "Returned" && e.as_ref() == expected)
}

fn starts(stmts: &[Stmt], tail: &Transition, wait: &Wait, frame: &[&FieldDecl]) -> bool {
    let [Stmt::Send {
        external,
        op,
        args,
        bind: None,
        ..
    }] = stmts
    else {
        return false;
    };
    let Transition::Enter {
        state_tag, payload, ..
    } = tail
    else {
        return false;
    };
    if state_tag != &wait.state
        || external != &wait.external
        || op != &wait.op
        || args != &wait.args
    {
        return false;
    }
    match payload {
        TransitionPayload::Unit => frame.is_empty(),
        TransitionPayload::Fields(fs) => {
            !frame.is_empty()
                && fs.len() == frame.len()
                && fs.iter().zip(frame).all(|((slot, expr), old)| {
                    slot == &old.name && matches!(expr, Expr::Ident { name, .. } if name == slot)
                })
        }
        _ => false,
    }
}

fn restores(stmt: &Stmt, slot: &FieldDecl) -> bool {
    matches!(stmt, Stmt::Let { name, annotation: None, value: Expr::Field { base, field, .. }, .. }
        if name == &slot.name && field == name &&
        matches!(base.as_ref(), Expr::Ident { name, .. } if name == FRAME))
}

fn resumes(stmt: &Stmt, binding: &FieldDecl, expected: &Expr) -> bool {
    matches!(stmt, Stmt::Let { name, annotation: Some(ty), value, .. }
        if name == &binding.name && ty == &binding.ty && value == expected)
}

impl Task {
    pub(in crate::parser) fn check_lowering(
        &self,
        version: u32,
        machine: &MachineDecl,
        schema: &StateVersionDecl,
    ) -> Result<(), String> {
        let error = |line, reason: &str| {
            format!(
                "line {line}: compiler error lowering task {} · {reason}",
                self.name
            )
        };
        let mut states: BTreeMap<_, _> =
            schema.states.iter().map(|s| (s.tag.as_str(), s)).collect();
        let mut handlers: BTreeMap<_, _> = machine
            .handlers
            .iter()
            .map(|s| (s.state_tag.as_str(), s))
            .collect();
        if !machine.is_task
            || machine.name != self.name
            || machine.params != self.params
            || machine.service_key != self.key
            || machine.uses != self.uses
            || !machine.init.params.is_empty()
            || schema.version != version
            || states.len() != schema.states.len()
            || handlers.len() != machine.handlers.len()
        {
            return Err(error(self.line, "task interface or duplicate checkpoint"));
        }
        if !states.remove("Returned").is_some_and(|s| {
            s.is_terminal && matches!(&s.payload, VariantPayload::Single(t) if t == &self.result)
        }) {
            return Err(error(self.line, "terminal result type"));
        }
        let init = &machine.init.body;
        if !starts(&init.stmts, &init.tail, &self.waits[0].1, &[]) {
            return Err(error(self.line, "first await"));
        }

        // Read the frame directly from the sequence of source waits.
        // Nested recovery keeps the same result and continuation.
        let slots: Vec<_> = self.waits.iter().map(|(f, _)| f).collect();
        for (i, (binding, first)) in self.waits.iter().enumerate() {
            let prior = &slots[..i];
            let mut pending = vec![first];
            while let Some(wait) = pending.pop() {
                let tag = wait.state.as_str();
                let mismatch = || error(wait.line, &format!("checkpoint {tag}"));
                let state = states.remove(tag).ok_or_else(mismatch)?;
                let h = handlers.remove(tag).ok_or_else(mismatch)?;
                let frame = match &state.payload {
                    VariantPayload::Unit => prior.is_empty(),
                    VariantPayload::Fields(fs) => {
                        !prior.is_empty() && fs.iter().eq(prior.iter().copied())
                    }
                    _ => false,
                };
                if !frame
                    || state.is_terminal
                    || h.binding.as_deref() != (!prior.is_empty()).then_some(FRAME)
                    || h.timer.is_some()
                    || !h.defers.is_empty()
                    || h.ignores != wait.ignores
                    || h.ons.len() != wait.handlers.len()
                {
                    return Err(mismatch());
                }
                for (arm, on) in wait.handlers.iter().zip(&h.ons) {
                    let fail = |why: &str| {
                        error(
                            arm.line,
                            &format!("{tag} on {} · {why}", arm.patterns[0].event_key),
                        )
                    };
                    if arm.patterns != on.patterns {
                        return Err(fail("event or reply binding"));
                    }
                    let Block { stmts, tail, .. } = &on.body;
                    let Some((restore, rest)) = stmts.split_at_checked(i) else {
                        return Err(fail("missing saved fields"));
                    };
                    for (stmt, slot) in restore.iter().zip(prior) {
                        if !restores(stmt, slot) {
                            return Err(fail(&format!("restore {}", slot.name)));
                        }
                    }
                    let correct = match &arm.action {
                        Action::Retry => starts(rest, tail, wait, prior),
                        Action::Recover(next) => {
                            pending.push(next);
                            starts(rest, tail, next, prior)
                        }
                        Action::Return(e) => returned(rest, tail, e),
                        Action::Resume(e) => {
                            let Some((stmt, after)) = rest.split_first() else {
                                return Err(fail("missing typed resume"));
                            };
                            if !resumes(stmt, binding, e) {
                                return Err(fail(&format!("resume {}", binding.name)));
                            }
                            match self.waits.get(i + 1) {
                                Some((_, next)) => starts(after, tail, next, &slots[..=i]),
                                None => returned(after, tail, &self.value),
                            }
                        }
                    };
                    if !correct {
                        return Err(fail("continuation, command, frame or result"));
                    }
                }
            }
        }
        if !states.is_empty() || !handlers.is_empty() {
            return Err(error(self.line, "unexpected checkpoint"));
        }
        Ok(())
    }
}
