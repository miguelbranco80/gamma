//! A proof-only normal form for simple local rewrites. Work on checked copies.
//! Never change execution, replay or the scalar solver's input. If either copy
//! fails checking or their complete generated programs differ, discard both.
use super::emitted;
use crate::ast::*;
use std::collections::{BTreeMap, BTreeSet};

pub(super) struct Common {
    pub left: Program,
    pub right: Program,
    pub source: String,
    pub rules: Vec<String>,
}

pub(super) fn common(a: &Program, b: &Program) -> Option<Common> {
    let mut rules = BTreeSet::new();
    let left = Pass::run(a, b, &mut rules)?;
    let right = Pass::run(b, a, &mut rules)?;
    if rules.is_empty() {
        return None;
    }
    let source = emitted(&left).ok()?;
    if emitted(&right).ok()? != source {
        return None;
    }
    Some(Common {
        left,
        right,
        source,
        rules: rules.into_iter().map(str::to_owned).collect(),
    })
}

// Only validated inputs, the current clock and copies of these. The checker
// also admits opaque or calculated values whose evaluation may fail. Never
// derive a fact just from a let annotation or a callee's declared result.
#[derive(Clone, Copy)]
enum Shape<'a> {
    Scalar(&'static str),
    Fields(&'a [FieldDecl]),
    Unknown,
}

type Env<'a> = BTreeMap<String, Shape<'a>>;
type Rules = BTreeSet<&'static str>;

struct Pass<'a, 'r> {
    p: &'a Program,
    task: bool,
    rules: &'r mut Rules,
    inlined: BTreeSet<String>,
}

impl<'a> Pass<'a, '_> {
    fn ty(&self, mut ty: &'a TypeRef) -> Shape<'a> {
        for _ in 0..32 {
            if !ty.args.is_empty() {
                break;
            }
            match ty.name.as_str() {
                "Bool" => return Shape::Scalar("Bool"),
                "String" => return Shape::Scalar("String"),
                "Int" | "Nat" | "Instant" | "Duration" | "AttemptId" => return Shape::Scalar("Int"),
                _ => {}
            }
            let mut types = self
                .p
                .types
                .iter()
                .chain(self.p.imported_modules.iter().flat_map(|m| &m.types));
            match types.find(|t| {
                let (TypeDecl::Record { name, .. } | TypeDecl::Alias { name, .. } | TypeDecl::Enum { name, .. }) = t;
                name == &ty.name
            }) {
                Some(TypeDecl::Record { fields, .. }) => return Shape::Fields(fields),
                Some(TypeDecl::Alias { base, .. }) => ty = base,
                _ => break,
            }
        }
        Shape::Unknown
    }

    fn payload(&self, payload: &'a VariantPayload) -> Shape<'a> {
        match payload {
            VariantPayload::Fields(fs) => Shape::Fields(fs),
            VariantPayload::Single(t) => self.ty(t),
            VariantPayload::Unit => Shape::Unknown,
        }
    }

    fn input(&self, key: &str) -> Shape<'a> {
        if let Some(e) = self.p.events.iter().find(|e| e.tag == key) {
            return self.payload(&e.payload);
        }
        for ext in &self.p.externals {
            for op in &ext.ops {
                if let ExternalOp::Send { name, replies, .. } = op {
                    for r in replies {
                        if key == format!("{}.{name}::{}", ext.name, r.tag) {
                            return self.payload(&r.payload);
                        }
                    }
                }
            }
        }
        Shape::Unknown
    }

    fn read(&self, env: &Env<'a>, e: &Expr) -> Shape<'a> {
        match e {
            Expr::Ident { name, .. } => env.get(name).copied().unwrap_or(Shape::Unknown),
            Expr::Field { base, field, .. } => {
                if let Shape::Fields(fs) = self.read(env, base) {
                    if let Some(f) = fs.iter().find(|f| f.name == *field) {
                        return self.ty(&f.ty);
                    }
                }
                Shape::Unknown
            }
            Expr::BoolLit(..) => Shape::Scalar("Bool"),
            Expr::StrLit(..) => Shape::Scalar("String"),
            Expr::IntLit(n, _) if n.unsigned_abs() <= 9_007_199_254_740_991 => Shape::Scalar("Int"),
            _ => Shape::Unknown,
        }
    }

    fn test(&self, env: &Env<'a>, op: &str, lhs: &Expr, rhs: &Expr) -> bool {
        let (Shape::Scalar(a), Shape::Scalar(b)) = (self.read(env, lhs), self.read(env, rhs)) else {
            return false;
        };
        a == b && (matches!(op, "==" | "!=") || (a == "Int" && matches!(op, "<" | ">" | "<=" | ">=")))
    }

    // The helper's input and result validators must both be total on the
    // supplied read. Nat, Duration, user refinements and record cloning are
    // deliberately outside this rule. A discarded second argument is eager.
    fn identity(&self, callee: &str, arg: Shape) -> bool {
        let Shape::Scalar(kind) = arg else {
            return false;
        };
        self.p.functions.iter().any(|f| {
            let [x] = f.params.as_slice() else { return false };
            f.name == callee
                && f.ret_ty.name == kind
                && f.ret_ty.args.is_empty()
                && x.ty.name == kind
                && x.ty.args.is_empty()
                && matches!(&f.body, Expr::Ident { name, .. } if x.name == *name)
        })
    }

    fn expr(&mut self, env: &Env<'a>, e: &mut Expr) {
        match e {
            Expr::Call {
                module: None,
                callee,
                args,
                ..
            } => {
                if let [arg] = &mut args[..] {
                    self.expr(env, arg);
                    if self.identity(callee, self.read(env, arg)) {
                        self.inlined.insert(callee.clone());
                        self.rules.insert("an identity helper");
                        *e = arg.clone();
                    }
                }
            }
            Expr::BinOp { op, lhs, rhs, line } => {
                self.expr(env, lhs);
                self.expr(env, rhs);
                if matches!(op.as_str(), "==" | "!=") && self.test(env, op, lhs, rhs) {
                    if let (Some(a), Some(b)) = (path(lhs), path(rhs)) {
                        if a == b {
                            self.rules.insert("a value compared with itself");
                            *e = Expr::BoolLit(op == "==", *line);
                        } else if a > b {
                            self.rules.insert("a comparison in reverse order");
                            std::mem::swap(lhs, rhs);
                        }
                    }
                }
            }
            Expr::If {
                cond,
                then_expr,
                else_expr,
                ..
            } => {
                self.expr(env, cond);
                self.expr(env, then_expr);
                self.expr(env, else_expr);
            }
            _ => {}
        }
    }

    fn block(&mut self, mut env: Env<'a>, block: &mut Block) {
        let mut aliases = vec![];
        for (index, s) in block.stmts.iter_mut().enumerate() {
            match s {
                Stmt::Let {
                    name,
                    value,
                    annotation,
                    ..
                } => {
                    self.expr(&env, value);
                    let shape = match value {
                        Expr::BinOp { op, lhs, rhs, .. } if self.test(&env, op, lhs, rhs) => Shape::Scalar("Bool"),
                        _ => self.read(&env, value),
                    };
                    let fresh = env.insert(name.clone(), shape).is_none();
                    // Task lowering inserts frame loads before every resume
                    // and may need them again to construct the next frame.
                    if !self.task && fresh && annotation.is_none() && matches!(shape, Shape::Scalar(_)) {
                        aliases.push(index);
                    }
                }
                Stmt::Send { args, .. } | Stmt::Emit { args, .. } => {
                    for (_, v) in args {
                        self.expr(&env, v);
                    }
                    if let Stmt::Send { bind: Some(b), .. } = s {
                        env.insert(b.clone(), Shape::Unknown);
                    }
                }
                _ => {}
            }
        }
        // Work back from simplified calls, so a copy through an identity
        // helper (or another local copy) still has a direct consumer.
        for i in aliases.into_iter().rev() {
            let (before, rest) = block.stmts.split_at_mut(i + 1);
            let Stmt::Let { name, value, .. } = &before[i] else {
                unreachable!()
            };
            if adjacent(name, value, rest.first_mut(), &mut block.tail) {
                block.stmts.remove(i);
                self.rules.insert("a local alias");
            }
        }
        match &mut block.tail {
            Transition::If {
                cond,
                then_block,
                else_block,
                ..
            } => {
                self.expr(&env, cond);
                self.block(env.clone(), then_block);
                self.block(env, else_block);
                if let Expr::BoolLit(t, _) = cond {
                    let taken = if *t { then_block } else { else_block };
                    if taken.stmts.is_empty() {
                        self.rules.insert("a constant branch");
                        block.tail = taken.tail.clone();
                    }
                }
            }
            Transition::Enter { payload, .. } | Transition::Stay { payload, .. } => match payload {
                TransitionPayload::Expr(e) => self.expr(&env, e),
                TransitionPayload::Fields(fs) => {
                    for (_, v) in fs {
                        self.expr(&env, v);
                    }
                }
                _ => {}
            },
            Transition::Match { .. } => {}
        }
    }

    fn run(p: &'a Program, other: &Program, rules: &mut Rules) -> Option<Program> {
        let mut pass = Pass {
            p,
            task: p.machine.as_ref()?.is_task,
            rules,
            inlined: BTreeSet::new(),
        };
        let mut result = p.clone();
        let m = result.machine.as_mut()?;
        let mut args = Env::from([("now".into(), Shape::Scalar("Int"))]);
        let source = p.machine.as_ref()?;
        for f in &source.params {
            args.insert(f.name.clone(), pass.ty(&f.ty));
        }
        let mut init = args.clone();
        for f in &source.init.params {
            init.insert(f.name.clone(), pass.ty(&f.ty));
        }
        pass.block(init, &mut m.init.body);
        for state in &mut m.handlers {
            let active = state.needs_active_timer();
            let decl = p.state_versions[0].states.iter().find(|s| s.tag == state.state_tag)?;
            let mut base = args.clone();
            if let Some(b) = &state.binding {
                base.insert(b.clone(), pass.payload(&decl.payload));
            }
            for on in &mut state.ons {
                let mut env = base.clone();
                for pat in &on.patterns {
                    if let Some(b) = &pat.binding {
                        let shape = if on.patterns.len() == 1 {
                            pass.input(&pat.event_key)
                        } else {
                            Shape::Unknown
                        };
                        env.insert(b.clone(), shape);
                    }
                }
                pass.block(env, &mut on.body);
            }
            if !p.externals.iter().any(ExternalDecl::is_local) {
                let mut keep = vec![];
                for on in std::mem::take(&mut state.ons) {
                    if let Some(event) = silent(p, state, &decl.payload, &on) {
                        state.ignores.push((event, on.line));
                        pass.rules.insert("a caller event that leaves the state unchanged");
                    } else {
                        keep.push(on);
                    }
                }
                state.ons = keep;
                if state.ignores.windows(2).any(|w| w[0].0 > w[1].0) {
                    state.ignores.sort_by(|a, b| a.0.cmp(&b.0));
                    pass.rules.insert("the order of ignored events");
                }
            }
            // A syntactically dead stay in a timer handler still changes
            // what SQLite checks when it reopens a saved instance.
            if state.needs_active_timer() != active {
                return None;
            }
        }
        // Remove only an extra identity declaration. emitted() runs the
        // checker again, including when reattaching the enforcement rules.
        result
            .functions
            .retain(|f| !pass.inlined.contains(&f.name) || other.functions.iter().any(|g| f.name == g.name));
        Some(result)
    }
}

fn path(e: &Expr) -> Option<String> {
    match e {
        Expr::Ident { name, .. } => Some(name.clone()),
        Expr::Field { base, field, .. } => Some(format!("{}.{field}", path(base)?)),
        _ => None,
    }
}

// Only a direct, immediately following use, with no intervening binder.
// The new name was fresh, so any remaining use of it fails rechecking.
fn adjacent(name: &str, value: &Expr, next: Option<&mut Stmt>, tail: &mut Transition) -> bool {
    let replace = |expr: &mut Expr| {
        if matches!(expr, Expr::Ident { name: use_name, .. } if use_name == name) {
            *expr = value.clone();
            true
        } else {
            false
        }
    };
    match next {
        Some(Stmt::Send { args, .. } | Stmt::Emit { args, .. }) => args.iter_mut().any(|(_, v)| replace(v)),
        Some(_) => false,
        None => match tail {
            Transition::If { cond, .. } => replace(cond),
            Transition::Enter {
                payload: TransitionPayload::Expr(e),
                ..
            }
            | Transition::Stay {
                payload: TransitionPayload::Expr(e),
                ..
            } => replace(e),
            _ => false,
        },
    }
}

// An ordinary caller event cannot name a pending reply, timer or local
// transfer. Both cases commit the same payload, entered=false and no effects.
// Never discard a binder that could replace the payload being forwarded.
fn silent(p: &Program, state: &StateBlock, decl: &VariantPayload, on: &OnHandler) -> Option<String> {
    let [event] = &on.patterns[..] else {
        return None;
    };
    if event.binding.is_some() || !on.body.stmts.is_empty() || !p.events.iter().any(|e| e.tag == event.event_key) {
        return None;
    }
    let Transition::Stay { state_tag, payload, .. } = &on.body.tail else {
        return None;
    };
    let same = match (decl, payload) {
        (VariantPayload::Unit, TransitionPayload::Unit) => true,
        (_, TransitionPayload::Expr(e)) => {
            matches!(&**e, Expr::Ident { name, .. } if state.binding.as_ref() == Some(name))
        }
        _ => false,
    };
    (state.state_tag == *state_tag && same).then(|| event.event_key.clone())
}
