//! Project a requested view to literal answers by state. A terminal
//! match can additionally use one stored result constructor. User text
//! never becomes TLA+ source. Only checked identifiers occur there.
use super::{quote_set, Diagnostic, Guard, LeafTransition, Tag};
use crate::ast::{Expr, Program, TransitionPayload, VariantPayload, ViewPath, ViewValue};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Clone, Default)]
pub(crate) struct Views {
    pub answers: BTreeMap<ViewPath, BTreeMap<String, Answer>>,
    pub slot: Option<String>,
    domains: BTreeMap<String, BTreeSet<String>>,
}

#[derive(Clone)]
pub(crate) enum Answer {
    Literal(ViewValue),
    Cases(BTreeMap<String, ViewValue>),
}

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
    enums: &BTreeMap<String, Vec<String>>,
    slots: &mut BTreeMap<String, Vec<String>>,
) -> Result<Views, Vec<Diagnostic>> {
    let mut table = Views::default();
    let mut union = BTreeSet::new();
    for (path, line) in requested {
        let decl = program
            .views
            .iter()
            .find(|v| v.name == path.version)
            .expect("checked view name");
        let values = table.answers.entry(path.clone()).or_default();
        for arm in &decl.arms {
            let field = path.field.as_deref();
            let unsupported = || {
                vec![Diagnostic {
                    code: "E0823",
                    line: *line,
                    message: format!(
                        "cannot project view({}) for `{}` (program line {})",
                        path.label(), arm.tag, arm.line
                    ),
                    help: Some("select a literal String or Bool in each arm, optionally matching a terminal enum directly".into()),
                }]
            };
            let answer = if let Some(v) = literal(&arm.value, field) {
                Answer::Literal(v)
            } else {
                let Expr::Match {
                    scrutinee, arms, ..
                } = &arm.value
                else {
                    return Err(unsupported());
                };
                let Expr::Ident { name, .. } = scrutinee.as_ref() else {
                    return Err(unsupported());
                };
                if arm.binding.as_ref() != Some(name) {
                    return Err(unsupported());
                }
                let state = program
                    .state_versions
                    .iter()
                    .filter(|v| v.version == program.version)
                    .flat_map(|v| &v.states)
                    .find(|s| s.is_terminal && s.tag == arm.tag)
                    .ok_or_else(unsupported)?;
                let VariantPayload::Single(ty) = &state.payload else {
                    return Err(unsupported());
                };
                let cases = enums.get(&ty.name).ok_or_else(unsupported)?;
                let mut answers = BTreeMap::new();
                for a in arms {
                    let v = literal(&a.body, field).ok_or_else(unsupported)?;
                    answers.insert(a.tag.clone(), v);
                }
                if answers.len() != cases.len()
                    || cases.iter().any(|key| !answers.contains_key(key))
                {
                    return Err(unsupported());
                }
                union.extend(cases.iter().cloned());
                table
                    .domains
                    .insert(arm.tag.clone(), cases.iter().cloned().collect());
                Answer::Cases(answers)
            };
            values.insert(arm.tag.clone(), answer);
        }
    }
    if !union.is_empty() {
        let mut key = "viewResult".to_owned();
        while slots.contains_key(&key) {
            key.push('_');
        }
        slots.insert(key.clone(), union.into_iter().collect());
        table.slot = Some(key);
    }
    Ok(table)
}

impl Views {
    // Preserve each possible constructor as a separate outgoing edge.
    // Unprojected choices are disclosed just like ordinary handler guards.
    pub(super) fn commit(
        &self,
        payload: &TransitionPayload,
        leaf: LeafTransition,
        leaves: &mut Vec<LeafTransition>,
    ) -> Result<(), Vec<Diagnostic>> {
        let Some(domain) = self.domains.get(&leaf.next_state) else {
            leaves.push(leaf);
            return Ok(());
        };
        let unsupported = |line| {
            vec![Diagnostic {
                code: "E0823",
                line,
                message: format!(
                    "unknown returned variant for the view of `{}`",
                    leaf.next_state
                ),
                help: Some("give each return path an explicit enum constructor".into()),
            }]
        };
        let TransitionPayload::Expr(expr) = payload else {
            return Err(unsupported(leaf.line));
        };
        let mut remaining = vec![(&**expr, vec![], vec![])];
        while let Some((value, mut guards, mut path)) = remaining.pop() {
            match value {
                Expr::Variant { tag, .. } if domain.contains(tag) => {
                    let mut selected = leaf.clone();
                    selected.facts.guards.extend(guards);
                    selected.facts.result = path;
                    selected
                        .enum_updates
                        .insert(self.slot.clone().unwrap(), Tag::Literal(tag.clone()));
                    leaves.push(selected);
                }
                Expr::If {
                    cond,
                    then_expr,
                    else_expr,
                    ..
                } => {
                    if let super::values::Value::Flag(b) = leaf.facts.vars.eval(cond) {
                        path.push(usize::from(!b));
                        remaining.push((if b { then_expr } else { else_expr }, guards, path));
                    } else {
                        guards.push(Guard::Open(cond.line()));
                        let mut other = path.clone();
                        other.push(1);
                        path.push(0);
                        remaining.push((else_expr, guards.clone(), other));
                        remaining.push((then_expr, guards, path));
                    }
                }
                _ => return Err(unsupported(value.line())),
            }
        }
        Ok(())
    }
}

pub(super) fn predicate(views: &Views, path: &ViewPath, value: &ViewValue) -> String {
    let mut tags = vec![];
    let mut clauses = vec![];
    for (state, answer) in &views.answers[path] {
        match answer {
            Answer::Literal(v) if v == value => tags.push(state.clone()),
            Answer::Cases(cases) => {
                let matches: Vec<_> = cases
                    .iter()
                    .filter(|(_, v)| *v == value)
                    .map(|(tag, _)| tag.clone())
                    .collect();
                if !matches.is_empty() {
                    let slot = views.slot.as_ref().unwrap();
                    clauses.push(format!(
                        "(state = \"{state}\" /\\ slot_{slot} \\in {{{}}})",
                        quote_set(&matches)
                    ));
                }
            }
            _ => {}
        }
    }
    if !tags.is_empty() || clauses.is_empty() {
        clauses.push(format!("(state \\in {{{}}})", quote_set(&tags)));
    }
    if clauses.len() == 1 {
        clauses.remove(0)
    } else {
        format!("({})", clauses.join(" \\/ "))
    }
}
