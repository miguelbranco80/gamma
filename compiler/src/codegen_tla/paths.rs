//! Keep path conditions as data until rendering. The graph auditor can
//! then evaluate a path without parsing the generated TLA+ expression.
use super::numbers::{Fields, Test, Update};
use super::values::{Bindings, Transfers, Value};
use super::{
    views::{Aliases, Views},
    Diagnostic, LeafTransition,
};
use crate::ast::Expr;
use crate::decision::{Decision, Exit, Step};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Clone, Debug)]
pub(crate) enum Guard {
    Clock(String, bool, usize),
    Number(Test, usize),
    Boolean(super::booleans::Term, bool, usize),
    Handle(String, bool),
    Tag(String, String, bool),
    Payload(String, String, bool, usize),
    // This test depends on data outside the model. Both paths are needed.
    Open(usize),
}

impl Guard {
    fn condition(value: Value, test: &Expr) -> Self {
        match value {
            Value::Expired(field, past) => Self::Clock(field, past, test.line()),
            Value::Test(n) => Self::Number(n, test.line()),
            Value::Bit(b) => Self::Boolean(b, true, test.line()),
            _ => Self::Open(test.line()),
        }
    }

    fn pattern(vars: &Bindings, scrutinee: &Expr, tag: &str) -> Self {
        let value = vars.eval(scrutinee);
        if value == Value::Payload {
            return Self::Payload(
                vars.payloads.slot.clone(),
                tag.into(),
                true,
                scrutinee.line(),
            );
        }
        if let Some(slot) = vars.enum_slot(value) {
            return Self::Tag(slot, tag.into(), true);
        }
        if let Some(field) = vars.optional_slot(scrutinee) {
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
            Self::Clock(_, b, _)
            | Self::Boolean(_, b, _)
            | Self::Handle(_, b)
            | Self::Payload(_, _, b, _)
            | Self::Tag(_, _, b) => *b = !*b,
            Self::Number(t, _) => t.negated = !t.negated,
            Self::Open(_) => {}
        }
        self
    }

    fn render(&self) -> Option<String> {
        let signed = |b| if b { "" } else { "~" };
        Some(match self {
            Self::Clock(_, past, _) => format!("{}past_safe_until", signed(*past)),
            Self::Number(t, _) => t.guard(),
            Self::Boolean(t, yes, _) => format!("({} /= {})", t.render(), u8::from(!*yes)),
            Self::Handle(f, live) => format!("{}lin_{f}", signed(*live)),
            Self::Tag(f, tag, yes) => {
                format!("slot_{f} {} \"{tag}\"", if *yes { "=" } else { "/=" })
            }
            Self::Payload(f, tag, yes, _) => format!(
                r#"(slot_{f} = "{}" \/ slot_{f} {} "{tag}")"#,
                super::payloads::UNKNOWN,
                if *yes { "=" } else { "/=" }
            ),
            Self::Open(_) => return None,
        })
    }
}

#[derive(Clone, Debug, Default)]
pub(super) struct PathFacts {
    pub vars: Bindings,
    pub guards: Vec<Guard>,
    // Position in the source decision, independent of leaf numbering.
    // Observing a reply flag may fold a previously open branch.
    pub decisions: Vec<usize>,
    pub result: Vec<usize>,
    pub fields: Fields,
    pub sent_deadlines: BTreeMap<String, (Update, usize)>,
    pub bindings: usize,
    pub reply_inputs: super::reply_inputs::Assignment,
    pub closed: BTreeSet<String>,
    pub moved: Transfers,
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
    aliases: Aliases,
}

impl Path {
    fn split(mut self, guard: Guard) -> (Self, Self) {
        let mut pass = self.clone();
        pass.facts.decisions.push(0);
        self.facts.decisions.push(1);
        pass.facts.guards.push(guard.clone());
        self.facts.guards.push(guard.opposite());
        (pass, self)
    }

    fn steps(self, steps: &[Step], views: Option<&Views>) -> Vec<Self> {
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
                    // Borrow scopes cannot commit a result and no local
                    // binding escapes. Keep the outer aliases unchanged.
                    for mut result in pass
                        .steps(yes, None)
                        .into_iter()
                        .chain(fail.steps(no, None))
                    {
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
                if let Some(views) = views {
                    path.aliases.step(views, step, Some(&flow.vars));
                }
                match step {
                    Step::Let { name, value, .. } => {
                        let resolved = match flow.vars.eval(value) {
                            Value::Unknown => {
                                flow.bindings += 1;
                                Value::Bound(flow.bindings)
                            }
                            other => other,
                        };
                        flow.vars.assign(name, value, resolved);
                    }
                    Step::Cancel { line, .. } => flow.cancelled_at = Some(*line),
                    Step::Close { target, .. } => {
                        flow.any_close = true;
                        if let Some(slot) = flow.vars.closed_slot(target) {
                            flow.closed.insert(slot);
                        }
                    }
                    Step::Send {
                        key,
                        args,
                        bind,
                        local,
                        ..
                    } => {
                        for arg in args {
                            if !*local && arg.param.name == "safe_until" {
                                flow.sent_deadlines.insert(
                                    key.clone(),
                                    (flow.vars.eval(arg.value).into(), arg.value.line()),
                                );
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

    fn walk(
        self,
        block: &Decision,
        leaves: &mut Vec<LeafTransition>,
        views: &Views,
    ) -> Result<(), Vec<Diagnostic>> {
        for mut path in self.steps(&block.steps, views.slot.is_some().then_some(views)) {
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
                    path.facts.moved = path.facts.vars.transfers(payload);
                    let mut enum_updates = tags.clone();
                    let vars = &path.facts.vars;
                    vars.payloads
                        .write(vars, &target.tag, payload, &mut enum_updates);
                    views.commit(
                        payload,
                        &path.aliases,
                        LeafTransition {
                            line: *line,
                            next_state: target.tag.clone(),
                            entered: *entered,
                            facts: path.facts,
                            sent_ops: path.sends,
                            enum_updates,
                            opt_lin_updates: obligations.clone(),
                        },
                        leaves,
                    )?;
                }
                Exit::Branch { cond, yes, no } => {
                    let value = path.facts.vars.eval(cond);
                    if let Value::Flag(b) = value {
                        path.facts.decisions.push(usize::from(!b));
                        path.walk(if b { yes } else { no }, leaves, views)?;
                        continue;
                    }
                    let guard = Guard::condition(value, cond);
                    let (pass, fail) = path.split(guard);
                    pass.walk(yes, leaves, views)?;
                    fail.walk(no, leaves, views)?;
                }
                Exit::Case {
                    scrutinee, arms, ..
                } => {
                    for (index, arm) in arms.iter().enumerate() {
                        let mut chosen = path.clone();
                        chosen.facts.decisions.push(index);
                        let vars = &mut chosen.facts.vars;
                        let guard = Guard::pattern(vars, scrutinee, arm.tag);
                        if let Some(name) = arm.binding {
                            chosen.aliases.hide(name);
                            let value = match &guard {
                                Guard::Handle(slot, true) => Value::Handle(slot.clone()),
                                _ => Value::Unknown,
                            };
                            vars.bind(name, value);
                        }
                        chosen.facts.guards.push(guard);
                        chosen.walk(&arm.body, leaves, views)?;
                    }
                }
            }
        }
        Ok(())
    }
}

pub(super) fn collect(
    block: &Decision,
    facts: PathFacts,
    views: &Views,
) -> Result<Vec<LeafTransition>, Vec<Diagnostic>> {
    let mut leaves = vec![];
    Path {
        facts,
        sends: vec![],
        aliases: Aliases::default(),
    }
    .walk(block, &mut leaves, views)?;
    Ok(leaves)
}
