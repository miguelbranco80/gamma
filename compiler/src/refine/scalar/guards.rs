//! Compare old and new admission on the *same* immutable context, stored
//! request and reply. A failed predicate or arithmetic trap denies admission.
//! Request preservation is independent of any reply. Compare reply guards on
//! requests admitted by both releases so a failed reopen is reported once.
mod queue;
mod predicates;
pub(crate) use predicates::inventory;
use super::{and, ensure, json, kind, to_camel, Check, Env, Kind, Query, Value};
use crate::ast::*;
use std::collections::BTreeSet;
use std::fmt::Write;

impl Query {
    // Text atoms are integers. The partial function below contains genuine
    // concatenation as one interpretation, including JS length failure.
    // Never assume success, regroup joins, or equate different boundaries.
    pub(super) fn guard_append(&mut self, x: String, y: String, ok: String) -> Check<Value> {
        ensure(self.text_joins.len() < 32, "Guard text budget exhausted")?;
        if self.text_joins.is_empty() {
            self.lines
                .push_str("(declare-fun appendText (Int Int) Int)\n(declare-fun fitsText (Int Int) Bool)\n");
        }
        let result = self.value(
            Kind::Text,
            format!("(appendText {x} {y})"),
            format!("(and {ok} (fitsText {x} {y}))"),
        );
        // For two successful joins with the same prefix (or suffix),
        // equality of outputs implies equality of the other two operands.
        for [term, a, b] in &self.text_joins {
            writeln!(
                self.lines,
                "(assert (=> (and (fitsText {x} {y}) (fitsText {a} {b}) (= {term} {})) (= (= {x} {a}) (= {y} {b}))))",
                result.term
            )
            .unwrap();
        }
        self.text_joins.push([result.term.clone(), x, y]);
        Ok(result)
    }
}

struct Inputs<'a> {
    p: &'a Program,
    q: &'a mut Query,
    shared: &'a mut Env,
    seen: BTreeSet<String>,
}

struct Admission {
    request: String,
    answer: String,
    assigned: String,
    typed: String,
    evaluations: Vec<String>,
}

impl Inputs<'_> {
    fn scalar(&mut self, path: &str, ty: &TypeRef, domain: &mut Vec<String>) -> Check<Value> {
        ensure(ty.args.is_empty(), "Unsupported generic exchange field")?;
        ensure(
            self.seen.insert(path.into()) && self.seen.len() <= 64,
            "Duplicate or excessive exchange fields",
        )?;
        let k = kind(self.p, &ty.name)?;
        let x = self
            .shared
            .entry(path.into())
            .or_insert_with(|| self.q.variable(k, path));
        ensure(x.kind == k, "Changed exchange scalar")?;
        domain.push(self.q.domain(self.p, &ty.name, x)?);
        Ok(x.clone())
    }

    // Keep source names for evaluation and wire names for replay. Reject
    // the whole comparison on any unsupported or truncated projection.
    fn fields(&mut self, path: &str, fields: &[FieldDecl], domain: &mut Vec<String>) -> Check<Env> {
        ensure(!fields.is_empty(), "Empty record in exchange")?;
        ensure(path.split('.').count() < 6, "Exchange record nesting limit")?;
        let mut parts = Env::new();
        for f in fields {
            let key = format!("{path}.{}", to_camel(&f.name));
            for (suffix, v) in self.input(&key, &f.ty, domain)? {
                let name = format!(".{}{suffix}", f.name);
                ensure(parts.insert(name, v).is_none(), "Duplicate record member")?;
            }
        }
        Ok(parts)
    }

    fn input(&mut self, path: &str, ty: &TypeRef, domain: &mut Vec<String>) -> Check<Env> {
        if let ("Option", [inner]) = (ty.name.as_str(), ty.args.as_slice()) {
            return self.option(path, inner, domain);
        }
        if ty.args.is_empty() {
            for decl in std::iter::once(self.p)
                .chain(&self.p.imported_modules)
                .flat_map(|p| &p.types)
            {
                if let TypeDecl::Record { name, fields, .. } = decl {
                    if *name == ty.name {
                        return self.fields(path, fields, domain);
                    }
                }
            }
        }
        Ok(Env::from([(String::new(), self.scalar(path, ty, domain)?)]))
    }

    fn admission(&mut self, operation: &str, reply: Option<&str>, queue: Option<&str>) -> Check<Admission> {
        let p = self.p;
        let machine = p.machine.as_ref().ok_or("Missing machine")?;
        let mut request = vec![];
        let mut answer = vec![];
        let mut context = Env::new();
        for f in &machine.params {
            let path = format!("context.{}", to_camel(&f.name));
            let parts = self.input(&path, &f.ty, &mut request)?;
            bind(&mut context, &f.name, &parts)?;
        }
        let (params, replies, local) = p
            .externals
            .iter()
            .find_map(|ext| {
                ext.ops.iter().find_map(|op| match op {
                    ExternalOp::Send {
                        local,
                        name,
                        params,
                        replies,
                        ..
                    } if format!("{}.{name}", ext.name) == operation => {
                        Some((params, replies, *local))
                    }
                    _ => None,
                })
            })
            .ok_or("Missing retained operation")?;
        let mut args = vec![];
        for f in params
            .iter()
            .filter(|f| local || !matches!(f.name.as_str(), "timeout" | "safe_until"))
        {
            let path = format!("request.{}", to_camel(&f.name));
            args.push(self.input(&path, &f.ty, &mut request)?);
        }
        let result = if let Some(tag) = reply {
            let variant = replies.iter().find(|r| r.tag == tag).ok_or("Missing retained reply")?;
            match &variant.payload {
                VariantPayload::Unit => None,
                VariantPayload::Single(ty) => Some(self.input("reply.value", ty, &mut answer)?),
                VariantPayload::Fields(fs) => Some(self.fields("reply.value", fs, &mut answer)?),
            }
        } else {
            None
        };
        // Preserve the type domain before adding executable rules. A
        // reply question already assumes admission of the request.
        let typed = if reply.is_some() { and(&answer) } else { and(&request) };
        let prefix = queue.map(|name| self.prefix(name)).transpose()?;
        let mut evaluations = vec![];
        for item in p.contract.iter().flat_map(|c| &c.items) {
            let ContractItem::Enforce(rule) = item else { continue };
            if format!("{}.{}", rule.ext, rule.operation) != operation
                || (rule.reply.is_some() && rule.reply.as_deref() != reply)
            {
                continue;
            }
            let mut env = context.clone();
            if let Some(source) = &rule.source {
                ensure(queue == Some(&source.operation) && rule.reply.is_none(), "Different guard queues")?;
                let assigned = prefix.as_ref().ok_or("Missing assigned queue")?;
                assigned.attach(&mut env, source)?;
                request.push(assigned.valid.clone());
            }
            let mut bindings = rule.bindings.iter();
            for parts in args.iter().chain(result.iter().filter(|_| rule.reply.is_some())) {
                bind(&mut env, bindings.next().ok_or("Missing exchange binding")?, parts)?;
            }
            ensure(bindings.next().is_none(), "Extra exchange binding")?;
            let v = self.predicate(&env, &rule.predicate, 0)?;
            ensure(v.kind == Kind::Boolean, "Non-Boolean exchange predicate")?;
            let domain = if rule.reply.is_none() {
                &mut request
            } else {
                &mut answer
            };
            // A safe false predicate refuses admission. An undefined predicate
            // aborts the decision. Preserve that distinction and source order.
            // The request already passed its own rules before a reply arrives.
            if rule.reply.as_deref() == reply {
                evaluations.push(format!(
                    r#"{{"name":{},"line":{},"safe":{},"accepts":{}}}"#,
                    json::string(&rule.name),
                    rule.line,
                    json::string(&v.ok),
                    json::string(&v.term)
                ));
            }
            domain.extend([v.ok, v.term]);
        }
        Ok(Admission {
            request: and(&request),
            answer: and(&answer),
            assigned: prefix.map_or("true".into(), |x| x.valid),
            typed,
            evaluations,
        })
    }
}

fn bind(env: &mut Env, name: &str, parts: &Env) -> Check<()> {
    ensure(super::fresh(env, name), "Shadowed exchange binding")?;
    for (suffix, x) in parts {
        env.insert(format!("{name}{suffix}"), x.clone());
    }
    Ok(())
}

pub(crate) fn query(old: &Program, new: &Program, operation: &str, reply: Option<&str>) -> Check<String> {
    let mut q = Query {
        validators: true,
        guard_joins: true,
        ..Query::default()
    };
    let mut shared = Env::new();
    let queue = queue::operation(old, new, operation);
    let mut side = |p: &Program| {
        let mut args = Inputs {
            p,
            q: &mut q,
            shared: &mut shared,
            seen: BTreeSet::new(),
        };
        let admission = args.admission(operation, reply, queue)?;
        Ok::<_, String>((admission, args.seen))
    };
    let (prior, fields) = side(old)?;
    let (later, other) = side(new)?;
    let typed = prior.typed;
    ensure(fields == other, "Changed exchange inputs")?;
    let (base, before, after) = if reply.is_some() {
        (format!("(and {} {} {})", prior.assigned, prior.request, later.request), prior.answer, later.answer)
    } else {
        // A real assignment passed the earlier Writer's argument validator.
        // Its replacement must check those same values under the new rules.
        (prior.assigned, prior.request, later.request)
    };
    let text = format!(
        "(set-option :produce-models true)\n{}(assert {base})\n(define-fun oldTyped () Bool {typed})\n(define-fun oldAccepts () Bool {before})\n(define-fun newAccepts () Bool {after})\n",
        q.lines
    );
    let joins = q
        .text_joins
        .iter()
        .map(|parts| format!("[{}]", json::strings(parts)))
        .collect::<Vec<_>>();
    let source = queue.map_or(String::new(), |name| format!(r#","queue":{}"#, json::string(name)));
    Ok(format!(
        r#"{{"variables":[{}],"strings":[{}],"joins":[{}],"smt":{},"oldRules":[{}]{source}}}"#,
        q.variables.join(","),
        json::strings(&q.strings),
        joins.join(","),
        json::string(&text),
        prior.evaluations.join(",")
    ))
}
