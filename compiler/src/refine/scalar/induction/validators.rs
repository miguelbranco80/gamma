//! The destination determines which refinements the protocol checks.
//! A let can hold a record until commit. An update can repair an invalid
//! field before anything observes it.
use super::{aliases, evaluations::Target, expressions, variants, Env, Plan};
use crate::ast::{Expr, ExternalOp, Program, ReplyVariant, TypeRef, VariantPayload};
use crate::json::string;

pub(super) fn local_types<'a>(p: &'a Program, key: &str) -> Option<(&'a TypeRef, &'a TypeRef)> {
    let (port, method) = key.split_once('.')?;
    for module in std::iter::once(p).chain(&p.imported_modules) {
        for ext in module.externals.iter().filter(|e| e.name == port) {
            for op in &ext.ops {
                if let ExternalOp::Send {
                    local: true,
                    name,
                    params,
                    replies,
                    ..
                } = op
                {
                    if name != method {
                        continue;
                    }
                    let (
                        [arg],
                        [ReplyVariant {
                            payload: VariantPayload::Single(ty),
                            ..
                        }],
                    ) = (params.as_slice(), replies.as_slice())
                    else {
                        return None;
                    };
                    return Some((&arg.ty, ty));
                }
            }
        }
    }
    None
}

enum Rule<'a> {
    Scalar(&'a str),
    Record(aliases::Record<'a>),
}

fn members<'a>(
    p: &'a Program,
    row: aliases::Record<'a>,
    path: &str,
    work: &mut usize,
    out: &mut Vec<(String, Rule<'a>)>,
) -> Option<()> {
    for field in row.base {
        needed(p, &field.ty, &format!("{path}.{}", field.name), work, out)?;
    }
    // Updating a member replaces its check but never the record's rule.
    if row.refined() {
        out.push((path.to_string(), Rule::Record(row)));
    }
    Some(())
}

// Walk the actual schema, independently of the projection budget.
// A missing coordinate in the symbolic environment means unsupported.
// Even a completely missing subtree must be visible in the inventory.
fn needed<'a>(
    p: &'a Program,
    ty: &'a TypeRef,
    path: &str,
    work: &mut usize,
    out: &mut Vec<(String, Rule<'a>)>,
) -> Option<()> {
    *work = work.checked_sub(1)?;
    let ty = aliases::generic(p, ty).unwrap_or(ty);
    match (ty.name.as_str(), ty.args.as_slice()) {
        ("Option", [v]) => needed(p, v, &format!("{path}.#Some"), work, out)?,
        ("Result", [a, b]) => {
            needed(p, a, &format!("{path}.#Ok"), work, out)?;
            needed(p, b, &format!("{path}.#Err"), work, out)?;
        }
        (name, []) if aliases::kind(p, name).is_ok() => {
            if aliases::narrow(p, name) {
                out.push((path.to_string(), Rule::Scalar(name)));
            }
        }
        (name, []) => {
            if let Some(row) = aliases::record(p, name) {
                members(p, row, path, work, out)?;
            } else if let Some(choices) = variants::named(p, name) {
                // Keep every obligation even if the projection budget
                // could not represent the tag or its payload.
                for arm in choices {
                    let name = format!("{path}.#as_{}", arm.tag);
                    match &arm.payload {
                        VariantPayload::Unit => {}
                        VariantPayload::Single(t) => needed(p, t, &name, work, out)?,
                        VariantPayload::Fields(fs) => {
                            for f in fs {
                                needed(p, &f.ty, &format!("{name}.{}", f.name), work, out)?;
                            }
                        }
                    }
                }
            } else {
                return None;
            }
        }
        _ => return None,
    }
    Some(())
}

// A helper validates its declared result before returning. The eager
// expression check already includes that check.
fn checked_result(p: &Program, expr: &Expr, target: &TypeRef) -> bool {
    fn same(a: &TypeRef, b: &TypeRef) -> bool {
        a.name == b.name
            && a.args.len() == b.args.len()
            && a.args.iter().zip(&b.args).all(|(x, y)| same(x, y))
    }
    let Expr::Call {
        module,
        callee,
        args,
        ..
    } = expr
    else {
        return false;
    };
    let owner = match module {
        Some(m) => p.imported_modules.iter().find(|lib| lib.module_name == *m),
        None => Some(p),
    };
    owner.is_some_and(|lib| {
        lib.functions
            .iter()
            .any(|f| f.name == *callee && f.params.len() == args.len() && same(&f.ret_ty, target))
    })
}

impl Plan<'_> {
    // Necessary conditions for crossing the executable boundary. Context
    // is immutable. Initializer arguments exist only at launch. Later
    // events and replies cross the payload validator. Saved data and
    // timer firings supply no new refinements.
    // The primitive domain and constructor bits live in the handler.
    pub(super) fn admission(
        &mut self,
        env: &Env,
        launch: bool,
        incoming: Option<&VariantPayload>,
    ) -> String {
        let p = self.p;
        let m = p.machine.as_ref().unwrap();
        let mut roots = m.params.iter().map(|f| (format!("start.{}", f.name), &f.ty))
            .collect::<Vec<_>>();
        if launch {
            roots.extend(m.init.params.iter().map(|f| (format!("init.{}", f.name), &f.ty)));
        }
        match incoming {
            Some(VariantPayload::Single(t)) => roots.push(("input".into(), t)),
            Some(VariantPayload::Fields(fs)) => {
                roots.extend(fs.iter().map(|f| (format!("input.{}", f.name), &f.ty)));
            }
            _ => {}
        }
        let mut checks = vec![];
        let mut budget = 256;
        // Checked arithmetic and helper calls in validators have their
        // own scope, independent of handler code.
        let previous = std::mem::replace(&mut self.q.validators, true);
        for (path, ty) in roots {
            let mut rules = vec![];
            if needed(p, ty, &path, &mut budget, &mut rules).is_none() {
                checks.push(format!(r#"{{"path":{},"test":null}}"#, string(&path)));
            }
            for (key, rule) in rules {
                let condition = variants::active(env, &key).and_then(|active| {
                    let test = match rule {
                        Rule::Scalar(name) => self.q.admitted(p, name, env.get(&key)?).ok()?,
                        Rule::Record(row) => row.admission(&mut self.q, env, &key)?,
                    };
                    Some(string(&format!("(=> {active} {test})")))
                });
                let test = condition.as_deref().unwrap_or("null");
                checks.push(format!(r#"{{"path":{},"test":{test}}}"#, string(&key)));
            }
        }
        self.q.validators = previous;
        format!(r#""admission":[{}],"#, checks.join(","))
    }

    // Only protocol-validated inputs justify a parent predicate. Keep it
    // out of the primitive domain, guard every enclosing variant, and
    // overapproximate when a member or a predicate cannot be projected.
    pub(super) fn input_records(&mut self, payload: &VariantPayload, env: &Env) -> Vec<String> {
        let mut rules = vec![];
        let mut budget = 128;
        let p = self.p;
        let complete = match payload {
            VariantPayload::Unit => return vec![],
            VariantPayload::Single(t) => needed(p, t, "input", &mut budget, &mut rules),
            VariantPayload::Fields(fs) => fs.iter().try_for_each(|f| {
                needed(
                    p,
                    &f.ty,
                    &format!("input.{}", f.name),
                    &mut budget,
                    &mut rules,
                )
            }),
        };
        if complete.is_none() {
            return vec![];
        }
        rules
            .into_iter()
            .filter_map(|(key, rule)| {
                let Rule::Record(row) = rule else { return None };
                let active = variants::active(env, &key)?;
                let test = row.check(&mut self.q, env, &key)?;
                Some(format!("(=> {active} {test})"))
            })
            .collect()
    }

    pub(super) fn carried(
        &mut self,
        env: &Env,
        when: &str,
        label: &str,
        e: &Expr,
        target: Target<'_>,
    ) {
        let p = self.p;
        const ROOT: &str = "out";
        let mut leaves = vec![];
        let mut budget = 128;
        let complete = match target {
            Target::Checked(ty) if checked_result(p, e, ty) => return,
            Target::Checked(ty) => needed(p, ty, ROOT, &mut budget, &mut leaves),
            Target::Refined(name) => aliases::record(p, name)
                .and_then(|row| members(p, row, ROOT, &mut budget, &mut leaves)),
            Target::Fields(fs) => fs.iter().try_for_each(|f| {
                needed(
                    p,
                    &f.ty,
                    &format!("{ROOT}.{}", f.name),
                    &mut budget,
                    &mut leaves,
                )
            }),
            _ => return,
        };
        if complete.is_none() {
            self.emit_site("validator", label, e.line(), when, None);
            return;
        }
        if let Expr::RecordWith { updates, .. } = e {
            // The explicitly replaced fields already get typed checks.
            leaves.retain(|(key, _)| {
                !updates
                    .iter()
                    .any(|(k, _)| key.split('.').nth(1) == Some(k.as_str()))
            });
        }
        if leaves.is_empty() {
            return;
        }
        let values = self.value(ROOT, env, e);
        for (key, rule) in leaves {
            if expressions::absent(&values, &key) {
                continue;
            }
            let path = key[ROOT.len()..].replace(".#as_", ".").replace(".#", ".");
            let label = format!("{label}{path}");
            let test = variants::active(&values, &key);
            let safe = test.as_ref().and_then(|_| match rule {
                Rule::Scalar(name) => self.q.admitted(p, name, values.get(&key)?).ok(),
                Rule::Record(row) => row.check(&mut self.q, &values, &key),
            });
            let cond = test
                .map(|t| format!("(and {when} {t})"))
                .unwrap_or_else(|| when.into());
            self.emit_site("validator", &label, e.line(), &cond, safe);
        }
    }
}

#[cfg(test)]
mod tests {
    use crate::{checker::Checker, decision::Module, parser::Parser};

    #[test]
    fn conditional_caller_predicates_stay_separate_from_launch() {
        let p = Parser::parse_source(
            "module Auction
             version 1
             type Bid = Nat where self <= 15
             event { Quote { price: Option<Bid> } }
             states v1 { Open terminal Done }
             machine Auction(limit: Int) { init() => enter Open
               state Open { on Quote(q) => enter Done } }",
        )
        .unwrap();
        assert!(Checker::check(&p).is_empty());
        let module = Module::lower(&p).unwrap();
        let plan = super::super::plan(&module, "test.gamma").unwrap();
        let handlers = plan.split_once(r#""handlers":["#).unwrap().1;
        let (launch, caller) = handlers.split_once(r#""event":"Quote""#).unwrap();
        assert!(launch.contains(r#""admission":[]"#));
        assert!(caller.contains(r#""admission":[{"path":"input.price.#Some","test":"(=>"#));
        assert!(plan.contains("(<= x2 15)"));
    }
}
