//! Pure expressions inside a decision. Keep the cost of evaluating a
//! value separate from its projections. Reading one field, ignoring an
//! argument, or selecting a constant result cannot erase eager work.
use super::{aliases, and, clear, copy, name, variants, Env, Kind, Plan, Value};
use crate::ast::{Expr, ExprMatchArm, Program, TransitionPayload, TypeRef, VariantPayload};
use crate::codegen_ts::to_camel;
mod equality;
mod replacement;

const ROOT: &str = "$";

pub(super) struct Evaluated {
    fields: Env,
    pub(super) safe: String,
}

impl Evaluated {
    fn one(value: Value) -> Self {
        let v = super::super::atom(value.kind, value.term);
        Self {
            fields: Env::from([(ROOT.into(), v)]),
            safe: value.ok,
        }
    }

    pub(super) fn scalar(self) -> Option<Value> {
        let v = self.fields.get(ROOT)?;
        Some(Value {
            kind: v.kind,
            term: v.term.clone(),
            ok: self.safe,
        })
    }

    pub(super) fn at(&self, dest: &str) -> Env {
        copy(&self.fields, ROOT, dest)
    }
}

fn ite(test: &str, yes: &str, no: &str) -> String {
    match test {
        "true" => yes.into(),
        "false" => no.into(),
        _ if yes == no => yes.into(),
        _ => format!("(ite {test} {yes} {no})"),
    }
}

// Only a known absent constructor can justify a missing projection.
// Unknown code in a reachable payload must never stand for the other arm.
pub(super) fn absent(fields: &Env, key: &str) -> bool {
    key.match_indices(".#").any(|(i, _)| {
        let arm = key[i + 2..].split('.').next().unwrap();
        variants::bit(fields, &key[..i], arm)
            .is_some_and(|(v, positive)| v.term == (!positive).to_string())
    })
}

impl Plan<'_> {
    // Preserve the existing scalar fast path and its conservative
    // fragment for replacement proofs. Only induction has hidden slots.
    pub(super) fn checked(&mut self, env: &Env, expr: &Expr) -> Option<Evaluated> {
        if let Ok(v) = self.q.expr(self.p, env, expr, 0) {
            return Some(Evaluated::one(v));
        }
        self.pure(self.p, env, expr, 0)
    }

    // An opaque concatenation in a guard need not hide a result's
    // other fields. Give each join a fresh arbitrary value while
    // evaluating the expression. A returned append also has an entry
    // in the join table for consumers that check the actual words.
    pub(super) fn result_fields(&mut self, dest: &str, env: &Env, expr: &Expr) -> Env {
        let first_join = self.q.text_joins.len();
        let previous = self.text.replace(super::text::Text::default());
        let value = self.checked(env, expr);
        let text = std::mem::replace(&mut self.text, previous).unwrap();
        let mut fields = value.map(|v| v.at(dest)).unwrap_or_default();
        if text.has_joins() {
            // Keep a direct append returned by this expression. A consumer
            // looking for an event equation still needs a complete tree of
            // literals and handler inputs. An opaque choice between joins
            // or a join elsewhere in the body supplies no such equation.
            let exact = |v: &Value| {
                self.projection.keeps_appends()
                    && v.kind == Kind::Text
                    && self.q.text_joins[first_join..]
                        .iter()
                        .any(|[out, _, _]| out == &v.term)
            };
            fields.retain(|name, v| {
                exact(v) || (name != dest && (v.kind != Kind::Text || !text.joined(&v.term)))
            });
        }
        fields
    }

    fn allowance(&mut self, depth: usize) -> Option<()> {
        if self.projections >= 8192 || self.nesting + depth >= 24 || self.q.visits >= 4096 {
            self.gaps.insert("Pure expression budget exceeded".into());
            return None;
        }
        self.projections += 1;
        Some(())
    }

    // Match the typed checks actually performed at helper entry and
    // return. No validator is a premise of an earlier calculation.
    fn admits(
        &mut self,
        p: &Program,
        ty: &TypeRef,
        fields: &Env,
        key: &str,
        depth: usize,
    ) -> Option<String> {
        self.allowance(depth)?;
        let ty = aliases::generic(p, ty).unwrap_or(ty);
        let mut field = |name: &str, t: &TypeRef| {
            self.admits(p, t, fields, &format!("{key}.{name}"), depth + 1)
        };
        match (ty.name.as_str(), ty.args.as_slice()) {
            ("Option", [some]) => {
                let bit = &fields.get(&format!("{key}.#isSome"))?.term;
                if bit == "false" {
                    return Some("true".into());
                }
                Some(ite(bit, &field("#Some", some)?, "true"))
            }
            ("Result", [ok, err]) => {
                let bit = &fields.get(&format!("{key}.#isOk"))?.term;
                if bit == "true" {
                    return field("#Ok", ok);
                }
                if bit == "false" {
                    return field("#Err", err);
                }
                Some(ite(bit, &field("#Ok", ok)?, &field("#Err", err)?))
            }
            (name, []) => {
                if let Some(row) = aliases::record(p, name) {
                    let mut checks = row
                        .base
                        .iter()
                        .map(|f| field(&f.name, &f.ty))
                        .collect::<Option<Vec<_>>>()?;
                    if row.refined() {
                        checks.push(row.check(&mut self.q, fields, key)?);
                    }
                    Some(and(&checks))
                } else if let Some(arms) = variants::named(p, name) {
                    let mut checks = Vec::new();
                    for arm in arms {
                        let path = format!("#as_{}", arm.tag);
                        let bit = &fields.get(&format!("{key}.#is_{}", arm.tag))?.term;
                        if bit == "false" {
                            continue;
                        }
                        let check = match &arm.payload {
                            VariantPayload::Unit => continue,
                            VariantPayload::Single(t) => field(&path, t)?,
                            VariantPayload::Fields(fs) => and(&fs
                                .iter()
                                .map(|f| field(&format!("{path}.{}", f.name), &f.ty))
                                .collect::<Option<Vec<_>>>()?),
                        };
                        checks.push(ite(bit, &check, "true"));
                    }
                    Some(and(&checks))
                } else {
                    self.q.admitted(p, name, fields.get(key)?).ok()
                }
            }
            _ => None,
        }
    }

    // A saved inactive slot must still fit the next decision's primitive
    // domain. Carrying the other arm's expression there could lose a real
    // None path when evaluating its never-selected Some would overflow.
    pub(super) fn join_fields(&mut self, test: Option<&Value>, yes: &Env, no: &Env) -> Env {
        let mut fields = Env::new();
        let keep = self.q.keep_known_tags;
        let known_tag = |key: &str, kind, term: &str| {
            let slot = key.rsplit('.').next().unwrap();
            let builtin = matches!(slot, "#isOk" | "#isSome");
            kind == Kind::Boolean
                && matches!(term, "true" | "false")
                && (slot.starts_with("#is_") || builtin && (keep || key.contains(".#as_")))
        };
        let neutral = |key: &str, other: &Value| {
            // Under an absent parent either bit is a valid filler. For
            // Some(Ok(x)) versus None, retaining true means we won't ask
            // for an Err payload that neither branch constructs.
            if known_tag(key, other.kind, &other.term) {
                return super::super::atom(other.kind, other.term.clone());
            }
            super::super::atom(
                other.kind,
                if other.kind == Kind::Boolean { "false" } else { "0" }.into(),
            )
        };
        let mut add = |key: &String, a: &Value, b: &Value| {
            if let Some(t) = test {
                let term = ite(&t.term, &a.term, &b.term);
                let safe = and(&[t.ok.clone(), ite(&t.term, &a.ok, &b.ok)]);
                if known_tag(key, a.kind, &term) {
                    let ok = self.q.bind(Kind::Boolean, safe);
                    fields.insert(key.clone(), Value { kind: a.kind, term, ok });
                    return;
                }
                let v = self.q.value(a.kind, term, safe);
                if a.kind == Kind::Text {
                    if let Some(text) = &mut self.text {
                        text.choice(&self.q, &v.term, &a.term, &b.term);
                    }
                }
                fields.insert(key.clone(), v);
            } else if a.term == b.term {
                fields.insert(key.clone(), a.clone());
            }
        };
        for (key, a) in yes {
            if let Some(b) = no.get(key).filter(|v| v.kind == a.kind) {
                add(key, a, b);
            } else if test.is_some() && absent(no, key) {
                add(key, a, &neutral(key, a));
            }
        }
        for (key, b) in no {
            if test.is_some() && !yes.contains_key(key) && absent(yes, key) {
                add(key, &neutral(key, b), b);
            }
        }
        fields
    }

    fn merge(&mut self, bit: Value, yes: Evaluated, no: Evaluated) -> Evaluated {
        let fields = self.join_fields(Some(&bit), &yes.fields, &no.fields);
        let safe = and(&[bit.ok, ite(&bit.term, &yes.safe, &no.safe)]);
        Evaluated {
            fields,
            safe: self.q.bind(Kind::Boolean, safe),
        }
    }

    pub(super) fn object(
        &mut self,
        p: &Program,
        env: &Env,
        base: Option<&Expr>,
        updates: &[(String, Expr)],
        depth: usize,
    ) -> Option<Evaluated> {
        let mut checks = vec![];
        let mut fields = Env::new();
        if let Some(base) = base {
            let v = self.pure(p, env, base, depth)?;
            checks.push(v.safe);
            fields = v.fields;
        }
        for (field, e) in updates {
            let v = self.pure(p, env, e, depth)?;
            let wire = to_camel(field);
            fields.retain(|k, _| {
                k.split('.')
                    .nth(1)
                    .is_some_and(|part| to_camel(part) != wire)
            });
            fields.extend(v.at(&format!("{ROOT}.{field}")));
            if fields.len() > 128 {
                return None;
            }
            checks.push(v.safe);
        }
        Some(Evaluated {
            fields,
            safe: and(&checks),
        })
    }

    // A helper returning a known constructor can still validate its
    // argument even if the whole sum exceeds the projection budget.
    fn returned(
        &mut self,
        p: &Program,
        env: &Env,
        body: &Expr,
        ty: &TypeRef,
        depth: usize,
    ) -> Option<Evaluated> {
        if ty.args.is_empty() {
            if let Some(choices) = variants::named(p, &ty.name) {
                self.allowance(depth)?;
                let d = depth + 1;
                match body {
                    Expr::Variant { tag, payload, .. } => {
                        let variant = choices.iter().find(|v| v.tag == *tag)?;
                        let mut projection = variants::constructor_tags(p, ROOT, tag);
                        let safe = match (&variant.payload, payload) {
                            (VariantPayload::Unit, TransitionPayload::Unit) => "true".into(),
                            (VariantPayload::Single(t), TransitionPayload::Expr(e)) => {
                                let v = self.pure(p, env, e, d)?;
                                if let Some((fields, path)) = &mut projection {
                                    fields.extend(v.at(path));
                                }
                                and(&[v.safe, self.admits(p, t, &v.fields, ROOT, d)?])
                            }
                            _ => return None,
                        };
                        let fields = projection.map(|(fields, _)| fields).unwrap_or_default();
                        return Some(Evaluated { fields, safe });
                    }
                    Expr::If {
                        cond,
                        then_expr,
                        else_expr,
                        ..
                    } => {
                        let test = self.pure(p, env, cond, d)?.scalar()?;
                        if test.kind != Kind::Boolean {
                            return None;
                        }
                        let yes = self.returned(p, env, then_expr, ty, d)?;
                        let no = self.returned(p, env, else_expr, ty, d)?;
                        return Some(self.merge(test, yes, no));
                    }
                    _ => {}
                }
            }
        }
        let value = self.pure(p, env, body, depth)?;
        let validated = self.admits(p, ty, &value.fields, ROOT, depth)?;
        Some(Evaluated {
            fields: value.fields,
            safe: and(&[value.safe, validated]),
        })
    }

    // A checked match is exhaustive. A missing flag prevents a pure
    // evaluation, even when another arm happens to be projectable.
    // Each body sees only its own binding. Test the scrutinee's safety
    // once and evaluate the safety of only the selected body.
    fn named_match(
        &mut self,
        p: &Program,
        env: &Env,
        input: Evaluated,
        arms: &[ExprMatchArm],
        depth: usize,
    ) -> Option<Evaluated> {
        let mut result = None;
        for arm in arms.iter().rev() {
            let bit = input.fields.get(&format!("{ROOT}.#is_{}", arm.tag))?;
            if bit.kind != Kind::Boolean {
                return None;
            }
            if bit.term == "false" {
                continue;
            }
            let mut local = env.clone();
            if let Some(binding) = &arm.binding {
                clear(&mut local, binding);
                let payload = format!("{ROOT}.#as_{}", arm.tag);
                local.extend(copy(&input.fields, &payload, binding));
            }
            let body = self.pure(p, &local, &arm.body, depth)?;
            result = Some(match result {
                Some(other) => self.merge(bit.clone(), body, other),
                None => body,
            });
        }
        let mut result = result?;
        result.safe = and(&[input.safe, result.safe]);
        Some(result)
    }

    pub(super) fn pure(&mut self, p: &Program, env: &Env, expr: &Expr, depth: usize) -> Option<Evaluated> {
        self.allowance(depth)?;
        let d = depth + 1;
        if let Some(source) = name(expr) {
            let fields = copy(env, &source, ROOT);
            return (!fields.is_empty()).then(|| Evaluated {
                fields,
                safe: "true".into(),
            });
        }
        match expr {
            Expr::IntLit(..) | Expr::BoolLit(..) | Expr::StrLit(..) => {
                self.q.expr(p, env, expr, d).ok().map(Evaluated::one)
            }
            Expr::RecordLit { fields, .. } => self.object(p, env, None, fields, d),
            Expr::RecordWith { base, updates, .. } => self.object(p, env, Some(base), updates, d),
            Expr::Field { base, field, .. } => {
                let value = self.pure(p, env, base, d)?;
                let fields = copy(&value.fields, &format!("{ROOT}.{field}"), ROOT);
                (!fields.is_empty()).then(|| Evaluated {
                    fields,
                    safe: value.safe,
                })
            }
            Expr::UnaryOp { op, expr, .. } => {
                let x = self.pure(p, env, expr, d)?.scalar()?;
                let term = match (op.as_str(), x.kind) {
                    ("!", Kind::Boolean) => format!("(not {})", x.term),
                    ("-", Kind::Number) => format!("(- {})", x.term),
                    _ => return None,
                };
                Some(Evaluated::one(self.q.value(x.kind, term, x.ok)))
            }
            Expr::BinOp { op, lhs, rhs, .. } => {
                if let Some(fields) = self.record_tests.get(expr) {
                    let a = self.pure(p, env, lhs, d)?;
                    let b = self.pure(p, env, rhs, d)?;
                    return self.record_equal(fields, op, a, b);
                }
                let a = self.pure(p, env, lhs, d)?.scalar()?;
                let b = self.pure(p, env, rhs, d)?.scalar()?;
                if !self.q.guard_joins && op == "+" && a.kind == Kind::Text && b.kind == Kind::Text {
                    let text = self.text.as_mut()?;
                    return Some(Evaluated::one(text.append(&mut self.q, a, b)?));
                }
                self.q.binary(op, a, b).ok().map(Evaluated::one)
            }
            Expr::If {
                cond,
                then_expr,
                else_expr,
                ..
            } => {
                let test = self.pure(p, env, cond, d)?.scalar()?;
                if test.kind != Kind::Boolean {
                    return None;
                }
                let a = self.pure(p, env, then_expr, d)?;
                let b = self.pure(p, env, else_expr, d)?;
                Some(self.merge(test, a, b))
            }
            Expr::Variant { tag, payload, .. } => {
                let (mut fields, path) = variants::constructor_tags(p, ROOT, tag)?;
                let safe = match payload {
                    TransitionPayload::Unit if tag == "None" || variants::tag(tag).is_none() => "true".into(),
                    TransitionPayload::Expr(e) if tag != "None" => {
                        let inner = self.pure(p, env, e, d)?;
                        fields.extend(inner.at(&path));
                        inner.safe
                    }
                    TransitionPayload::Fields(fs) if variants::tag(tag).is_none() => {
                        let inner = self.object(p, env, None, fs, d)?;
                        fields.extend(inner.at(&path));
                        inner.safe
                    }
                    _ => return None,
                };
                Some(Evaluated { fields, safe })
            }
            Expr::Match {
                scrutinee, arms, ..
            } => {
                let input = self.pure(p, env, scrutinee, d)?;
                let tags = input.fields.keys().filter(|k| k.starts_with("$.#is_")).count();
                if tags > 0 {
                    if tags != arms.len() {
                        return None;
                    }
                    return self.named_match(p, env, input, arms, d);
                }
                if arms.len() != 2 {
                    return None;
                }
                let mut branches = [None, None];
                let mut bit = None;
                for arm in arms {
                    let (tag, positive) = variants::tag(&arm.tag)?;
                    let flag = input.fields.get(&format!("{ROOT}.{tag}"))?;
                    if flag.kind != Kind::Boolean {
                        return None;
                    }
                    if flag.term == (!positive).to_string() {
                        continue;
                    }
                    let mut local = env.clone();
                    if let Some(binding) = &arm.binding {
                        clear(&mut local, binding);
                        local.extend(copy(
                            &input.fields,
                            &format!("{ROOT}.#{}", arm.tag),
                            binding,
                        ));
                    }
                    let mut result = self.pure(p, &local, &arm.body, d)?;
                    if flag.term == positive.to_string() {
                        result.safe = and(&[input.safe, result.safe]);
                        return Some(result);
                    }
                    bit = Some(Value {
                        kind: Kind::Boolean,
                        term: flag.term.clone(),
                        ok: input.safe.clone(),
                    });
                    branches[usize::from(positive)] = Some(result);
                }
                let [no, yes] = branches;
                Some(self.merge(bit?, yes?, no?))
            }
            Expr::Block { lets, tail, .. } => {
                let mut local = env.clone();
                let mut checks = vec![];
                for l in lets {
                    let value = self.pure(p, &local, &l.value, d)?;
                    clear(&mut local, &l.name);
                    local.extend(value.at(&l.name));
                    checks.push(value.safe);
                }
                let result = self.pure(p, &local, tail, d)?;
                checks.push(result.safe);
                Some(Evaluated {
                    fields: result.fields,
                    safe: and(&checks),
                })
            }
            Expr::Call {
                module,
                callee,
                args,
                ..
            } => {
                if self.q.saved_payload {
                    return None;
                }
                // Resolve nested calls relative to their defining module.
                // All arguments, including discarded ones, run in the caller.
                let owner = match module {
                    Some(m) => p
                        .imported_modules
                        .iter()
                        .find(|lib| lib.module_name == *m)?,
                    None => p,
                };
                let f = owner
                    .functions
                    .iter()
                    .find(|f| f.name == *callee && f.params.len() == args.len())?;
                let mut local = Env::new();
                let mut checks = vec![];
                for (arg, param) in args.iter().zip(&f.params) {
                    if !super::super::fresh(&local, &param.name) {
                        return None;
                    }
                    let v = self.pure(p, env, arg, d)?;
                    local.extend(v.at(&param.name));
                    checks.push(v.safe);
                    checks.push(self.admits(owner, &param.ty, &v.fields, ROOT, d)?);
                }
                // The caller's successful evaluation and each parameter's
                // validator are still required. An exact record comparison
                // uses the declared fields, never the available projections.
                let test = crate::refine::normalize::record_test(owner, f);
                let result = self.returned(owner, &local, test.as_ref().unwrap_or(&f.body), &f.ret_ty, d)?;
                checks.push(result.safe);
                Some(Evaluated {
                    fields: result.fields,
                    safe: self.q.bind(Kind::Boolean, and(&checks)),
                })
            }
            _ => None,
        }
    }
}
