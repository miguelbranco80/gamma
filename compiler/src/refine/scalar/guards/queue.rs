//! A Writer can see one or two assigned subjects on a remote command.
//! Each "from" rule rechecks both, even if it only names the first.
use super::{and, bind, ensure, Check, Env, Inputs, Kind, Value};
use crate::ast::*;
use crate::shape::release_type;
use std::fmt::Write;

pub(super) fn operation<'a>(a: &'a Program, b: &'a Program, remote: &str) -> Option<&'a str> {
    [a, b]
        .into_iter()
        .flat_map(|p| &p.contract)
        .flat_map(|c| &c.items)
        .find_map(|item| {
            let ContractItem::Enforce(rule) = item else {
                return None;
            };
            if format!("{}.{}", rule.ext, rule.operation) == remote {
                return Some(rule.source.as_ref()?.operation.as_str());
            }
            None
        })
}

pub(super) struct Prefix {
    head: Env,
    tail: Env,
    pub(super) valid: String,
}

impl Prefix {
    pub(super) fn attach(&self, env: &mut Env, source: &QueueSource) -> Check<()> {
        bind(env, &source.head, &self.head)?;
        if let Some(name) = &source.tail {
            bind(env, name, &self.tail)?;
        }
        Ok(())
    }
}

impl Inputs<'_> {
    pub(super) fn prefix(&mut self, operation: &str) -> Check<Prefix> {
        let p = self.p;
        let machine = p.machine.as_ref().ok_or("Missing Writer")?;
        let ([batch], [head, tail]) = (machine.params.as_slice(), machine.init.params.as_slice())
        else {
            return Err("Expected a Writer with batch, head and tail".into());
        };
        let subject = p
            .externals
            .iter()
            .filter(|e| machine.uses.contains(&e.name))
            .find_map(|ext| {
                ext.ops.iter().find_map(|op| match op {
                    ExternalOp::Send {
                        local: true,
                        params,
                        name,
                        ..
                    } if format!("{}.{name}", ext.name) == operation => Some(&params.first()?.ty),
                    _ => None,
                })
            })
            .ok_or("Missing retained local queue")?;
        let item = release_type(p, subject);
        ensure(
            !machine.is_task
                && batch.name == "batch"
                && batch.ty.name == "String"
                && batch.ty.args.is_empty()
                && head.name == "head"
                && tail.name == "tail"
                && release_type(p, &head.ty) == item
                && tail.ty.name == "Option"
                && tail.ty.args.len() == 1
                && release_type(p, &tail.ty.args[0]) == item,
            "Expected the Writer arguments supplied by local assignment",
        )?;
        let mut checks = vec![];
        let head = self.input("queue.head", &head.ty, &mut checks)?;
        let tail = self.input("queue.tail", &tail.ty, &mut checks)?;
        Ok(Prefix {
            head,
            tail,
            valid: and(&checks),
        })
    }

    pub(super) fn option(
        &mut self,
        path: &str,
        inner: &TypeRef,
        domain: &mut Vec<String>,
    ) -> Check<Env> {
        ensure(path.split('.').count() < 6, "Exchange option nesting limit")?;
        let flag = TypeRef {
            name: "Bool".into(),
            args: vec![],
            line: inner.line,
        };
        let tag = self.scalar(&format!("{path}.#isSome"), &flag, domain)?;
        let mut active = vec![];
        let values = self.input(&format!("{path}.#Some"), inner, &mut active)?;
        domain.push(format!("(=> {} {})", tag.term, and(&active)));
        let mut fields = Env::new();
        for (suffix, value) in values {
            // Never require an inactive payload to pass its refinement.
            // Give unused numbers a representation the decoder can read.
            if value.kind == Kind::Number {
                writeln!(
                    self.q.lines,
                    "(assert (=> (not {}) (= {} 0)))",
                    tag.term, value.term
                )
                .unwrap();
            }
            fields.insert(format!(".#Some{suffix}"), value);
        }
        fields.insert(".#isSome".into(), tag);
        Ok(fields)
    }

    // Only compare complete input Options directly. A helper, update or
    // conditional can carry partial projections. Never infer equality from
    // the subset it retained. A None ignores its unselected payload.
    pub(super) fn predicate(&mut self, env: &Env, e: &Expr, depth: usize) -> Check<Value> {
        ensure(
            depth < 48 && self.q.visits < 4096,
            "Guard expression budget exhausted",
        )?;
        if let Expr::BinOp { op, lhs, rhs, .. } = e {
            if matches!(op.as_str(), "&&" | "||") {
                self.q.visits += 1;
                let a = self.predicate(env, lhs, depth + 1)?;
                let b = self.predicate(env, rhs, depth + 1)?;
                return self.q.binary(op, a, b);
            }
            if let (Expr::Ident { name: x, .. }, Expr::Ident { name: y, .. }) = (&**lhs, &**rhs) {
                if let (Some(a), Some(b)) = (
                    env.get(&format!("{x}.#isSome")),
                    env.get(&format!("{y}.#isSome")),
                ) {
                    self.q.visits += 1;
                    let parts = |name: &str| -> Env {
                        let prefix = format!("{name}.#Some");
                        env.iter()
                            .filter_map(|(k, v)| Some((k.strip_prefix(&prefix)?.into(), v.clone())))
                            .collect()
                    };
                    let left = parts(x);
                    let right = parts(y);
                    ensure(
                        !left.is_empty() && left.keys().eq(right.keys()),
                        "Mismatched option payload",
                    )?;
                    let mut equal = vec![];
                    for (key, field) in left {
                        let other = &right[&key];
                        ensure(
                            !key.contains('#') && field.kind == other.kind,
                            "Unsupported option payload",
                        )?;
                        equal.push(format!("(= {} {})", field.term, other.term));
                    }
                    let same = format!(
                        "(and (= {} {}) (=> {} {}))",
                        a.term,
                        b.term,
                        a.term,
                        and(&equal)
                    );
                    let term = match op.as_str() {
                        "==" => same,
                        "!=" => format!("(not {same})"),
                        _ => return Err("Unsupported option comparison".into()),
                    };
                    return Ok(self.q.value(Kind::Boolean, term, "true".into()));
                }
            }
        }
        self.q
            .expr(self.p, env, e, depth)
            .or_else(|_| super::super::induction::guard_predicate(self.p, self.q, env, e))
    }
}
