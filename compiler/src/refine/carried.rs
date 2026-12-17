//! A fresh machine can save a record computed from immutable parameters
//! and forward it around a retry cycle. The whole-record pass rewrites
//! only outgoing arguments. The separate field pass checks scalar reads
//! and requires induction over the original decisions on both sides.
pub(super) mod fields;

use super::{emitted, normalize::Common};
use crate::{
    ast::*,
    codegen_ts::{emit_expr, to_camel},
};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Clone, Copy)]
enum Source<'a> {
    Input,
    Constructor(&'a Expr),
    // A record literal or partial update. Only the field pass may use
    // it, and only after following the original saved state, if any.
    Mixed(&'a Expr, Option<&'a str>),
    State(&'a str),
    Unknown,
}

type Scope<'a> = BTreeMap<&'a str, Source<'a>>;
type Writers<'a> = BTreeMap<&'a str, Vec<Source<'a>>>;

fn bind<'a>(env: &mut Scope<'a>, name: Option<&'a str>, value: Source<'a>) -> Option<()> {
    if let Some(name) = name {
        // The constructor's parameters and the saved value must keep
        // their meanings in the block where the send is rewritten.
        if name == "now" || env.insert(name, value).is_some() {
            return None;
        }
    }
    Some(())
}

// No clock, attempts, mutable inputs, calls or scoped names. A calculation
// need not be total globally. Reaching the saved value implies this exact
// eager calculation already succeeded with these exact immutable arguments.
fn stable(env: &Scope, e: &Expr) -> bool {
    match e {
        Expr::Ident { name, .. } => matches!(env.get(name.as_str()), Some(Source::Input)),
        Expr::IntLit(..) | Expr::BoolLit(..) | Expr::StrLit(..) => true,
        Expr::BinOp { lhs, rhs, op, .. } if matches!(op.as_str(), "+" | "-" | "*" | "/") => {
            stable(env, lhs) && stable(env, rhs)
        }
        _ => false,
    }
}

fn source<'a>(env: &Scope<'a>, e: &'a Expr) -> Source<'a> {
    match e {
        // Forward saved records and constructors through lets. Never give a
        // local alias the status of a machine parameter. The same spelling
        // can refer to something else in the handler issuing the send.
        Expr::Ident { name, .. } => match env.get(name.as_str()) {
            Some(s @ (Source::State(_) | Source::Constructor(_) | Source::Mixed(..))) => *s,
            _ => Source::Unknown,
        },
        Expr::RecordLit { fields, .. } if fields.iter().all(|(_, f)| stable(env, f)) => {
            Source::Constructor(e)
        }
        Expr::RecordLit { .. } => Source::Mixed(
            e,
            env.values().find_map(|value| match value {
                Source::State(from) => Some(*from),
                _ => None,
            }),
        ),
        Expr::RecordWith { base, .. } => match &**base {
            Expr::Ident { name, .. } => match env.get(name.as_str()) {
                Some(Source::State(from)) => Source::Mixed(e, Some(from)),
                _ => Source::Unknown,
            },
            _ => Source::Unknown,
        },
        _ => Source::Unknown,
    }
}

fn collect<'a>(writers: &mut Writers<'a>, mut env: Scope<'a>, block: &'a Block) -> Option<()> {
    for stmt in &block.stmts {
        match stmt {
            Stmt::Let { name, value, .. } => {
                let from = source(&env, value);
                bind(&mut env, Some(name), from)?;
            }
            Stmt::Send { bind: name, .. } => bind(&mut env, name.as_deref(), Source::Unknown)?,
            Stmt::Emit { .. } | Stmt::Cancel { .. } | Stmt::Close { .. } => (),
            Stmt::Reply { .. } | Stmt::IfLet { .. } => return None,
        }
    }
    match &block.tail {
        Transition::Enter {
            state_tag, payload, ..
        }
        | Transition::Stay {
            state_tag, payload, ..
        } => {
            let from = match payload {
                TransitionPayload::Expr(value) => source(&env, value),
                _ => Source::Unknown,
            };
            writers.entry(state_tag).or_default().push(from);
        }
        Transition::If {
            then_block,
            else_block,
            ..
        } => {
            collect(writers, env.clone(), then_block)?;
            collect(writers, env, else_block)?;
        }
        Transition::Match { arms, .. } => {
            for arm in arms {
                let mut inner = env.clone();
                bind(&mut inner, arm.binding.as_deref(), Source::Unknown)?;
                collect(writers, inner, &arm.block)?;
            }
        }
    }
    Some(())
}

// Close over *all* incoming writes, including initialization and stay.
// An ignored or deferred input keeps the existing record. A cycle alone
// never supplies a value and an unrecognized writer blocks the proof.
fn record<'a>(p: &'a Program, writers: &Writers<'a>, state: &'a str) -> Option<&'a Expr> {
    let mut pending = vec![state];
    let mut seen = BTreeSet::new();
    let mut known = None;
    while let Some(tag) = pending.pop() {
        if !seen.insert(tag) {
            continue;
        }
        for writer in writers.get(tag)? {
            match *writer {
                Source::State(from) => pending.push(from),
                Source::Constructor(expr) => {
                    let Expr::RecordLit { type_name, .. } = expr else {
                        return None;
                    };
                    let code = (type_name, emit_expr(expr, &BTreeSet::new()));
                    if let Some((_, first)) = &known {
                        if first != &code {
                            return None;
                        }
                    } else {
                        known = Some((expr, code));
                    }
                }
                _ => return None,
            }
        }
    }
    let (value, _) = known?;
    let Expr::RecordLit {
        type_name, fields, ..
    } = value
    else {
        return None;
    };
    for tag in seen {
        let decl = p.state_versions[0].states.iter().find(|s| s.tag == tag)?;
        if !matches!(&decl.payload, VariantPayload::Single(t) if t.name == *type_name && t.args.is_empty())
        {
            return None;
        }
    }
    let mut keys = BTreeSet::new();
    let declared = p.types.iter().find_map(|ty| match ty {
        TypeDecl::Record {
            name,
            is_sealed: false,
            is_linear: false,
            fields,
            ..
        } if name == type_name => Some(fields),
        _ => None,
    })?;
    let complete = fields.len() == declared.len()
        && fields
            .iter()
            .zip(declared)
            .all(|((k, _), f)| f.name == *k && keys.insert(to_camel(k)));
    complete.then_some(value)
}

fn replace(block: &mut Block, saved: &str, value: &Expr) -> bool {
    let Expr::RecordLit { fields, .. } = value else {
        return false;
    };
    let read = |e: &Expr| matches!(e, Expr::Ident { name, .. } if name == saved);
    let mut changed = false;
    for stmt in &mut block.stmts {
        if let Stmt::Send { args, .. } = stmt {
            for (_, expr) in args {
                if read(expr) {
                    *expr = value.clone();
                    changed = true;
                } else if let Expr::Field { base, field, .. } = expr {
                    if read(base) {
                        if let Some((_, x)) = fields.iter().find(|(k, _)| k == field) {
                            *expr = x.clone();
                            changed = true;
                        }
                    }
                }
            }
        }
    }
    match &mut block.tail {
        Transition::If {
            then_block,
            else_block,
            ..
        } => {
            changed |= replace(then_block, saved, value);
            changed |= replace(else_block, saved, value);
        }
        Transition::Match { arms, .. } => {
            for arm in arms {
                changed |= replace(&mut arm.block, saved, value);
            }
        }
        _ => (),
    }
    changed
}

fn writers(p: &Program) -> Option<Writers<'_>> {
    let m = p.machine.as_ref()?;
    if m.is_task || m.service_key.is_some() || p.externals.iter().any(ExternalDecl::is_local) {
        return None;
    }
    let mut writers = Writers::new();
    let mut base = Scope::new();
    for f in &m.params {
        bind(&mut base, Some(&f.name), Source::Input)?;
    }
    let mut init = base.clone();
    for f in &m.init.params {
        bind(&mut init, Some(&f.name), Source::Unknown)?;
    }
    collect(&mut writers, init, &m.init.body)?;
    for state in &m.handlers {
        let mut env = base.clone();
        bind(
            &mut env,
            state.binding.as_deref(),
            Source::State(&state.state_tag),
        )?;
        for on in &state.ons {
            let mut inner = env.clone();
            for pattern in &on.patterns {
                bind(&mut inner, pattern.binding.as_deref(), Source::Unknown)?;
            }
            collect(&mut writers, inner, &on.body)?;
        }
    }
    Some(writers)
}

fn run(p: &Program, rules: &mut BTreeSet<String>) -> Option<Program> {
    let writers = writers(p)?;
    let mut copy = p.clone();
    for state in &mut copy.machine.as_mut()?.handlers {
        let Some(name) = &state.binding else { continue };
        let Some(value) = record(p, &writers, &state.state_tag) else {
            continue;
        };
        for on in &mut state.ons {
            if replace(&mut on.body, name, value) {
                rules.insert(format!(
                    "the {} record from immutable parameters",
                    state.state_tag
                ));
            }
        }
    }
    Some(copy)
}

pub(super) fn common(a: &Program, b: &Program) -> Option<Common> {
    let mut rules = BTreeSet::new();
    let left = run(a, &mut rules)?;
    let right = run(b, &mut rules)?;
    if rules.is_empty() {
        return None;
    }
    let source = emitted(&left).ok()?;
    (source == emitted(&right).ok()?).then(|| Common {
        left,
        right,
        source,
        rules: rules.into_iter().collect(),
    })
}
