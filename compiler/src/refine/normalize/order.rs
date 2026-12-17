//! An adjacent eager let on the right of a strict comparison reverses
//! two evaluations. Either a pure helper must be total or the calls must
//! preserve the first public error. Quantify only values already validated
//! at each exact parameter type.
use super::{emitted, Common};
use crate::{ast::*, refine::scalar};
use std::collections::BTreeMap;

#[derive(Clone, Copy)]
enum Input<'a> {
    Typed(&'a TypeRef),
    Fields(&'a [FieldDecl]),
}

// Preserve the original read through copies. An event and the machine
// context have distinct roots even when a local rebinds an earlier name.
// Unknown bindings still block capture, including inside nested arms.
type Scope<'a> = BTreeMap<String, Option<(Input<'a>, String)>>;

struct Pass<'a> {
    p: &'a Program,
    obligations: BTreeMap<String, Vec<String>>,
    compares_errors: bool,
}

impl<'a> Pass<'a> {
    fn read(&self, scope: &Scope<'a>, value: &Expr) -> Option<(Input<'a>, String)> {
        match value {
            Expr::Ident { name, .. } => scope.get(name)?.clone(),
            Expr::Field { base, field, .. } => {
                let (input, path) = self.read(scope, base)?;
                let members = match input {
                    Input::Fields(fields) => fields,
                    Input::Typed(ty) if ty.args.is_empty() => self.p.types.iter().find_map(|d| match d {
                        TypeDecl::Record {
                            name,
                            fields,
                            is_linear: false,
                            ..
                        } if *name == ty.name => Some(fields),
                        _ => None,
                    })?,
                    _ => return None,
                };
                let ty = &members.iter().find(|m| m.name == *field)?.ty;
                Some((Input::Typed(ty), format!("{path}.{field}")))
            }
            _ => None,
        }
    }

    fn validated(&self, scope: &Scope<'a>, value: &Expr) -> Option<(&'a FnDecl, Vec<String>)> {
        let Expr::Call {
            module: None,
            callee,
            args,
            ..
        } = value
        else {
            return None;
        };
        let f = self.p.functions.iter().find(|f| f.name == *callee)?;
        if f.params.len() != args.len() {
            return None;
        }
        let mut paths = vec![];
        for (param, arg) in f.params.iter().zip(args) {
            let (Input::Typed(actual), path) = self.read(scope, arg)? else {
                return None;
            };
            if !actual.args.is_empty() || !param.ty.args.is_empty() || actual.name != param.ty.name {
                return None;
            }
            paths.push(path);
        }
        Some((f, paths))
    }

    fn order(&mut self, scope: &Scope<'a>, left: &Expr, right: &Expr) -> Option<()> {
        let a = self.validated(scope, left);
        let b = self.validated(scope, right);
        if let (Some((x, left)), Some((y, right))) = (&a, &b) {
            if let Ok((query, compares_errors)) = scalar::call_order(self.p, (x, left), (y, right)) {
                self.compares_errors |= compares_errors;
                // The same helpers may share an input in one handler
                // and receive independent values in another.
                let key = format!("{} or {}", x.name, y.name);
                let queries = self.obligations.entry(key).or_default();
                if !queries.contains(&query) {
                    queries.push(query);
                }
                return Some(());
            }
        }
        // An unsupported second computation does not preclude proving
        // the first total. Its execution must still remain identical.
        for (f, _) in a.into_iter().chain(b) {
            if self.obligations.contains_key(&f.name) {
                return Some(());
            }
            if let Ok(query) = scalar::function(self.p, self.p, f, f) {
                self.obligations.insert(f.name.clone(), vec![query]);
                return Some(());
            }
        }
        None
    }

    fn simplify(&mut self, scope: &Scope<'a>, step: &Stmt, tail: &mut Transition) -> Option<()> {
        let Stmt::Let {
            annotation: None,
            name,
            value,
            ..
        } = step
        else {
            return None;
        };
        let Transition::If {
            cond: Expr::BinOp { op, lhs, rhs, .. },
            ..
        } = tail
        else {
            return None;
        };
        if scope.contains_key(name)
            || !matches!(op.as_str(), "==" | "!=" | "<" | ">" | "<=" | ">=")
            || !matches!(&**rhs, Expr::Ident { name: n, .. } if n == name)
            || !matches!(&**lhs, Expr::Call { module: None, .. })
            || !matches!(value, Expr::Call { module: None, .. })
        {
            return None;
        }
        self.order(scope, lhs, value)?;
        **rhs = value.clone();
        Some(())
    }

    fn block(&mut self, mut scope: Scope<'a>, block: &mut Block) {
        for (i, step) in block.stmts.iter().enumerate() {
            if i + 1 == block.stmts.len() && self.simplify(&scope, step, &mut block.tail).is_some() {
                // No earlier binding shares this name. An escaping use in
                // the other operand or either branch fails full rechecking.
                block.stmts.pop();
                return;
            }
            match step {
                Stmt::Let {
                    name,
                    value,
                    annotation,
                    ..
                } => {
                    let known = if annotation.is_none() {
                        self.read(&scope, value)
                    } else {
                        None
                    };
                    scope.insert(name.clone(), known);
                }
                Stmt::Send { bind: Some(name), .. } => {
                    scope.insert(name.clone(), None);
                }
                Stmt::IfLet { .. } => return,
                _ => {}
            }
        }
        match &mut block.tail {
            Transition::If {
                then_block, else_block, ..
            } => {
                self.block(scope.clone(), then_block);
                self.block(scope, else_block);
            }
            Transition::Match { arms, .. } => {
                for arm in arms {
                    let mut nested = scope.clone();
                    if let Some(name) = &arm.binding {
                        nested.insert(name.clone(), None);
                    }
                    self.block(nested, &mut arm.block);
                }
            }
            _ => {}
        }
    }

    fn run(&mut self) -> Option<Program> {
        let m = self.p.machine.as_ref()?;
        if m.is_task || !self.p.imported_modules.is_empty() || self.p.externals.iter().any(ExternalDecl::is_local) {
            return None;
        }
        let mut base = Scope::from([("now".into(), None)]);
        for f in &m.params {
            base.insert(
                f.name.clone(),
                Some((Input::Typed(&f.ty), format!("context.{}", f.name))),
            );
        }
        let mut normalized = self.p.clone();
        for state in &mut normalized.machine.as_mut()?.handlers {
            for on in &mut state.ons {
                let [pattern] = on.patterns.as_slice() else { continue };
                let Some(event) = self.p.events.iter().find(|e| e.tag == pattern.event_key) else {
                    continue;
                };
                let mut scope = base.clone();
                if let Some(name) = &state.binding {
                    scope.insert(name.clone(), None);
                }
                if let Some(name) = &pattern.binding {
                    let input = match &event.payload {
                        VariantPayload::Single(t) => Some(Input::Typed(t)),
                        VariantPayload::Fields(fields) => Some(Input::Fields(fields)),
                        VariantPayload::Unit => None,
                    };
                    scope.insert(name.clone(), input.map(|ty| (ty, "event".into())));
                }
                self.block(scope, &mut on.body);
            }
        }
        Some(normalized)
    }
}

pub(in crate::refine) fn common(a: &Program, b: &Program) -> Option<(Common, Vec<String>)> {
    let mut old = Pass {
        p: a,
        obligations: BTreeMap::new(),
        compares_errors: false,
    };
    let mut new = Pass {
        p: b,
        obligations: BTreeMap::new(),
        compares_errors: false,
    };
    let left = old.run()?;
    let right = new.run()?;
    let queries: Vec<_> = old
        .obligations
        .into_values()
        .chain(new.obligations.into_values())
        .flatten()
        .collect();
    if queries.is_empty() || queries.len() > 16 {
        return None;
    }
    let source = emitted(&left).ok()?;
    if emitted(&right).ok()? != source {
        return None;
    }
    let rules = vec![if old.compares_errors || new.compares_errors {
        "a strict comparison preserving the first public error".into()
    } else {
        "a strict comparison across a total helper call".into()
    }];
    Some((
        Common {
            left,
            right,
            source,
            rules,
        },
        queries,
    ))
}
