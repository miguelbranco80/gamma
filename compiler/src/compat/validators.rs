//! Equal predicate spelling need not mean equal validation. A helper
//! runs its own parameter/result validators and may call helpers from
//! another file. Follow just the declarations reached by a retained
//! protocol type. A body edit leaves acceptance unverified.
pub(super) mod plan;
use super::{fields, issue, release_type, Diagnostic};
use crate::{ast::*, codegen_ts};
use std::collections::{BTreeMap, BTreeSet};

struct Dependencies<'a> {
    types: BTreeMap<&'a str, (String, &'a Program, &'a TypeDecl)>,
    code: BTreeMap<String, String>,
    // When collecting protocol leaves, do not mistake a helper's
    // internal argument or result type for a public value.
    leaves: Option<BTreeSet<String>>,
}

impl<'a> Dependencies<'a> {
    fn new(root: &'a Program) -> Self {
        let mut types = BTreeMap::new();
        let libs = codegen_ts::modules::libraries(root);
        for (scope, owner) in libs
            .iter()
            .filter(|l| l.declare_types)
            .map(|l| (format!("{}.", l.name.replace('$', ".")), l.program))
            .chain([(String::new(), root)])
        {
            for decl in &owner.types {
                let (TypeDecl::Alias { name, .. }
                | TypeDecl::Record { name, .. }
                | TypeDecl::Enum { name, .. }) = decl;
                types.insert(name.as_str(), (scope.clone(), owner, decl));
            }
        }
        Self {
            types,
            code: BTreeMap::new(),
            leaves: None,
        }
    }

    fn fields(&mut self, fields: &[FieldDecl]) {
        for f in fields {
            self.ty(&f.ty);
        }
    }

    fn payload(&mut self, payload: &VariantPayload) {
        match payload {
            VariantPayload::Unit => (),
            VariantPayload::Single(t) => self.ty(t),
            VariantPayload::Fields(fs) => self.fields(fs),
        }
    }

    fn ty(&mut self, ty: &TypeRef) {
        for arg in &ty.args {
            self.ty(arg);
        }
        let Some((scope, owner, decl)) = self.types.get(ty.name.as_str()).cloned() else {
            return;
        };
        let key = format!("type `{}`", ty.name);
        if self.code.contains_key(&key) {
            return;
        }
        // A retained alias can move to a module where the same bare
        // helper name resolves differently, even if both helpers occur
        // elsewhere in this record.
        let qualifier = if matches!(
            decl,
            TypeDecl::Alias {
                refinement: Some(_),
                ..
            }
        ) {
            &scope[..]
        } else {
            ""
        };
        self.code
            .insert(key, format!("{qualifier}{}", release_type(owner, ty)));
        match decl {
            TypeDecl::Record { fields, .. } => self.fields(fields),
            TypeDecl::Enum { variants, .. } => {
                for v in variants {
                    self.payload(&v.payload);
                }
            }
            TypeDecl::Alias { base, refinement, .. } => {
                self.ty(base);
                if let Some(guard) = refinement {
                    if let Some(names) = &mut self.leaves {
                        names.insert(ty.name.clone());
                    } else {
                        self.calls(&scope, owner, guard);
                    }
                }
            }
        }
    }

    fn calls(&mut self, scope: &str, owner: &Program, expr: &Expr) {
        let mut pending = vec![expr];
        while let Some(e) = pending.pop() {
            match e {
                Expr::Ident { .. } | Expr::IntLit(..) | Expr::BoolLit(..) | Expr::StrLit(..) => (),
                Expr::Field { base, .. } | Expr::UnaryOp { expr: base, .. } => pending.push(base),
                Expr::RecordLit { fields, .. } => pending.extend(fields.iter().map(|(_, v)| v)),
                Expr::RecordWith { base, updates, .. } => {
                    pending.push(base);
                    pending.extend(updates.iter().map(|(_, v)| v));
                }
                Expr::Variant { payload, .. } => match payload {
                    TransitionPayload::Unit => (),
                    TransitionPayload::Expr(e) => pending.push(e),
                    TransitionPayload::Fields(fs) => pending.extend(fs.iter().map(|(_, v)| v)),
                },
                Expr::Match { scrutinee, arms, .. } => {
                    pending.push(scrutinee);
                    pending.extend(arms.iter().map(|arm| &arm.body));
                }
                Expr::If {
                    cond,
                    then_expr,
                    else_expr,
                    ..
                } => {
                    pending.extend([&**cond, &**then_expr, &**else_expr]);
                }
                Expr::Block { lets, tail, .. } => {
                    pending.push(tail);
                    pending.extend(lets.iter().map(|l| &l.value));
                }
                Expr::BinOp { lhs, rhs, .. } => pending.extend([&**lhs, &**rhs]),
                Expr::SendExpr { args, .. } => pending.extend(args.iter().map(|(_, v)| v)),
                Expr::Call {
                    module, callee, args, ..
                } => {
                    pending.extend(args);
                    let (scope, owner) = match module {
                        Some(name) => (
                            format!("{scope}{name}."),
                            owner
                                .imported_modules
                                .iter()
                                .find(|m| m.module_name == *name)
                                .unwrap(),
                        ),
                        None => (scope.to_owned(), owner),
                    };
                    let key = format!("helper `{scope}{callee}`");
                    if self.code.contains_key(&key) {
                        continue;
                    }
                    let f = owner.functions.iter().find(|f| f.name == *callee).unwrap();
                    let code = format!(
                        "{:?} -> {:?} = {}",
                        fields(owner, &f.params),
                        release_type(owner, &f.ret_ty),
                        codegen_ts::emit_expr(&f.body, &BTreeSet::new())
                    );
                    self.code.insert(key, code);
                    self.fields(&f.params);
                    self.ty(&f.ret_ty);
                    self.calls(&scope, owner, &f.body);
                }
            }
        }
    }
}

// Called only after the declaration comparison. Traverse the old roots
// on both sides, so adding a new public event or view is harmless.
pub(super) fn check(old: &Program, new: &Program) -> Vec<Diagnostic> {
    scan(old, new, None)
}

fn scan(old: &Program, new: &Program, mut plan: Option<&mut plan::Plan>) -> Vec<Diagnostic> {
    let machine = old.machine.as_ref().unwrap();
    let mut prior = Dependencies::new(old);
    let mut next = Dependencies::new(new);
    let mut errors = vec![];
    let mut check = |label: &str, line: usize, visit: &dyn Fn(&mut Dependencies)| {
        visit(&mut prior);
        visit(&mut next);
        if prior.code != next.code {
            if let Some(output) = plan.as_deref_mut() {
                output.add(label, line, &prior, &next, visit);
            }
            let changed = prior
                .code
                .keys()
                .chain(next.code.keys())
                .find(|key| prior.code.get(*key) != next.code.get(*key))
                .unwrap();
            errors.push(issue("E0417", line, format!("validator for {label} depends on changed {changed}. Acceptance of existing values is unverified")));
        }
        prior.code.clear();
        next.code.clear();
    };
    let current = new.machine.as_ref().unwrap();
    check("machine inputs", current.line, &|d| {
        d.fields(&machine.params);
        d.fields(&machine.init.params);
    });
    for event in &old.events {
        let line = new.events.iter().find(|e| e.tag == event.tag).unwrap().line;
        check(&format!("caller `{}`", event.tag), line, &|d| {
            d.payload(&event.payload)
        });
    }
    for v in &old.views {
        let line = new.views.iter().find(|x| x.name == v.name).unwrap().line;
        check(&format!("view `{}`", v.name), line, &|d| d.ty(&v.result));
    }
    let claimed = new
        .state_versions
        .iter()
        .find(|s| s.version == old.version)
        .unwrap();
    for state in &old
        .state_versions
        .iter()
        .find(|s| s.version == old.version)
        .unwrap()
        .states
    {
        let line = claimed.states.iter().find(|x| x.tag == state.tag).unwrap().line;
        check(&format!("saved `{}`", state.tag), line, &|d| {
            d.payload(&state.payload)
        });
    }
    let routes = super::channels(new, current);
    for ext in old.externals.iter().filter(|e| machine.uses.contains(&e.name)) {
        for op in &ext.ops {
            if let ExternalOp::Send {
                name,
                params,
                replies,
                ..
            } = op
            {
                let route = format!("{}.{}", ext.name, name);
                let line = routes[&route].0;
                check(&format!("request `{route}`"), line, &|d| d.fields(params));
                for reply in replies {
                    check(&format!("reply `{route}::{}`", reply.tag), line, &|d| {
                        d.payload(&reply.payload);
                        if let Some(name) = &reply.closes_type {
                            d.ty(&TypeRef {
                                name: name.clone(),
                                args: vec![],
                                line: reply.line,
                            });
                        }
                    });
                }
            }
        }
    }
    errors
}
