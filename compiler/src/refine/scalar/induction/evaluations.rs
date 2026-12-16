//! Obligations at evaluation time. The predicate of a branch must be safe
//! BEFORE it chooses a continuation. A later guard, terminal result or
//! successful commit is never a premise for evaluating an earlier expression.
use super::{and, clear, record, string, Env, Plan, Route};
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

pub(super) fn base<'a>(p: &'a Program, ty: &'a str) -> &'a str {
    super::super::alias(p, ty)
        .map(|(t, _)| t.name.as_str())
        .unwrap_or(ty)
}

impl Plan<'_> {
    fn emit_site(&mut self, kind: &str, label: &str, line: usize, when: &str, ok: Option<String>) {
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

    // The core proof admits every value of the base type. For evaluation
    // error checks, also use scalar refinements validated by the protocol
    // on the actual incoming data. Omit any unsupported refinement.
    pub(super) fn validated(&mut self, types: &super::Shape, vars: &Env) -> String {
        let mut extra = vec![];
        for (name, ty) in types {
            if ty != base(self.p, ty) {
                if let Ok(condition) = self.q.domain(self.p, ty, &vars[name]) {
                    if !name.contains('#') {
                        extra.push(condition);
                    } else if let Some(active) = super::variants::active(vars, name) {
                        extra.push(format!("(=> {active} {condition})"));
                    }
                }
            }
        }
        and(&extra)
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
                .filter(|f| f.ty.args.is_empty())
                .map(|f| f.ty.name.as_str());
            self.at(env, when, &format!("{label}.{field}"), value, ty, depth);
        }
    }

    fn at(
        &mut self,
        env: &Env,
        when: &str,
        label: &str,
        e: &Expr,
        target: Option<&str>,
        depth: usize,
    ) {
        if depth > 18 || self.work >= 4096 {
            self.emit_site("opaque", label, e.line(), when, None);
            return;
        }
        self.work += 1;
        let p = self.p;
        match e {
            Expr::RecordLit {
                type_name, fields, ..
            } => {
                let schema = target.and_then(|_| record(p, type_name));
                return self.fields_at(env, when, label, fields, schema, depth + 1);
            }
            Expr::RecordWith { base, updates, .. } => {
                self.at(env, when, label, base, None, depth + 1);
                let schema = target.and_then(|name| record(p, name));
                return self.fields_at(env, when, label, updates, schema, depth + 1);
            }
            Expr::Variant { tag, payload, .. } => {
                let schema = target
                    .and_then(|ty| super::variants::named(p, ty))
                    .and_then(|choices| choices.iter().find(|v| v.tag == *tag))
                    .map(|v| &v.payload);
                match payload {
                    TransitionPayload::Unit => {}
                    TransitionPayload::Expr(arg) => {
                        let name = match schema {
                            Some(VariantPayload::Single(t)) if t.args.is_empty() => {
                                Some(t.name.as_str())
                            }
                            _ => None,
                        };
                        self.at(env, when, label, arg, name, depth + 1)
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
                        None,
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
                if let Some(f) = super::record_result(p, callee, args.len())
                    .filter(|f| f.params.iter().all(|a| a.ty.args.is_empty())) {
                    // A pure helper gets fresh bindings. Its arguments are
                    // evaluated eagerly even if a field is discarded.
                    let mut local = Env::new();
                    for (param, arg) in f.params.iter().zip(args) {
                        self.at(
                            env,
                            when,
                            &format!("{callee}.{}", param.name),
                            arg,
                            Some(&param.ty.name),
                            depth + 1,
                        );
                        local.extend(self.value(&param.name, env, arg));
                    }
                    return self.at(
                        &local,
                        when,
                        callee,
                        &f.body,
                        Some(&f.ret_ty.name),
                        depth + 1,
                    );
                }
            }
            _ => {}
        }
        let timeout = target == Some("#timeout");
        let ty = target.filter(|name| super::super::kind(p, name).is_ok());
        let constrained = ty.is_some_and(|name| {
            super::super::alias(p, name).is_ok_and(|(_, pred)| pred.is_some())
                || matches!(base(p, name), "Nat" | "Duration" | "AttemptId")
        });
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
                tests.push(self.q.domain(p, name, &v).ok()?);
            }
            Some(and(&tests))
        });
        self.emit_site(kind, label, e.line(), when, safe);
    }

    pub(super) fn evaluate_step(&mut self, r: &Route, step: &Step, guard: &str) {
        let when = format!("(and {guard} {})", and(&r.tests));
        let env = &r.env;
        let mut at = |label: &str, e: &Expr, ty| self.at(env, &when, label, e, ty, 0);
        match step {
            Step::Let {
                name,
                value,
                refinement,
            } => at(&format!("let {name}"), value, *refinement),
            Step::Send { key, args, .. } | Step::Emit { key, args, .. } => {
                for a in args {
                    let timeout = matches!(step, Step::Send { local: false, .. })
                        && a.param.name == "timeout";
                    let target = if timeout {
                        Some("#timeout")
                    } else {
                        a.param
                            .ty
                            .args
                            .is_empty()
                            .then_some(a.param.ty.name.as_str())
                    };
                    at(&format!("{key}.{}", a.param.name), a.value, target);
                }
            }
            Step::Reply { subject, value, .. } => {
                at("reply subject", subject, None);
                at("reply", value, None);
            }
            Step::Cancel { attempt, .. } => at("cancel", attempt, None),
            Step::Borrow { scrutinee, .. } => at("if let", scrutinee, None),
            Step::Close { .. } => {}
        }
    }

    pub(super) fn evaluate_condition(&mut self, r: &Route, cond: &Expr) {
        self.at(&r.env, &and(&r.tests), "condition", cond, None, 0);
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
                    VariantPayload::Single(t) if t.args.is_empty() => Some(t.name.as_str()),
                    _ => None,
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
