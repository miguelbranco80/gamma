//! Keep path conditions as data until rendering. The graph auditor can
//! then evaluate a path without parsing the generated TLA+ expression.
use super::numbers::{Fields, Test};
use super::values::{Bindings, Value};
use super::LeafTransition;
use crate::ast::Expr;
use crate::decision::{Decision, Exit, Step};
use std::collections::BTreeSet;

#[derive(Clone, Debug)]
pub(crate) enum Guard {
    Clock(bool),
    Number(Test, usize),
    Handle(String, bool),
    Tag(String, String, bool),
    // This test depends on data outside the model. Both paths are needed.
    Open(usize),
}

impl Guard {
    fn condition(vars: &Bindings, test: &Expr) -> Self {
        match vars.eval(test) {
            Value::Expired(past) => Self::Clock(past),
            Value::Test(n) => Self::Number(n, test.line()),
            _ => Self::Open(test.line()),
        }
    }

    fn pattern(vars: &Bindings, scrutinee: &Expr, tag: &str) -> Self {
        if let Some(slot) = vars.enum_slot(scrutinee) {
            return Self::Tag(slot, tag.into(), true);
        }
        if let Some(field) = vars.handle(scrutinee) {
            match tag {
                "Some" => return Self::Handle(field, true),
                "None" => return Self::Handle(field, false),
                _ => {}
            }
        }
        Self::Open(scrutinee.line())
    }

    fn opposite(mut self) -> Self {
        match &mut self {
            Self::Clock(b) | Self::Handle(_, b) | Self::Tag(_, _, b) => *b = !*b,
            Self::Number(t, _) => t.negated = !t.negated,
            Self::Open(_) => {}
        }
        self
    }

    fn render(&self) -> Option<String> {
        let signed = |b| if b { "" } else { "~" };
        Some(match self {
            Self::Clock(past) => format!("{}past_safe_until", signed(*past)),
            Self::Number(t, _) => t.guard(),
            Self::Handle(f, live) => format!("{}lin_{f}", signed(*live)),
            Self::Tag(f, tag, yes) => {
                format!("slot_{f} {} \"{tag}\"", if *yes { "=" } else { "/=" })
            }
            Self::Open(_) => return None,
        })
    }
}

#[derive(Clone, Debug, Default)]
pub(super) struct PathFacts {
    pub vars: Bindings,
    pub guards: Vec<Guard>,
    pub fields: Fields,
    pub sent_deadlines: BTreeSet<String>,
    pub closed: BTreeSet<String>,
    pub any_close: bool,
    pub cancelled_at: Option<usize>,
}

impl PathFacts {
    pub fn condition(&self) -> Option<String> {
        self.guards
            .iter()
            .filter_map(Guard::render)
            .reduce(|a, b| format!("({a} /\\ {b})"))
    }
}

#[derive(Clone)]
struct Path {
    facts: PathFacts,
    sends: Vec<String>,
}

impl Path {
    fn split(mut self, guard: Guard) -> (Self, Self) {
        let mut pass = self.clone();
        pass.facts.guards.push(guard.clone());
        self.facts.guards.push(guard.opposite());
        (pass, self)
    }

    fn steps(self, steps: &[Step]) -> Vec<Self> {
        let mut paths = vec![self];
        for step in steps {
            if let Step::Borrow {
                tag,
                binding,
                scrutinee,
                yes,
                no,
                ..
            } = step
            {
                let mut next = Vec::new();
                for path in paths {
                    let outer = path.facts.vars.clone();
                    let guard = Guard::pattern(&outer, scrutinee, tag);
                    let (mut pass, fail) = path.split(guard);
                    if let Some(name) = binding {
                        pass.facts.vars.bind(name, Value::Unknown);
                    }
                    for mut result in pass.steps(yes).into_iter().chain(fail.steps(no)) {
                        // Keep effects, discard branch-local bindings.
                        result.facts.vars.clone_from(&outer);
                        next.push(result);
                    }
                }
                paths = next;
                continue;
            }
            for path in &mut paths {
                let flow = &mut path.facts;
                match step {
                    Step::Let { name, value, .. } => flow.vars.bind(name, flow.vars.eval(value)),
                    Step::Cancel { line, .. } => flow.cancelled_at = Some(*line),
                    Step::Close { target, .. } => {
                        flow.any_close = true;
                        if let Some(slot) = flow.vars.handle(target) {
                            flow.closed.insert(slot);
                        }
                    }
                    Step::Send {
                        key, args, bind, ..
                    } => {
                        for arg in args {
                            if arg.param.name == "safe_until" {
                                if let Value::Field(f) = flow.vars.eval(arg.value) {
                                    flow.sent_deadlines.insert(f);
                                }
                            }
                        }
                        if let Some(name) = bind {
                            flow.vars.bind(name, Value::Unknown);
                        }
                        path.sends.push(key.clone());
                    }
                    Step::Emit { .. } | Step::Reply { .. } => {}
                    Step::Borrow { .. } => unreachable!(),
                }
            }
        }
        paths
    }

    fn walk(self, block: &Decision, leaves: &mut Vec<LeafTransition>) {
        for mut path in self.steps(&block.steps) {
            match &block.exit {
                Exit::Commit {
                    target,
                    payload,
                    obligations,
                    entered,
                    tags,
                    line,
                    ..
                } => {
                    path.facts.fields = Fields::payload(&path.facts.vars, payload);
                    leaves.push(LeafTransition {
                        line: *line,
                        next_state: target.tag.clone(),
                        entered: *entered,
                        facts: path.facts,
                        sent_ops: path.sends,
                        enum_updates: tags.clone(),
                        opt_lin_updates: obligations.clone(),
                    });
                }
                Exit::Branch { cond, yes, no } => {
                    let guard = Guard::condition(&path.facts.vars, cond);
                    let (pass, fail) = path.split(guard);
                    pass.walk(yes, leaves);
                    fail.walk(no, leaves);
                }
                Exit::Case {
                    scrutinee, arms, ..
                } => {
                    for arm in arms {
                        let mut chosen = path.clone();
                        let vars = &mut chosen.facts.vars;
                        let guard = Guard::pattern(vars, scrutinee, arm.tag);
                        if let Some(name) = arm.binding {
                            let value = match &guard {
                                Guard::Handle(slot, true) => Value::Handle(slot.clone()),
                                _ => Value::Unknown,
                            };
                            vars.bind(name, value);
                        }
                        chosen.facts.guards.push(guard);
                        chosen.walk(&arm.body, leaves);
                    }
                }
            }
        }
    }
}

pub(super) fn collect(block: &Decision, facts: PathFacts) -> Vec<LeafTransition> {
    let mut leaves = vec![];
    Path {
        facts,
        sends: vec![],
    }
    .walk(block, &mut leaves);
    leaves
}
