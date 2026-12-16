//! A pure handler can change its branch structure without changing what
//! it commits. Exhaust both trees on the same input. In particular, an
//! entry into the current state is observable even if the payload is equal.
use super::{
    and, atom, ensure, evaluate, inputs, layout, selected, Check, Env, Kind, Plan, Query, Subject, Value,
    ROOT,
};
use crate::{
    ast::{FieldDecl, Program, TransitionPayload, VariantPayload},
    decision::{Decision, Exit, Step},
    refine::scalar::fresh,
};

struct Commit {
    path: String,
    tag: String,
    terminal: bool,
    entered: bool,
    timer: Option<(String, u64)>,
    data: Vec<Value>,
}

#[derive(Default)]
struct Paths {
    defined: Vec<String>,
    ends: Vec<Commit>,
}

impl Paths {
    fn walk(
        &mut self,
        plan: &mut Plan,
        mut env: Env,
        decision: &Decision,
        path: String,
        depth: usize,
    ) -> Check<()> {
        ensure(depth <= 5 && self.ends.len() < 8, "Handler path limit")?;
        ensure(decision.steps.len() <= 64, "Handler statement limit")?;
        let p = plan.p;
        for step in &decision.steps {
            let Step::Let {
                name,
                value,
                refinement: None,
            } = step
            else {
                return Err("Effect or annotated check in changed handler".into());
            };
            ensure(fresh(&env, name), "Shadowed handler binding")?;
            let value = plan.pure(p, &env, value, 0).ok_or("Unsupported local")?;
            let fields = value.at(name);
            ensure(!fields.is_empty() && env.len() + fields.len() <= 256, "Unknown or oversized local")?;
            env.extend(fields);
            self.defined.push(format!("(=> {path} {})", value.safe));
        }
        match &decision.exit {
            Exit::Branch { cond, yes, no } => {
                let test = plan
                    .pure(p, &env, cond, 0)
                    .and_then(|v| v.scalar())
                    .ok_or("Unsupported branch")?;
                ensure(test.kind == Kind::Boolean, "Non-Boolean handler test")?;
                self.defined.push(format!("(=> {path} {})", test.ok));
                let taken = plan.q.bind(Kind::Boolean, format!("(and {path} {})", test.term));
                let skipped = plan
                    .q
                    .bind(Kind::Boolean, format!("(and {path} (not {}))", test.term));
                self.walk(plan, env.clone(), yes, taken, depth + 1)?;
                self.walk(plan, env, no, skipped, depth + 1)
            }
            Exit::Commit {
                target,
                entered,
                timer,
                payload,
                obligations,
                ..
            } => {
                ensure(obligations.is_empty(), "A commit carries linear obligations")?;
                let data = match (&target.payload, payload) {
                    (VariantPayload::Unit, TransitionPayload::Unit) => vec![],
                    (VariantPayload::Single(ty), TransitionPayload::Expr(e)) => {
                        let shape = layout(p, std::iter::once((ROOT, ty)))?;
                        let value = plan
                            .returned(p, &env, e, ty, 0)
                            .ok_or("Unsupported destination")?;
                        self.defined.push(format!("(=> {path} {})", value.safe));
                        selected(p, &shape, &value)?
                    }
                    _ => return Err("Unsupported state payload".into()),
                };
                self.ends.push(Commit {
                    path,
                    tag: target.tag.clone(),
                    terminal: target.is_terminal,
                    entered: *entered,
                    timer: timer.map(|t| (t.event_name.clone(), t.duration_ms)),
                    data,
                });
                Ok(())
            }
            Exit::Case { .. } => Err("Unsupported match transition".into()),
        }
    }
}

impl Query {
    pub(in crate::refine::scalar) fn pure_decisions(
        a: &Program,
        b: &Program,
        xs: &[FieldDecl],
        ys: &[FieldDecl],
        x: &Decision,
        y: &Decision,
        label: &str,
    ) -> Check<String> {
        let (mut q, env) = inputs(a, b, xs, ys)?;
        let mut tree = |p: &Program, fields: &[FieldDecl], d: &Decision| {
            evaluate(&mut q, p, fields, &env, |plan| {
                let mut paths = Paths::default();
                paths.walk(plan, env.clone(), d, "true".into(), 0)?;
                Ok(paths)
            })
        };
        let (left, mut before) = tree(a, xs, x)?;
        let (right, after) = tree(b, ys, y)?;
        q.inputs.push(format!("(or {left} {right})"));
        q.domains.extend([left, right]);
        before.defined.extend(after.defined);
        let mut equal = vec![];
        for l in &before.ends {
            for r in &after.ends {
                let both = format!("(and {} {})", l.path, r.path);
                if l.tag != r.tag || l.terminal != r.terminal || l.entered != r.entered || l.timer != r.timer
                {
                    equal.push(format!("(not {both})"));
                    continue;
                }
                ensure(l.data.len() == r.data.len(), "Changed destination payload")?;
                for (v, w) in l.data.iter().zip(&r.data) {
                    ensure(v.kind == w.kind, "Changed destination scalar")?;
                    equal.push(format!("(=> {both} (= {} {}))", v.term, w.term));
                }
            }
        }
        q.finish(
            Subject::Reaction {
                label,
                reverse: false,
            },
            before.defined,
            &[atom(Kind::Boolean, and(&equal))],
            &[atom(Kind::Boolean, "true".into())],
        )
    }
}
