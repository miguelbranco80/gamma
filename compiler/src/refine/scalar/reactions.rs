//! Replace scalar expressions inside corresponding event handlers. For
//! each replacement require both sides to be defined and equal whenever
//! its enclosing tests and eager lets reach it. Everything else,
//! including validators and effects, must still compile to the same code.
use super::{fresh, Env, Kind, Query, Subject, Value};
use crate::{
    ast::*,
    codegen_ts::{emit_expr, to_camel},
    decision::{Decision, Exit, Module, Step},
    refine::{emitted, ensure, normalize::Common, Check},
};
use std::collections::BTreeSet;

pub(in crate::refine) fn common(left: &Program, right: &Program) -> Option<(Common, Vec<String>)> {
    // An extraction may add a helper on either side. Rechecking must
    // reject any remaining use of a removed helper, including from a view
    // or a reattached enforcement rule.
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
    let mut reference = a.clone();
    let mut candidate = b.clone();
    let mut queries = vec![];
    let mut specialized = BTreeSet::new();
    let mut omitted_guard = false;
    let states = &mut candidate.machine.as_mut()?.handlers;
    let copies = &mut reference.machine.as_mut()?.handlers;
    for ((s, t), copy) in a.machine.as_ref()?.handlers.iter().zip(states).zip(copies) {
        if s.state_tag != t.state_tag || s.binding != t.binding {
            continue;
        }
        for ((old, new), target) in s.ons.iter().zip(&mut t.ons).zip(&mut copy.ons) {
            let ([x], [y]) = (&old.patterns[..], &new.patterns[..]) else {
                continue;
            };
            if x.event_key != y.event_key || x.binding != y.binding {
                continue;
            }
            let mut before = old.body.clone();
            let mut after = new.body.clone();
            if let Ok((query, used, omitted)) =
                compare(a, b, s, x, &mut before, &mut after, reverse)
            {
                omitted_guard |= omitted;
                target.body = before;
                new.body = after;
                specialized.extend(used);
                queries.push(query);
            }
        }
    }
    if queries.is_empty() {
        return None;
    }
    // A scalar replacement can forget a record comparison enclosing
    // the changed argument. Prefer the complete paths when available.
    // Work from both originals, never the provisional substitutions.
    if omitted_guard {
        if let Some(paths) = commits(left, right) {
            return Some(paths);
        }
    }
    candidate
        .functions
        .retain(|f| a.functions.iter().any(|g| f.name == g.name));
    let mut rules = vec![];
    // A context proof says nothing about the rest of a helper's declared
    // domain. Keep the reference body under a fresh name. We redirected
    // only calls included in the queries. An unvisited use of the original
    // name must now fail rechecking, even outside these handlers.
    for name in specialized {
        let f = reference.functions.iter_mut().find(|f| f.name == name)?;
        let g = candidate.functions.iter_mut().find(|f| f.name == name)?;
        f.name = private(&name);
        g.name = f.name.clone();
        g.body = f.body.clone();
        rules.push(format!("every use of {name} in its handler context"));
    }
    let source = emitted(&reference).ok()?;
    if emitted(&candidate).ok()? != source {
        return None;
    }
    let (left, right) = if reverse {
        (candidate, reference)
    } else {
        (reference, candidate)
    };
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

// refine::input excludes this prefix from both generated programs. Task
// frames and imported modules are outside this comparison.
fn private(name: &str) -> String {
    format!("gammaProofSlotCall{name}")
}

// Select candidates throughout the decision tree. An unchanged
// outer test can still guard a changed local, branch or saved value.
// This filter supplies no proof. Skipped bodies remain in the comparison
// of complete generated programs. A syntactic match alone proves nothing.
fn changed(a: &Decision, b: &Decision) -> bool {
    use Exit::{Branch, Commit};
    use Step::Let;
    use TransitionPayload::Expr;
    if a.steps.len() != b.steps.len() {
        return true;
    }
    for pair in a.steps.iter().zip(&b.steps) {
        match pair {
            (
                Step::Send { key, args, .. },
                Step::Send {
                    key: other,
                    args: next,
                    ..
                },
            ) if key == other
                && args.len() == next.len()
                && args
                    .iter()
                    .zip(next)
                    .all(|(x, y)| x.param.name == y.param.name && same(x.value, y.value)) =>
            {
                continue
            }
            (Step::Send { .. }, _) | (_, Step::Send { .. }) => return true,
            _ => {}
        }
        if let (
            Let { name, value, .. },
            Let {
                name: other,
                value: next,
                ..
            },
        ) = pair
        {
            if name != other || !same(value, next) {
                return true;
            }
        }
    }
    match (&a.exit, &b.exit) {
        (
            Branch { cond, yes, no },
            Branch {
                cond: test,
                yes: taken,
                no: skipped,
            },
        ) => !same(cond, test) || changed(yes, taken) || changed(no, skipped),
        (Branch { .. }, _) | (_, Branch { .. }) => true,
        (
            Commit {
                target,
                payload,
                entered,
                ..
            },
            Commit {
                target: next,
                payload: data,
                entered: entry,
                ..
            },
        ) => {
            target.tag != next.tag
                || entered != entry
                || matches!((payload, data), (Expr(x), Expr(y)) if !same(x, y))
        }
        _ => false,
    }
}

// Query the original, checked expressions, never the substituted copy.
// Rechecking the whole program keeps helpers, protocol and all unrelated
// handlers identical, including executable guards when reattached.
pub(in crate::refine) fn commits(a: &Program, b: &Program) -> Option<(Common, Vec<String>)> {
    for p in [a, b] {
        if p.machine.as_ref()?.is_task
            || !p.imported_modules.is_empty()
            || p.externals.iter().any(ExternalDecl::is_local)
        {
            return None;
        }
    }
    let left = Module::lower(a).ok()?.machine?;
    let right = Module::lower(b).ok()?.machine?;
    // A new private helper may only be needed in the rewritten
    // branches. Keep the smaller set of helpers in the common program.
    // The query still compares both original handlers in source order.
    let reverse = a.functions.len() > b.functions.len();
    let (anchor, other) = if reverse { (b, a) } else { (a, b) };
    let mut candidate = other.clone();
    let mut queries = vec![];
    let states = &mut candidate.machine.as_mut()?.handlers;
    for ((s, t), copy) in left.states.iter().zip(&right.states).zip(states) {
        if s.source.state_tag != t.source.state_tag
            || s.source.binding != t.source.binding
            || s.source.needs_active_timer() != t.source.needs_active_timer()
        {
            return None;
        }
        for (i, (old, new)) in s.reactions.iter().zip(&t.reactions).enumerate() {
            let ([x], [y]) = (old.patterns, new.patterns) else {
                continue;
            };
            if x.event_key != y.event_key || x.binding != y.binding {
                continue;
            }
            let branching = matches!(old.body.exit, Exit::Branch { .. })
                || matches!(new.body.exit, Exit::Branch { .. });
            if !branching || !changed(&old.body, &new.body) {
                continue;
            }
            if queries.len() >= 8 {
                return None;
            }
            let label = format!("{} on {}", s.source.state_tag, x.event_key);
            let xs = inputs(a, s.source, x, true).ok()?;
            let ys = inputs(b, t.source, y, true).ok()?;
            queries
                .push(Query::handler_decisions(a, b, &xs, &ys, &old.body, &new.body, &label).ok()?);
            let original = if reverse { t } else { s };
            copy.ons.get_mut(i)?.body = original.source.ons.get(i)?.body.clone();
        }
    }
    if queries.is_empty() {
        return None;
    }
    // Removing a helper leaves every other use to be rejected by
    // rechecking, including uses in views and reattached enforcement.
    candidate
        .functions
        .retain(|f| anchor.functions.iter().any(|g| f.name == g.name));
    let source = emitted(anchor).ok()?;
    if emitted(&candidate).ok()? != source {
        return None;
    }
    let (left, right) = if reverse {
        (candidate, anchor.clone())
    } else {
        (anchor.clone(), candidate)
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

// Scalar replacements use one level of projections. Whole-decision
// comparisons need all fields and the enclosing record's type.
fn inputs(p: &Program, state: &StateBlock, pat: &EventPattern, whole: bool) -> Check<Vec<FieldDecl>> {
    let caller = p.events.iter().find(|e| e.tag == pat.event_key).map(|e| &e.payload);
    // An unbound alarm exposes no payload to the handler. The whole
    // decision query quantifies the clock independently of the deadline
    // and checks entry, timer changes and queued work on both paths.
    let alarm = whole
        && pat.binding.is_none()
        && state
            .timer
            .as_ref()
            .is_some_and(|t| t.event_name == pat.event_key);
    let payload = caller
        .or_else(|| {
            for ext in &p.externals {
                for op in &ext.ops {
                    if let ExternalOp::Send { name, replies, .. } = op {
                        for r in replies {
                            if pat.event_key == format!("{}.{name}::{}", ext.name, r.tag) {
                                return Some(&r.payload);
                            }
                        }
                    }
                }
            }
            None
        })
        .or(alarm.then_some(&VariantPayload::Unit))
        .ok_or("Unsupported event")?;
    let source = p.state_versions[0]
        .states
        .iter()
        .find(|s| s.tag == state.state_tag)
        .ok_or("Unknown state")?;
    let mut fields = p.machine.as_ref().unwrap().params.clone();
    let mut names: BTreeSet<_> = fields.iter().map(|f| to_camel(&f.name)).collect();
    ensure(names.insert("now".into()), "Ambiguous handler clock")?;
    if whole {
        fields.push(FieldDecl {
            name: "now".into(),
            ty: TypeRef { name: "Instant".into(), args: vec![], line: 0 },
            line: 0,
        });
    }
    for (binding, payload) in [(&state.binding, &source.payload), (&pat.binding, payload)] {
        let Some(name) = binding else {
            ensure(!whole || matches!(payload, VariantPayload::Unit), "Unbound handler payload")?;
            continue;
        };
        ensure(names.insert(to_camel(name)), "Shadowed handler input")?;
        let members = match payload {
            VariantPayload::Fields(fs) => fs,
            VariantPayload::Single(ty) if whole => {
                fields.push(FieldDecl { name: name.clone(), ty: ty.clone(), line: 0 });
                continue;
            }
            VariantPayload::Single(ty) => {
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
    old: &mut Block,
    new: &mut Block,
    reverse: bool,
) -> Check<(String, BTreeSet<String>, bool)> {
    let mut q = Query::default();
    // A variant itself is never a scalar. Introduce a fresh input for
    // its validated payload only inside the selected match arm.
    let split = |fields: Vec<FieldDecl>| fields.into_iter().partition::<Vec<_>, _>(|f| f.ty.args.is_empty());
    let (xs, variants) = split(inputs(a, state, event, false)?);
    let (ys, _) = split(inputs(b, state, event, false)?);
    let env = q.parameters(a, b, &xs, &ys, true)?;
    let mut proof = Proof {
        a,
        b,
        q,
        variants,
        specialized: BTreeSet::new(),
        omitted_guard: false,
        left: vec![],
        right: vec![],
    };
    proof.block(env, "true".into(), old, new)?;
    ensure(!proof.left.is_empty(), "No replaced handler expressions")?;
    let label = format!("{} on {}", state.state_tag, event.event_key);
    let query = proof.q.finish(
        Subject::Reaction { label: &label, reverse },
        vec![],
        &proof.left,
        &proof.right,
    )?;
    Ok((query, proof.specialized, proof.omitted_guard))
}

struct Proof<'a> {
    a: &'a Program,
    b: &'a Program,
    q: Query,
    variants: Vec<FieldDecl>,
    specialized: BTreeSet<String>,
    omitted_guard: bool,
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

impl<'a> Proof<'a> {
    fn fresh(&self, env: &Env, name: &str) -> Check<()> {
        ensure(
            fresh(env, name) && !self.variants.iter().any(|f| f.name.split('.').next() == Some(name)),
            "Shadowed handler binding",
        )
    }

    fn payload(&mut self, env: &mut Env, expr: &Expr, tag: &str, name: &str) -> Check<()> {
        self.fresh(env, name)?;
        let path = match expr {
            Expr::Ident { name, .. } => name.clone(),
            Expr::Field { base, field, .. } => {
                let Expr::Ident { name, .. } = &**base else {
                    return Err("Computed variant".into());
                };
                format!("{name}.{field}")
            }
            _ => return Err("Computed variant".into()),
        };
        let f = self.variants.iter().find(|v| v.name == path).ok_or("Unknown variant")?;
        let ty = match (f.ty.name.as_str(), f.ty.args.as_slice(), tag) {
            ("Option", [some], "Some") => some,
            ("Result", [ok, _], "Ok") => ok,
            ("Result", [_, err], "Err") => err,
            _ => return Err("Unsupported payload".into()),
        };
        let input = [FieldDecl {
            name: name.to_owned(),
            ty: ty.clone(),
            line: f.line,
        }];
        env.extend(self.q.parameters(self.a, self.b, &input, &input, false)?);
        Ok(())
    }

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

    // Equal call syntax need not mean equal computation. For a changed
    // direct callee evaluate both original bodies, including argument
    // validation, eager lets, every intermediate and the result check.
    fn changed_call(&self, x: &Expr) -> bool {
        let Expr::Call {
            module: None, callee, ..
        } = x
        else {
            return false;
        };
        let find = |p: &'a Program| p.functions.iter().find(|f| f.name == *callee);
        matches!((find(self.a), find(self.b)), (Some(f), Some(g)) if !same(&f.body, &g.body))
    }

    fn replace(&mut self, x: &mut Expr, y: &mut Expr) {
        if self.changed_call(x) {
            if let Expr::Call { callee, .. } = x {
                self.specialized.insert(callee.clone());
                *callee = private(callee);
            }
        }
        *y = x.clone();
    }

    fn value(&mut self, env: &Env, path: &str, x: &mut Expr, y: &mut Expr) -> Check<()> {
        if !same(x, y) || self.changed_call(x) {
            let old = self.q.expr(self.a, env, x, 0)?;
            let new = self.q.expr(self.b, env, y, 0)?;
            self.require(path, old, new);
            self.replace(x, y);
        }
        Ok(())
    }

    fn block(&mut self, mut env: Env, mut path: String, a: &mut Block, b: &mut Block) -> Check<()> {
        ensure(a.stmts.len() == b.stmts.len(), "Changed instruction count")?;
        for (x, y) in a.stmts.iter_mut().zip(&mut b.stmts) {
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
                    ensure(name == other, "Changed binding name")?;
                    self.fresh(&env, name)?;
                    let v = self.q.expr(self.a, &env, value, 0)?;
                    self.value(&env, &path, value, rhs)?;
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
                    for ((label, x), (other, y)) in xs.iter_mut().zip(ys) {
                        ensure(label == other, "Changed command label")?;
                        self.value(&env, &path, x, y)?;
                    }
                }
                _ => return Err("Unsupported handler instruction".into()),
            }
        }
        match (&mut a.tail, &mut b.tail) {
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
                let swapped = matches!((destination(yes), destination(no)), (Some(i), Some(j))
                    if i != j && destination(first) == Some(j) && destination(second) == Some(i));
                let test = match self.q.expr(self.a, &env, x, 0) {
                    Ok(v) => v,
                    Err(_) if !swapped && same(x, y) => {
                        // An unchanged non-scalar guard gives no assumption.
                        // Check each arm on the entire incoming domain.
                        self.omitted_guard = true;
                        self.block(env.clone(), path.clone(), yes, first)?;
                        return self.block(env, path, no, second);
                    }
                    Err(e) => return Err(e),
                };
                ensure(test.kind == Kind::Boolean, "Non-Boolean handler test")?;
                if swapped || !same(x, y) || self.changed_call(x) {
                    let mut next = self.q.expr(self.b, &env, y, 0)?;
                    ensure(next.kind == Kind::Boolean, "Non-Boolean handler test")?;
                    if swapped {
                        std::mem::swap(first, second);
                        next.term = format!("(not {})", next.term);
                    }
                    self.require(&path, test.clone(), next);
                    self.replace(x, y);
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
            (
                Transition::Match {
                    scrutinee: x, arms: xs, ..
                },
                Transition::Match {
                    scrutinee: y, arms: ys, ..
                },
            ) => {
                ensure(same(x, y) && xs.len() == ys.len(), "Changed match")?;
                for (u, v) in xs.iter_mut().zip(ys) {
                    ensure(u.tag == v.tag && u.binding == v.binding, "Changed match arm")?;
                    let mut inner = env.clone();
                    if let Some(name) = &u.binding {
                        self.payload(&mut inner, x, &u.tag, name)?;
                    }
                    self.block(inner, path.clone(), &mut u.block, &mut v.block)?;
                }
                Ok(())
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
