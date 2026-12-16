//! Replace scalar expressions inside corresponding caller handlers. For
//! each replacement require both sides to be defined and equal whenever
//! its enclosing tests and unchanged eager lets reach it. Everything else,
//! including validators and effects, must still compile to the same code.
use super::{fresh, Env, Kind, Query, Subject, Value};
use crate::{
    ast::*,
    codegen_ts::{emit_expr, to_camel},
    refine::{emitted, ensure, normalize::Common, Check},
};
use std::collections::BTreeSet;

pub(in crate::refine) fn common(left: &Program, right: &Program) -> Option<(Common, Vec<String>)> {
    // An extraction may add a helper on either side. Never overwrite a
    // shared helper body. Rechecking must reject any remaining use of an
    // extra helper, including from a view or a reattached enforcement rule.
    let reverse = left.functions.len() > right.functions.len();
    let (a, b) = if reverse { (right, left) } else { (left, right) };
    for p in [a, b] {
        if p.machine.as_ref()?.is_task
            || !p.imported_modules.is_empty()
            || p.externals.iter().any(ExternalDecl::is_local)
        {
            return None;
        }
    }
    let mut candidate = b.clone();
    let mut queries = vec![];
    let states = &mut candidate.machine.as_mut()?.handlers;
    for (s, t) in a.machine.as_ref()?.handlers.iter().zip(states) {
        if s.state_tag != t.state_tag || s.binding != t.binding {
            continue;
        }
        for (old, new) in s.ons.iter().zip(&mut t.ons) {
            let ([x], [y]) = (&old.patterns[..], &new.patterns[..]) else {
                continue;
            };
            if x.event_key != y.event_key || x.binding != y.binding {
                continue;
            }
            let mut copy = new.body.clone();
            if let Ok(query) = compare(a, b, s, x, &old.body, &mut copy, reverse) {
                new.body = copy;
                queries.push(query);
            }
        }
    }
    if queries.is_empty() {
        return None;
    }
    candidate
        .functions
        .retain(|f| a.functions.iter().any(|g| f.name == g.name));
    let source = emitted(a).ok()?;
    if emitted(&candidate).ok()? != source {
        return None;
    }
    let (left, right) = if reverse {
        (candidate, a.clone())
    } else {
        (a.clone(), candidate)
    };
    Some((
        Common {
            left,
            right,
            source,
            rules: vec![],
        },
        queries,
    ))
}

// Each projection is an independent input, even if two fields have the
// same name or type. Only flatten validated, one-level record payloads.
fn inputs(p: &Program, state: &StateBlock, pat: &EventPattern) -> Check<Vec<FieldDecl>> {
    let event = p
        .events
        .iter()
        .find(|e| e.tag == pat.event_key)
        .ok_or("Not a caller event")?;
    let source = p.state_versions[0]
        .states
        .iter()
        .find(|s| s.tag == state.state_tag)
        .ok_or("Unknown state")?;
    let mut fields = p.machine.as_ref().unwrap().params.clone();
    let mut names: BTreeSet<_> = fields.iter().map(|f| to_camel(&f.name)).collect();
    ensure(names.insert("now".into()), "Ambiguous handler clock")?;
    for (binding, payload) in [(&state.binding, &source.payload), (&pat.binding, &event.payload)] {
        let Some(name) = binding else { continue };
        ensure(names.insert(to_camel(name)), "Shadowed handler input")?;
        let members = match payload {
            VariantPayload::Fields(fs) => fs,
            VariantPayload::Single(ty) if ty.args.is_empty() => {
                let Some(fs) = p.types.iter().find_map(|t| match t {
                    TypeDecl::Record { name, fields, .. } if *name == ty.name => Some(fields),
                    _ => None,
                }) else {
                    fields.push(FieldDecl {
                        name: name.clone(),
                        ty: ty.clone(),
                        line: 0,
                    });
                    continue;
                };
                fs
            }
            _ => return Err("Unsupported handler input".into()),
        };
        for f in members {
            fields.push(FieldDecl {
                name: format!("{name}.{}", f.name),
                ..f.clone()
            });
        }
    }
    Ok(fields)
}

fn compare(
    a: &Program,
    b: &Program,
    state: &StateBlock,
    event: &EventPattern,
    old: &Block,
    new: &mut Block,
    reverse: bool,
) -> Check<String> {
    let mut q = Query::default();
    let env = q.parameters(a, b, &inputs(a, state, event)?, &inputs(b, state, event)?, true)?;
    let mut proof = Proof {
        a,
        b,
        q,
        left: vec![],
        right: vec![],
    };
    proof.block(env, "true".into(), old, new)?;
    ensure(!proof.left.is_empty(), "No replaced handler expressions")?;
    let label = format!("{} on {}", state.state_tag, event.event_key);
    proof.q.finish(
        Subject::Reaction { label: &label, reverse },
        vec![],
        &proof.left,
        &proof.right,
    )
}

struct Proof<'a> {
    a: &'a Program,
    b: &'a Program,
    q: Query,
    left: Vec<Value>,
    right: Vec<Value>,
}

fn same(x: &Expr, y: &Expr) -> bool {
    let emit = |e| emit_expr(e, &Default::default());
    emit(x) == emit(y)
}

// Allow the two arms to exchange places only for direct unit commits.
fn destination(block: &Block) -> Option<(&str, bool)> {
    if !block.stmts.is_empty() {
        return None;
    }
    match &block.tail {
        Transition::Enter {
            state_tag,
            payload: TransitionPayload::Unit,
            ..
        } => Some((state_tag, true)),
        Transition::Stay {
            state_tag,
            payload: TransitionPayload::Unit,
            ..
        } => Some((state_tag, false)),
        _ => None,
    }
}

impl Proof<'_> {
    fn require(&mut self, path: &str, x: Value, y: Value) {
        // Equal dummy outputs off the path, with no definedness obligations.
        let on_path = |v: Value| {
            let default = if v.kind == Kind::Boolean { "false" } else { "0" };
            Value {
                kind: v.kind,
                term: format!("(ite {path} {} {default})", v.term),
                ok: format!("(=> {path} {})", v.ok),
            }
        };
        self.left.push(on_path(x));
        self.right.push(on_path(y));
    }

    fn value(&mut self, env: &Env, path: &str, x: &Expr, y: &mut Expr) -> Check<()> {
        if !same(x, y) {
            let old = self.q.expr(self.a, env, x, 0)?;
            let new = self.q.expr(self.b, env, y, 0)?;
            self.require(path, old, new);
            *y = x.clone();
        }
        Ok(())
    }

    fn block(&mut self, mut env: Env, mut path: String, a: &Block, b: &mut Block) -> Check<()> {
        ensure(a.stmts.len() == b.stmts.len(), "Changed instruction count")?;
        for (x, y) in a.stmts.iter().zip(&mut b.stmts) {
            match (x, y) {
                (
                    Stmt::Let {
                        name,
                        value,
                        annotation: None,
                        ..
                    },
                    Stmt::Let {
                        name: other,
                        value: rhs,
                        annotation: None,
                        ..
                    },
                ) => {
                    ensure(name == other && same(value, rhs), "Changed eager binding")?;
                    ensure(fresh(&env, name), "Shadowed handler binding")?;
                    let v = self.q.expr(self.a, &env, value, 0)?;
                    path = self.q.bind(Kind::Boolean, format!("(and {path} {})", v.ok));
                    env.insert(name.clone(), v);
                }
                (
                    Stmt::Send {
                        bind: None, args: xs, ..
                    },
                    Stmt::Send {
                        bind: None, args: ys, ..
                    },
                )
                | (Stmt::Emit { args: xs, .. }, Stmt::Emit { args: ys, .. }) => {
                    ensure(xs.len() == ys.len(), "Changed command arity")?;
                    for ((label, x), (other, y)) in xs.iter().zip(ys) {
                        ensure(label == other, "Changed command label")?;
                        self.value(&env, &path, x, y)?;
                    }
                }
                _ => return Err("Unsupported handler instruction".into()),
            }
        }
        match (&a.tail, &mut b.tail) {
            (
                Transition::If {
                    cond: x,
                    then_block: yes,
                    else_block: no,
                    ..
                },
                Transition::If {
                    cond: y,
                    then_block: first,
                    else_block: second,
                    ..
                },
            ) => {
                let test = self.q.expr(self.a, &env, x, 0)?;
                ensure(test.kind == Kind::Boolean, "Non-Boolean handler test")?;
                let swapped = matches!((destination(yes), destination(no)), (Some(i), Some(j))
                    if i != j && destination(first) == Some(j) && destination(second) == Some(i));
                if swapped || !same(x, y) {
                    let mut next = self.q.expr(self.b, &env, y, 0)?;
                    ensure(next.kind == Kind::Boolean, "Non-Boolean handler test")?;
                    if swapped {
                        std::mem::swap(first, second);
                        next.term = format!("(not {})", next.term);
                    }
                    self.require(&path, test.clone(), next);
                    *y = x.clone();
                }
                // Once the tests agree, both continuations use the same facts.
                let taken = self
                    .q
                    .bind(Kind::Boolean, format!("(and {path} {} {})", test.ok, test.term));
                let skipped = self
                    .q
                    .bind(Kind::Boolean, format!("(and {path} {} (not {}))", test.ok, test.term));
                self.block(env.clone(), taken, yes, first)?;
                self.block(env, skipped, no, second)
            }
            (Transition::Enter { payload: x, .. }, Transition::Enter { payload: y, .. })
            | (Transition::Stay { payload: x, .. }, Transition::Stay { payload: y, .. }) => {
                if let (TransitionPayload::Expr(x), TransitionPayload::Expr(y)) = (x, y) {
                    self.value(&env, &path, x, y)?;
                }
                Ok(())
            }
            _ => Err("Unsupported handler transition".into()),
        }
    }
}
