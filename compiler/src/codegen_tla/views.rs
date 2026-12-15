//! A public view comparison can label states without adding model state.
//! Include only projections that the contract actually reads. User strings
//! never become TLA+ source. Only checked state identifiers occur there.
use super::{quote_set, Diagnostic};
use crate::ast::{Expr, Program, ViewPath, ViewValue};
use std::collections::BTreeMap;

pub(crate) type Views = BTreeMap<ViewPath, BTreeMap<String, ViewValue>>;

fn literal(expr: &Expr, field: Option<&str>) -> Option<ViewValue> {
    let e = match (expr, field) {
        (value, None) => value,
        (Expr::RecordLit { fields, .. }, Some(f)) => &fields.iter().find(|(k, _)| k == f)?.1,
        _ => return None,
    };
    match e {
        Expr::StrLit(s, _) => Some(ViewValue::Text(s.clone())),
        Expr::BoolLit(b, _) => Some(ViewValue::Flag(*b)),
        _ => None,
    }
}

pub(super) fn read(
    program: &Program,
    requested: &BTreeMap<ViewPath, usize>,
) -> Result<Views, Vec<Diagnostic>> {
    let mut table = Views::new();
    for (path, line) in requested {
        let decl = program
            .views
            .iter()
            .find(|v| v.name == path.version)
            .expect("checked view name");
        let values = table.entry(path.clone()).or_default();
        for arm in &decl.arms {
            let Some(value) = literal(&arm.value, path.field.as_deref()) else {
                return Err(vec![Diagnostic {
                    code: "E0823",
                    line: *line,
                    message: format!("view({}) is not a literal for `{}` (program line {})", path.label(), arm.tag, arm.line),
                    help: Some("select a String or Bool that each view arm sets directly, or check the actual output in an execution test".into()),
                }]);
            };
            values.insert(arm.tag.clone(), value);
        }
    }
    Ok(table)
}

pub(super) fn predicate(views: &Views, path: &ViewPath, value: &ViewValue) -> String {
    let tags: Vec<_> = views[path]
        .iter()
        .filter(|(_, v)| *v == value)
        .map(|(tag, _)| tag.clone())
        .collect();
    format!("(state \\in {{{}}})", quote_set(&tags))
}
