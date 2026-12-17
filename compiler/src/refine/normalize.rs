//! A proof-only normal form for simple local rewrites. Work on checked copies.
//! Neither execution nor replay uses the rewritten copies. If either copy
//! fails checking or their complete generated programs differ, discard both.
//! A validated predicate can also supply a separate source induction term.
use super::emitted;
use crate::ast::*;
use std::collections::{BTreeMap, BTreeSet};
mod bindings;
mod helpers;
mod option;
mod predicates;
pub(super) mod order;
pub(super) mod projected;
mod reads;
mod values;
pub(super) use predicates::record_test;

pub(super) struct Common {
    pub left: Program,
    pub right: Program,
    pub source: String,
    pub rules: Vec<String>,
}

pub(super) fn common(a: &Program, b: &Program) -> Option<Common> {
    let mut rules = BTreeSet::new();
    let mut left = a.clone();
    let mut right = b.clone();
    Pass::helpers(a, &mut rules).predicates(b, &mut left.functions);
    Pass::helpers(b, &mut rules).predicates(a, &mut right.functions);
    // A helper rewrite can suffice on its own. Avoid attributing a change
    // to the ordering of handlers or to a record update common to both.
    let source = matching(&left, &right, &rules).or_else(|| {
        Pass::decisions(a, b, &mut rules, &mut left)?;
        Pass::decisions(b, a, &mut rules, &mut right)?;
        // Ignore versus explicit inert stay is resolved before comparing
        // the remaining dispatch lists.
        let before = &mut left.machine.as_mut()?.handlers;
        let after = &mut right.machine.as_mut()?.handlers;
        for (s, t) in before.iter_mut().zip(after) {
            if s.state_tag == t.state_tag && different_dispatch(s, t) && split_cases(s) && split_cases(t) {
                rules.insert("the grouping or order of disjoint handlers");
            }
        }
        matching(&left, &right, &rules)
    })?;
    Some(Common {
        left,
        right,
        source,
        rules: rules.into_iter().map(str::to_owned).collect(),
    })
}

fn matching(left: &Program, right: &Program, rules: &Rules) -> Option<String> {
    if rules.is_empty() {
        return None;
    }
    let source = emitted(left).ok()?;
    (source == emitted(right).ok()?).then_some(source)
}

// Only validated inputs, the current clock and copies of these. The checker
// also admits opaque or calculated values whose evaluation may fail. Never
// derive a fact just from a let annotation or a callee's declared result.
#[derive(Clone, Copy)]
enum Shape<'a> {
    Scalar(&'static str),
    Fields(&'a [FieldDecl], Option<&'a str>),
    Unknown,
}

impl Shape<'_> {
    // Comparisons need the representation. Calling a helper that checks
    // a Nat also needs evidence of nonnegativity on the actual read.
    fn scalar(self) -> Option<&'static str> {
        match self {
            Self::Scalar("Nat" | "Duration" | "Instant" | "AttemptId") => Some("Int"),
            Self::Scalar(kind) => Some(kind),
            _ => None,
        }
    }
}

type Env<'a> = BTreeMap<String, Shape<'a>>;
type Rules = BTreeSet<&'static str>;

const MAX: u64 = 9_007_199_254_740_991;

// Match the safe integer check at each operation in runtime/src/arithmetic.ts.
// An unsafe intermediate stays an operation and blocks its parent too.
// Integer division truncates toward zero. Never fold string concatenation.
fn arithmetic(e: &Expr) -> Option<i64> {
    let literal = |arg: &Expr| match arg {
        Expr::IntLit(n, _) if n.unsigned_abs() <= MAX => Some(*n),
        _ => None,
    };
    let (op, a, b) = match e {
        Expr::UnaryOp { op, expr, .. } if op == "-" => ("-", 0, literal(expr)?),
        Expr::BinOp { op, lhs, rhs, .. } => (op.as_str(), literal(lhs)?, literal(rhs)?),
        _ => return None,
    };
    let n = match op {
        "+" => a.checked_add(b),
        "-" => a.checked_sub(b),
        "*" => a.checked_mul(b),
        "/" => a.checked_div(b),
        _ => None,
    }?;
    (n.unsigned_abs() <= MAX).then_some(n)
}

struct Pass<'a, 'r> {
    p: &'a Program,
    task: bool,
    rules: &'r mut Rules,
    inlined: BTreeSet<String>,
    extra: BTreeSet<&'a str>,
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
                "Int" => return Shape::Scalar("Int"),
                "Nat" => return Shape::Scalar("Nat"),
                "Duration" => return Shape::Scalar("Duration"),
                "Instant" => return Shape::Scalar("Instant"),
                "AttemptId" => return Shape::Scalar("AttemptId"),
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
                Some(TypeDecl::Record {
                    fields,
                    name,
                    is_sealed,
                    is_linear,
                    ..
                }) => {
                    let ordinary = !is_sealed && !is_linear;
                    return Shape::Fields(fields, ordinary.then_some(name));
                }
                Some(TypeDecl::Alias { base, .. }) => ty = base,
                _ => break,
            }
        }
        Shape::Unknown
    }

    fn payload(&self, payload: &'a VariantPayload) -> Shape<'a> {
        match payload {
            VariantPayload::Fields(fs) => Shape::Fields(fs, None),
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
                if let Shape::Fields(fs, _) = self.read(env, base) {
                    if let Some(f) = fs.iter().find(|f| f.name == *field) {
                        return self.ty(&f.ty);
                    }
                }
                Shape::Unknown
            }
            Expr::BoolLit(..) => Shape::Scalar("Bool"),
            Expr::StrLit(..) => Shape::Scalar("String"),
            Expr::IntLit(n, _) if n.unsigned_abs() <= MAX => Shape::Scalar("Int"),
            _ => Shape::Unknown,
        }
    }

    fn test(&self, env: &Env<'a>, op: &str, lhs: &Expr, rhs: &Expr) -> bool {
        let (Some(a), Some(b)) = (self.read(env, lhs).scalar(), self.read(env, rhs).scalar()) else {
            return false;
        };
        a == b && (matches!(op, "==" | "!=") || (a == "Int" && matches!(op, "<" | ">" | "<=" | ">=")))
    }

    // Exact validated records have no extra keys. Copy only projections of
    // a validated read. Keep update expressions once and in source order,
    // even if an expression might fail. Gamma record values compare by key.
    fn expanded_update(&self, env: &Env<'a>, value: &Expr) -> Option<Expr> {
        let Expr::RecordWith { base, updates, line } = value else {
            return None;
        };
        let Shape::Fields(decl, Some(name)) = self.read(env, base) else {
            return None;
        };
        let mut keys = BTreeSet::new();
        let mut fields = vec![];
        let mut pending = updates.iter().peekable();
        for f in decl {
            if !keys.insert(crate::codegen_ts::to_camel(&f.name)) {
                return None;
            }
            if pending.peek().is_some_and(|(k, _)| *k == f.name) {
                fields.push(pending.next()?.clone());
            } else {
                let field = Expr::Field {
                    base: base.clone(),
                    field: f.name.clone(),
                    line: *line,
                };
                fields.push((f.name.clone(), field));
            }
        }
        pending.next().is_none().then(|| Expr::RecordLit {
            type_name: name.into(),
            fields,
            line: *line,
        })
    }

    // The helper's input and result validators must both be total on the
    // supplied read. Nat, Duration, user refinements and record cloning are
    // deliberately outside this rule. A discarded second argument is eager.
    fn identity(&self, callee: &str, arg: Shape) -> bool {
        let Some(kind) = arg.scalar() else {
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
            Expr::UnaryOp { expr, .. } => self.expr(env, expr),
            Expr::RecordLit { fields, .. }
            | Expr::RecordWith {
                updates: fields, ..
            } => {
                for (_, value) in fields {
                    self.expr(env, value);
                }
            }
            Expr::Call {
                module: None,
                callee,
                args,
                ..
            } => {
                if self.extra.contains(callee.as_str()) {
                    if let Some(body) = self.option_case(env, callee, args) {
                        self.inlined.insert(callee.clone());
                        self.rules.insert("a helper matching a known Option constructor");
                        *e = body;
                        return;
                    }
                    if let Some((mut body, rule)) = self.expanded_call(env, callee, args) {
                        self.expr(env, &mut body);
                        self.inlined.insert(callee.clone());
                        self.rules.insert(rule);
                        *e = body;
                        return;
                    }
                }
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
                self.choice(env, cond, then_expr, else_expr);
                self.expr(env, then_expr);
                self.expr(env, else_expr);
            }
            _ => {}
        }
        if let Some(n) = arithmetic(e) {
            self.rules.insert("checked integer arithmetic on literals");
            *e = Expr::IntLit(n, e.line());
        }
    }

    // Both expressions and transitions evaluate the condition once and
    // only evaluate the chosen arm. Swapping arms can preserve a partial
    // test too. Reordering within the test still requires total operands.
    fn choice<T>(&mut self, env: &Env<'a>, cond: &mut Expr, yes: &mut T, no: &mut T) {
        self.expr(env, cond);
        orient(cond, yes, no, self.rules);
        if let Some((normal, reversed)) = self.guard(env, cond) {
            *cond = normal;
            if reversed {
                std::mem::swap(yes, no);
            }
            self.rules
                .insert("the order or negation of total comparisons");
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
                    let shape = if self.total_test(&env, value) {
                        Shape::Scalar("Bool")
                    } else {
                        self.read(&env, value)
                    };
                    let fresh = env.insert(name.clone(), shape).is_none();
                    // Task lowering inserts frame loads before every resume
                    // and may need them again to construct the next frame.
                    if !self.task
                        && fresh
                        && annotation.is_none()
                        && matches!(shape, Shape::Scalar(_) | Shape::Fields(_, Some(_)))
                    {
                        aliases.push((index, matches!(shape, Shape::Fields(_, Some(_)))));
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
        for (i, record) in aliases.into_iter().rev() {
            let (before, rest) = block.stmts.split_at_mut(i + 1);
            let Stmt::Let { name, value, .. } = &before[i] else {
                unreachable!()
            };
            if adjacent(name, value, record, rest, &mut block.tail) {
                if !reads::remaining(name, rest, &block.tail) {
                    block.stmts.remove(i);
                }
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
                self.choice(&env, cond, then_block, else_block);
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
                TransitionPayload::Expr(e) => {
                    self.expr(&env, e);
                    if let Some(expanded) = self.expanded_update(&env, e) {
                        **e = expanded;
                        self.rules.insert("a record update with unchanged fields copied");
                    }
                }
                TransitionPayload::Fields(fs) => {
                    for (_, v) in fs {
                        self.expr(&env, v);
                    }
                }
                _ => {}
            },
            Transition::Match { arms, .. } => {
                for arm in arms {
                    let mut nested = env.clone();
                    if let Some(b) = &arm.binding {
                        nested.insert(b.clone(), Shape::Unknown);
                    }
                    self.block(nested, &mut arm.block);
                }
            }
        }
    }

    fn decisions(p: &'a Program, other: &Program, rules: &mut Rules, result: &mut Program) -> Option<()> {
        let mut pass = Pass {
            p,
            task: p.machine.as_ref()?.is_task,
            rules,
            inlined: BTreeSet::new(),
            extra: p
                .functions
                .iter()
                .filter(|f| !other.functions.iter().any(|g| g.name == f.name))
                .map(|f| f.name.as_str())
                .collect(),
        };
        let m = result.machine.as_mut()?;
        if !pass.task {
            bindings::align(m, other.machine.as_ref()?, pass.rules);
        }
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
        // Remove only an extra inlined declaration. emitted() runs the
        // checker again, including when reattaching the enforcement rules.
        result
            .functions
            .retain(|f| !pass.inlined.contains(&f.name) || other.functions.iter().any(|g| f.name == g.name));
        Some(())
    }
}

// A conditional reads the same test once and executes only one arm.
// Both equality operators compile to $same(lhs, rhs) in this order.
// The operands and either arm may be partial. Never commute them.
fn orient<T>(cond: &mut Expr, yes: &mut T, no: &mut T, rules: &mut Rules) {
    while let Expr::UnaryOp { op, expr, .. } = cond {
        if op != "!" {
            break;
        }
        *cond = std::mem::replace(expr.as_mut(), Expr::BoolLit(false, 0));
        std::mem::swap(yes, no);
        rules.insert("a negated test with swapped branches");
    }
    if let Expr::BinOp { op, .. } = cond {
        if op == "!=" {
            *op = "==".into();
            std::mem::swap(yes, no);
            rules.insert("an inverted equality branch");
        }
    }
}

fn different_dispatch(a: &StateBlock, b: &StateBlock) -> bool {
    a.ons.len() != b.ons.len()
        || a.ons.iter().zip(&b.ons).any(|(x, y)| {
            x.patterns
                .iter()
                .map(|p| &p.event_key)
                .ne(y.patterns.iter().map(|p| &p.event_key))
        })
}

// Dispatch is a switch on exactly one event key. Each handler returns.
// Keep every body, including its keyed close checks for the selected event.
// Do not split a shared payload binding or change priority between cases.
fn split_cases(state: &mut StateBlock) -> bool {
    let mut keys = BTreeSet::new();
    let unique = state
        .defers
        .iter()
        .chain(&state.ignores)
        .all(|(key, _)| keys.insert(key));
    if !unique
        || state.ons.iter().any(|on| {
            on.patterns.is_empty()
                || on.patterns.len() > 64
                || on
                    .patterns
                    .iter()
                    .any(|pat| !keys.insert(&pat.event_key) || (on.patterns.len() > 1 && pat.binding.is_some()))
        })
    {
        return false;
    }
    let mut cases = vec![];
    for on in std::mem::take(&mut state.ons) {
        if on.patterns.len() == 1 {
            cases.push(on);
            continue;
        }
        for pattern in on.patterns {
            cases.push(OnHandler {
                patterns: vec![pattern],
                body: on.body.clone(),
                line: on.line,
            });
        }
    }
    cases.sort_by(|a, b| a.patterns[0].event_key.cmp(&b.patterns[0].event_key));
    state.ons = cases;
    true
}

fn path(e: &Expr) -> Option<String> {
    match e {
        Expr::Ident { name, .. } => Some(name.clone()),
        Expr::Field { base, field, .. } => Some(format!("{}.{field}", path(base)?)),
        _ => None,
    }
}

// Replace direct reads only, stopping at any binder. All copies are
// total reads. Keep the binding if a later occurrence still needs it.
fn adjacent(
    name: &str,
    value: &Expr,
    record: bool,
    rest: &mut [Stmt],
    tail: &mut Transition,
) -> bool {
    let direct = |mut expr: &mut Expr| {
        // For a validated ordinary record, substitute the base of a
        // projection. Keep each selected field in place. Never descend
        // into a computation, conditional expression or binder.
        if record {
            while let Expr::Field { base, .. } = expr {
                expr = base;
            }
        }
        if matches!(expr, Expr::Ident { name: use_name, .. } if use_name == name) {
            *expr = value.clone();
            true
        } else {
            false
        }
    };
    // A plain, validated path cannot fail when used in a helper argument.
    // Leave the call, argument evaluation order and all binders in place.
    // In particular don't move a computation into a conditional expression.
    let replace = |expr: &mut Expr| {
        if let Expr::Call {
            module: None, args, ..
        } = expr
        {
            if path(value).is_none() {
                return false;
            }
            let mut found = false;
            for arg in args {
                found |= direct(arg);
            }
            found
        } else {
            direct(expr)
        }
    };
    let mut used = false;
    for step in rest {
        let (args, stop) = match step {
            // The initializer still uses the old scope. Never cross the
            // new binding. The rest of the block may still need the alias.
            Stmt::Let { value: rhs, .. } => return used | replace(rhs),
            Stmt::Send { args, bind, .. } => (args, bind.is_some()),
            Stmt::Emit { args, .. } => (args, false),
            _ => return used,
        };
        for (_, v) in args {
            used |= replace(v);
        }
        if stop {
            return used;
        }
    }
    used | match tail {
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
