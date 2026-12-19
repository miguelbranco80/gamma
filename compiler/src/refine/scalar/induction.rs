//! A second view of the checked decisions for inductive inference. Preserve
//! every commit, even when its input can never be delivered. An unknown
//! guard admits both continuations and a missing term proves no equality.
//! Nothing here consumes the TLA+ projection, TLC graph or owner claims.
mod aliases;
pub(super) use aliases::kind as input_kind;
mod ambient;
mod coverage;
mod evaluations;
mod expressions;
pub(crate) mod launch;
mod observations;
mod reply_schema;
mod returns;
mod snapshots;
mod text;
mod variants;
mod validators;
mod view_expressions;
mod view_reads;
mod words;
use super::{and, Env, Kind, Query, Value};
use crate::{
    ast::*,
    codegen_ts,
    decision::{Decision, Exit, Module, Step},
    json::{string, strings},
    refine::{ensure, Check},
};
use std::collections::BTreeMap;

type Shape = BTreeMap<String, String>;
const SLOT_LIMIT: usize = 64;

pub(super) fn declaration<'a>(p: &'a Program, name: &str) -> Option<&'a TypeDecl> {
    // Keep ordinary aliases transparent when projecting a record or sum.
    // Refined and generic aliases need separate admission semantics.
    let mut current = name;
    for _ in 0..=12 {
        let mut definitions = std::iter::once(p)
            .chain(&p.imported_modules)
            .flat_map(|m| &m.types)
            .filter(|d| match d {
                TypeDecl::Record { name, .. } | TypeDecl::Enum { name, .. }
                | TypeDecl::Alias { name, .. } => name == current,
            });
        let (Some(definition), None) = (definitions.next(), definitions.next()) else { return None };
        match definition {
            TypeDecl::Record { .. } | TypeDecl::Enum { .. } => return Some(definition),
            TypeDecl::Alias { base, refinement: None, .. } if base.args.is_empty() => {
                current = &base.name;
            }
            _ => return None,
        }
    }
    None
}

fn record<'a>(p: &'a Program, name: &str) -> Option<&'a [FieldDecl]> {
    let TypeDecl::Record { fields, .. } = declaration(p, name)? else { return None };
    Some(fields)
}

fn record_result<'a>(p: &'a Program, callee: &str, arity: usize) -> Option<&'a FnDecl> {
    p.functions.iter().find(|f| {
        f.name == callee && f.params.len() == arity && f.ret_ty.args.is_empty() && record(p, &f.ret_ty.name).is_some()
    })
}

#[derive(Clone, Copy, PartialEq)]
enum Pass {
    Plain,
    Named,
    Refined,
    Generic,
}

// Only validated primitive domains are assumed. Ignoring an alias's
// refinement increases the set of values to check. Keep source spellings
// until the independent replay reads a generated TypeScript field.
fn component(p: &Program, out: &mut Shape, key: &str, ty: &TypeRef, depth: u8, pass: Pass) {
    // Keep the same record depth whether or not the path passes through
    // a variant. A plain saved.head.payment.operation should
    // be available whenever saved.tail.#Some.payment.operation would be.
    if depth > 4 || out.len() >= SLOT_LIMIT {
        return;
    }
    let ty = match pass {
        Pass::Generic => aliases::generic(p, ty).unwrap_or(ty),
        _ => ty,
    };
    if !ty.args.is_empty() {
        variants::slots(p, out, key, ty, depth, pass);
    } else if aliases::kind(p, &ty.name).is_ok() {
        out.insert(key.into(), ty.name.clone());
    } else if let Some(fields) = match pass {
        Pass::Refined | Pass::Generic => aliases::record(p, &ty.name).map(|r| r.base),
        _ => record(p, &ty.name),
    } {
        for f in fields {
            component(p, out, &format!("{key}.{}", f.name), &f.ty, depth + 1, pass);
        }
    } else if pass != Pass::Plain {
        variants::slots(p, out, key, ty, depth, pass);
    }
}

fn plain_components(p: &Program, roots: &[(String, &TypeRef)], depth: u8) -> Shape {
    let mut out = Shape::new();
    // Spend only spare slots on named sums. A wide enum at the start
    // of a record must not displace a previously projected sibling.
    for pass in [Pass::Plain, Pass::Named] {
        for (key, ty) in roots {
            component(p, &mut out, key, ty, depth, pass);
        }
    }
    out
}

fn components(p: &Program, roots: Vec<(String, &TypeRef)>, depth: u8) -> Shape {
    // Add refined records and aliases for generic sums in separate
    // passes. Neither can evict an earlier field at the slot limit.
    let mut out = plain_components(p, &roots, depth);
    for pass in [Pass::Refined, Pass::Generic] {
        for (key, ty) in &roots {
            component(p, &mut out, key, ty, depth, pass);
        }
    }
    out
}

fn shape(p: &Program, key: &str, payload: &VariantPayload) -> Shape {
    match payload {
        VariantPayload::Unit => Shape::new(),
        VariantPayload::Single(ty) => components(p, vec![(key.into(), ty)], 0),
        VariantPayload::Fields(fields) => components(p, fields.iter()
            .map(|f| (format!("{key}.{}", f.name), &f.ty)).collect(), 1),
    }
}

fn object<'a>(entries: impl Iterator<Item = (&'a String, &'a String)>) -> String {
    entries
        .map(|(k, v)| format!("{}:{}", string(k), string(v)))
        .collect::<Vec<_>>()
        .join(",")
}

fn primitives(p: &Program, shape: &Shape) -> String {
    types(p, shape, false)
}

fn types(p: &Program, shape: &Shape, internal: bool) -> String {
    shape
        .iter()
        .filter(|(name, _)| name.contains('#') == internal)
        .map(|(name, ty)| format!("{}:{}", string(name), string(aliases::base(p, ty))))
        .collect::<Vec<_>>()
        .join(",")
}

fn terms(values: &Env) -> String {
    object(values.iter().map(|(k, v)| (k, &v.term)))
}

// Removing a variable must also erase all its projections, including
// fields whose replacement has no scalar translation.
fn clear(env: &mut Env, key: &str) {
    let prefix = format!("{key}.");
    env.retain(|name, _| name != key && !name.starts_with(&prefix));
}

fn copy(env: &Env, key: &str, dest: &str) -> Env {
    let prefix = format!("{key}.");
    env.iter()
        .filter(|(name, _)| *name == key || name.starts_with(&prefix))
        .map(|(name, value)| (format!("{dest}{}", &name[key.len()..]), value.clone()))
        .collect()
}

fn name(e: &Expr) -> Option<String> {
    match e {
        Expr::Ident { name, .. } => Some(name.clone()),
        Expr::Field { base, field, .. } => Some(format!("{}.{field}", name(base)?)),
        _ => None,
    }
}

#[derive(Clone, Copy)]
enum Projection {
    Standard,
    Witnesses,
    Views,
    Receipts,
    Events,
}

impl Projection {
    fn keeps_appends(self) -> bool {
        matches!(self, Self::Standard | Self::Views | Self::Events)
    }
}

struct Plan<'a> {
    p: &'a Program,
    record_tests: &'a crate::checker::equalities::Index<'a>,
    results: &'a BTreeMap<String, Vec<String>>,
    projection: Projection,
    q: Query,
    rows: Vec<String>,
    gaps: std::collections::BTreeSet<String>,
    paths: usize,
    commits: usize,
    sites: Vec<String>,
    names: BTreeMap<String, String>,
    work: usize,
    projections: usize,
    nesting: usize,
    text: Option<text::Text>,
    word_tests: Vec<String>,
}

impl<'a> Plan<'a> {
    fn new(
        p: &'a Program,
        record_tests: &'a crate::checker::equalities::Index<'a>,
        results: &'a BTreeMap<String, Vec<String>>,
        projection: Projection,
        q: Query,
    ) -> Self {
        Self {
            p,
            record_tests,
            results,
            projection,
            q,
            rows: vec![],
            gaps: Default::default(),
            paths: 0,
            commits: 0,
            sites: vec![],
            names: BTreeMap::new(),
            work: 0,
            projections: 0,
            nesting: 0,
            text: None,
            word_tests: vec![],
        }
    }
}

// Migrations need the complete result and the cost of all eager work.
// Keep opaque terms and fresh-state invariants out of this comparison.
pub(super) fn saved_values(
    p: &Program,
    q: &mut Query,
    env: &Env,
    payload: &TransitionPayload,
) -> Check<(Env, String)> {
    let index = crate::checker::equalities::Index::checked(p)?;
    let results = BTreeMap::new();
    let mut plan = Plan::new(p, &index, &results, Projection::Standard, std::mem::take(q));
    let value = match payload {
        TransitionPayload::Expr(e) => plan.pure(p, env, e, 0),
        TransitionPayload::Fields(fs) => plan.object(p, env, None, fs, 0),
        TransitionPayload::Unit => None,
    }
    .ok_or("Incomplete saved expression")?;
    ensure(plan.gaps.is_empty(), "Incomplete saved evaluation")?;
    *q = plan.q;
    Ok((value.at("value"), value.safe))
}

// Use only the checked expression evaluator. A partial decision projection
// is insufficient for a two-sided comparison of guard admission.
pub(super) fn guard_predicate(p: &Program, q: &mut Query, env: &Env, e: &Expr) -> Check<Value> {
    let index = crate::checker::equalities::Index::checked(p)?;
    let results = BTreeMap::new();
    let mut plan = Plan::new(p, &index, &results, Projection::Standard, std::mem::take(q));
    let value = plan.pure(p, env, e, 0).and_then(|v| v.scalar());
    *q = plan.q;
    value.ok_or_else(|| format!("Unsupported guard expression on line {}", e.line()))
}

#[derive(Clone, Default)]
struct Route {
    env: Env,
    tests: Vec<String>,
    sends: Vec<String>,
    local_replies: Vec<String>,
    local_answers: Vec<String>,
    // Handler-local evaluation indices on this prefix, including guarded work.
    evaluations: Vec<usize>,
}

impl Plan<'_> {
    fn vars(&mut self, shape: &Shape) -> Check<(Env, Vec<String>)> {
        let mut env = Env::new();
        let mut domains = vec![];
        for (name, ty) in shape {
            let v = self.q.variable(aliases::kind(self.p, ty)?, name);
            domains.push(self.q.domain(self.p, aliases::base(self.p, ty), &v)?);
            env.insert(name.clone(), v);
        }
        domains.extend(variants::domains(&env));
        Ok((env, domains))
    }

    fn scalar(&mut self, env: &Env, expr: &Expr) -> Option<Value> {
        if let Some(key) = name(expr) {
            return env.get(&key).cloned();
        }
        self.checked(env, expr)?.scalar()
    }

    fn fields(&mut self, dest: &str, result: &mut Env, env: &Env, updates: &[(String, Expr)]) {
        for (field, expr) in updates {
            let key = format!("{dest}.{field}");
            // A declaration collision is a checker error. Also forget any
            // previous member mapping to the same host field.
            let prefix = format!("{dest}.");
            let wire = codegen_ts::to_camel(field);
            result.retain(|old, _| {
                !old.strip_prefix(&prefix)
                    .is_some_and(|tail| codegen_ts::to_camel(tail.split('.').next().unwrap()) == wire)
            });
            result.extend(self.value(&key, env, expr));
        }
    }

    // Scalar projections of an expression *when it returns*. An
    // untranslated field or exhausted budget leaves an unknown value.
    // In particular never carry a replaced record's old projection.
    fn value(&mut self, dest: &str, env: &Env, expr: &Expr) -> Env {
        if self.projections >= 8192 || self.nesting >= 24 {
            self.gaps.insert("Record projection budget exceeded".into());
            return Env::new();
        }
        self.projections += 1;
        self.nesting += 1;
        let value = self.project(dest, env, expr);
        self.nesting -= 1;
        value
    }

    // Names are display hints only. Terms remain the sole identity of
    // the calculated values even when a helper rebinds a source name.
    fn name_number(&mut self, name: &str, values: &Env) {
        if self.names.len() >= 128 || name.len() > 40 {
            return;
        }
        if let Some(v) = values.get(name) {
            if v.kind == Kind::Number && v.term.starts_with('t') {
                self.names
                    .entry(v.term.clone())
                    .or_insert_with(|| name.into());
            }
        }
    }

    fn project(&mut self, dest: &str, env: &Env, expr: &Expr) -> Env {
        if let Some(source) = name(expr) {
            return copy(env, &source, dest);
        }
        let mut result = Env::new();
        match expr {
            Expr::Block { lets, tail, .. } => {
                let mut local = env.clone();
                for binding in lets {
                    let value = self.value(&binding.name, &local, &binding.value);
                    self.name_number(&binding.name, &value);
                    clear(&mut local, &binding.name);
                    local.extend(value);
                }
                return self.value(dest, &local, tail);
            }
            Expr::Call {
                module: None,
                callee,
                args,
                ..
            } => {
                let Some(f) = record_result(self.p, callee, args.len()) else {
                    return self.result_fields(dest, env, expr);
                };
                // Evaluate all arguments in the caller, then start a fresh
                // function scope. No machine field is visible implicitly.
                let mut local = Env::new();
                for (param, arg) in f.params.iter().zip(args) {
                    local.extend(self.value(&param.name, env, arg));
                }
                return self.value(dest, &local, &f.body);
            }
            Expr::Match { .. } | Expr::Call { .. } => {
                return self.result_fields(dest, env, expr);
            }
            Expr::Field { base, field, .. } => {
                let body = self.value("$record", env, base);
                return copy(&body, &format!("$record.{field}"), dest);
            }
            Expr::If {
                cond,
                then_expr,
                else_expr,
                ..
            } => {
                let left = self.value(dest, env, then_expr);
                let right = self.value(dest, env, else_expr);
                let test = self.scalar(env, cond).filter(|v| v.kind == Kind::Boolean);
                return self.join_fields(test.as_ref(), &left, &right);
            }
            Expr::Variant { tag, payload, .. } => return self.constructor(dest, env, tag, payload),
            Expr::RecordLit { fields, .. } => self.fields(dest, &mut result, env, fields),
            Expr::RecordWith { base, updates, .. } => {
                result = self.value(dest, env, base);
                result.remove(dest);
                self.fields(dest, &mut result, env, updates);
            }
            _ => {
                // A fresh result per append keeps the scalar projection
                // unconstrained. A separate comparison links it to the
                // source words. Witness and receipt queries use their
                // own treatment of text shared across executions.
                let append = self.projection.keeps_appends()
                    && self.text.is_none()
                    && matches!(expr, Expr::BinOp { op, .. } if op == "+");
                if append {
                    self.text = Some(text::Text::default());
                }
                if let Some(v) = self.scalar(env, expr) {
                    result.insert(dest.to_string(), v);
                }
                if append {
                    self.text = None;
                }
            }
        }
        result
    }

    // Nested borrow scopes may issue requests without changing local
    // bindings after the scope. An unconstrained bit admits either arm.
    fn steps(&mut self, route: &mut Route, steps: &[Step], guard: &str) -> Check<()> {
        for step in steps {
            let joins = self.q.text_joins.len();
            self.evaluate_step(route, step, guard);
            match step {
                Step::Let { name, value, .. } => {
                    let first = self.q.text_joins.len();
                    let start = self.q.text_comparisons.len();
                    let mut new = self.value(name, &route.env, value);
                    self.name_number(name, &new);
                    // The projected constructor flags travel with aliases.
                    // Attach any word conditions to the original helper
                    // evaluation while the caller's inputs are still in scope.
                    if matches!(self.projection, Projection::Witnesses)
                        && !self.results.is_empty()
                        && matches!(value, Expr::Call { module: None, .. })
                        && self.q.text_joins.len() > first
                        && new.keys().any(|key| key.strip_prefix(*name).is_some_and(|s| s.starts_with(".#is_")))
                    {
                        self.record_words(&route.env, first, start);
                    }
                    // A Boolean local may hold the guard. Use prior joins
                    // only as a hint to retry an opaque binding in its own
                    // scope. Never export a synthetic string identity.
                    if matches!(self.projection, Projection::Witnesses)
                        && new.is_empty()
                        && self.q.text_joins.len() > joins
                    {
                        if let Some(bit) = self.decision_test(&route.env, value) {
                            new.insert((*name).into(), bit);
                        }
                    }
                    clear(&mut route.env, name);
                    route.env.extend(new);
                }
                Step::Send {
                    key,
                    line,
                    bind,
                    args,
                    readonly,
                    local,
                    ..
                } => {
                    let mut fields = Env::new();
                    let mut roots = vec![];
                    let mut timing = String::new();
                    for arg in args {
                        if !local && matches!(arg.param.name.as_str(), "timeout" | "safe_until") {
                            // The runner consumes these separately from the payload.
                            // Distinguish an opaque expression from an absent cutoff.
                            let key = codegen_ts::to_camel(&arg.param.name);
                            let value = self
                                .scalar(&route.env, arg.value)
                                .filter(|v| v.kind == Kind::Number)
                                .map(|v| string(&v.term))
                                .unwrap_or_else(|| "null".into());
                            timing.push_str(&format!(r#","{key}":{value}"#));
                            continue;
                        }
                        let key = format!("sent.{}", arg.param.name);
                        roots.push((key.clone(), &arg.param.ty));
                        fields.extend(self.value(&key, &route.env, arg.value));
                    }
                    let outgoing = components(self.p, roots, 0);
                    let kind = if *local {
                        "local"
                    } else if *readonly {
                        "read"
                    } else {
                        "write"
                    };
                    route.sends.push(format!(
                        r#"{{"operation":{},"kind":"{kind}","line":{line},"when":{},"fields":{{{}}},"shape":{{{}}},"slots":{{{}}}{timing}}}"#,
                        string(key),
                        string(guard),
                        terms(&fields),
                        primitives(self.p, &outgoing),
                        types(self.p, &outgoing, true)
                    ));
                    if let Some(name) = bind {
                        clear(&mut route.env, name);
                    }
                }
                Step::Borrow {
                    tag, binding, scrutinee, yes, no, line,
                } => {
                    let original = route.env.clone();
                    let bit = self.choose(&mut route.env, scrutinee, tag, *binding).unwrap_or_else(|| {
                        self.gaps.insert(format!("Either borrow arm at L{line}"));
                        self.q.variable(Kind::Boolean, "borrow").term
                    });
                    self.steps(route, yes, &format!("(and {guard} {bit})"))?;
                    route.env = original.clone();
                    self.steps(route, no, &format!("(and {guard} (not {bit}))"))?;
                    route.env = original;
                }
                // A Writer can advance to a second subject and send in
                // the same decision. Keep the borrow guard on the reply.
                Step::Reply { key, line, subject, value } => {
                    route.local_replies.push(guard.into());
                    // Local sends queue a single argument. This opposite
                    // direction resumes a caller in the Writer commit.
                    // Keep its position among sends and both expressions.
                    if matches!(self.projection, Projection::Events) {
                        let subject = self.value("subject", &route.env, subject);
                        let answer = self.value("answer", &route.env, value);
                        route.local_answers.push(format!(
                            r#"{{"operation":{},"line":{line},"before":{},"subject":{{{}}},"answer":{{{}}}}}"#,
                            string(key), route.sends.len(), terms(&subject), terms(&answer)
                        ));
                    }
                }
                Step::Close { .. } | Step::Cancel { .. } | Step::Emit { .. } => {}
            }
        }
        Ok(())
    }

    fn walk(
        &mut self,
        routes: &mut Vec<String>,
        mut r: Route,
        d: &Decision,
        open: &mut bool,
    ) -> Check<()> {
        let begin = self.sites.len();
        self.steps(&mut r, &d.steps, "true")?;
        // A sibling may use the same line and even the same expression.
        // Inherit the actual path, never infer membership from a label.
        let events = matches!(self.projection, Projection::Events);
        let record = |r: &mut Route, end| {
            if events {
                r.evaluations.extend(begin..end);
            }
        };
        match &d.exit {
            Exit::Commit {
                target,
                payload,
                entered,
                line,
                timer,
                ..
            } => {
                self.evaluate_target(&r, target, payload, *timer);
                record(&mut r, self.sites.len());
                let path = if events {
                    format!(r#","evaluations":{:?}"#, r.evaluations)
                } else { String::new() };
                let choices = self.receipt_variants(&r, target, payload)
                    .unwrap_or_else(|| vec![(and(&r.tests), *payload, String::new())]);
                // Several receipt variants can represent one syntactic commit.
                let commit = self.commits;
                self.commits += 1;
                self.paths += choices.len();
                ensure(self.paths <= 1024, "Too many source paths")?;
                let parts = choices.len();
                for (i, (when, payload, variant)) in choices.into_iter().enumerate() {
                    let partition = if parts > 1 {
                        format!(r#","partition":[{i},{parts}]"#)
                    } else { String::new() };
                    // Only the receipt query links joins across different
                    // executions. Restrict this to the terminal expression.
                    let receipt = target.is_terminal && matches!(self.projection, Projection::Receipts);
                    if receipt {
                        self.text = Some(text::Text::default());
                    }
                    let mut updates = match payload {
                        TransitionPayload::Unit => Env::new(),
                        TransitionPayload::Expr(e) => self.value("saved", &r.env, e),
                        TransitionPayload::Fields(fields) => {
                            let mut result = Env::new();
                            self.fields("saved", &mut result, &r.env, fields);
                            result
                        }
                    };
                    if receipt {
                        self.text = None;
                    }
                    if let (Some(names), TransitionPayload::Expr(value)) =
                        (self.results.get(&target.tag), payload)
                    {
                        updates.extend(self.returned_bits(names, &r.env, value, 0));
                    }
                    let observed = self.observation(&target.tag, &updates);
                    let answers = if r.local_answers.is_empty() {
                        String::new()
                    } else {
                        format!(r#","localAnswers":[{}]"#, r.local_answers.join(","))
                    };
                    routes.push(format!(
                        r#"{{"commit":{commit}{partition},"to":{},"entered":{entered},"line":{line},"when":{},"updates":{{{}}},"sends":[{}],"localReplies":[{}]{answers}{observed}{variant}{path}}}"#,
                        string(&target.tag),
                        string(&when),
                        terms(&updates),
                        r.sends.join(","),
                        strings(&r.local_replies)
                    ));
                }
            }
            Exit::Branch { cond, yes, no } => {
                self.evaluate_condition(&r, cond);
                record(&mut r, self.sites.len());
                let mut a = r.clone();
                if let Some(v) = self.decision_test(&r.env, cond) {
                    // A successful decision used this Boolean. Do not
                    // assume any additional validator ruled out a path.
                    a.tests.push(v.term.clone());
                    r.tests.push(format!("(not {})", v.term));
                } else {
                    *open = true;
                    self.gaps.insert(format!("Either test result at L{}", cond.line()));
                }
                self.walk(routes, a, yes, open)?;
                self.walk(routes, r, no, open)?;
            }
            Exit::Case { arms, scrutinee, .. } => {
                self.evaluate_condition(&r, scrutinee);
                record(&mut r, self.sites.len());
                for arm in arms {
                    let mut branch = r.clone();
                    if let Some(test) = self.choose(&mut branch.env, scrutinee, arm.tag, arm.binding) {
                        branch.tests.push(test);
                    } else {
                        *open = true;
                        self.gaps.insert(format!("Unknown match arm at L{}", scrutinee.line()));
                    }
                    self.walk(routes, branch, &arm.body, open)?;
                }
            }
        }
        Ok(())
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Ingress {
    Caller,
    Reply,
    Timer,
}

struct Entry<'a> {
    state: &'a StateBlock,
    source: &'a Shape,
    pat: &'a EventPattern,
    payload: Option<&'a VariantPayload>,
    ingress: Option<Ingress>,
}

impl Plan<'_> {
    fn handler(&mut self, context: &Shape, event: Option<Entry>, line: usize, d: &Decision) -> Check<()> {
        let mut inputs = context.clone();
        let launch = event.is_none();
        let payload = event.as_ref().and_then(|e| e.payload);
        let ingress = event.as_ref().and_then(|e| e.ingress);
        let caller = ingress == Some(Ingress::Caller);
        // The generated protocol validates declared local and remote
        // payloads before stepping, including direct deliveries. The
        // clock channel instead checks the stored firing identity.
        let validated = matches!(ingress, Some(Ingress::Caller | Ingress::Reply));
        let mut route = Route::default();
        let mut bindings = vec![];
        for f in &self.p.machine.as_ref().unwrap().params {
            bindings.push((format!("start.{}", f.name), f.name.as_str()));
        }
        let mut from = "null".to_owned();
        let mut trigger = "null".to_owned();
        if let Some(entry) = event {
            from = string(&entry.state.state_tag);
            trigger = string(&entry.pat.event_key);
            inputs.extend(entry.source.clone());
            if let Some(b) = &entry.state.binding {
                bindings.push(("saved".into(), b));
            }
            if let Some(payload) = entry.payload {
                inputs.extend(shape(self.p, "input", payload));
            }
            if let Some(b) = &entry.pat.binding {
                bindings.push(("input".into(), b));
            }
        } else {
            for f in &self.p.machine.as_ref().unwrap().init.params {
                bindings.push((format!("init.{}", f.name), &f.name));
            }
        }
        inputs.insert("now".to_string(), "Instant".to_string());
        bindings.push(("now".into(), "now"));
        let (env, mut domain) = self.vars(&inputs)?;
        for (source, binding) in &bindings {
            clear(&mut route.env, binding);
            route.env.extend(copy(&env, source, binding));
        }
        let mut routes = vec![];
        self.sites.clear();
        self.names.clear();
        let (mut valid, numbers) = self.validated(&inputs, &env);
        let input_numbers = if caller
            && !numbers.is_empty()
            && matches!(
                self.projection,
                Projection::Standard | Projection::Witnesses
            ) {
            format!(r#""inputNumbers":{},"#, string(&and(&numbers)))
        } else {
            String::new()
        };
        if let Some(payload) = payload {
            let mut tests = self.input_records(payload, &env);
            if !tests.is_empty() {
                tests.push(valid);
                valid = and(&tests);
            }
        }
        let admission = if matches!(self.projection, Projection::Events) {
            self.admission(&env, launch, if validated { payload } else { None })
        } else {
            String::new()
        };
        let start = self.word_tests.len();
        // An unsupported decision may admit every exit in *this* handler.
        // Unrelated handlers, even on the same line, can still be exact.
        let mut open = false;
        self.walk(&mut routes, route, d, &mut open)?;
        let guard = if open { r#""openGuard":true,"# } else { "" };
        domain.extend_from_slice(&self.word_tests[start..]);
        ensure(!routes.is_empty(), "Handler without a commit")?;
        self.rows.push(format!(
            r#"{{"from":{from},"event":{trigger},"line":{line},"domain":{},"valid":{},{input_numbers}{guard}{admission}"shape":{{{}}},"slots":{{{}}},"vars":{{{}}},"routes":[{}],"sites":[{}],"names":{{{}}},"ambient":{}}}"#,
            string(&and(&domain)), string(&valid), primitives(self.p, &inputs), types(self.p, &inputs, true), terms(&env), routes.join(","), self.sites.join(","), object(self.names.iter()), ambient::reads(d)
        ));
        Ok(())
    }
}

pub(crate) fn plan(module: &Module, label: &str) -> Check<String> {
    build(module, label, &BTreeMap::new(), Projection::Standard)
}

pub(crate) fn witness_plan(
    module: &Module,
    label: &str,
    results: &BTreeMap<String, Vec<String>>,
) -> Check<String> {
    build(module, label, results, Projection::Witnesses)
}

pub(crate) fn observation_plan(module: &Module, label: &str) -> Check<String> {
    build(module, label, &BTreeMap::new(), Projection::Views)
}

pub(crate) fn event_plan(module: &Module, label: &str) -> Check<String> {
    build(module, label, &BTreeMap::new(), Projection::Events)
}

pub(crate) fn receipt_plan(module: &Module, label: &str) -> Check<String> {
    build(module, label, &BTreeMap::new(), Projection::Receipts)
}

fn build(
    module: &Module,
    label: &str,
    results: &BTreeMap<String, Vec<String>>,
    projection: Projection,
) -> Check<String> {
    let p = module.program;
    let machine = module.machine.as_ref().ok_or("Expected a machine")?;
    let version = p
        .state_versions
        .iter()
        .find(|s| s.version == p.version)
        .ok_or("Missing schema")?;
    let start = machine.decl.params.iter().map(|f| (format!("start.{}", f.name), &f.ty));
    let init = machine.decl.init.params.iter().map(|f| (format!("init.{}", f.name), &f.ty));
    let initial = components(p, start.chain(init).collect(), 0);
    let context = initial.iter().filter(|(k, _)| k.starts_with("start."))
        .map(|(k, v)| (k.clone(), v.clone())).collect::<Shape>();
    let mut events: BTreeMap<_, _> = p
        .events
        .iter()
        .map(|e| (e.tag.clone(), (&e.payload, Ingress::Caller)))
        .collect();
    for timer in machine
        .states
        .iter()
        .filter_map(|s| s.source.timer.as_ref())
    {
        if let Some((_, ingress)) = events.get_mut(&timer.event_name) {
            *ingress = Ingress::Timer;
        }
    }
    for ext in &p.externals {
        for op in &ext.ops {
            if let ExternalOp::Send { name, replies, .. } = op {
                for reply in replies {
                    events.insert(
                        format!("{}.{name}::{}", ext.name, reply.tag),
                        (&reply.payload, Ingress::Reply),
                    );
                }
            }
        }
    }
    let record_tests = crate::checker::equalities::Index::checked(p)?;
    let fresh = || Plan::new(p, &record_tests, results, projection, Query::default());
    let mut plan = fresh();
    let mut saved = BTreeMap::new();
    let mut states = vec![];
    for s in &version.states {
        let mut fields = shape(p, "saved", &s.payload);
        if let Some(names) = results.get(&s.tag) {
            ensure(s.is_terminal && !names.is_empty(), "Invalid terminal result schema")?;
            for name in names {
                fields.insert(format!("saved.#returns.{name}"), "Bool".into());
            }
        }
        states.push(format!(
            r#"{{"tag":{},"terminal":{},"shape":{{{}}},"slots":{{{}}}}}"#,
            string(&s.tag),
            s.is_terminal,
            primitives(p, &fields),
            types(p, &fields, true)
        ));
        saved.insert(&s.tag, fields);
    }
    plan.handler(&initial, None, machine.decl.init.line, &machine.initial)?;
    for state in &machine.states {
        let source = saved.get(&state.source.state_tag).ok_or("Missing state schema")?;
        for r in &state.reactions {
            for pat in r.patterns {
                let entry = Entry {
                    state: state.source,
                    source,
                    pat,
                    payload: events.get(&pat.event_key).map(|(payload, _)| *payload),
                    ingress: events.get(&pat.event_key).map(|(_, ingress)| *ingress),
                };
                plan.handler(&context, Some(entry), r.line, &r.body)?;
            }
        }
    }
    let callers = p.events.iter().map(|e| e.tag.clone()).collect::<Vec<_>>();
    let timers = machine
        .states
        .iter()
        .filter_map(|s| {
            let t = s.source.timer.as_ref()?;
            Some(format!(
                r#"{{"state":{},"event":{},"delayMs":{}}}"#,
                string(&s.source.state_tag),
                string(&t.event_name),
                t.duration_ms
            ))
        })
        .collect::<Vec<_>>();
    let source = codegen_ts::emit_typescript(module, label, "@gamma/runtime");
    let snapshots = fresh().snapshots(&context, &plan.q)
        .unwrap_or_else(|e| format!(r#"{{"error":{}}}"#, string(&e)));
    let comparisons = plan.q.text_comparisons.iter()
        .map(|row| format!("[{}]", strings(row)))
        .collect::<Vec<_>>()
        .join(",");
    let joins = plan.q.text_joins.iter()
        .map(|row| format!("[{}]", strings(row)))
        .collect::<Vec<_>>()
        .join(",");
    let numbers = plan
        .q
        .numbers
        .iter()
        .map(ToString::to_string)
        .collect::<Vec<_>>()
        .join(",");
    Ok(format!(
        concat!(
            r#"{{{}"guardSource":{},"assignmentSource":{},"guardFunctions":{},"textComparisons":[{}],"source":{},"smt":{},"context":{{{}}},"states":[{}],"handlers":[{}],"#,
            r#""viewCopies":{},"viewConstants":{},"viewText":{},"viewOptions":{},"replySchema":{},"coverage":{},"callers":[{}],"timers":[{}],"constants":[{}],"strings":[{}],"joins":[{}],"gaps":[{}],"snapshots":{}}}"#
        ),
        if matches!(projection, Projection::Views) {
            view_expressions::read(p) + &view_reads::read(p)
        } else if matches!(projection, Projection::Witnesses) {
            reply_schema::witness_guards(p)
        } else {
            String::new()
        },
        crate::decision::guards::references(p, true),
        crate::decision::guards::assignments(p),
        crate::decision::guards::functions(p),
        comparisons,
        string(&source),
        string(&plan.q.lines),
        primitives(p, &context),
        states.join(","),
        plan.rows.join(","),
        crate::verify::view_copies(p),
        crate::verify::view_constants(p),
        crate::verify::view_text(p),
        crate::verify::view_options(p),
        reply_schema::read(p, machine.decl),
        coverage::inventory(machine),
        strings(&callers),
        timers.join(","),
        numbers,
        strings(&plan.q.strings),
        joins,
        strings(&plan.gaps.into_iter().collect::<Vec<_>>()),
        snapshots
    ))
}
