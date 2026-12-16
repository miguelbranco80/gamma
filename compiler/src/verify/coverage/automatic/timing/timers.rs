//! A source comparison is related to an entry timer only by a shared
//! clock origin. Read the lexical slot that is actually tested. Independent
//! rearming, inherited timestamps and arbitrary helpers need more evidence.
use super::{Graph, Program, TlaOutput};
use crate::ast::{Expr, TransitionPayload};
use crate::codegen_tla::numbers::Update;
use crate::decision::{Decision, Exit, Module, Step};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Clone)]
enum Value {
    Now,
    Literal(u64),
    After(u64),
    Context(String),
    Saved(String), // empty for a scalar state payload
    Test(String, String, usize),
    Other,
}
type Env = BTreeMap<String, Value>;

fn read(e: &Expr, env: &Env) -> Value {
    use Value::*;
    match e {
        Expr::Ident { name, .. } if name == "now" => Now,
        Expr::Ident { name, .. } => env.get(name).cloned().unwrap_or(Other),
        Expr::IntLit(n, _) if *n >= 0 => Literal(*n as u64),
        Expr::Field { base, field, .. } => match read(base, env) {
            Saved(s) if s.is_empty() => Saved(field.clone()),
            Context(path) => Context(format!("{path}.{field}")),
            _ => Other,
        },
        Expr::BinOp { lhs, op, rhs, line } => match (read(lhs, env), op.as_str(), read(rhs, env)) {
            (Now, "+", Literal(n)) | (Literal(n), "+", Now) => After(n),
            (Now, sign @ ("<" | "<=" | ">" | ">=" | "==" | "!="), Saved(f)) => Test(f, sign.into(), *line),
            (Saved(f), sign, Now) => {
                let swapped = match sign {
                    "<" => ">",
                    "<=" => ">=",
                    ">" => "<",
                    ">=" => "<=",
                    "==" | "!=" => sign,
                    _ => return Other,
                };
                Test(f, swapped.into(), *line)
            }
            _ => Other,
        },
        Expr::UnaryOp { op, expr, .. } if op == "!" => match read(expr, env) {
            Test(f, sign, line) => {
                let opposite = match sign.as_str() {
                    "<" => ">=",
                    "<=" => ">",
                    ">" => "<=",
                    ">=" => "<",
                    "==" => "!=",
                    _ => "==",
                };
                Test(f, opposite.into(), line)
            }
            _ => Other,
        },
        _ => Other,
    }
}

#[derive(Default)]
pub(super) struct Source {
    cutoffs: BTreeMap<String, BTreeSet<Option<String>>>,
    tests: BTreeSet<(String, String, String, usize)>,
    scalar: BTreeMap<String, Vec<(bool, Update)>>,
    timeouts: BTreeMap<String, BTreeSet<Option<u64>>>,
}

impl Source {
    // The same immutable context path or absolute literal at every source
    // issue is sufficient even when there is no saved state-field copy.
    pub(super) fn common(&self, op: &str) -> Option<String> {
        unique(self.cutoffs.get(op)?)
    }
    fn steps(&mut self, steps: &[Step], env: &mut Env) {
        for step in steps {
            match step {
                Step::Let { name, value, .. } => {
                    env.insert((*name).into(), read(value, env));
                }
                Step::Send {
                    local: false,
                    key,
                    args,
                    bind,
                    ..
                } => {
                    let cutoff = args.iter().find(|arg| arg.param.name == "safe_until");
                    let fixed = cutoff.and_then(|arg| match read(arg.value, env) {
                        Value::Literal(n) => Some(format!("literal {n}")),
                        Value::Context(name) => Some(format!("context {name}")),
                        _ => None,
                    });
                    self.cutoffs.entry(key.clone()).or_default().insert(fixed);
                    let timeout = args.iter().find(|arg| arg.param.name == "timeout");
                    let literal = timeout.and_then(|arg| match read(arg.value, env) {
                        Value::Literal(n) => Some(n),
                        _ => None,
                    });
                    self.timeouts.entry(key.clone()).or_default().insert(literal);
                    if let Some(name) = bind {
                        env.remove(*name);
                    }
                }
                Step::Borrow { binding, yes, no, .. } => {
                    let mut then_env = env.clone();
                    if let Some(name) = binding {
                        then_env.remove(*name);
                    }
                    self.steps(yes, &mut then_env);
                    self.steps(no, &mut env.clone());
                }
                _ => {}
            }
        }
    }

    fn visit(&mut self, state: &str, d: &Decision, mut env: Env) {
        self.steps(&d.steps, &mut env);
        match &d.exit {
            Exit::Branch { cond, yes, no } => {
                if let Value::Test(field, sign, line) = read(cond, &env) {
                    self.tests.insert((state.into(), field, sign, line));
                }
                self.visit(state, yes, env.clone());
                self.visit(state, no, env);
            }
            Exit::Case { arms, .. } => {
                for arm in arms {
                    let mut inside = env.clone();
                    if let Some(name) = arm.binding {
                        inside.remove(name);
                    }
                    self.visit(state, &arm.body, inside);
                }
            }
            Exit::Commit {
                target,
                payload,
                entered,
                ..
            } => {
                // Route.fields describes record writes. Scalar payloads
                // have no field and need this separate source observation.
                let value = match payload {
                    TransitionPayload::Expr(x) => match read(x, &env) {
                        Value::After(n) => Update::After(n),
                        Value::Now => Update::After(0),
                        Value::Saved(f) => Update::Increment(f, 0),
                        _ => Update::Unknown,
                    },
                    _ => Update::Unknown,
                };
                self.scalar
                    .entry(target.tag.clone())
                    .or_default()
                    .push((*entered, value));
            }
        }
    }

    pub(super) fn collect(p: &Program) -> Self {
        let mut src = Source::default();
        let m = Module::lower(p).expect("checked decisions").machine.unwrap();
        let context: Env = m
            .decl
            .params
            .iter()
            .map(|x| (x.name.clone(), Value::Context(x.name.clone())))
            .collect();
        let mut init = context.clone();
        for arg in &m.decl.init.params {
            init.remove(&arg.name);
        }
        src.visit("", &m.initial, init);
        for state in m.states {
            for h in state.reactions {
                let mut env = context.clone();
                if let Some(name) = &state.source.binding {
                    env.insert(name.clone(), Value::Saved(String::new()));
                }
                for pattern in h.patterns {
                    if let Some(name) = &pattern.binding {
                        env.remove(name);
                    }
                }
                src.visit(&state.source.state_tag, &h.body, env);
            }
        }
        src
    }
}

pub(super) struct Comparison {
    pub state: String,
    pub event: String,
    pub after: u64,
    pub field: String,
    pub sign: String,
    pub line: usize,
    pub offset: Option<u64>,
    pub preserved: bool,
}

impl Comparison {
    pub fn status(&self) -> &'static str {
        match (self.offset, self.preserved) {
            (Some(ms), true) if ms == self.after => "equal",
            (Some(_), true) => "different",
            _ => "unverified",
        }
    }
}

pub(super) struct Race {
    pub state: String,
    pub event: String,
    pub after: u64,
    pub operation: String,
    pub timeout: Option<u64>,
}

fn unique<T: Clone + Ord>(ns: &BTreeSet<Option<T>>) -> Option<T> {
    ns.first().cloned().flatten().filter(|_| ns.len() == 1)
}

pub(super) fn analyze(g: &Graph, p: &Program, m: &TlaOutput, source: &Source) -> (Vec<Comparison>, Vec<Race>) {
    let mut guards = vec![];
    let mut races = vec![];
    for block in &p.machine.as_ref().unwrap().handlers {
        let Some(timer) = &block.timer else { continue };
        let state = &block.state_tag;
        let event = &timer.event_name;
        let after = timer.duration_ms;
        let armed = |s: &super::super::State| s.tag == *state && s.timer != Some(0);
        if !g.states.iter().any(|s| armed(s)) {
            continue;
        }
        for (_, field, sign, line) in source.tests.iter().filter(|(name, ..)| name == state) {
            let mut offsets = BTreeSet::new();
            let mut preserved = true;
            let mut write = |entered: bool, update: &Update| {
                if entered {
                    offsets.insert(match update {
                        Update::After(n) => Some(*n),
                        _ => None,
                    });
                } else if !matches!(update, Update::Increment(name, 0) if name == field) {
                    preserved = false;
                }
            };
            if field.is_empty() {
                for (entered, value) in source.scalar.get(state).into_iter().flatten() {
                    write(*entered, value);
                }
            } else {
                for route in m.routes.iter().filter(|r| r.to == *state) {
                    write(route.entered, &route.fields.get(field));
                }
            }
            guards.push(Comparison {
                state: state.clone(),
                event: event.clone(),
                after,
                field: field.clone(),
                sign: sign.clone(),
                line: *line,
                offset: unique(&offsets),
                preserved,
            });
        }
        // An actual timer firing followed by enter retires prior attempts.
        // Replaying an old timer is not a firing of this incarnation.
        let mut interrupted = BTreeSet::new();
        for (i, s) in g.states.iter().enumerate() {
            if armed(s)
                && g.steps[i]
                    .iter()
                    .any(|e| e.label.starts_with("Step_") && e.event == event && e.entered)
            {
                interrupted.extend(&s.pending);
            }
        }
        for op in interrupted {
            if let Some(timeouts) = source.timeouts.get(op) {
                races.push(Race {
                    state: state.clone(),
                    event: event.clone(),
                    after,
                    operation: op.clone(),
                    timeout: unique(timeouts),
                });
            }
        }
    }
    (guards, races)
}
