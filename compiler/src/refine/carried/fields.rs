//! A record can mix immutable machine parameters with event data.
//! Follow one primitive field backwards through every whole copy, stay
//! and partial update. These are candidates only. The driver must prove
//! each equality inductive on both ORIGINAL programs before accepting
//! the comparison of the two fully rechecked copies.
use super::{emitted, to_camel, writers, Common, Source, Writers};
use crate::{ast::*, json};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Clone, Eq, PartialEq, Ord, PartialOrd)]
struct Alias {
    state: String,
    field: String,
    parameter: String,
    ty: String,
    states: Vec<String>,
}

impl Alias {
    fn label(&self) -> String {
        format!(
            "{}.{} = start.{} on fresh instances",
            self.state, self.field, self.parameter
        )
    }

    fn query(&self, side: &str) -> String {
        format!(
            r#"{{"kind":"launch-field","side":{},"label":{},"state":{},"field":{},"parameter":{},"type":{},"states":[{}]}}"#,
            json::string(side),
            json::string(&format!("{side} · {}", self.label())),
            json::string(&self.state),
            json::string(&format!("saved.{}", self.field)),
            json::string(&format!("start.{}", self.parameter)),
            json::string(&self.ty),
            json::strings(&self.states)
        )
    }
}

fn record<'a>(p: &'a Program, tag: &str) -> Option<(&'a str, &'a [FieldDecl])> {
    let state = p.state_versions[0].states.iter().find(|s| s.tag == tag)?;
    let VariantPayload::Single(ty) = &state.payload else {
        return None;
    };
    if !ty.args.is_empty() {
        return None;
    }
    let fields = p.types.iter().find_map(|t| match t {
        TypeDecl::Record {
            name,
            fields,
            is_linear: false,
            is_sealed: false,
            ..
        } if name == &ty.name => Some(fields.as_slice()),
        _ => None,
    })?;
    let mut keys = BTreeSet::new();
    fields
        .iter()
        .all(|f| keys.insert(to_camel(&f.name)))
        .then_some((&ty.name, fields))
}

// Do not guess the meaning of a helper call or use the type of a
// binding to infer its value. A changed neighboring field is harmless
// only if the actual base is the previous state's saved record.
fn origin(p: &Program, writes: &Writers, tag: &str, field: &FieldDecl) -> Option<Alias> {
    let ty = &field.ty;
    if !ty.args.is_empty()
        || !matches!(
            ty.name.as_str(),
            "String" | "Int" | "Nat" | "Bool" | "Duration" | "Instant"
        )
    {
        return None;
    }
    let machine = p.machine.as_ref()?;
    let (kind, declared) = record(p, tag)?;
    let mut pending = vec![tag];
    let mut seen = BTreeSet::new();
    let mut parameter = None;
    while let Some(state) = pending.pop() {
        if !seen.insert(state) {
            continue;
        }
        if record(p, state)?.0 != kind {
            return None;
        }
        for source in writes.get(state)? {
            let (value, prior) = match *source {
                Source::State(from) => {
                    pending.push(from);
                    continue;
                }
                Source::Mixed(e, from) => (e, from),
                Source::Constructor(e) => (e, None),
                _ => return None,
            };
            let members = match value {
                Expr::RecordLit {
                    type_name, fields, ..
                } if type_name == kind && fields.len() == declared.len() => fields,
                Expr::RecordWith { updates, .. } => updates,
                _ => return None,
            };
            let mut values = members.iter().filter(|(name, _)| *name == field.name);
            match (values.next(), values.next()) {
                (None, None) if matches!(value, Expr::RecordWith { .. }) => pending.push(prior?),
                (Some((_, Expr::Ident { name, .. })), None) => {
                    if parameter.replace(name).is_some_and(|old| old != name) {
                        return None;
                    }
                }
                (
                    Some((
                        _,
                        Expr::Field {
                            base, field: key, ..
                        },
                    )),
                    None,
                ) if *key == field.name => {
                    let from = prior?;
                    let handler = machine.handlers.iter().find(|h| h.state_tag == from)?;
                    if !matches!(&**base, Expr::Ident { name, .. } if Some(name) == handler.binding.as_ref())
                    {
                        return None;
                    }
                    pending.push(from);
                }
                _ => return None,
            }
        }
    }
    // A pure cycle supplies no origin. The common scope walk in writers
    // forbids shadowing a parameter or the state binding in any block.
    let name = parameter?;
    let arg = machine.params.iter().find(|f| f.name == *name)?;
    (arg.ty.name == ty.name && arg.ty.args.is_empty()).then(|| Alias {
        state: tag.to_owned(),
        field: field.name.clone(),
        parameter: name.clone(),
        ty: ty.name.clone(),
        states: seen.into_iter().map(str::to_owned).collect(),
    })
}

struct Reads<'a> {
    binding: &'a str,
    aliases: BTreeMap<String, Alias>,
    used: &'a mut BTreeSet<Alias>,
}

impl Reads<'_> {
    fn expr(&mut self, e: &mut Expr) {
        match e {
            Expr::Field { base, field, line } => {
                if matches!(&**base, Expr::Ident { name, .. } if name == self.binding) {
                    if let Some(alias) = self.aliases.get(field) {
                        self.used.insert(alias.clone());
                        *e = Expr::Ident {
                            name: alias.parameter.clone(),
                            line: *line,
                        };
                    }
                }
            }
            Expr::RecordLit { fields, .. }
            | Expr::RecordWith {
                updates: fields, ..
            } => {
                for (_, value) in fields {
                    self.expr(value);
                }
            }
            Expr::Variant { payload, .. } => self.payload(payload),
            Expr::UnaryOp { expr, .. } => self.expr(expr),
            Expr::BinOp { lhs, rhs, .. } => {
                self.expr(lhs);
                self.expr(rhs);
            }
            Expr::If {
                cond,
                then_expr,
                else_expr,
                ..
            } => {
                self.expr(cond);
                self.expr(then_expr);
                self.expr(else_expr);
            }
            Expr::Call { args, .. } => {
                for arg in args {
                    self.expr(arg);
                }
            }
            // An inline let or match can introduce a new binding. Never
            // cross that scope or move the evaluation of a call or test.
            _ => {}
        }
    }

    fn payload(&mut self, payload: &mut TransitionPayload) {
        match payload {
            TransitionPayload::Unit => {}
            TransitionPayload::Expr(e) => self.expr(e),
            TransitionPayload::Fields(fields) => {
                for (_, value) in fields {
                    self.expr(value);
                }
            }
        }
    }

    fn block(&mut self, block: &mut Block) {
        for stmt in &mut block.stmts {
            match stmt {
                Stmt::Let { value, .. } => self.expr(value),
                Stmt::Send { args, .. } | Stmt::Emit { args, .. } => {
                    for (_, value) in args {
                        self.expr(value);
                    }
                }
                _ => {}
            }
        }
        match &mut block.tail {
            Transition::If {
                cond,
                then_block,
                else_block,
                ..
            } => {
                self.expr(cond);
                self.block(then_block);
                self.block(else_block);
            }
            Transition::Match {
                scrutinee, arms, ..
            } => {
                self.expr(scrutinee);
                for arm in arms {
                    self.block(&mut arm.block);
                }
            }
            Transition::Enter { payload, .. } | Transition::Stay { payload, .. } => {
                self.payload(payload)
            }
        }
    }
}

fn run(p: &Program, used: &mut BTreeSet<Alias>) -> Option<Program> {
    let writes = writers(p)?;
    let mut copy = p.clone();
    for state in &mut copy.machine.as_mut()?.handlers {
        let Some(binding) = &state.binding else {
            continue;
        };
        let Some((_, fields)) = record(p, &state.state_tag) else {
            continue;
        };
        let aliases = fields
            .iter()
            .filter_map(|f| {
                origin(p, &writes, &state.state_tag, f).map(|fact| (f.name.clone(), fact))
            })
            .collect();
        let mut pass = Reads {
            binding,
            aliases,
            used,
        };
        for on in &mut state.ons {
            pass.block(&mut on.body);
        }
    }
    Some(copy)
}

pub(in crate::refine) fn common(a: &Program, b: &Program) -> Option<(Common, Vec<String>)> {
    let mut used = BTreeSet::new();
    let left = run(a, &mut used)?;
    let right = run(b, &mut used)?;
    if used.is_empty() || used.len() > 16 {
        return None;
    }
    let source = emitted(&left).ok()?;
    if emitted(&right).ok()? != source {
        return None;
    }
    let rules = used.iter().map(Alias::label).collect();
    let queries = used
        .iter()
        .flat_map(|fact| ["before", "after"].map(|side| fact.query(side)))
        .collect();
    Some((
        Common {
            left,
            right,
            source,
            rules,
        },
        queries,
    ))
}
