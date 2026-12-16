//! Human view of the actual lowered decisions, independent of either backend.
use crate::ast::{Expr, TypeRef};
use crate::decision::{Argument, Decision, Exit, Machine, Step};
use crate::projection::Tag;
use std::fmt::Write;

fn ty(t: &TypeRef) -> String {
    if t.args.is_empty() {
        t.name.clone()
    } else {
        format!(
            "{}<{}>",
            t.name,
            t.args.iter().map(ty).collect::<Vec<_>>().join(", ")
        )
    }
}

fn args(values: &[Argument]) -> String {
    values
        .iter()
        .map(|a| format!("{}: {}", a.param.name, ty(&a.param.ty)))
        .collect::<Vec<_>>()
        .join(", ")
}

fn subject(expr: &Expr) -> String {
    match expr {
        Expr::Ident { name, .. } => name.clone(),
        Expr::Field { base, field, .. } => format!("{}.{field}", subject(base)),
        Expr::Call { callee, .. } => format!("{callee}(…)"),
        Expr::BinOp { lhs, op, rhs, .. } => format!("({} {op} {})", subject(lhs), subject(rhs)),
        Expr::IntLit(n, _) => n.to_string(),
        Expr::BoolLit(b, _) => b.to_string(),
        _ => format!("<expression at L{}>", expr.line()),
    }
}

fn steps(out: &mut String, list: &[Step], pad: &str) {
    for step in list {
        let (line, text) = match step {
            Step::Let { name, value, .. } => (value.line(), format!("let {name}")),
            Step::Emit {
                key,
                args: values,
                line,
            } => (*line, format!("emit {key}({})", args(values))),
            Step::Reply {
                key,
                subject: item,
                value,
                line,
            } => (
                *line,
                format!("reply {key}({}, {})", subject(item), subject(value)),
            ),
            Step::Send {
                key,
                args: values,
                line,
                local: true,
                ..
            } => (*line, format!("call {key}({})", args(values))),
            Step::Send {
                key,
                args: values,
                line,
                readonly,
                ..
            } => {
                let mode = if *readonly { "readonly " } else { "" };
                (*line, format!("send {mode}{key}({})", args(values)))
            }
            Step::Cancel { attempt, line } => (*line, format!("cancel {}", subject(attempt))),
            Step::Close { target, line, .. } => (*line, format!("close {}", subject(target))),
            Step::Borrow {
                tag,
                scrutinee,
                yes,
                no,
                line,
                ..
            } => {
                writeln!(out, "{pad}L{line} if {} is {tag}", subject(scrutinee)).unwrap();
                steps(out, yes, &format!("{pad}  "));
                if !no.is_empty() {
                    writeln!(out, "{pad}else").unwrap();
                    steps(out, no, &format!("{pad}  "));
                }
                continue;
            }
        };
        writeln!(out, "{pad}L{line} {text}").unwrap();
    }
}

fn decision(out: &mut String, d: &Decision, pad: &str) {
    steps(out, &d.steps, pad);
    match &d.exit {
        Exit::Commit {
            target,
            entered,
            timer,
            tags,
            obligations,
            line,
            ..
        } => {
            let mode = if *entered { "enter" } else { "stay" };
            write!(out, "{pad}L{line} {mode} {}", target.tag).unwrap();
            for (key, live) in obligations {
                let tag = if *live { "Some" } else { "None" };
                write!(out, " {key}={tag}").unwrap();
            }
            for (key, value) in tags {
                match value {
                    Tag::Literal(name) => write!(out, " {key}={name}").unwrap(),
                    Tag::Saved(name) => write!(out, " {key}=old.{name}").unwrap(),
                }
            }
            if let Some(t) = timer {
                write!(out, " + timer {} ({} ms)", t.event_name, t.duration_ms).unwrap();
            }
            if target.is_terminal {
                out.push_str(" (terminal)");
            }
            out.push('\n');
        }
        Exit::Branch { cond, yes, no } => {
            writeln!(out, "{pad}L{} if {}", cond.line(), subject(cond)).unwrap();
            decision(out, yes, &format!("{pad}  "));
            writeln!(out, "{pad}else").unwrap();
            decision(out, no, &format!("{pad}  "));
        }
        Exit::Case {
            scrutinee,
            arms,
            line,
        } => {
            writeln!(out, "{pad}L{line} match {}", subject(scrutinee)).unwrap();
            for arm in arms {
                let binding = arm.binding.map(|b| format!("({b})")).unwrap_or_default();
                writeln!(out, "{pad}  {}{binding}", arm.tag).unwrap();
                decision(out, &arm.body, &format!("{pad}    "));
            }
        }
    }
}

pub fn explain(machine: &Machine, state: Option<&str>) -> Result<String, String> {
    let mut out = String::new();
    if machine.decl.is_task {
        writeln!(out, "task {}  (durable waits)", machine.decl.name).unwrap();
    }
    let header_len = out.len();
    if state.is_none() {
        writeln!(out, "L{} init", machine.decl.init.line).unwrap();
        decision(&mut out, &machine.initial, "  ");
    }
    for s in &machine.states {
        let from = s.source;
        if state.is_some_and(|tag| from.state_tag != tag) {
            continue;
        }
        writeln!(out, "L{} state {}", from.line, from.state_tag).unwrap();
        for (ev, line) in &from.defers {
            writeln!(out, "  L{line} defer {ev}").unwrap()
        }
        for (ev, line) in &from.ignores {
            writeln!(out, "  L{line} ignore {ev}").unwrap()
        }
        for handler in &s.reactions {
            let events = handler
                .patterns
                .iter()
                .map(|p| p.event_key.as_str())
                .collect::<Vec<_>>()
                .join(" | ");
            writeln!(out, "  L{} on {events}", handler.line).unwrap();
            decision(&mut out, &handler.body, "    ");
        }
    }
    if out.len() == header_len {
        return Err(format!(
            "no handler block for state `{}`",
            state.unwrap_or_default()
        ));
    }
    Ok(out)
}
