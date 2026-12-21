//! Scalar expressions use the ordinary type checker. The loop adds
//! mutable local integers, immutable list reads and proof-only binders.
use super::*;

type Env = BTreeMap<String, Ty>;
#[derive(Clone, Copy, PartialEq)]
pub(super) enum Mode {
    Run,
    Admission,
    Claim,
}

fn integer(ty: &TypeRef) -> bool {
    matches!(ty.name.as_str(), "Int" | "Nat") && ty.args.is_empty()
}

impl Checker<'_> {
    pub(super) fn check_iteration_scope(&mut self) {
        let p = self.prog;
        for child in &p.imported_modules {
            if let Some(f) = child.functions.iter().find(|f| f.iteration.is_some()) {
                self.err(
                    "E0742",
                    f.line,
                    "a checked loop currently needs a standalone pure module",
                    None,
                );
            }
        }
        if let Some(f) = p.functions.iter().find(|f| f.iteration.is_some()) {
            if p.machine.is_some()
                || !p.imports.is_empty()
                || !p.types.is_empty()
                || !p.externals.is_empty()
                || !p.events.is_empty()
                || !p.state_versions.is_empty()
                || !p.views.is_empty()
                || !p.migrations.is_empty()
                || p.functions.iter().any(|g| g.iteration.is_none())
            {
                self.err(
                    "E0742",
                    f.line,
                    "a loop module can contain only checked loop functions",
                    None,
                );
            }
        }
    }

    fn local_expr(&mut self, e: &Expr, env: &Env, mode: Mode, expected: Option<Ty>) -> Ty {
        let prior = self.local_mode.replace(mode);
        let ty = self.check_expr(
            e,
            env,
            &mut Env::new(),
            &mut Env::new(),
            None,
            None,
            e.line(),
        );
        self.local_mode = prior;
        if let Some(expected) = expected {
            if ty != expected {
                self.err(
                    "E0742",
                    e.line(),
                    format!("expected {}, found {}", expected.display(), ty.display()),
                    None,
                );
            }
        }
        ty
    }

    fn local_name(&mut self, name: &str, env: &Env, line: usize) {
        self.check_binding(name, line);
        if name == "result" || env.contains_key(name) {
            self.err(
                "E0742",
                line,
                format!("loop binding `{name}` is reserved or already in scope"),
                None,
            );
        }
    }

    pub(super) fn iteration_intrinsic(&mut self, e: &Expr, env: &Env, mode: Mode) -> Option<Ty> {
        use Expr::*;
        let line = e.line();
        let list = Ty::List(Box::new(Ty::Int));
        match e {
            Ident { .. } | BoolLit(..) | UnaryOp { .. } | BinOp { .. } | If { .. } => return None,
            IntLit(n, _) if n.unsigned_abs() <= 9_007_199_254_740_991 => return None,
            Field { base, field, .. } if field == "length" => {
                self.local_expr(base, env, mode, Some(list));
                return Some(Ty::Int);
            }
            Call {
                module: None,
                callee,
                args,
                ..
            } => match (callee.as_str(), args.as_slice()) {
                ("$sorted", [xs]) if mode == Mode::Admission => {
                    self.local_expr(xs, env, mode, Some(list));
                    return Some(Ty::Bool);
                }
                ("$index", [xs, i]) => {
                    self.local_expr(xs, env, mode, Some(list));
                    self.local_expr(i, env, mode, Some(Ty::Int));
                    return Some(Ty::Int);
                }
                ("$forall", [Ident { name, .. }, lo, hi, test]) if mode == Mode::Claim => {
                    self.local_name(name, env, line);
                    self.local_expr(lo, env, mode, Some(Ty::Int));
                    self.local_expr(hi, env, mode, Some(Ty::Int));
                    let mut scope = env.clone();
                    scope.insert(name.clone(), Ty::Int);
                    self.local_expr(test, &scope, mode, Some(Ty::Bool));
                    return Some(Ty::Bool);
                }
                _ => {}
            },
            _ => {}
        }
        self.err(
            "E0742",
            line,
            "unsupported loop expression or misplaced proof quantifier",
            None,
        );
        Some(Ty::Any)
    }

    fn check_local_steps(&mut self, steps: &[LocalStep], mut env: Env, mutable: &BTreeSet<String>) {
        for step in steps {
            match step {
                LocalStep::Let(l) => {
                    self.local_name(&l.name, &env, l.line);
                    let ty = self.local_expr(&l.value, &env, Mode::Run, None);
                    if !matches!(ty, Ty::Int | Ty::Bool) {
                        self.err(
                            "E0742",
                            l.line,
                            "a loop let must bind an integer or Boolean",
                            None,
                        );
                    }
                    env.insert(l.name.clone(), ty);
                }
                LocalStep::Assign(l) => {
                    if !mutable.contains(&l.name) {
                        self.err(
                            "E0742",
                            l.line,
                            format!("only a local var can be updated, found `{}`", l.name),
                            None,
                        );
                    }
                    self.local_expr(&l.value, &env, Mode::Run, Some(Ty::Int));
                }
                LocalStep::If { condition, yes, no } => {
                    self.local_expr(condition, &env, Mode::Run, Some(Ty::Bool));
                    self.check_local_steps(yes, env.clone(), mutable);
                    self.check_local_steps(no, env.clone(), mutable);
                }
            }
        }
    }

    pub(super) fn check_iteration(&mut self, f: &FnDecl, iter: &Iteration, env: &mut Env) {
        if !integer(&f.ret_ty)
            || f.params.len() != env.len()
            || f.params.iter().any(|p| {
                p.name == "result"
                    || !(integer(&p.ty)
                        || (p.ty.name == "List" && p.ty.args.len() == 1 && integer(&p.ty.args[0])))
            })
        {
            self.err(
                "E0742",
                f.line,
                "use distinct Int, Nat or integer list parameters and an integer result",
                None,
            );
        }
        for rule in &iter.requires {
            self.local_expr(rule, env, Mode::Admission, Some(Ty::Bool));
        }
        let mut exit = env.clone();
        exit.insert("result".into(), Ty::Int);
        for rule in &iter.ensures {
            self.local_expr(rule, &exit, Mode::Claim, Some(Ty::Bool));
        }
        let mut mutable = BTreeSet::new();
        for binding in &iter.initial {
            self.local_name(&binding.name, env, binding.line);
            self.local_expr(&binding.value, env, Mode::Run, Some(Ty::Int));
            mutable.insert(binding.name.clone());
            env.insert(binding.name.clone(), Ty::Int);
        }
        self.local_expr(&iter.condition, env, Mode::Run, Some(Ty::Bool));
        for claim in &iter.invariants {
            self.local_expr(claim, env, Mode::Claim, Some(Ty::Bool));
        }
        self.local_expr(&iter.decreases, env, Mode::Claim, Some(Ty::Int));
        self.check_local_steps(&iter.steps, env.clone(), &mutable);
        self.local_expr(&f.body, env, Mode::Run, Some(Ty::Int));
    }
}
