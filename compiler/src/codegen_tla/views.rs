//! Project a requested view to literal answers by state. A terminal
//! match can additionally use one stored result constructor. User text
//! never becomes TLA+ source. Only checked identifiers occur there.
use super::{quote_set, Diagnostic, Guard, LeafTransition, Tag};
use crate::ast::{
    Expr, Program, TransitionPayload, TypeDecl, VariantPayload, ViewArm, ViewPath, ViewValue,
};
use crate::decision::{Decision, Exit, Machine};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Clone, Default)]
pub(crate) struct Views {
    pub answers: BTreeMap<ViewPath, BTreeMap<String, Answer>>,
    pub slot: Option<String>,
    pub automatic: bool,
    domains: BTreeMap<String, BTreeSet<String>>,
}

#[derive(Clone)]
pub(crate) enum Answer {
    Literal(ViewValue),
    Cases(BTreeMap<String, ViewValue>),
}

fn literal(expr: &Expr, field: Option<&str>, constructor: bool) -> Option<ViewValue> {
    let e = match (expr, field) {
        (value, None) => value,
        (Expr::RecordLit { fields, .. }, Some(f)) => &fields.iter().find(|(k, _)| k == f)?.1,
        _ => return None,
    };
    if constructor {
        return match e {
            Expr::Variant { tag, .. } => Some(ViewValue::Text(tag.clone())),
            _ => None,
        };
    }
    match e {
        Expr::StrLit(s, _) => Some(ViewValue::Text(s.clone())),
        Expr::BoolLit(b, _) => Some(ViewValue::Flag(*b)),
        _ => None,
    }
}

fn project(
    p: &Program,
    arm: &ViewArm,
    field: Option<&str>,
    constructor: bool,
    enums: &BTreeMap<String, Vec<String>>,
) -> Option<Answer> {
    if let Some(v) = literal(&arm.value, field, constructor) {
        return Some(Answer::Literal(v));
    }
    let Expr::Match {
        scrutinee, arms, ..
    } = &arm.value
    else {
        return None;
    };
    let Expr::Ident { name, .. } = scrutinee.as_ref() else {
        return None;
    };
    if arm.binding.as_ref() != Some(name) {
        return None;
    }
    let state = p
        .state_versions
        .iter()
        .filter(|v| v.version == p.version)
        .flat_map(|v| &v.states)
        .find(|s| s.is_terminal && s.tag == arm.tag)?;
    let VariantPayload::Single(ty) = &state.payload else {
        return None;
    };
    let cases = enums.get(&ty.name)?;
    let mut answers = BTreeMap::new();
    for a in arms {
        answers.insert(a.tag.clone(), literal(&a.body, field, constructor)?);
    }
    if answers.len() != cases.len() || cases.iter().any(|key| !answers.contains_key(key)) {
        return None;
    }
    Some(Answer::Cases(answers))
}

// Automatic review may use part of a view. Declared properties still need
// a total projection. In particular an opaque result on *one* path into a
// terminal disables constructor-based observations for that whole terminal.
fn opaque_targets(machine: &Machine) -> BTreeSet<String> {
    fn explicit(e: &Expr) -> bool {
        match e {
            Expr::Variant { .. } => true,
            Expr::If {
                then_expr,
                else_expr,
                ..
            } => explicit(then_expr) && explicit(else_expr),
            _ => false,
        }
    }
    fn visit(body: &Decision, targets: &mut BTreeSet<String>) {
        match &body.exit {
            Exit::Commit {
                target, payload, ..
            } => {
                if target.is_terminal
                    && !matches!(payload, TransitionPayload::Expr(e) if explicit(e))
                {
                    targets.insert(target.tag.clone());
                }
            }
            Exit::Branch { yes, no, .. } => {
                visit(yes, targets);
                visit(no, targets);
            }
            Exit::Case { arms, .. } => {
                for arm in arms {
                    visit(&arm.body, targets);
                }
            }
        }
    }
    let mut targets = BTreeSet::new();
    visit(&machine.initial, &mut targets);
    for reaction in machine.states.iter().flat_map(|s| &s.reactions) {
        visit(&reaction.body, &mut targets);
    }
    targets
}

// Inventory all top-level paths, including unprojectable answers. A row
// with no entry for a state explicitly leaves that observation unknown.
pub(super) fn automatic(p: &Program) -> BTreeMap<ViewPath, usize> {
    let mut paths = BTreeMap::new();
    let types: BTreeMap<_, _> = p
        .imported_modules
        .iter()
        .chain([p])
        .flat_map(|m| &m.types)
        .map(|d| match d {
            TypeDecl::Alias { name, .. }
            | TypeDecl::Record { name, .. }
            | TypeDecl::Enum { name, .. } => (name, d),
        })
        .collect();
    for view in &p.views {
        let mut name = &view.result.name;
        let mut seen = BTreeSet::new();
        while seen.insert(name) {
            let Some(TypeDecl::Alias { base, .. }) = types.get(name) else {
                break;
            };
            name = &base.name;
        }
        let mut path = |field| {
            paths.insert(
                ViewPath {
                    version: view.name.clone(),
                    field,
                },
                view.line,
            );
        };
        match types.get(name) {
            Some(TypeDecl::Record { fields, .. }) if !fields.is_empty() => {
                for field in fields {
                    path(Some(field.name.clone()));
                }
            }
            _ => path(None),
        }
    }
    paths
}

fn unsupported(path: &ViewPath, arm: &ViewArm, line: usize) -> Diagnostic {
    Diagnostic {
        code: "E0823", line,
        message: format!("cannot project view({}) for `{}` (program line {})", path.label(), arm.tag, arm.line),
        help: Some("select a literal String or Bool in each arm, optionally matching a terminal enum directly".into()),
    }
}

pub(super) fn read(
    program: &Program,
    requested: &BTreeMap<ViewPath, usize>,
    enums: &BTreeMap<String, Vec<String>>,
    slots: &mut BTreeMap<String, Vec<String>>,
    automatic: Option<&Machine>,
) -> Result<Views, Vec<Diagnostic>> {
    let mut table = Views {
        automatic: automatic.is_some(),
        ..Views::default()
    };
    let omitted = automatic
        .filter(|_| !requested.is_empty())
        .map(opaque_targets)
        .unwrap_or_default();
    let mut union = BTreeSet::new();
    for (path, line) in requested {
        let decl = program
            .views
            .iter()
            .find(|v| v.name == path.version)
            .expect("checked view name");
        // A visible constructor is independent of the value inside it.
        // Keep the whole field open, and report a separate wire path
        // such as v1.receipt.tag only for automatic sampling.
        for constructor in [false, true] {
            if constructor && !table.automatic {
                continue;
            }
            let mut values = BTreeMap::new();
            for arm in &decl.arms {
                let Some(answer) = project(program, arm, path.field.as_deref(), constructor, enums)
                else {
                    if table.automatic {
                        continue;
                    }
                    return Err(vec![unsupported(path, arm, *line)]);
                };
                if let Answer::Cases(cases) = &answer {
                    if omitted.contains(&arm.tag) {
                        continue;
                    }
                    union.extend(cases.keys().cloned());
                    table
                        .domains
                        .insert(arm.tag.clone(), cases.keys().cloned().collect());
                }
                values.insert(arm.tag.clone(), answer);
            }
            if constructor && values.is_empty() {
                continue;
            }
            let mut output = path.clone();
            if constructor {
                output.field = Some(
                    path.field
                        .as_ref()
                        .map_or_else(|| "tag".into(), |k| format!("{k}.tag")),
                );
            }
            table.answers.insert(output, values);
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
                    let condition = leaf.facts.vars.eval(cond);
                    if let super::values::Value::Flag(b) = condition {
                        path.push(usize::from(!b));
                        remaining.push((if b { then_expr } else { else_expr }, guards, path));
                    } else {
                        let (yes, no) = if let (true, super::values::Value::Bit(t)) =
                            (self.automatic, condition)
                        {
                            (
                                Guard::Boolean(t.clone(), true, cond.line()),
                                Guard::Boolean(t, false, cond.line()),
                            )
                        } else {
                            (Guard::Open(cond.line()), Guard::Open(cond.line()))
                        };
                        let mut other = path.clone();
                        other.push(1);
                        path.push(0);
                        let mut alternate = guards.clone();
                        alternate.push(no);
                        guards.push(yes);
                        remaining.push((else_expr, alternate, other));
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
