//! Obligations at evaluation time. The predicate of a branch must be safe
//! BEFORE it chooses a continuation. A later guard, terminal result or
//! successful commit is never a premise for evaluating an earlier expression.
use super::{aliases, and, clear, record, string, Env, Plan, Route};
use crate::{ast::*, decision::Step};

fn calculation(e: &Expr) -> bool {
    match e {
        Expr::UnaryOp { op, expr, .. } => op == "-" || calculation(expr),
        Expr::BinOp { op, lhs, rhs, .. } => {
            matches!(op.as_str(), "+" | "-" | "*" | "/") || calculation(lhs) || calculation(rhs)
        }
        Expr::Call { .. } | Expr::SendExpr { .. } | Expr::Match { .. } => true,
        Expr::Field { base, .. } => calculation(base),
        Expr::RecordLit { fields, .. } => fields.iter().any(|(_, e)| calculation(e)),
        Expr::RecordWith { base, updates, .. } => {
            calculation(base) || updates.iter().any(|(_, e)| calculation(e))
        }
        Expr::If {
            cond,
            then_expr,
            else_expr,
            ..
        } => calculation(cond) || calculation(then_expr) || calculation(else_expr),
        Expr::Block { lets, tail, .. } => {
            lets.iter().any(|l| calculation(&l.value)) || calculation(tail)
        }
        Expr::Variant { payload, .. } => match payload {
            TransitionPayload::Unit => false,
            TransitionPayload::Expr(e) => calculation(e),
            TransitionPayload::Fields(fields) => fields.iter().any(|(_, e)| calculation(e)),
        },
        Expr::IntLit(..) | Expr::StrLit(..) | Expr::BoolLit(..) | Expr::Ident { .. } => false,
    }
}

// A type is checked where the generated code or protocol observes a
// value. A local binding by itself is not a nested record validator.
#[derive(Clone, Copy)]
pub(super) enum Target<'a> {
    Evaluate,
    Checked(&'a TypeRef),
    Fields(&'a [FieldDecl]),
    Refined(&'a str),
    Timeout,
}
use Target::{Checked, Evaluate, Fields, Refined, Timeout};

impl Plan<'_> {
    pub(super) fn emit_site(
        &mut self,
        kind: &str,
        label: &str,
        line: usize,
        when: &str,
        ok: Option<String>,
    ) {
        let text = self
            .text
            .take()
            .filter(|_| ok.is_some())
            .map(super::text::Text::metadata)
            .unwrap_or_default();
        let safe = ok.as_deref().map(string).unwrap_or_else(|| "null".into());
        self.sites.push(format!(
            r#"{{"kind":"{kind}","label":{},"line":{line},"when":{},"safe":{safe}{text}}}"#,
            string(label),
            string(when)
        ));
    }

    // Evaluation checks can use all validated fields. For induction keep
    // only projected Int/Nat event leaves with a translatable alias chain
    // and every enclosing selector. Each is necessary for an accepted
    // payload. A parent predicate can still reject the complete record.
    // Launch arguments and saved values never supply this extra premise.
    pub(super) fn validated(&mut self, types: &super::Shape, vars: &Env) -> (String, Vec<String>) {
        let mut extra = vec![];
        let mut numbers = vec![];
        for (name, ty) in types {
            let base = aliases::base(self.p, ty);
            if ty == base {
                continue;
            }
            let Ok(mut condition) = self.q.admitted(self.p, ty, &vars[name]) else {
                continue;
            };
            if name.contains('#') {
                let Some(active) = super::variants::active(vars, name) else {
                    continue;
                };
                condition = format!("(=> {active} {condition})");
            }
            if (name == "input" || name.starts_with("input.")) && matches!(base, "Int" | "Nat") {
                numbers.push(condition.clone());
            }
            extra.push(condition);
        }
        (and(&extra), numbers)
    }

    fn fields_at(
        &mut self,
        env: &Env,
        when: &str,
        label: &str,
        fields: &[(String, Expr)],
        schema: Option<&[FieldDecl]>,
        depth: usize,
    ) {
        for (field, value) in fields {
            let ty = schema
                .and_then(|s| s.iter().find(|x| x.name == *field))
                .map(|f| &f.ty);
            self.at(
                env,
                when,
                &format!("{label}.{field}"),
                value,
                ty.map_or(Evaluate, Checked),
                depth,
            );
        }
    }

    pub(super) fn at(
        &mut self,
        env: &Env,
        when: &str,
        label: &str,
        e: &Expr,
        target: Target<'_>,
        depth: usize,
    ) {
        if depth > 18 || self.work >= 4096 {
            self.emit_site("opaque", label, e.line(), when, None);
            return;
        }
        self.work += 1;
        let p = self.p;
        let name = match target {
            Checked(t) if t.args.is_empty() => Some(t.name.as_str()),
            Refined(name) => Some(name),
            _ => None,
        };
        match e {
            Expr::RecordLit {
                type_name, fields, ..
            } => {
                let row = name.and_then(|n| aliases::record(p, n));
                let schema = match target {
                    Fields(fs) => Some(fs),
                    _ => row
                        .as_ref()
                        .map(|r| r.base)
                        .or_else(|| name.and_then(|_| record(p, type_name))),
                };
                if let Some(row) = row {
                    if row.refined() {
                        let values = self.value("out", env, e);
                        let safe = row.check(&mut self.q, &values, "out");
                        self.emit_site("validator", label, e.line(), when, safe);
                    }
                } else if matches!(target, Checked(_) | Refined(_)) {
                    self.emit_site("validator", label, e.line(), when, None);
                }
                return self.fields_at(env, when, label, fields, schema, depth + 1);
            }
            Expr::RecordWith { base, updates, .. } => {
                self.at(env, when, label, base, Evaluate, depth + 1);
                self.carried(env, when, label, e, target);
                let schema = match target {
                    Fields(fs) => Some(fs),
                    _ => name
                        .and_then(|name| aliases::record(p, name))
                        .map(|r| r.base),
                };
                return self.fields_at(env, when, label, updates, schema, depth + 1);
            }
            Expr::Variant { tag, payload, .. } => {
                let schema = name
                    .and_then(|ty| super::variants::named(p, ty))
                    .and_then(|choices| choices.iter().find(|v| v.tag == *tag))
                    .map(|v| &v.payload);
                if schema.is_none() {
                    self.carried(env, when, label, e, target);
                }
                match payload {
                    TransitionPayload::Unit => {}
                    TransitionPayload::Expr(arg) => {
                        let ty = match schema {
                            Some(VariantPayload::Single(t)) => Some(t),
                            _ => None,
                        };
                        self.at(
                            env,
                            when,
                            label,
                            arg,
                            ty.map_or(Evaluate, Checked),
                            depth + 1,
                        )
                    }
                    TransitionPayload::Fields(fields) => {
                        let decl = match schema {
                            Some(VariantPayload::Fields(fs)) => Some(fs.as_slice()),
                            _ => None,
                        };
                        self.fields_at(env, when, label, fields, decl, depth + 1)
                    }
                }
                return;
            }
            Expr::Block { lets, tail, .. } => {
                let mut inner = env.clone();
                for l in lets {
                    self.at(
                        &inner,
                        when,
                        &format!("{label} let {}", l.name),
                        &l.value,
                        Evaluate,
                        depth + 1,
                    );
                    let value = self.value(&l.name, &inner, &l.value);
                    clear(&mut inner, &l.name);
                    inner.extend(value);
                }
                return self.at(&inner, when, label, tail, target, depth + 1);
            }
            Expr::Call {
                module: None,
                callee,
                args,
                ..
            } => {
                // A sum argument requires a conditional payload validator.
                // Check that entire call together in the pure evaluator.
                if let Some(f) = super::record_result(p, callee, args.len()).filter(|f| {
                    f.params
                        .iter()
                        .all(|a| a.ty.args.is_empty() && aliases::generic(p, &a.ty).is_none())
                }) {
                    // A pure helper gets fresh bindings. Its arguments are
                    // evaluated eagerly even if a field is discarded.
                    let mut local = Env::new();
                    for (param, arg) in f.params.iter().zip(args) {
                        self.at(
                            env,
                            when,
                            &format!("{callee}.{}", param.name),
                            arg,
                            Checked(&param.ty),
                            depth + 1,
                        );
                        local.extend(self.value(&param.name, env, arg));
                    }
                    self.at(&local, when, callee, &f.body, Checked(&f.ret_ty), depth + 1);
                    if name != Some(f.ret_ty.name.as_str()) {
                        self.carried(env, when, label, e, target);
                    }
                    return;
                }
            }
            _ => {}
        }
        let timeout = matches!(target, Timeout);
        let ty = name.filter(|name| aliases::kind(p, name).is_ok());
        if ty.is_none() {
            self.carried(env, when, label, e, target);
        }
        let constrained = ty.is_some_and(|name| aliases::narrow(p, name));
        let kind = if timeout {
            "timeout"
        } else if constrained {
            "value"
        } else if calculation(e) {
            "expression"
        } else {
            return;
        };
        // Joined contents may be arbitrary during evaluation. Never let
        // a synthetic string identity escape into a saved-state proof.
        self.text = Some(super::text::Text::default());
        let safe = self.checked(env, e).and_then(|value| {
            if ty.is_none() && !timeout {
                return Some(value.safe);
            }
            let v = value.scalar()?;
            let mut tests = vec![v.ok.clone()];
            if timeout {
                tests.push(format!("(<= 1 {} 2147483647)", v.term));
            } else if let Some(name) = ty {
                tests.push(self.q.admitted(p, name, &v).ok()?);
            }
            Some(and(&tests))
        });
        self.emit_site(kind, label, e.line(), when, safe);
    }

    pub(super) fn evaluate_step(&mut self, r: &Route, step: &Step, guard: &str) {
        let when = format!("(and {guard} {})", and(&r.tests));
        let env = &r.env;
        let p = self.p;
        let mut at = |label: &str, e: &Expr, ty| self.at(env, &when, label, e, ty, 0);
        match step {
            Step::Let {
                name,
                value,
                refinement,
            } => at(
                &format!("let {name}"),
                value,
                refinement.map_or(Evaluate, Refined),
            ),
            Step::Send { key, args, .. } | Step::Emit { key, args, .. } => {
                for a in args {
                    let timeout = matches!(step, Step::Send { local: false, .. })
                        && a.param.name == "timeout";
                    let label = format!("{key}.{}", a.param.name);
                    // A refined timeout runs its generated assertion before
                    // the transport checks the independent millisecond range.
                    if timeout && a.refined {
                        at(&label, a.value, Refined(&a.param.ty.name));
                    }
                    at(
                        &label,
                        a.value,
                        if timeout {
                            Timeout
                        } else {
                            Checked(&a.param.ty)
                        },
                    );
                }
            }
            Step::Reply {
                key,
                subject,
                value,
                ..
            } => {
                if let Some((request, answer)) = super::validators::local_types(p, key) {
                    at("reply subject", subject, Checked(request));
                    at("reply", value, Checked(answer));
                } else {
                    at("reply subject", subject, Evaluate);
                    at("reply", value, Evaluate);
                    self.emit_site("validator", key, value.line(), &when, None);
                }
            }
            Step::Cancel { attempt, .. } => at("cancel", attempt, Evaluate),
            Step::Borrow { scrutinee, .. } => at("if let", scrutinee, Evaluate),
            Step::Close { .. } => {}
        }
    }

    pub(super) fn evaluate_condition(&mut self, r: &Route, cond: &Expr) {
        self.at(&r.env, &and(&r.tests), "condition", cond, Evaluate, 0);
    }

    pub(super) fn evaluate_target(
        &mut self,
        r: &Route,
        target: &StateVariantDecl,
        payload: &TransitionPayload,
        timer: Option<&TimerDecl>,
    ) {
        let when = and(&r.tests);
        match payload {
            TransitionPayload::Unit => {}
            TransitionPayload::Expr(e) => {
                let ty = match &target.payload {
                    VariantPayload::Single(t) => Checked(t),
                    VariantPayload::Fields(fs) => Fields(fs),
                    VariantPayload::Unit => Evaluate,
                };
                self.at(&r.env, &when, &target.tag, e, ty, 0);
            }
            TransitionPayload::Fields(fields) => {
                let schema = match &target.payload {
                    VariantPayload::Fields(fs) => Some(fs.as_slice()),
                    _ => None,
                };
                self.fields_at(&r.env, &when, &target.tag, fields, schema, 0);
            }
        }
        if let (Some(timer), Some(now)) = (timer, r.env.get("now")) {
            let delay = timer.duration_ms;
            if let Ok(n) = i64::try_from(delay) {
                self.q.numbers.insert(n);
            }
            let ok = super::super::range(&format!("(+ {} {delay})", now.term));
            self.emit_site(
                "timer",
                &format!("arm {}", timer.event_name),
                timer.line,
                &when,
                Some(ok),
            );
        }
    }
}
