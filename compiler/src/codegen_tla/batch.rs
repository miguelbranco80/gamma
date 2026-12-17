//! A single ordered queue with unit replies. A stay removes the chosen
//! attempt, then appends at most one. Entry replaces the entire queue.
//! No restriction is inferred from a sampled launch or a data guard.
use super::Route;
use crate::ast::*;
use std::collections::BTreeSet;

fn copy(expr: &Expr) -> bool {
    match expr {
        Expr::Ident { name, .. } => name != "now",
        Expr::Field { base, .. } => copy(base),
        Expr::RecordLit { fields, .. } => fields.iter().all(|(_, e)| copy(e)),
        Expr::IntLit(..) | Expr::BoolLit(..) | Expr::StrLit(..) => true,
        _ => false,
    }
}

fn decision(
    block: &Block,
    from: Option<&str>,
    event: Option<&str>,
    routes: &[Route],
    operation: &str,
    terminals: &BTreeSet<&str>,
) -> Option<usize> {
    let mut sends = 0;
    for stmt in &block.stmts {
        match stmt {
            Stmt::Let { value, .. } if copy(value) => {}
            Stmt::Close { target, .. } if copy(target) => {}
            Stmt::Send {
                bind: None,
                external,
                op,
                args,
                ..
            } if format!("{external}.{op}") == operation && args.iter().all(|(_, e)| copy(e)) => {
                sends += 1
            }
            _ => return None,
        }
    }
    let (entered, tag, payload) = match &block.tail {
        Transition::Enter {
            state_tag, payload, ..
        } if sends <= 4 => (true, state_tag, payload),
        Transition::Stay {
            state_tag, payload, ..
        } if sends <= 1 && from == Some(state_tag) => (false, state_tag, payload),
        _ => return None,
    };
    match payload {
        TransitionPayload::Unit => {}
        TransitionPayload::Expr(e) if copy(e) => {}
        TransitionPayload::Fields(fs) if fs.iter().all(|(_, e)| copy(e)) => {}
        _ => return None,
    }
    if terminals.contains(tag.as_str()) && sends != 0 {
        return None;
    }
    let mut selected = routes.iter().filter(|r| {
        r.from.as_deref() == from && event.is_none_or(|e| r.events.iter().any(|x| x == e))
    });
    let (Some(r), None) = (selected.next(), selected.next()) else {
        return None;
    };
    (r.entered == entered
        && &r.to == tag
        && r.guards.is_empty()
        && r.sends.len() == sends
        && r.sends.iter().all(|s| s == operation))
    .then_some(sends)
}

pub(super) fn capacity(p: &Program, routes: &[Route]) -> Option<usize> {
    let m = p.machine.as_ref()?;
    if m.is_task
        || m.service_key.is_some()
        || !p.events.is_empty()
        || !p.imports.is_empty()
        || p.contract.is_some()
        || !p.functions.is_empty()
        || p.state_versions.len() != 1
    {
        return None;
    }
    let [ext] = &p.externals[..] else {
        return None;
    };
    let [ExternalOp::Send {
        local: false,
        readonly: false,
        name,
        params,
        replies,
        ..
    }] = &ext.ops[..]
    else {
        return None;
    };
    if name.contains('.')
        || params.iter().any(|a| a.name == "safe_until")
        || replies.iter().any(|r| {
            r.closes_key.is_some()
                || !matches!(r.payload, VariantPayload::Unit)
                || r.tag == "Expired"
        })
        || !["TimedOut", "UncertainCrash"]
            .iter()
            .all(|t| replies.iter().any(|r| r.tag == *t))
    {
        return None;
    }
    let operation = format!("{}.{name}", ext.name);
    let events: BTreeSet<_> = replies
        .iter()
        .map(|r| format!("{operation}::{}", r.tag))
        .collect();
    let terminals = p.state_versions[0]
        .states
        .iter()
        .filter(|s| s.is_terminal)
        .map(|s| s.tag.as_str())
        .collect();
    let mut limit = decision(&m.init.body, None, None, routes, &operation, &terminals)?;
    if limit < 2 {
        return None;
    }
    for state in &m.handlers {
        if state.timer.is_some() || !state.defers.is_empty() {
            return None;
        }
        let mut expected = events.clone();
        for (event, _) in &state.ignores {
            if !expected.remove(event) {
                return None;
            }
        }
        for h in &state.ons {
            for e in &h.patterns {
                if e.binding.is_some() || !expected.remove(&e.event_key) {
                    return None;
                }
                limit = limit.max(decision(
                    &h.body,
                    Some(&state.state_tag),
                    Some(&e.event_key),
                    routes,
                    &operation,
                    &terminals,
                )?);
            }
        }
        if !expected.is_empty() {
            return None;
        }
    }
    Some(limit)
}
