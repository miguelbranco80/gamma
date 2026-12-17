//! Exact copies in checked public views. Export alongside the decision
//! assignments and the control model. No unbounded values enter TLC.
use crate::ast::{Expr, Program, TransitionPayload};
use crate::json::{string, strings};

// Accept only a chain of reads from this lexical binding. Helpers,
// arithmetic, constants and conditional expressions contribute no row.
fn origin(expr: &Expr, binding: &str, path: &mut Vec<String>) -> bool {
    match expr {
        Expr::Ident { name, .. } => name == binding,
        Expr::Field { base, field, .. } if origin(base, binding, path) => {
            path.push(field.clone());
            true
        }
        _ => false,
    }
}

struct Arm<'a> {
    state: &'a str,
    variant: Option<&'a str>,
    binding: &'a str,
    version: &'a str,
}

impl Arm<'_> {
    fn record(&self, expr: &Expr, to: &mut Vec<String>, rows: &mut Vec<String>) {
        match expr {
            Expr::RecordLit { fields, .. } => {
                for (field, body) in fields {
                    to.push(field.clone());
                    self.record(body, to, rows);
                    to.pop();
                }
            }
            Expr::Variant {
                payload: TransitionPayload::Expr(value),
                ..
            } => {
                to.push("value".into());
                self.record(value, to, rows);
                to.pop();
            }
            _ => {
                let mut from = Vec::new();
                if !origin(expr, self.binding, &mut from) {
                    return;
                }
                let variant = self.variant.map_or_else(|| "null".into(), string);
                rows.push(format!(
                    r#"{{"state":{},"variant":{variant},"from":[{}],"view":{},"to":[{}],"line":{}}}"#,
                    string(self.state),
                    strings(&from),
                    string(self.version),
                    strings(to),
                    expr.line()
                ));
            }
        }
    }
}

pub(crate) fn read(p: &Program) -> String {
    let mut rows = Vec::new();
    for view in &p.views {
        for arm in &view.arms {
            let Some(binding) = arm.binding.as_deref() else {
                continue;
            };
            let direct = Arm {
                state: &arm.tag,
                variant: None,
                binding,
                version: &view.name,
            };
            match &arm.value {
                Expr::Match {
                    scrutinee, arms, ..
                } if matches!(&**scrutinee, Expr::Ident { name, .. } if name == binding) => {
                    for case in arms {
                        let Some(inner) = case.binding.as_deref() else {
                            continue;
                        };
                        Arm {
                            variant: Some(&case.tag),
                            binding: inner,
                            ..direct
                        }
                        .record(&case.body, &mut vec![], &mut rows);
                    }
                }
                body => direct.record(body, &mut vec![], &mut rows),
            }
        }
    }
    format!("[{}]", rows.join(","))
}

fn literal(expr: &Expr) -> Option<String> {
    match expr {
        Expr::BoolLit(b, _) => Some(b.to_string()),
        Expr::IntLit(n, _) if n.unsigned_abs() <= 9_007_199_254_740_991 => Some(n.to_string()),
        Expr::StrLit(text, _) => Some(string(text)),
        _ => None,
    }
}

fn saved(expr: &Expr, binding: &str) -> Option<String> {
    let mut parts = vec!["saved".to_owned()];
    origin(expr, binding, &mut parts).then(|| string(&parts.join(".")))
}

// Use the decision-rule vocabulary. The checked right operand is an
// integer literal, ruling out text concatenation. Keep the original
// operation and ordering, including any overflow on a selected branch.
fn numeric(expr: &Expr, binding: &str, test: bool) -> Option<String> {
    let Expr::BinOp { op, lhs, rhs, .. } = expr else {
        return None;
    };
    if !matches!(rhs.as_ref(), Expr::IntLit(..)) {
        return None;
    }
    let op = match (test, op.as_str()) {
        (true, "==") => "=",
        (true, "!=") => "distinct",
        (true, op @ ("<" | "<=" | ">" | ">=")) | (false, op @ ("+" | "-")) => op,
        _ => return None,
    };
    let field = saved(lhs, binding)?;
    let n = literal(rhs)?;
    Some(format!(r#"["{op}",["field",{field},"number"],{n}]"#))
}

// Only two explicit, opposite constructors give a presence condition.
// Unknown branches never stand for None. Direct copies in a conditional
// are local to its Some branch, not unconditional viewCopies.
fn computed(expr: &Expr, binding: &str) -> Option<(&'static str, String)> {
    let (tag, value, present) = match expr {
        Expr::If {
            cond,
            then_expr,
            else_expr,
            ..
        } => {
            let absent = |e: &Expr| matches!(e, Expr::Variant { tag, payload: TransitionPayload::Unit, .. } if tag == "None");
            let guard = numeric(cond, binding, true)?;
            if absent(then_expr) {
                (
                    "Conditional",
                    else_expr.as_ref(),
                    format!(r#"["not",{guard}]"#),
                )
            } else if absent(else_expr) {
                ("Conditional", then_expr.as_ref(), guard)
            } else {
                return None;
            }
        }
        _ => ("Some", expr, String::new()),
    };
    let Expr::Variant {
        tag: name,
        payload: TransitionPayload::Expr(x),
        ..
    } = value
    else {
        return None;
    };
    if name != "Some" {
        return None;
    }
    let mut extra = String::new();
    if !present.is_empty() {
        extra = format!(r#","present":{present}"#);
        if let Some(path) = saved(x, binding) {
            return Some((tag, format!(r#"{extra},"source":{path}"#)));
        }
        if let Some(n) = literal(x) {
            return Some((tag, format!(r#"{extra},"literal":{n}"#)));
        }
    }
    let formula = numeric(x, binding, false)?;
    Some((tag, format!(r#"{extra},"formula":{formula}"#)))
}

pub(crate) fn computed_options(p: &Program) -> String {
    option_rows(p, true)
}

// The control table alone has no build digest. Export the checked
// constructors alongside viewCopies in the source plan. A missing
// constructor is unknown, including for a helper that returns an Option.
pub(crate) fn options(p: &Program) -> String {
    option_rows(p, false)
}

fn option_rows(p: &Program, computed_only: bool) -> String {
    let mut rows = Vec::new();
    for view in &p.views {
        for arm in &view.arms {
            let mut visit = |body: &Expr, variant: Option<&str>| {
                let mut emit = |field: Option<&str>, value: &Expr| {
                    let formula = arm
                        .binding
                        .as_deref()
                        .filter(|_| variant.is_none())
                        .and_then(|name| computed(value, name));
                    let (tag, extra) = if let Some(x) = formula {
                        x
                    } else {
                        let Expr::Variant { tag, payload, .. } = value else {
                            return;
                        };
                        if computed_only {
                            return;
                        }
                        let known = match (tag.as_str(), payload) {
                            ("None", TransitionPayload::Unit) => None,
                            ("Some", TransitionPayload::Expr(x)) => literal(x),
                            _ => return,
                        };
                        (
                            tag.as_str(),
                            known.map_or_else(String::new, |v| format!(r#","literal":{v}"#)),
                        )
                    };
                    let line = value.line();
                    rows.push(format!(
                        r#"{{"view":{},"to":[{}],"state":{},"variant":{},"tag":{},"line":{line}{extra}}}"#,
                        string(&view.name),
                        field.map_or_else(String::new, string),
                        string(&arm.tag),
                        variant.map_or_else(|| "null".into(), string),
                        string(tag)
                    ));
                };
                if let Expr::RecordLit { fields, .. } = body {
                    for (field, value) in fields {
                        emit(Some(field), value);
                    }
                } else {
                    emit(None, body);
                }
            };
            match &arm.value {
                Expr::Match {
                    scrutinee, arms, ..
                } if matches!(&**scrutinee, Expr::Ident { name, .. } if Some(name) == arm.binding.as_ref()) => {
                    for case in arms {
                        visit(&case.body, Some(&case.tag));
                    }
                }
                body => visit(body, None),
            }
        }
    }
    format!("[{}]", rows.join(","))
}

// A literal here is unconditional for this state and public view. A
// conditional can select a literal, but it is not a constant of the state.
// Keep record field paths in source names, as for viewCopies.
pub(crate) fn literals(p: &Program) -> String {
    fn visit(expr: &Expr, state: &str, view: &str, to: &mut Vec<String>, rows: &mut Vec<String>) {
        if let Expr::RecordLit { fields, .. } = expr {
            for (field, body) in fields {
                to.push(field.clone());
                visit(body, state, view, to, rows);
                to.pop();
            }
        }
        let Some(value) = literal(expr) else { return };
        rows.push(format!(
            r#"{{"state":{},"view":{},"to":[{}],"value":{value},"line":{}}}"#,
            string(state),
            string(view),
            strings(to),
            expr.line()
        ));
    }

    let mut rows = Vec::new();
    for view in &p.views {
        for arm in &view.arms {
            visit(&arm.value, &arm.tag, &view.name, &mut vec![], &mut rows);
        }
    }
    format!("[{}]", rows.join(","))
}

// Keep exactly one read from this binding in a chain of checked '+'
// expressions with literal strings. Grouping may vary. Neither a helper
// nor a second read (even of the same field) is a literal.
#[derive(Default)]
struct Text {
    prefix: String,
    from: Option<Vec<String>>,
    suffix: String,
}

impl Text {
    fn part(&mut self, expr: &Expr, binding: &str) -> bool {
        match expr {
            Expr::BinOp { op, lhs, rhs, .. } if op == "+" => {
                self.part(lhs, binding) && self.part(rhs, binding)
            }
            Expr::StrLit(s, _) => {
                if self.from.is_some() {
                    self.suffix.push_str(s);
                } else {
                    self.prefix.push_str(s);
                }
                true
            }
            _ if self.from.is_none() => {
                let mut fields = Vec::new();
                if !origin(expr, binding, &mut fields) {
                    return false;
                }
                self.from = Some(fields);
                true
            }
            _ => false,
        }
    }
}

pub(crate) fn text(p: &Program) -> String {
    fn visit(expr: &Expr, arm: &Arm, to: &mut Vec<String>, rows: &mut Vec<String>) {
        if let Expr::RecordLit { fields, .. } = expr {
            for (field, body) in fields {
                to.push(field.clone());
                visit(body, arm, to, rows);
                to.pop();
            }
            return;
        }
        let mut parts = Text::default();
        if !matches!(expr, Expr::BinOp { .. }) || !parts.part(expr, arm.binding) {
            return;
        }
        if let Some(from) = parts.from {
            rows.push(format!(
                r#"{{"state":{},"view":{},"to":[{}],"line":{},"from":[{}],"prefix":{},"suffix":{}}}"#,
                string(arm.state),
                string(arm.version),
                strings(to),
                expr.line(),
                strings(&from),
                string(&parts.prefix),
                string(&parts.suffix)
            ));
        }
    }

    let mut rows = Vec::new();
    for view in &p.views {
        for arm in &view.arms {
            let Some(binding) = arm.binding.as_deref() else {
                continue;
            };
            let source = Arm {
                state: &arm.tag,
                variant: None,
                binding,
                version: &view.name,
            };
            visit(&arm.value, &source, &mut vec![], &mut rows);
        }
    }
    format!("[{}]", rows.join(","))
}
