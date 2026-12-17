//! A close is allowed only for the subject of the request which answered.
//! Work backwards from the close. An entry cancels older attempts, so only
//! sends *into this state* and decisions that stay here matter. A stay may
//! preserve other attempts, even another attempt of the very same method.
mod affix;
mod batch;
pub(crate) use batch::batch_moves;
mod continuity;
mod earlier;
pub(super) mod inferred;
mod initial_pair;
mod risk;
use super::{
    arguments, Decision, Env, Evaluate, Exit, Machine, Origin, Program, Step, TransitionPayload,
};
use crate::ast::{Expr, ExternalOp, FieldDecl, TypeDecl, VariantPayload};
use crate::checker::Diagnostic;
use crate::codegen_ts::to_camel;
use std::collections::{BTreeMap, BTreeSet};

struct Rule {
    reply: String,
    op: String,
    ty: String,
    field: String,
    param: String,
}

#[derive(Clone)]
struct Issued {
    op: String,
    event: String,
    params: Env,
    // (argument, direct field, object read before issuing this attempt)
    reads: Vec<(String, String, Origin)>,
    line: usize,
}

struct Commit {
    from: String,
    trigger: String,
    stay: bool,
    saved: Origin,
    sent: Vec<Issued>,
    line: usize,
}

struct Release {
    reply: String,
    state: String,
    value: Origin,
    line: usize,
    ordinal: usize,
    unconditional: bool,
}

#[derive(Default)]
struct Flow {
    infer_guards: bool,
    handles: BTreeSet<String>,
    next_handle: usize,
    incoming: BTreeMap<String, Vec<Commit>>,
    releases: Vec<Release>,
}

enum Tracking {
    DeclaredKey,
    InferredFields,
    WholeHandle,
}

// Keep the location read separate from the field's value origin. A helper
// can create a different handle using the first one's ID. An alias of the
// ID still denotes its original read until another binding hides the name.
#[derive(Clone, Default)]
struct Scope {
    values: Env,
    reads: BTreeMap<String, (String, Origin)>,
}

impl Scope {
    fn new(values: Env) -> Self {
        Self {
            values,
            ..Self::default()
        }
    }

    fn read(&self, p: &Program, value: &Expr) -> Option<(String, Origin)> {
        match value {
            Expr::Field { base, field, .. } => {
                let holder = Evaluate::new(p).origin(base, &self.values);
                matches!(holder, Origin::Path(_)).then(|| (field.clone(), holder))
            }
            Expr::Ident { name, .. } if name != "now" => self.reads.get(name).cloned(),
            Expr::If {
                then_expr,
                else_expr,
                ..
            } => {
                let yes = self.read(p, then_expr)?;
                (yes == self.read(p, else_expr)?).then_some(yes)
            }
            _ => None,
        }
    }

    fn bind(&mut self, name: &str, value: Origin) {
        self.reads.remove(name);
        self.values.insert(name.into(), value);
    }
}

impl Flow {
    fn steps(
        &mut self,
        p: &Program,
        state: &str,
        reply: &str,
        steps: &[Step],
        scope: &mut Scope,
        sent: &mut Vec<Issued>,
    ) {
        for step in steps {
            let env = &scope.values;
            match step {
                Step::Let { name, value, .. } => {
                    // A whole handle constructed here has a distinct origin
                    // even when every field agrees. These names are local to
                    // a decision and cannot justify a move across a stay.
                    let origin = match value {
                        Expr::RecordLit { type_name, .. } if self.handles.contains(type_name) => {
                            self.next_handle += 1;
                            Origin::Path(vec!["new".into(), self.next_handle.to_string()])
                        }
                        _ => Evaluate::new(p).origin(value, env),
                    };
                    let read = if self.handles.is_empty() {
                        None
                    } else {
                        scope.read(p, value)
                    };
                    scope.bind(name, origin);
                    if let Some(read) = read {
                        scope.reads.insert(name.to_string(), read);
                    }
                }
                Step::Send {
                    key,
                    args,
                    bind,
                    line,
                    ..
                } => {
                    let params = args
                        .iter()
                        .map(|a| (a.param.name.clone(), Evaluate::new(p).origin(a.value, env)))
                        .collect();
                    let mut reads = Vec::new();
                    if !self.handles.is_empty() {
                        for a in args {
                            if matches!(a.param.name.as_str(), "timeout" | "safe_until") {
                                continue;
                            }
                            if let Some((field, holder)) = scope.read(p, a.value) {
                                reads.push((a.param.name.clone(), field, holder));
                            }
                        }
                    }
                    sent.push(Issued {
                        op: key.clone(),
                        event: if reply.is_empty() {
                            "init".into()
                        } else {
                            reply.into()
                        },
                        params,
                        reads,
                        line: *line,
                    });
                    if let Some(name) = bind {
                        scope.values.remove(*name);
                        scope.reads.remove(*name);
                    }
                }
                Step::Close {
                    target,
                    line,
                    ordinal,
                } => self.releases.push(Release {
                    state: state.to_string(),
                    reply: reply.to_string(),
                    value: Evaluate::new(p).origin(target, env),
                    line: *line,
                    ordinal: *ordinal,
                    unconditional: false,
                }),
                Step::Borrow {
                    tag,
                    binding,
                    scrutinee,
                    yes,
                    no,
                    ..
                } => {
                    let mut branch = scope.clone();
                    if let Some(b) = binding {
                        branch.bind(b, Evaluate::new(p).origin(scrutinee, env).payload(tag));
                    }
                    // A borrow cannot transfer ownership. Include both
                    // possible sets of commands in the enclosing decision.
                    self.steps(p, state, reply, yes, &mut branch, sent);
                    self.steps(p, state, reply, no, &mut scope.clone(), sent);
                }
                Step::Emit { .. } | Step::Cancel { .. } | Step::Reply { .. } => {}
            }
        }
    }

    fn visit(
        &mut self,
        p: &Program,
        state: &str,
        reply: &str,
        d: &Decision,
        mut scope: Scope,
        mut sent: Vec<Issued>,
    ) {
        self.steps(p, state, reply, &d.steps, &mut scope, &mut sent);
        match &d.exit {
            Exit::Commit {
                target,
                payload,
                entered,
                line,
                ..
            } => {
                let saved = match payload {
                    TransitionPayload::Expr(e) => Evaluate::new(p).origin(e, &scope.values),
                    TransitionPayload::Fields(fs) => Evaluate::new(p).fields(fs, &scope.values),
                    TransitionPayload::Unit => Origin::Unknown,
                };
                self.incoming
                    .entry(target.tag.clone())
                    .or_default()
                    .push(Commit {
                        from: state.to_owned(),
                        trigger: reply.to_owned(),
                        stay: !entered,
                        saved,
                        sent,
                        line: *line,
                    });
            }
            Exit::Branch { cond, yes, no } => {
                let mut when_true = scope.clone();
                if self.infer_guards {
                    earlier::refine(p, cond, &mut when_true.values, &mut scope.values);
                }
                self.visit(p, state, reply, yes, when_true, sent.clone());
                self.visit(p, state, reply, no, scope, sent);
            }
            Exit::Case {
                scrutinee, arms, ..
            } => {
                let value = Evaluate::new(p).origin(scrutinee, &scope.values);
                for arm in arms {
                    let mut branch = scope.clone();
                    if let Some(name) = arm.binding {
                        branch.bind(name, value.payload(arm.tag));
                    }
                    self.visit(p, state, reply, &arm.body, branch, sent.clone());
                }
            }
        }
    }

    fn read(p: &Program, m: &Machine, tracking: Tracking) -> Self {
        let mut flow = Self {
            infer_guards: matches!(tracking, Tracking::InferredFields),
            ..Self::default()
        };
        let args = arguments(m);
        let types = super::lineage::types(p);
        if matches!(tracking, Tracking::WholeHandle) {
            for (name, ty) in &types {
                if matches!(
                    ty,
                    TypeDecl::Record {
                        is_linear: true,
                        ..
                    }
                ) {
                    flow.handles.insert(name.to_string());
                }
            }
        }
        let mut init = args.clone();
        for f in &m.decl.init.params {
            init.insert(f.name.clone(), Origin::arg(to_camel(&f.name)));
        }
        flow.visit(p, "", "", &m.initial, Scope::new(init), vec![]);
        for state in &m.states {
            let tag = &state.source.state_tag;
            let mut env = args.clone();
            if let Some(name) = &state.source.binding {
                let whole = matches!(tracking, Tracking::WholeHandle);
                env.insert(name.clone(), snapshot(p, tag, &types, whole));
            }
            for on in &state.reactions {
                for pat in on.patterns {
                    let mut branch = env.clone();
                    if let Some(name) = &pat.binding {
                        // A single event occurrence, local to this decision.
                        branch.insert(name.clone(), Origin::Path(vec!["arrival".into()]));
                    }
                    let first = flow.releases.len();
                    flow.visit(p, tag, &pat.event_key, &on.body, Scope::new(branch), vec![]);
                    // Unkeyed closes disappear during code generation. Only
                    // a top-level close is certain given an accepted answer.
                    for close in &mut flow.releases[first..] {
                        close.unconditional = on.body.steps.iter().any(|s| {
                            matches!(s, Step::Close { line, ordinal, .. }
                                    if *line == close.line && *ordinal == close.ordinal)
                        });
                    }
                }
            }
        }
        flow
    }
}

// A nominal state can name an imported record or an alias to one. Stop
// after at most one visit per declaration even if aliases form a cycle.
pub(super) fn record_fields<'a>(
    types: &BTreeMap<&str, &'a TypeDecl>,
    name: &str,
) -> Option<&'a [FieldDecl]> {
    let mut current = name;
    for _ in 0..types.len() {
        match *types.get(current)? {
            TypeDecl::Record { fields, .. } => return Some(fields),
            TypeDecl::Alias { base, .. } if base.args.is_empty() => current = &base.name,
            _ => return None,
        }
    }
    None
}

// Expand the outer record so that "stay Running(r with { retries: ... })"
// still gives an exact expression for an untouched child.
fn snapshot(p: &Program, tag: &str, types: &BTreeMap<&str, &TypeDecl>, whole: bool) -> Origin {
    let base = Origin::Path(vec!["saved".into()]);
    let payload = p
        .state_versions
        .iter()
        .find(|v| v.version == p.version)
        .and_then(|v| v.states.iter().find(|s| s.tag == tag))
        .map(|s| &s.payload);
    let fields = match payload {
        Some(VariantPayload::Fields(fields)) => Some(fields.as_slice()),
        // For a direct slot, expanding a saved Lease to its fields would
        // make a constructor with identical fields look like a move.
        Some(VariantPayload::Single(ty)) if !whole && ty.args.is_empty() => {
            record_fields(types, &ty.name)
        }
        _ => None,
    };
    let Some(fields) = fields else { return base };
    Origin::Record {
        fields: fields
            .iter()
            .map(|f| (to_camel(&f.name), base.clone().get(&f.name)))
            .collect(),
        complete: true,
    }
}

// None means this arm cannot match the known constructor. Unknown is a
// possible value and must block equality. Never transport an event root
// into a *different* decision, even when the event names agree.
fn substitute(key: &Origin, saved: &Origin) -> Option<Origin> {
    match key {
        Origin::Path(path) if path[0] == "saved" => {
            let mut v = saved.clone();
            for field in &path[1..] {
                v = if let Some(tag) = field.strip_prefix('@') {
                    if let Origin::Cases(cases) = v {
                        cases.get(tag)?.clone()
                    } else {
                        v.payload(tag)
                    }
                } else {
                    v.get(field)
                };
            }
            Some(v)
        }
        Origin::Binary(op, a, b) => Some(Origin::Binary(
            op.clone(),
            Box::new(substitute(a, saved)?),
            Box::new(substitute(b, saved)?),
        )),
        _ => Some(key.clone()),
    }
}

fn precise(key: &Origin, local: bool) -> bool {
    match key {
        Origin::Path(path) => {
            matches!(path[0].as_str(), "arg" | "saved") || (local && path[0] == "arrival")
        }
        Origin::Int(_) | Origin::Bool(_) | Origin::Literal(_) => true,
        Origin::Binary(_, a, b) => precise(a, local) && precise(b, local),
        _ => false,
    }
}

enum Gap<'a> {
    Unresolved(usize, &'static str),
    Sources {
        send: &'a Issued,
        request: &'a Origin,
        handle: Origin,
        via_stay: Option<usize>,
    },
}

impl Gap<'_> {
    fn diagnostic(self, close: &Release, rule: &Rule) -> Diagnostic {
        let (line, reason) = match self {
            Self::Unresolved(line, reason) => (line, reason.to_string()),
            Self::Sources {
                send,
                request,
                handle,
                ..
            } => (
                send.line,
                format!(
                    "The command uses {}, the handle uses {}",
                    request.describe(),
                    handle.describe().replace(".@Some.", ".")
                ),
            ),
        };
        Diagnostic {
            code: "E0211",
            line,
            message: format!(
                "`{}` must close the matching job on line {} ({}.{} = request.{}). {reason}",
                rule.reply, close.line, rule.ty, rule.field, rule.param
            ),
            help: Some(
                "send the saved handle's field and preserve it while that request can answer"
                    .into(),
            ),
        }
    }
}

impl Flow {
    fn prove(&self, close: &Release, rule: &Rule) -> Result<(), Gap<'_>> {
        self.check(close, rule, |_, request, handle| request == handle)
    }

    fn check(
        &self,
        close: &Release,
        rule: &Rule,
        mut matches: impl FnMut(&str, &Origin, &Origin) -> bool,
    ) -> Result<(), Gap<'_>> {
        let edges = self
            .incoming
            .get(&close.state)
            .map(Vec::as_slice)
            .unwrap_or_default();
        let mut pending = vec![(close.value.clone().get(&rule.field), None)];
        let mut proven = Vec::new();
        let mut found = false;
        while let Some((key, via_stay)) = pending.pop() {
            if proven.contains(&key) {
                continue;
            }
            if !precise(&key, false) || key.size() > 256 || proven.len() >= 512 {
                return Err(Gap::Unresolved(
                    close.line,
                    "the saved key is not determined by the incoming decisions",
                ));
            }
            for edge in edges {
                let requests = edge.sent.iter().filter(|s| s.op == rule.op);
                if !edge.stay && requests.clone().next().is_none() {
                    continue;
                }
                let Some(value) = substitute(&key, &edge.saved) else {
                    continue;
                };
                for req in requests {
                    let subject = req.params.get(&rule.param).unwrap_or(&Origin::Unknown);
                    if !precise(&value, true) || !matches(&edge.from, subject, &value) {
                        return Err(Gap::Sources {
                            send: req,
                            request: subject,
                            handle: value,
                            via_stay,
                        });
                    }
                    found = true;
                }
                if edge.stay {
                    if !precise(&value, false) {
                        return Err(Gap::Unresolved(
                            edge.line,
                            "a stay may change the job while its request is outstanding",
                        ));
                    }
                    // Close the induction under every stay, even those
                    // where that particular request may already be gone.
                    pending.push((value, Some(edge.line)));
                }
            }
            proven.push(key);
        }
        if found {
            Ok(())
        } else {
            Err(Gap::Unresolved(
                close.line,
                "no issuing path for this handle was found",
            ))
        }
    }
}

pub(crate) fn check_release_keys(p: &Program, m: &Machine) -> Result<(), Diagnostic> {
    let mut rules = BTreeMap::new();
    for ext in &p.externals {
        for op in &ext.ops {
            let ExternalOp::Send { name, replies, .. } = op else {
                continue;
            };
            for r in replies {
                if let (Some(ty), Some((field, param))) = (&r.closes_type, &r.closes_key) {
                    let op = format!("{}.{name}", ext.name);
                    let reply = format!("{op}::{}", r.tag);
                    rules.insert(
                        reply.clone(),
                        Rule {
                            reply,
                            op,
                            ty: ty.clone(),
                            field: field.clone(),
                            param: param.clone(),
                        },
                    );
                }
            }
        }
    }
    if !rules.is_empty() {
        let flow = Flow::read(p, m, Tracking::DeclaredKey);
        for close in &flow.releases {
            if let Some(rule) = rules.get(&close.reply) {
                flow.prove(close, rule)
                    .map_err(|gap| gap.diagnostic(close, rule))?;
            }
        }
    }
    Ok(())
}
