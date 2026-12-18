//! Validate the decisions the backends actually receive against the checked syntax.
//! Lowering borrows expressions, parameters and payloads, so we can check the
//! exact occurrence, even for two identical operations on the same source line.
//! Do not use Lower's lookup tables or compare the outputs of two backends.
//! The parser, type checker and the contents of projection annotations remain
//! trusted here. Each backend still has to interpret expressions correctly.
use super::*;
use std::ptr::eq;

fn require(good: bool, line: usize, what: &str) -> Result<()> {
    if good {
        Ok(())
    } else {
        Err(invalid(
            line,
            format!("source {what} disagrees with decision"),
        ))
    }
}

pub(super) fn validate(p: &Program, lowered: Option<&Machine<'_>>) -> Result<()> {
    let (d, m) = match (&p.machine, lowered) {
        (None, None) => return Ok(()),
        (Some(d), Some(m)) => (d, m),
        _ => return Err(invalid(1, "source machine missing or added".into())),
    };
    require(
        eq(m.decl, d) && m.states.len() == d.handlers.len(),
        d.line,
        "machine",
    )?;
    let mut closes = BTreeMap::new();
    block(p, &d.init.body, &m.initial, &mut closes)?;
    for (h, s) in d.handlers.iter().zip(&m.states) {
        require(
            eq(h, s.source) && h.ons.len() == s.reactions.len(),
            h.line,
            "state",
        )?;
        for (o, r) in h.ons.iter().zip(&s.reactions) {
            require(
                eq(o.patterns.as_slice(), r.patterns) && o.line == r.line,
                o.line,
                "event binding",
            )?;
            block(p, &o.body, &r.body, &mut closes)?;
        }
    }
    Ok(())
}

fn refined(p: &Program, name: &str) -> bool {
    std::iter::once(p)
        .chain(&p.imported_modules)
        .flat_map(|s| &s.types)
        .any(|ty| matches!(ty, TypeDecl::Alias { name: n, refinement: Some(_), .. } if n == name))
}

fn steps(
    p: &Program,
    src: &[Stmt],
    ir: &[Step<'_>],
    at: usize,
    closes: &mut BTreeMap<usize, usize>,
) -> Result<()> {
    require(src.len() == ir.len(), at, "step count")?;
    for (s, t) in src.iter().zip(ir) {
        match (s, t) {
            (
                Stmt::Send {
                    external,
                    op,
                    args,
                    line,
                    ..
                },
                Step::Send {
                    key,
                    args: got,
                    line: l,
                    ..
                },
            )
            | (
                Stmt::Emit {
                    external,
                    op,
                    args,
                    line,
                    ..
                },
                Step::Emit {
                    key,
                    args: got,
                    line: l,
                },
            ) => {
                require(
                    l == line && key == &format!("{external}.{op}") && got.len() == args.len(),
                    *line,
                    "operation",
                )?;
                let decl = p
                    .externals
                    .iter()
                    .filter(|e| &e.name == external)
                    .flat_map(|e| &e.ops)
                    .find(|o| match o {
                        ExternalOp::Send { name, .. } | ExternalOp::Emit { name, .. } => name == op,
                    });
                let params = match (decl, s, t) {
                    (
                        Some(ExternalOp::Send {
                            params,
                            readonly,
                            local,
                            ..
                        }),
                        Stmt::Send { bind, .. },
                        Step::Send {
                            readonly: r,
                            local: b,
                            bind: u,
                            ..
                        },
                    ) if readonly == r && local == b && bind.as_deref() == *u => params,
                    (
                        Some(ExternalOp::Emit { params, .. }),
                        Stmt::Emit { .. },
                        Step::Emit { .. },
                    ) => params,
                    _ => {
                        return Err(invalid(
                            *line,
                            "source operation kind or binding differs".into(),
                        ))
                    }
                };
                require(params.len() == args.len(), *line, "arity")?;
                let mut seen = BTreeSet::new();
                for (i, ((label, expr), arg)) in args.iter().zip(got).enumerate() {
                    // Invert the association, using the actual parameter's declaration index.
                    let index = params
                        .iter()
                        .position(|d| eq(d, arg.param))
                        .ok_or_else(|| {
                            invalid(*line, "argument belongs to another declaration".into())
                        })?;
                    let matches = match label {
                        Some(name) => name == &arg.param.name,
                        None => index == args[..i].iter().filter(|(l, _)| l.is_none()).count(),
                    };
                    if !matches || !seen.insert(index) || !eq(expr, arg.value) {
                        let source = label.as_deref().unwrap_or("positional");
                        return Err(invalid(*line, format!(
                            "argument {} ({source}) of {key} disagrees with the decision for parameter {}",
                            i+1, arg.param.name
                        )));
                    }
                    require(
                        arg.refined == refined(p, &arg.param.ty.name),
                        *line,
                        "argument refinement",
                    )?;
                }
            }
            (
                Stmt::Let {
                    name,
                    value,
                    annotation,
                    line,
                },
                Step::Let {
                    name: n,
                    value: v,
                    refinement: r,
                },
            ) => require(
                name == n
                    && eq(value, *v)
                    && annotation
                        .as_ref()
                        .map(|a| a.name.as_str())
                        .filter(|a| refined(p, a))
                        == *r,
                *line,
                "let",
            )?,
            (
                Stmt::Reply {
                    external,
                    op,
                    subject,
                    value,
                    line,
                },
                Step::Reply {
                    key,
                    subject: a,
                    value: b,
                    line: l,
                },
            ) => require(
                l == line && key == &format!("{external}.{op}") && eq(subject, *a) && eq(value, *b),
                *line,
                "reply",
            )?,
            (Stmt::Cancel { attempt_expr, line }, Step::Cancel { attempt, line: l }) => {
                require(l == line && eq(attempt_expr, *attempt), *line, "cancel")?
            }
            (
                Stmt::Close { target, line },
                Step::Close {
                    target: x,
                    line: l,
                    ordinal,
                },
            ) => {
                // Both runtime observations and proofs identify a close by line
                // and position. Count *source* occurrences including both arms.
                let count = closes.entry(*line).or_default();
                *count += 1;
                require(
                    l == line && eq(target, *x) && *ordinal == *count,
                    *line,
                    "close",
                )?;
            }
            (
                Stmt::IfLet {
                    tag,
                    binding,
                    scrutinee,
                    then_stmts,
                    else_stmts,
                    line,
                },
                Step::Borrow {
                    tag: k,
                    binding: b,
                    scrutinee: v,
                    yes,
                    no,
                    line: l,
                },
            ) => {
                require(
                    l == line && tag == k && binding.as_deref() == *b && eq(scrutinee, *v),
                    *line,
                    "if-let",
                )?;
                steps(p, then_stmts, yes, *line, closes)?;
                steps(p, else_stmts, no, *line, closes)?;
            }
            _ => {
                return Err(invalid(
                    at,
                    "source step kind disagrees with decision".into(),
                ))
            }
        }
    }
    Ok(())
}

fn block(
    p: &Program,
    b: &Block,
    d: &Decision<'_>,
    closes: &mut BTreeMap<usize, usize>,
) -> Result<()> {
    steps(p, &b.stmts, &d.steps, b.line, closes)?;
    match (&b.tail, &d.exit) {
        (
            Transition::If {
                cond,
                then_block,
                else_block,
                line,
            },
            Exit::Branch { cond: c, yes, no },
        ) => {
            require(eq(cond, *c), *line, "guard")?;
            block(p, then_block, yes, closes)?;
            block(p, else_block, no, closes)?;
        }
        (
            Transition::Match {
                scrutinee,
                arms,
                line,
            },
            Exit::Case {
                scrutinee: v,
                arms: arms2,
                line: l,
            },
        ) => {
            require(
                l == line && eq(scrutinee, *v) && arms.len() == arms2.len(),
                *line,
                "match",
            )?;
            for (a, r) in arms.iter().zip(arms2) {
                require(
                    a.tag == r.tag && a.binding.as_deref() == r.binding,
                    a.line,
                    "match arm",
                )?;
                block(p, &a.block, &r.body, closes)?;
            }
        }
        (
            Transition::Enter {
                state_tag,
                payload,
                line,
            }
            | Transition::Stay {
                state_tag,
                payload,
                line,
            },
            Exit::Commit {
                target,
                payload: v,
                entered,
                timer,
                line: l,
                ..
            },
        ) => {
            let entry = matches!(b.tail, Transition::Enter { .. });
            let declared = p
                .state_versions
                .iter()
                .filter(|a| a.version == p.version)
                .flat_map(|v| &v.states)
                .any(|s| eq(s, *target));
            require(
                l == line
                    && declared
                    && &target.tag == state_tag
                    && entry == *entered
                    && eq(payload, *v),
                *line,
                "commit",
            )?;
            let wanted = p
                .machine
                .iter()
                .flat_map(|m| &m.handlers)
                .find(|s| entry && &s.state_tag == state_tag)
                .and_then(|s| s.timer.as_ref());
            require(
                match (wanted, *timer) {
                    (None, None) => true,
                    (Some(a), Some(b)) => eq(a, b),
                    _ => false,
                },
                *line,
                "timer",
            )?;
        }
        _ => {
            return Err(invalid(
                b.line,
                "source exit kind disagrees with decision".into(),
            ))
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests;
