//! Recover exact copy relationships for the sample runner directly from
//! checked view expressions. No identities or unbounded values enter TLC.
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

pub(super) fn read(p: &Program) -> String {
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
