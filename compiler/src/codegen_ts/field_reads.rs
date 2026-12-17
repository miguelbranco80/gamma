//! In the private release probe only, keep the object that supplied a
//! request argument. A primitive value cannot identify its source after
//! two handles with equal fields have been serialized.
use super::{emit_expr, local_ident, to_camel, Expr};
use std::collections::{BTreeMap, BTreeSet};

pub(super) const PRELUDE: &str = r#"
type $Read = { holder: object, field: string, line: number };
type $Source = $Read & { argument: string };
export const $recordSites = new WeakMap<object, { resource: string, index: number, line: number }>();
export const $fieldSources = new WeakMap<object, { line: number, fields: $Source[] }>();
function $read<T extends object, K extends keyof T>(holder: T, field: K, line: number) {
  return { source: { holder, field: String(field), line }, value: holder[field] };
}
function $argument<T>(fields: $Source[], argument: string, read: { source?: $Read, value: T }): T {
  if (read.source) fields.push({ argument, ...read.source });
  return read.value;
}
"#;

// The descriptor carries the actual selected value. Never run a condition,
// helper or field access twice. Reusing a local name hides its old source.
#[derive(Clone, Default)]
pub(super) struct Reads {
    pub(super) aliases: BTreeMap<String, String>,
}

impl Reads {
    pub(super) fn project(&self, expr: &Expr, sealed: &BTreeSet<String>) -> Option<String> {
        match expr {
            Expr::Field { base, field, line } => Some(format!(
                "$read({}, {:?}, {line})",
                emit_expr(base, sealed),
                to_camel(field)
            )),
            Expr::Ident { name, .. } if name != "now" => self
                .aliases
                .get(name)
                .map(|r| format!("{{ ...{r}, value: {} }}", local_ident(name))),
            Expr::If {
                cond,
                then_expr,
                else_expr,
                ..
            } => {
                let yes = self.project(then_expr, sealed);
                let no = self.project(else_expr, sealed);
                if yes.is_none() && no.is_none() {
                    return None;
                }
                let plain = |e| format!("{{ value: {} }}", emit_expr(e, sealed));
                Some(format!(
                    "(({}) ? ({}) : ({}))",
                    emit_expr(cond, sealed),
                    yes.unwrap_or_else(|| plain(then_expr)),
                    no.unwrap_or_else(|| plain(else_expr))
                ))
            }
            _ => None,
        }
    }
}
