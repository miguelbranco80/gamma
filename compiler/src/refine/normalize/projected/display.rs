//! The machine cannot run a handler after a terminal commit. A payload
//! component can therefore be forgotten in a proof copy if no declared
//! view reads it and both evaluation and validation are total. There is
//! no assumption about branch feasibility.
use super::super::{reads, Env, Pass, Shape};
use super::{state, states, Check, Input};
use crate::{ast::*, codegen_ts::to_camel, refine::ensure};
use std::collections::BTreeSet;

// Even passing the whole payload to a helper counts as reading it. Keep
// direct projections of other fields, including inside a displayed record.
fn hidden(expr: &Expr, binding: &str, key: Option<&str>) -> bool {
    if !reads::read(binding, expr) {
        return true;
    }
    match expr {
        Expr::Field { base, field, .. } if matches!(&**base, Expr::Ident { name, .. } if name == binding) => {
            key.is_some_and(|k| to_camel(k) != to_camel(field))
        }
        Expr::RecordLit { fields, .. } => fields.iter().all(|(_, e)| hidden(e, binding, key)),
        _ => false,
    }
}

struct Erase<'a, 'r> {
    pass: Pass<'a, 'r>,
    omitted: BTreeSet<String>,
}

impl<'a> Erase<'a, '_> {
    fn scalar(&mut self, env: &Env<'a>, tag: &str, key: Option<&str>, ty: &TypeRef, e: &mut Expr) {
        // read() recognizes only safe literals and paths rooted in env.
        // Match the destination's *primitive* validator, never an alias,
        // a refinement, or a Nat inferred just from an Int annotation.
        let Shape::Scalar(kind) = self.pass.read(env, e) else {
            return;
        };
        let natural = ty.name == "Nat" && matches!(&*e, Expr::IntLit(n, _) if *n >= 0);
        if !ty.args.is_empty() || (ty.name != kind && !natural) {
            return;
        }
        let replacement = match ty.name.as_str() {
            "String" => Expr::StrLit(String::new(), e.line()),
            "Bool" => Expr::BoolLit(false, e.line()),
            "Int" | "Nat" => Expr::IntLit(0, e.line()),
            _ => return,
        };
        for view in &self.pass.p.views {
            let Some(arm) = view.arms.iter().find(|arm| arm.tag == tag) else {
                return;
            };
            if arm
                .binding
                .as_ref()
                .is_some_and(|b| !hidden(&arm.value, b, key))
            {
                return;
            }
        }
        self.omitted
            .insert(key.map_or_else(|| tag.to_owned(), |k| format!("{tag}.{k}")));
        *e = replacement;
    }

    fn block(&mut self, mut env: Env<'a>, block: &mut Block) -> Check<()> {
        for stmt in &block.stmts {
            if let Stmt::Let { name, .. }
            | Stmt::Send {
                bind: Some(name), ..
            } = stmt
            {
                env.remove(name);
            }
        }
        match &mut block.tail {
            Transition::If {
                then_block,
                else_block,
                ..
            } => {
                self.block(env.clone(), then_block)?;
                self.block(env, else_block)?;
            }
            Transition::Match { arms, .. } => {
                for arm in arms {
                    let mut nested = env.clone();
                    if let Some(b) = &arm.binding {
                        nested.remove(b);
                    }
                    self.block(nested, &mut arm.block)?;
                }
            }
            Transition::Enter {
                state_tag: tag,
                payload,
                ..
            } => {
                let decl = state(self.pass.p, tag)?;
                if !decl.is_terminal {
                    return Ok(());
                }
                let (fields, values) = match (&decl.payload, payload) {
                    (VariantPayload::Fields(fs), TransitionPayload::Fields(values)) => {
                        (fs.as_slice(), values)
                    }
                    (VariantPayload::Single(ty), TransitionPayload::Expr(e)) => {
                        if let (
                            Shape::Fields(fs, Some(name)),
                            Expr::RecordLit {
                                type_name, fields, ..
                            },
                        ) = (self.pass.ty(ty), &mut **e)
                        {
                            if ty.name != name || type_name != name {
                                return Ok(());
                            }
                            (fs, fields)
                        } else {
                            self.scalar(&env, tag, None, ty, e);
                            return Ok(());
                        }
                    }
                    _ => return Ok(()),
                };
                for (k, e) in values {
                    if let Some(f) = fields.iter().find(|f| f.name == *k) {
                        self.scalar(&env, tag, Some(k), &f.ty, e);
                    }
                }
            }
            Transition::Stay { .. } => {}
        }
        Ok(())
    }
}

pub(super) fn erase(side: &mut Input) -> Check<BTreeSet<String>> {
    let p = &side.program;
    ensure(side.standalone, "Expected standalone v1 input")?;
    // Checker already excludes competing definitions, timer/event
    // collisions and ambiguous wire fields. Also refuse a state name
    // whose JavaScript object-literal key would not be an own property.
    ensure(
        states(p).iter().all(|s| s.tag != "__proto__"),
        "Unsupported state key",
    )?;
    let original = p.machine.as_ref().unwrap();
    let mut machine = original.clone();
    let pass = Pass {
        p,
        task: false,
        rules: &mut BTreeSet::new(),
        inlined: BTreeSet::new(),
        extra: BTreeSet::new(),
    };
    let mut erase = Erase {
        pass,
        omitted: BTreeSet::new(),
    };
    let args: Env = original
        .params
        .iter()
        .map(|f| (f.name.clone(), erase.pass.ty(&f.ty)))
        .collect();
    let mut init = args.clone();
    init.extend(
        original
            .init
            .params
            .iter()
            .map(|f| (f.name.clone(), erase.pass.ty(&f.ty))),
    );
    erase.block(init, &mut machine.init.body)?;
    for h in &mut machine.handlers {
        let mut base = args.clone();
        if let Some(b) = &h.binding {
            base.insert(
                b.clone(),
                erase.pass.payload(&state(p, &h.state_tag)?.payload),
            );
        }
        for on in &mut h.ons {
            let mut env = base.clone();
            if let [pat] = &*on.patterns {
                if let Some(b) = &pat.binding {
                    env.insert(b.clone(), erase.pass.input(&pat.event_key));
                }
            }
            erase.block(env, &mut on.body)?;
        }
    }
    let omitted = erase.omitted;
    side.program.machine = Some(machine);
    Ok(omitted)
}
