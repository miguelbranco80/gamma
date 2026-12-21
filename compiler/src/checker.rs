use std::collections::{BTreeMap, BTreeSet};
use crate::ast::*;
pub(crate) mod equalities;
mod checks;
mod iteration;

#[derive(Debug, Clone)]
pub struct Diagnostic {
    pub code: &'static str,
    pub line: usize,
    pub message: String,
    pub help: Option<String>,
}

impl std::fmt::Display for Diagnostic {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "error[{}] (line {}): {}", self.code, self.line, self.message)?;
        if let Some(h) = &self.help {
            write!(f, "\n  help: {}", h)?;
        }
        Ok(())
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum Ty {
    Int,
    Str,
    Bool,
    Option(Box<Ty>),
    Result(Box<Ty>, Box<Ty>),
    List(Box<Ty>),
    Set(Box<Ty>),
    Map(Box<Ty>, Box<Ty>),
    Named(String),
    InlineStruct(Vec<CheckedField>),
    Any,
}

// Inline payloads have no name to look up later. Keep the declared
// alias for checking constant updates, as well as the resolved type.
#[derive(Debug, Clone, PartialEq, Eq)]
struct CheckedField {
    name: String,
    declared: String,
    resolved: Ty,
}

// Paths refer to resolved types, even for aliases and computed pattern inputs.
type Obligations = BTreeMap<String, Ty>;

// One accepted reply authorizes at most one release on a path. A transition
// forks this evidence. A borrowing statement rejoins both paths below it.
#[derive(Clone, Copy, Default)]
struct Release<'a> {
    ty: Option<&'a str>,
    used: Option<usize>,
}

impl Ty {
    // None and the absent side of Ok/Err carry Any until a sibling arm supplies the type.
    fn fill_unknowns(&mut self, other: &Ty) {
        match (self, other) {
            (slot @ Ty::Any, ty) => *slot = ty.clone(),
            (Ty::Option(a), Ty::Option(b)) => a.fill_unknowns(b),
            (Ty::Result(a, b), Ty::Result(c, d)) => {
                a.fill_unknowns(c);
                b.fill_unknowns(d);
            }
            _ => {}
        }
    }

    fn display(&self) -> String {
        match self {
            Ty::Int => "Int".into(),
            Ty::Str => "String".into(),
            Ty::Bool => "Bool".into(),
            Ty::Option(t) => format!("Option<{}>", t.display()),
            Ty::Result(ok, err) => format!("Result<{}, {}>", ok.display(), err.display()),
            Ty::List(t) => format!("List<{}>", t.display()),
            Ty::Set(t) => format!("Set<{}>", t.display()),
            Ty::Map(k, v) => format!("Map<{}, {}>", k.display(), v.display()),
            Ty::Named(n) => n.clone(),
            Ty::InlineStruct(_) => "<state-record>".into(),
            Ty::Any => "<any>".into(),
        }
    }
}

fn types_compatible(expected: &Ty, actual: &Ty) -> bool {
    if matches!(expected, Ty::Any) || matches!(actual, Ty::Any) {
        return true;
    }
    match (expected, actual) {
        (Ty::Int, Ty::Int) | (Ty::Str, Ty::Str) | (Ty::Bool, Ty::Bool) => true,
        (Ty::Named(a), Ty::Named(b)) => a == b,
        (Ty::Option(a), Ty::Option(b)) => types_compatible(a, b),
        (Ty::Result(a1, a2), Ty::Result(b1, b2)) => types_compatible(a1, b1) && types_compatible(a2, b2),
        (Ty::List(a), Ty::List(b)) => types_compatible(a, b),
        (Ty::Set(a), Ty::Set(b)) => types_compatible(a, b),
        (Ty::Map(k1, v1), Ty::Map(k2, v2)) => types_compatible(k1, k2) && types_compatible(v1, v2),
        (Ty::InlineStruct(fs1), Ty::InlineStruct(fs2)) => {
            if fs1.len() != fs2.len() {
                return false;
            }
            let m2: BTreeMap<_, _> = fs2.iter().map(|f| (&f.name, &f.resolved)).collect();
            fs1.iter().all(|f| m2.get(&f.name).is_some_and(|other| types_compatible(&f.resolved, other)))
        }
        _ => false,
    }
}

pub struct Checker<'a> {
    prog: &'a Program,
    /// Record name -> (is_linear, is_sealed, defining_module, fields)
    records: BTreeMap<String, (bool, bool, String, Vec<FieldDecl>)>,
    /// Enum name -> (is_linear, is_sealed, defining_module, variants)
    enums: BTreeMap<String, (bool, bool, String, Vec<VariantDecl>)>,
    /// Alias name -> (base TypeRef, optional refinement predicate)
    aliases: BTreeMap<String, (TypeRef, Option<Expr>)>,
    /// Variant tag -> (enum_name, VariantDecl)
    variant_index: BTreeMap<String, (String, VariantDecl)>,
    /// Local pure `fn` declarations
    local_fns: BTreeMap<String, &'a FnDecl>,
    /// Imported pure `fn` declarations: (ModuleName, fn_name) -> FnDecl
    imported_fns: BTreeMap<(String, String), &'a FnDecl>,
    /// External.op -> ExternalOp
    ext_ops: BTreeMap<String, &'a ExternalOp>,
    /// External.op::Reply -> declared `closes LinearType`
    reply_closes_type: BTreeMap<String, Option<String>>,
    /// Event/reply key -> VariantPayload
    event_payloads: BTreeMap<String, VariantPayload>,
    /// External.op -> list of its `External.op::Reply` keys
    op_reply_keys: BTreeMap<String, Vec<String>>,
    /// All known send reply keys (External.op::Reply)
    all_reply_keys: BTreeSet<String>,
    /// Current version's states: tag -> StateVariantDecl
    cur_states: BTreeMap<String, &'a StateVariantDecl>,
    comparisons: Option<equalities::Index<'a>>,
    local_mode: Option<iteration::Mode>,
    pub errors: Vec<Diagnostic>,
}

impl<'a> Checker<'a> {
    pub fn check(prog: &'a Program) -> Vec<Diagnostic> {
        Self::scan(prog, None)
    }

    fn scan(prog: &'a Program, mut comparisons: Option<&mut equalities::Index<'a>>) -> Vec<Diagnostic> {
        let mut all_errors = Vec::new();
        // Check imported modules first in their own module scope
        for imp in &prog.imported_modules {
            let mut imp_errs = Self::scan(imp, comparisons.as_deref_mut());
            all_errors.append(&mut imp_errs);
        }

        let mut c = Checker {
            prog,
            records: BTreeMap::new(),
            enums: BTreeMap::new(),
            aliases: BTreeMap::new(),
            variant_index: BTreeMap::new(),
            local_fns: BTreeMap::new(),
            imported_fns: BTreeMap::new(),
            ext_ops: BTreeMap::new(),
            reply_closes_type: BTreeMap::new(),
            event_payloads: BTreeMap::new(),
            op_reply_keys: BTreeMap::new(),
            all_reply_keys: BTreeSet::new(),
            cur_states: BTreeMap::new(),
            comparisons: comparisons.is_some().then(Default::default),
            local_mode: None,
            errors: Vec::new(),
        };
        c.errors.extend(crate::ambiguity::check(prog));
        c.index();
        c.check_type_rules();
        c.check_iteration_scope();
        c.check_functions();
        c.check_externals();
        c.check_views();
        c.check_service();
        c.check_commits();
        if prog.machine.is_some() {
            c.check_terminal_and_context_linearity();
            c.check_migrations();
            c.check_machine();
            c.check_contract();
        } else if let Some(contract) = &prog.contract {
            c.err("E0705", contract.line, "a contract requires a task or machine", None);
        }
        if let (Some(all), Some(local)) = (comparisons, c.comparisons) {
            all.merge(local);
        }
        all_errors.extend(c.errors);
        all_errors
    }

    fn err(&mut self, code: &'static str, line: usize, message: impl Into<String>, help: Option<String>) {
        self.errors.push(Diagnostic { code, line, message: message.into(), help });
    }

    fn lane_help(&self, key: &str) -> Option<String> {
        let route = key.split("::").next()?;
        if self.ext_ops.contains_key(route) { return None; }
        let (service, name) = route.split_once('.')?;
        let prefix = format!("{service}.{}.", adapter_method(name));
        let lanes: Vec<_> = self.ext_ops.keys()
            .filter(|op| op.starts_with(&prefix)).map(String::as_str).collect();
        (!lanes.is_empty()).then(|| format!("Choose a declared lane from {}.", lanes.join(", ")))
    }

    fn check_binding(&mut self, name: &str, line: usize) {
        if name == "now" {
            self.err("E0112", line, "`now` is reserved for the decision clock",
                Some("Choose another local name, such as `instant`.".into()));
        }
    }

    fn index_types_from(&mut self, owner_mod: &str, types: &[TypeDecl]) {
        for t in types {
            match t {
                TypeDecl::Record { name, is_linear, is_sealed, fields, .. } => {
                    self.records.insert(
                        name.clone(),
                        (*is_linear, *is_sealed, owner_mod.to_string(), fields.clone()),
                    );
                }
                TypeDecl::Enum { name, is_linear, is_sealed, variants, .. } => {
                    self.enums.insert(
                        name.clone(),
                        (*is_linear, *is_sealed, owner_mod.to_string(), variants.clone()),
                    );
                    for v in variants {
                        self.variant_index.insert(v.tag.clone(), (name.clone(), v.clone()));
                    }
                }
                TypeDecl::Alias { name, base, refinement, .. } => {
                    self.aliases.insert(name.clone(), (base.clone(), refinement.clone()));
                }
            }
        }
    }

    fn index(&mut self) {
        for imp in &self.prog.imported_modules {
            self.index_types_from(&imp.module_name, &imp.types);
            for f in &imp.functions {
                self.imported_fns.insert((imp.module_name.clone(), f.name.clone()), f);
            }
        }
        self.index_types_from(&self.prog.module_name, &self.prog.types);
        for f in &self.prog.functions {
            self.local_fns.insert(f.name.clone(), f);
        }

        for ev in &self.prog.events {
            self.event_payloads.insert(ev.tag.clone(), ev.payload.clone());
        }

        for ext in &self.prog.externals {
            for op in &ext.ops {
                match op {
                    ExternalOp::Emit { name, .. } => {
                        self.ext_ops.insert(format!("{}.{}", ext.name, name), op);
                    }
                    ExternalOp::Send { name, replies, .. } => {
                        let op_key = format!("{}.{}", ext.name, name);
                        self.ext_ops.insert(op_key.clone(), op);
                        let mut rkeys = Vec::new();
                        for r in replies {
                            let key = format!("{}::{}", op_key, r.tag);
                            self.all_reply_keys.insert(key.clone());
                            self.reply_closes_type.insert(key.clone(), r.closes_type.clone());
                            self.event_payloads.insert(key.clone(), r.payload.clone());
                            rkeys.push(key);
                        }
                        self.op_reply_keys.insert(op_key, rkeys);
                    }
                }
            }
        }

        if self.prog.machine.is_some() {
            if let Some(sv) = self.prog.state_versions.iter().find(|s| s.version == self.prog.version) {
                for st in &sv.states {
                    self.cur_states.insert(st.tag.clone(), st);
                }
            } else {
                self.err(
                    "E0400",
                    1,
                    format!("missing `states v{}` declaration for current version", self.prog.version),
                    None,
                );
            }
        }
    }

    fn resolve_type_ref(&self, tr: &TypeRef) -> Ty {
        let mut visiting = BTreeSet::new();
        self.resolve_type_ref_rec(tr, &mut visiting)
    }

    fn resolve_type_ref_rec(&self, tr: &TypeRef, visiting: &mut BTreeSet<String>) -> Ty {
        match tr.name.as_str() {
            "Int" | "Nat" | "Instant" | "Duration" | "AttemptId" => Ty::Int,
            "String" => Ty::Str,
            "Bool" => Ty::Bool,
            "Option" => {
                let inner = tr.args.first().map(|a| self.resolve_type_ref_rec(a, visiting)).unwrap_or(Ty::Any);
                Ty::Option(Box::new(inner))
            }
            "Result" => {
                let ok_t = tr.args.first().map(|a| self.resolve_type_ref_rec(a, visiting)).unwrap_or(Ty::Any);
                let err_t = tr.args.get(1).map(|a| self.resolve_type_ref_rec(a, visiting)).unwrap_or(Ty::Any);
                Ty::Result(Box::new(ok_t), Box::new(err_t))
            }
            "List" => {
                let inner = tr.args.first().map(|a| self.resolve_type_ref_rec(a, visiting)).unwrap_or(Ty::Any);
                Ty::List(Box::new(inner))
            }
            "Set" => {
                let inner = tr.args.first().map(|a| self.resolve_type_ref_rec(a, visiting)).unwrap_or(Ty::Any);
                Ty::Set(Box::new(inner))
            }
            "Map" => {
                let k = tr.args.first().map(|a| self.resolve_type_ref_rec(a, visiting)).unwrap_or(Ty::Any);
                let v = tr.args.get(1).map(|a| self.resolve_type_ref_rec(a, visiting)).unwrap_or(Ty::Any);
                Ty::Map(Box::new(k), Box::new(v))
            }
            other => {
                if let Some((base, _)) = self.aliases.get(other) {
                    if visiting.insert(other.to_string()) {
                        let resolved = self.resolve_type_ref_rec(base, visiting);
                        visiting.remove(other);
                        return resolved;
                    }
                }
                Ty::Named(other.to_string())
            }
        }
    }

    fn checked_fields(&self, fields: &[FieldDecl]) -> Vec<CheckedField> {
        fields.iter().map(|f| CheckedField {
            name: f.name.clone(),
            declared: f.ty.name.clone(),
            resolved: self.resolve_type_ref(&f.ty),
        }).collect()
    }

    fn resolve_variant_payload_ty(&self, vp: &VariantPayload) -> Ty {
        match vp {
            VariantPayload::Unit => Ty::Any,
            VariantPayload::Single(tr) => self.resolve_type_ref(tr),
            VariantPayload::Fields(fs) => Ty::InlineStruct(self.checked_fields(fs)),
        }
    }

    fn is_named_type_linear(&self, name: &str) -> bool {
        let mut visiting = BTreeSet::new();
        self.is_named_type_linear_rec(name, &mut visiting)
    }

    fn is_named_type_linear_rec(&self, name: &str, visiting: &mut BTreeSet<String>) -> bool {
        if !visiting.insert(name.to_string()) {
            return false;
        }
        let result = if let Some((is_lin, _, _, fields)) = self.records.get(name) {
            *is_lin || fields.iter().any(|f| self.is_type_ref_linear_rec(&f.ty, visiting))
        } else if let Some((is_lin, _, _, variants)) = self.enums.get(name) {
            *is_lin || variants.iter().any(|v| self.is_variant_payload_linear_rec(&v.payload, visiting))
        } else if let Some((base, _)) = self.aliases.get(name) {
            self.is_type_ref_linear_rec(base, visiting)
        } else {
            false
        };
        visiting.remove(name);
        result
    }

    fn is_variant_payload_linear(&self, vp: &VariantPayload) -> bool {
        let mut visiting = BTreeSet::new();
        self.is_variant_payload_linear_rec(vp, &mut visiting)
    }

    fn is_variant_payload_linear_rec(&self, vp: &VariantPayload, visiting: &mut BTreeSet<String>) -> bool {
        match vp {
            VariantPayload::Unit => false,
            VariantPayload::Single(ty) => self.is_type_ref_linear_rec(ty, visiting),
            VariantPayload::Fields(fs) => fs.iter().any(|f| self.is_type_ref_linear_rec(&f.ty, visiting)),
        }
    }

    fn is_type_ref_linear(&self, ty: &TypeRef) -> bool {
        let mut visiting = BTreeSet::new();
        self.is_type_ref_linear_rec(ty, &mut visiting)
    }

    fn is_type_ref_linear_rec(&self, ty: &TypeRef, visiting: &mut BTreeSet<String>) -> bool {
        match ty.name.as_str() {
            "Option" | "List" => ty.args.first().map(|a| self.is_type_ref_linear_rec(a, visiting)).unwrap_or(false),
            "Result" => {
                ty.args.first().map(|a| self.is_type_ref_linear_rec(a, visiting)).unwrap_or(false)
                    || ty.args.get(1).map(|a| self.is_type_ref_linear_rec(a, visiting)).unwrap_or(false)
            }
            "Map" => ty.args.get(1).map(|v| self.is_type_ref_linear_rec(v, visiting)).unwrap_or(false),
            "Set" => false,
            other => self.is_named_type_linear_rec(other, visiting),
        }
    }

    fn check_type_ref(&mut self, ty: &TypeRef) {
        match ty.name.as_str() {
            "Option" | "List" => {
                if ty.args.len() != 1 {
                    self.err("E0108", ty.line, format!("built-in `{}` requires exactly 1 type argument", ty.name), None);
                }
            }
            "Result" => {
                if ty.args.len() != 2 {
                    self.err("E0108", ty.line, "built-in `Result` requires exactly 2 type arguments (`Result<T, E>`)", None);
                }
            }
            "Set" => {
                if ty.args.len() != 1 {
                    self.err("E0108", ty.line, "built-in `Set` requires exactly 1 type argument", None);
                } else if self.is_type_ref_linear(&ty.args[0]) {
                    self.err(
                        "E0208",
                        ty.line,
                        format!("`Set<{}>` cannot hold a `linear` element type", ty.args[0].name),
                        Some("use `List<T>` or `Map<Id, T>` for collections of `linear` obligations".into()),
                    );
                }
            }
            "Map" => {
                if ty.args.len() != 2 {
                    self.err("E0108", ty.line, "built-in `Map` requires exactly 2 type arguments (`Map<K, V>`)", None);
                } else if self.is_type_ref_linear(&ty.args[0]) {
                    self.err(
                        "E0208",
                        ty.line,
                        format!("`Map<{}, ...>` key type cannot be `linear`", ty.args[0].name),
                        Some("use a non-linear value key such as `String`, `Nat`, or `AttemptId`".into()),
                    );
                }
            }
            "Int" | "Nat" | "String" | "Bool" | "Instant" | "Duration" | "AttemptId" => {
                if !ty.args.is_empty() {
                    self.err("E0108", ty.line, format!("primitive `{}` takes no type arguments", ty.name), None);
                }
            }
            other => {
                if !ty.args.is_empty() {
                    self.err(
                        "E0108",
                        ty.line,
                        format!("user-defined generic type `{}<...>` is not supported", other),
                        Some("only built-in `Option<T>`, `Result<T, E>`, `List<T>`, `Map<K, V>`, and `Set<T>` take type arguments".into()),
                    );
                } else if !self.records.contains_key(other)
                    && !self.enums.contains_key(other)
                    && !self.aliases.contains_key(other)
                {
                    self.err("E0105", ty.line, format!("unknown type `{}`", other), None);
                }
            }
        }
        for a in &ty.args {
            self.check_type_ref(a);
        }
    }

    fn check_variant_payload_types(&mut self, vp: &VariantPayload) {
        match vp {
            VariantPayload::Unit => {}
            VariantPayload::Single(ty) => self.check_type_ref(ty),
            VariantPayload::Fields(fs) => {
                for f in fs {
                    self.check_type_ref(&f.ty);
                }
            }
        }
    }

    fn check_type_rules(&mut self) {
        for td in &self.prog.types {
            match td {
                TypeDecl::Record { fields, .. } => {
                    for f in fields {
                        self.check_type_ref(&f.ty);
                    }
                }
                TypeDecl::Enum { variants, .. } => {
                    for v in variants {
                        self.check_variant_payload_types(&v.payload);
                    }
                }
                TypeDecl::Alias { name, base, refinement, line } => {
                    self.check_type_ref(base);
                    if let Some(pred) = refinement {
                        let mut env = BTreeMap::new();
                        env.insert("self".to_string(), self.resolve_type_ref(base));
                        let mut live = BTreeMap::new();
                        let mut consumed = BTreeMap::new();
                        let pred_ty = self.check_expr(pred, &env, &mut live, &mut consumed, None, None, *line);
                        if !types_compatible(&Ty::Bool, &pred_ty) {
                            self.err(
                                "E0110",
                                pred.line(),
                                format!("refinement `where` predicate on `{}` must have type `Bool`, found `{}`", name, pred_ty.display()),
                                None,
                            );
                        }
                    }
                }
            }
        }
        for f in &self.prog.functions {
            for p in &f.params {
                self.check_type_ref(&p.ty);
            }
            self.check_type_ref(&f.ret_ty);
        }
        for ext in &self.prog.externals {
            for op in &ext.ops {
                match op {
                    ExternalOp::Emit { params, .. } => {
                        for p in params {
                            self.check_type_ref(&p.ty);
                        }
                    }
                    ExternalOp::Send { params, replies, .. } => {
                        for p in params {
                            self.check_type_ref(&p.ty);
                        }
                        for r in replies {
                            self.check_variant_payload_types(&r.payload);
                        }
                    }
                }
            }
        }
        for ev in &self.prog.events {
            self.check_variant_payload_types(&ev.payload);
        }
        for sv in &self.prog.state_versions {
            for st in &sv.states {
                self.check_variant_payload_types(&st.payload);
            }
        }
        if let Some(m) = &self.prog.machine {
            for p in &m.params {
                self.check_type_ref(&p.ty);
            }
            for p in &m.init.params {
                self.check_type_ref(&p.ty);
            }
        }
    }

    fn check_functions(&mut self) {
        for f in &self.prog.functions {
            let mut env: BTreeMap<String, Ty> = BTreeMap::new();
            let mut live: Obligations = BTreeMap::new();
            let mut consumed: Obligations = BTreeMap::new();
            for p in &f.params {
                self.check_binding(&p.name, p.line);
                env.insert(p.name.clone(), self.resolve_type_ref(&p.ty));
                self.track_binding(&p.name, &self.resolve_type_ref(&p.ty), p.line, &mut live);
            }
            if let Some(iter) = &f.iteration {
                self.check_iteration(f,iter,&mut env);
                continue;
            }
            let body_ty = self.check_expr(&f.body, &env, &mut live, &mut consumed, None, None, f.line);
            let expected_ret = self.resolve_type_ref(&f.ret_ty);
            if !types_compatible(&expected_ret, &body_ty) {
                self.err(
                    "E0110",
                    f.body.line(),
                    format!(
                        "return type mismatch in `fn {}`: expected `{}`, found `{}`",
                        f.name,
                        expected_ret.display(),
                        body_ty.display()
                    ),
                    None,
                );
            }
            self.check_refinement_const(&f.ret_ty, &f.body, f.body.line());
            for (leaked, _) in &live {
                self.err(
                    "E0204",
                    f.line,
                    format!("linear parameter `{}` dropped without consumption inside `fn {}`", leaked, f.name),
                    None,
                );
            }
        }
    }

    fn check_refinement_const(&mut self, expected_tr: &TypeRef, expr: &Expr, line: usize) {
        self.check_declared_const(&expected_tr.name, expr, line);
    }

    fn check_declared_const(&mut self, declared: &str, expr: &Expr, line: usize) {
        let Some((_, Some(pred))) = self.aliases.get(declared).cloned() else {
            return;
        };
        if let Some(val) = eval_const_int(expr) {
            if let Some(false) = eval_const_bool_with_self(&pred, val) {
                self.err(
                    "E0109",
                    line,
                    format!("constant value `{}` violates refinement predicate on `{}`", val, declared),
                    None,
                );
            }
        }
    }

    /// Returns `(field_name, field_TypeRef)` for every linear field of a record or inline struct variant.
    fn linear_fields_of_payload(&self, vp: &VariantPayload) -> Vec<(String, TypeRef)> {
        match vp {
            VariantPayload::Unit => Vec::new(),
            VariantPayload::Single(ty) => self.linear_fields_of_record(&ty.name),
            VariantPayload::Fields(fs) => fs
                .iter()
                .filter(|f| self.is_type_ref_linear(&f.ty))
                .map(|f| (f.name.clone(), f.ty.clone()))
                .collect(),
        }
    }

    fn linear_fields_of_record(&self, rec_name: &str) -> Vec<(String, TypeRef)> {
        self.records
            .get(rec_name)
            .map(|(_, _, _, fields)| {
                fields
                    .iter()
                    .filter(|f| self.is_type_ref_linear(&f.ty))
                    .map(|f| (f.name.clone(), f.ty.clone()))
                    .collect()
            })
            .unwrap_or_default()
    }

    fn fields_of_payload(&self, vp: &VariantPayload) -> Option<Vec<FieldDecl>> {
        match vp {
            VariantPayload::Unit => None,
            VariantPayload::Fields(fs) => Some(fs.clone()),
            VariantPayload::Single(ty) => self.records.get(&ty.name).map(|(_, _, _, fs)| fs.clone()),
        }
    }

    // Use the same leaf paths for states, parameters, helpers and aliases.
    // Moving a record moves all its fields. Moving a field must also prevent
    // reuse of the enclosing record, while preserving unrelated siblings.
    fn track_binding(&mut self, name: &str, ty: &Ty, line: usize, live: &mut Obligations) {
        if !self.track_fields(name, ty, live, 0, &mut 2048) {
            self.err("E0204", line, format!("ownership layout for `{name}` exceeds 32 levels or 2048 components"),
                Some("use a smaller non-recursive group of handles".into()));
        }
    }

    fn track_fields(&self, name: &str, ty: &Ty, live: &mut Obligations, depth: usize, budget: &mut usize) -> bool {
        if !self.is_ty_linear(ty) {
            return true;
        }
        if depth > 32 || *budget == 0 {
            return false;
        }
        *budget -= 1;
        match ty {
            Ty::Named(n) if matches!(self.records.get(n), Some((false, ..))) =>
                self.linear_fields_of_record(n).into_iter().all(|(key, field)|
                    self.track_fields(&format!("{name}.{key}"), &self.resolve_type_ref(&field), live, depth + 1, budget)),
            Ty::InlineStruct(fields) => fields.iter().all(|f|
                self.track_fields(&format!("{name}.{}", f.name), &f.resolved, live, depth + 1, budget)),
            // Explicit handles and unmatched variants are indivisible.
            _ => {
                live.insert(name.into(), ty.clone());
                true
            }
        }
    }

    fn require_payload_binding(&mut self, tag: &str, payload: &VariantPayload, line: usize) {
        if self.is_variant_payload_linear(payload) {
            self.err("E0204", line, format!("`{}` drops a linear payload without binding it", tag), None);
        }
    }

    fn check_externals(&mut self) {
        let mut names = BTreeSet::new();
        let mut has_channel = false;
        for ext in &self.prog.externals {
            if !names.insert(&ext.name) {
                self.err("E0319", ext.line, format!("duplicate external interface `{}`", ext.name), None);
            }
            for op in &ext.ops {
                if let ExternalOp::Send { name, local, readonly, params, replies, line } = op {
                    if *local {
                        let active = self.prog.machine.as_ref().is_some_and(|m| m.uses.contains(&ext.name));
                        if (active && has_channel) || *readonly || ext.ops.len() != 1 || params.len() != 1
                            || !matches!(replies.as_slice(), [ReplyVariant { payload: VariantPayload::Single(_), closes_type: None, .. }]) {
                            self.err("E0319", *line, "a local interface has one call, one input and one reply with a value", None);
                        }
                        if params.iter().any(|p| self.is_type_ref_linear(&p.ty))
                            || replies.iter().any(|r| self.is_variant_payload_linear(&r.payload)) {
                            self.err("E0319", *line, "local call data cannot copy a linear resource", None);
                        }
                        has_channel |= active;
                        continue;
                    }
                    self.check_runner_replies(&ext.name, name, *readonly, params, replies, *line);
                    let has_timeout = params.iter().any(|p| p.name == "timeout");
                    if !has_timeout {
                        self.err(
                            "E0311",
                            *line,
                            format!("send `{}.{}` must declare a `timeout` parameter", ext.name, name),
                            Some("add `timeout: Duration` so remote waits are statically bounded".into()),
                        );
                    }
                    let tags: BTreeSet<&str> = replies.iter().map(|r| r.tag.as_str()).collect();
                    if !tags.contains("TimedOut") {
                        self.err(
                            "E0318",
                            *line,
                            format!("send `{}.{}` must declare a `TimedOut` reply variant", ext.name, name),
                            None,
                        );
                    }
                    if !*readonly && !tags.contains("UncertainCrash") {
                        self.err(
                            "E0318",
                            *line,
                            format!("non-readonly send `{}.{}` must declare an `UncertainCrash` reply variant", ext.name, name),
                            Some("process crashes after external execution and before commit are physically possible".into()),
                        );
                    }
                    for r in replies {
                        if let Some(ty_name) = &r.closes_type {
                            if let Some((field, param)) = &r.closes_key {
                                let key = self.records.get(ty_name)
                                    .filter(|(linear, ..)| *linear)
                                    .and_then(|(_, _, _, fields)| fields.iter().find(|f| f.name == *field))
                                    .map(|f| self.resolve_type_ref(&f.ty));
                                let subject = params.iter().find(|p| p.name == *param
                                    && !matches!(p.name.as_str(), "timeout" | "safe_until"))
                                    .map(|p| self.resolve_type_ref(&p.ty));
                                if !matches!(key, Some(Ty::Int | Ty::Bool | Ty::Str)) || key != subject {
                                    self.err("E0211", r.line,
                                        format!("`{ty_name}.{field}` and `{}.{name}` argument `{param}` must be matching scalar fields", ext.name),
                                        Some("name one field of a linear record and a String, integer or Bool request argument".into()));
                                }
                            }
                            if !self.is_named_type_linear(ty_name) {
                                self.err(
                                    "E0207",
                                    r.line,
                                    format!("`closes {}` on `{}.{}::{}` must reference a declared `linear` type", ty_name, ext.name, name, r.tag),
                                    None,
                                );
                            }
                        }
                    }
                }
            }
        }
    }

    // These deliveries can originate in the managed runner even when
    // the external adapter never returns a reply. Local calls never do.
    fn check_runner_replies(&mut self, ext: &str, op: &str, readonly: bool,
        params: &[FieldDecl], replies: &[ReplyVariant], line: usize) {
        for p in params {
            if matches!(p.name.as_str(), "timeout" | "safe_until") && self.resolve_type_ref(&p.ty) != Ty::Int {
                self.err("E0320", p.line,
                    format!("`{ext}.{op}` needs integer milliseconds for `{}`", p.name),
                    Some("use `timeout: Duration` and, for a dispatch cutoff, `safe_until: Instant`".into()));
            }
        }
        let cutoff = params.iter().any(|p| p.name == "safe_until");
        let expiry = replies.iter().any(|r| r.tag == "Expired");
        if cutoff != expiry {
            let help = if cutoff {
                "add `| Expired` and handle the runner's decision to skip a late send"
            } else {
                "use another name for an adapter reply, or declare `safe_until: Instant`"
            };
            self.err("E0320", line,
                format!("`{ext}.{op}` must declare `safe_until` and `Expired` together"), Some(help.into()));
        }
        for r in replies {
            let synthetic = matches!(r.tag.as_str(), "Expired" | "TimedOut")
                || (!readonly && r.tag == "UncertainCrash");
            if synthetic && r.closes_type.is_some() {
                self.err("E0207", r.line,
                    format!("runner reply `{ext}.{op}::{}` can arrive without an answer and cannot authorize `close`", r.tag),
                    Some("keep the handle until a reply from the service confirms release".into()));
            }
            if synthetic && !matches!(r.payload, VariantPayload::Unit) {
                self.err("E0320", r.line,
                    format!("runner reply `{ext}.{op}::{}` cannot require a payload", r.tag),
                    Some("use a different tag for data provided by the adapter".into()));
            }
        }
    }

    fn check_terminal_and_context_linearity(&mut self) {
        let Some(m) = &self.prog.machine else { return; };
        for p in &m.params {
            if self.is_type_ref_linear(&p.ty) {
                self.err(
                    "E0206",
                    p.line,
                    format!("machine parameter `{}` cannot have linear type `{}`", p.name, p.ty.name),
                    Some("machine parameters persist into terminal states; store linear handles in non-terminal state variants".into()),
                );
            }
        }
        for sv in &self.prog.state_versions {
            for st in &sv.states {
                if st.is_terminal && self.is_variant_payload_linear(&st.payload) {
                    let lins = self.linear_fields_of_payload(&st.payload);
                    let detail = if !lins.is_empty() {
                        let names: Vec<&str> = lins.iter().map(|(n, _)| n.as_str()).collect();
                        format!("field(s): {}", names.join(", "))
                    } else if let VariantPayload::Single(ty) = &st.payload {
                        format!("type `{}`", ty.name)
                    } else {
                        "linear payload".into()
                    };
                    self.err(
                        "E0206",
                        st.line,
                        format!("terminal state `{}` (v{}) cannot hold linear {}", st.tag, sv.version, detail),
                        Some("route through a non-terminal durable Draining state until obligations close".into()),
                    );
                }
            }
        }
    }

    fn check_target_state_payload(
        &mut self,
        state_decl: &StateVariantDecl,
        provided: &TransitionPayload,
        env: &BTreeMap<String, Ty>,
        live: &mut Obligations,
        consumed: &mut Obligations,
        state_binding: Option<&str>,
        state_fields: Option<&[FieldDecl]>,
        line: usize,
        from_state_if_ident: Option<&StateVariantDecl>,
    ) {
        match (&state_decl.payload, provided) {
            (VariantPayload::Unit, TransitionPayload::Unit) => {}
            (VariantPayload::Unit, _) => {
                self.err("E0106", line, format!("unit state `{}` takes no payload", state_decl.tag), None);
            }
            (VariantPayload::Fields(expected_fs), TransitionPayload::Fields(prov_fs)) => {
                self.check_field_list(&state_decl.tag, expected_fs, prov_fs, env, live, consumed, state_binding, state_fields, line);
            }
            (VariantPayload::Fields(expected_fs), TransitionPayload::Expr(expr)) => {
                let actual_ty = self.check_expr(expr, env, live, consumed, state_binding, state_fields, line);
                if let Some(from_st) = from_state_if_ident {
                    if let Expr::Ident { .. } = expr.as_ref() {
                        let same_fields = match &from_st.payload {
                            VariantPayload::Fields(from_fs) => {
                                let a: BTreeSet<&str> = from_fs.iter().map(|f| f.name.as_str()).collect();
                                let b: BTreeSet<&str> = expected_fs.iter().map(|f| f.name.as_str()).collect();
                                a == b
                            }
                            _ => false,
                        };
                        if !same_fields {
                            self.err(
                                "E0402",
                                line,
                                format!(
                                    "cannot forward `{}` unchanged into `{}`: state fields changed across versions",
                                    from_st.tag, state_decl.tag
                                ),
                                Some(format!("construct `{} {{ ... }}` explicitly with all new fields", state_decl.tag)),
                            );
                            return;
                        }
                    }
                }
                let expected_ty = self.resolve_variant_payload_ty(&state_decl.payload);
                if !types_compatible(&expected_ty, &actual_ty) {
                    self.err(
                        "E0110",
                        line,
                        format!("state `{}` payload type mismatch: expected `{}`, found `{}`", state_decl.tag, expected_ty.display(), actual_ty.display()),
                        None,
                    );
                }
            }
            (VariantPayload::Fields(_), TransitionPayload::Unit) => {
                self.err("E0106", line, format!("state `{}` requires inline fields `{} {{ ... }}`", state_decl.tag, state_decl.tag), None);
            }
            (VariantPayload::Single(expected_ty), TransitionPayload::Expr(expr)) => {
                let actual_ty = self.check_expr(expr, env, live, consumed, state_binding, state_fields, line);
                let exp_resolved = self.resolve_type_ref(expected_ty);
                if !types_compatible(&exp_resolved, &actual_ty) {
                    self.err(
                        "E0110",
                        expr.line(),
                        format!(
                            "state `{}` expects payload `{}`, found `{}`",
                            state_decl.tag,
                            exp_resolved.display(),
                            actual_ty.display()
                        ),
                        None,
                    );
                }
                self.check_refinement_const(expected_ty, expr, expr.line());
            }
            (VariantPayload::Single(expected_ty), _) => {
                self.err("E0106", line, format!("state `{}` expects a single `{}` payload `{} (...)`", state_decl.tag, expected_ty.name, state_decl.tag), None);
            }
        }
    }

    fn check_field_list(
        &mut self,
        type_name: &str,
        expected: &[FieldDecl],
        provided: &[(String, Expr)],
        env: &BTreeMap<String, Ty>,
        live: &mut Obligations,
        consumed: &mut Obligations,
        state_binding: Option<&str>,
        state_fields: Option<&[FieldDecl]>,
        line: usize,
    ) {
        let exp_map: BTreeMap<&str, &FieldDecl> = expected.iter().map(|f| (f.name.as_str(), f)).collect();
        let prov_names: BTreeSet<&str> = provided.iter().map(|(k, _)| k.as_str()).collect();
        if prov_names.len() != provided.len() {
            self.err("E0106", line, format!("duplicate field in `{}`", type_name), None);
        }
        for f in expected {
            if !prov_names.contains(f.name.as_str()) {
                self.err("E0106", line, format!("missing field `{}` in `{}`", f.name, type_name), None);
            }
        }
        for (k, val_expr) in provided {
            let val_ty = self.check_expr(val_expr, env, live, consumed, state_binding, state_fields, val_expr.line());
            if let Some(ef) = exp_map.get(k.as_str()) {
                let exp_ty = self.resolve_type_ref(&ef.ty);
                if !types_compatible(&exp_ty, &val_ty) {
                    self.err(
                        "E0110",
                        val_expr.line(),
                        format!(
                            "type mismatch for field `{}` in `{}`: expected `{}`, found `{}`",
                            k,
                            type_name,
                            exp_ty.display(),
                            val_ty.display()
                        ),
                        None,
                    );
                }
                self.check_refinement_const(&ef.ty, val_expr, val_expr.line());
            } else {
                self.err("E0106", line, format!("unknown field `{}` in `{}`", k, type_name), None);
            }
        }
    }

    fn base_machine_env(&self) -> BTreeMap<String, Ty> {
        let mut env = BTreeMap::new();
        env.insert("now".to_string(), Ty::Int);
        if let Some(m) = &self.prog.machine {
            for p in &m.params {
                env.insert(p.name.clone(), self.resolve_type_ref(&p.ty));
            }
        }
        env
    }

    fn check_service(&mut self) {
        let Some(m) = &self.prog.machine else { return };
        let Some(key) = &m.service_key else { return };
        if !m.params.iter().any(|p| p.name == *key && p.ty.name == "String") {
            self.err("E0703", m.line, "a task key must name a String parameter", None);
        }
        if self.prog.views.is_empty() {
            self.err("E0703", m.line, "a keyed task needs at least one public view", None);
        }
        for p in &m.params {
            if self.prog.service_scalar(&p.ty).is_none() {
                self.err("E0703", p.line, "a ticket accepts String, Bool, Int, Nat and their aliases", None);
            }
        }
        for e in &self.prog.events {
            if e.tag != "Cancel" || !matches!(e.payload, VariantPayload::Unit) {
                self.err("E0703", e.line, "the only public ticket event is a payload-free Cancel", None);
            }
        }
    }

    fn check_views(&mut self) {
        let mut names = BTreeSet::new();
        for view in &self.prog.views {
            if self.prog.machine.is_none() || !names.insert(&view.name)
                || !view.name.strip_prefix('v').and_then(|v| v.parse::<u32>().ok()).is_some_and(|n| n > 0) {
                self.err("E0702", view.line, "a machine or task view needs a unique version name such as `v1`", None);
            }
            self.check_type_ref(&view.result);
            if self.is_type_ref_linear(&view.result) {
                self.err("E0702", view.line, "a public view cannot return a linear resource", None);
            }
            let expected = self.resolve_type_ref(&view.result);
            let mut covered = BTreeSet::new();
            for arm in &view.arms {
                let Some(st) = self.cur_states.get(&arm.tag).copied() else {
                    self.err("E0702", arm.line, format!("unknown view state `{}`", arm.tag), None);
                    continue;
                };
                if !covered.insert(&arm.tag) {
                    self.err("E0702", arm.line, format!("duplicate view state `{}`", arm.tag), None);
                }
                // Views can be called repeatedly. They may observe a tag without
                // destructuring its handles, and have no access to the clock.
                let mut env = BTreeMap::new();
                if let Some(b) = &arm.binding {
                    if self.is_variant_payload_linear(&st.payload) || matches!(st.payload, VariantPayload::Unit) || b == "now" {
                        self.err("E0702", arm.line, format!("cannot bind `{}` in this view", arm.tag), None);
                        continue;
                    }
                    env.insert(b.clone(), self.resolve_variant_payload_ty(&st.payload));
                }
                let actual = self.check_expr(&arm.value, &env, &mut BTreeMap::new(), &mut BTreeMap::new(), None, None, arm.line);
                if !types_compatible(&expected, &actual) {
                    self.err("E0110", arm.line, format!("view `{}` expects `{}`, found `{}`", view.name, expected.display(), actual.display()), None);
                }
                self.check_refinement_const(&view.result, &arm.value, arm.line);
            }
            for tag in self.cur_states.keys().cloned().collect::<Vec<_>>() {
                if !covered.contains(&tag) {
                    self.err("E0702", view.line, format!("view `{}` omits state `{}`", view.name, tag), None);
                }
            }
        }
    }

    fn check_migrations(&mut self) {
        if self.prog.version <= 1 {
            return;
        }
        let from_ver = self.prog.version - 1;
        let to_ver = self.prog.version;
        let from_sv = self.prog.state_versions.iter().find(|s| s.version == from_ver);
        let to_sv = self.prog.state_versions.iter().find(|s| s.version == to_ver);
        let mig = self.prog.migrations.iter().find(|m| m.from_ver == from_ver && m.to_ver == to_ver);

        let Some(from_sv) = from_sv else {
            self.err("E0401", self.prog.machine.as_ref().map_or(1, |m| m.line),
                format!("missing prior `states v{from_ver}` schema for version {to_ver}"),
                Some("Describe the previous persisted states and provide a migration.".into()));
            return;
        };
        let Some(to_sv) = to_sv else { return; };
        let Some(mig) = mig else {
            self.err("E0401", 1, format!("missing `migrate v{} -> v{}` block", from_ver, to_ver), None);
            return;
        };

        let from_map: BTreeMap<&str, &StateVariantDecl> = from_sv.states.iter().map(|s| (s.tag.as_str(), s)).collect();
        let to_map: BTreeMap<&str, &StateVariantDecl> = to_sv.states.iter().map(|s| (s.tag.as_str(), s)).collect();
        let covered: BTreeSet<&str> = mig.arms.iter().map(|a| a.from_tag.as_str()).collect();
        for st in &from_sv.states {
            if !covered.contains(st.tag.as_str()) {
                self.err(
                    "E0401",
                    mig.line,
                    format!("non-exhaustive migration v{} -> v{}: missing state `{}`", from_ver, to_ver, st.tag),
                    None,
                );
            }
        }

        let base_env = self.base_machine_env();
        for arm in &mig.arms {
            let from_st = from_map.get(arm.from_tag.as_str()).copied();
            let mut env = base_env.clone();
            let mut live: Obligations = BTreeMap::new();
            let mut consumed: Obligations = BTreeMap::new();
            if let (Some(fst), Some(bind)) = (from_st, &arm.binding) {
                self.check_binding(bind, arm.line);
                env.insert(bind.clone(), self.resolve_variant_payload_ty(&fst.payload));
                self.track_binding(bind, &self.resolve_variant_payload_ty(&fst.payload), arm.line, &mut live);
            } else if let Some(fst) = from_st {
                self.require_payload_binding(&arm.from_tag, &fst.payload, arm.line);
            }
            let from_fields = from_st.and_then(|s| self.fields_of_payload(&s.payload));

            if let Expr::Variant { tag, payload, line } = &arm.body {
                if let Some(target_st) = to_map.get(tag.as_str()).copied() {
                    self.check_target_state_payload(
                        target_st,
                        payload,
                        &env,
                        &mut live,
                        &mut consumed,
                        arm.binding.as_deref(),
                        from_fields.as_deref(),
                        *line,
                        from_st,
                    );
                } else {
                    self.err("E0402", *line, format!("migration target `{}` does not exist in states v{}", tag, to_ver), None);
                }
            }

            for (leaked, _) in &live {
                self.err(
                    "E0204",
                    arm.line,
                    format!("linear obligation `{}` dropped during `migrate v{} -> v{}` for state `{}`", leaked, from_ver, to_ver, arm.from_tag),
                    None,
                );
            }
        }
    }

    fn check_call_args(
        &mut self,
        kind: &str,
        key: &str,
        params: &[FieldDecl],
        args: &[(Option<String>, Expr)],
        env: &BTreeMap<String, Ty>,
        live: &mut Obligations,
        consumed: &mut Obligations,
        state_binding: Option<&str>,
        state_fields: Option<&[FieldDecl]>,
        line: usize,
    ) {
        let param_map: BTreeMap<&str, &FieldDecl> = params.iter().map(|p| (p.name.as_str(), p)).collect();
        let mut bound: BTreeSet<&str> = BTreeSet::new();
        let mut pos_idx = 0usize;

        for (label, val_expr) in args {
            let actual_ty = self.check_expr(val_expr, env, live, consumed, state_binding, state_fields, val_expr.line());
            // An emit can be lost. A queued command can expire or be
            // cancelled before delivery. Neither transfers ownership.
            if self.is_ty_linear(&actual_ty) {
                self.err("E0204", val_expr.line(), format!("`{kind} {key}` cannot take ownership of a linear argument"),
                    Some("pass plain data such as the job ID and keep the handle in durable state".into()));
            }
            match label {
                Some(l) => {
                    if let Some(p) = param_map.get(l.as_str()) {
                        if !bound.insert(l.as_str()) {
                            self.err("E0312", line, format!("duplicate argument `{}:` on `{} {}`", l, kind, key), None);
                        } else {
                            let exp_ty = self.resolve_type_ref(&p.ty);
                            if !types_compatible(&exp_ty, &actual_ty) {
                                self.err(
                                    "E0110",
                                    val_expr.line(),
                                    format!("type mismatch for argument `{}` on `{} {}`: expected `{}`, found `{}`", l, kind, key, exp_ty.display(), actual_ty.display()),
                                    None,
                                );
                            }
                            self.check_refinement_const(&p.ty, val_expr, val_expr.line());
                        }
                    } else {
                        self.err(
                            "E0312",
                            line,
                            format!("undeclared named argument `{}:` on `{} {}`", l, kind, key),
                            Some(format!("declare `{}` on `{} {}` in its `external` block or remove it", l, kind, key)),
                        );
                    }
                }
                None => {
                    if let Some(p) = params.get(pos_idx) {
                        if !bound.insert(p.name.as_str()) {
                            self.err("E0312", line, format!("argument `{}` specified both positionally and by name on `{} {}`", p.name, kind, key), None);
                        } else {
                            let exp_ty = self.resolve_type_ref(&p.ty);
                            if !types_compatible(&exp_ty, &actual_ty) {
                                self.err(
                                    "E0110",
                                    val_expr.line(),
                                    format!("type mismatch for argument `{}` on `{} {}`: expected `{}`, found `{}`", p.name, kind, key, exp_ty.display(), actual_ty.display()),
                                    None,
                                );
                            }
                            self.check_refinement_const(&p.ty, val_expr, val_expr.line());
                        }
                    }
                    pos_idx += 1;
                }
            }
        }
        if args.len() != params.len() {
            self.err(
                "E0312",
                line,
                format!("`{} {}` expects {} argument(s), found {}", kind, key, params.len(), args.len()),
                None,
            );
        }
    }

    pub(crate) fn collect_inflight_sends(m: &MachineDecl) -> BTreeMap<String, SendSites> {
        let mut inflight = BTreeMap::new();
        let empty = SendSites::new();
        collect_sends_in_block(&m.init.body, &empty, &mut inflight);
        for sb in &m.handlers {
            for on in &sb.ons {
                collect_sends_in_block(&on.body, &empty, &mut inflight);
            }
        }
        inflight
    }

    fn check_machine(&mut self) {
        let Some(machine) = self.prog.machine.as_ref() else { return; };

        for p in &machine.params {
            self.check_binding(&p.name, p.line);
        }
        // 1. Check init block (types + purity + linear handle discharge)
        let mut init_env = self.base_machine_env();
        let mut init_live: Obligations = BTreeMap::new();
        for p in &machine.init.params {
            self.check_binding(&p.name, p.line);
            init_env.insert(p.name.clone(), self.resolve_type_ref(&p.ty));
            self.track_binding(&p.name, &self.resolve_type_ref(&p.ty), p.line, &mut init_live);
        }
        self.check_block(&machine.init.body, None, None, None, Release::default(), init_env, init_live, Obligations::new());

        // 2. Build known event universe + state-scoped inflight sends
        let mut global_events: BTreeSet<String> = BTreeSet::new();
        for ev in &self.prog.events {
            global_events.insert(ev.tag.clone());
        }
        let mut all_timer_events: BTreeSet<String> = BTreeSet::new();
        for sb in &machine.handlers {
            if let Some(t) = &sb.timer {
                all_timer_events.insert(t.event_name.clone());
            }
        }
        let mut all_known_events: BTreeSet<String> = BTreeSet::new();
        all_known_events.extend(global_events.iter().cloned());
        all_known_events.extend(all_timer_events.iter().cloned());
        all_known_events.extend(self.all_reply_keys.iter().cloned());

        let inflight_sends = Self::collect_inflight_sends(machine);

        // 3. Check every non-terminal state has a handler block
        let handler_tags: BTreeSet<String> = machine.handlers.iter().map(|h| h.state_tag.clone()).collect();
        let cur_states_snapshot: Vec<(String, bool, usize)> = self
            .cur_states
            .values()
            .map(|s| (s.tag.clone(), s.is_terminal, s.line))
            .collect();
        for (tag, is_term, line) in cur_states_snapshot {
            if is_term {
                for (op, &site) in inflight_sends.get(&tag).into_iter().flatten() {
                    self.err(
                        "E0609", site,
                        format!("`send {op}` can enter terminal `{tag}`, which cannot receive its reply"),
                        Some("enter a waiting state, handle the answer, then finish. Use `emit` only for optional notifications".into()),
                    );
                }
            } else if !handler_tags.contains(&tag) {
                self.err("E0601", line, format!("non-terminal state `{}` has no handler block in machine", tag), None);
            }
        }

        // 4. Check each state block with state-scoped timer + inflight send exhaustiveness
        let base_env = self.base_machine_env();
        for sb in &machine.handlers {
            let Some(st_decl) = self.cur_states.get(&sb.state_tag).copied() else {
                self.err("E0600", sb.line, format!("unknown state `{}` in machine", sb.state_tag), None);
                continue;
            };
            if st_decl.is_terminal {
                self.err("E0603", sb.line, format!("terminal state `{}` cannot define transitions", sb.state_tag), None);
                continue;
            }

            let mut covered: BTreeSet<String> = BTreeSet::new();
            for (d, dline) in &sb.defers {
                if !all_known_events.contains(d) {
                    self.err("E0607", *dline, format!("unknown event `{}` in `defer`", d), None);
                }
                // Terminal entry stops replay. Until the queue participates
                // in ownership checking, only plain payloads can wait there.
                if self.event_payloads.get(d).is_some_and(|vp| self.is_variant_payload_linear(vp)) {
                    self.err("E0204", *dline, format!("deferred `{d}` could strand a linear payload at completion"),
                        Some("bind the incoming handle and keep it in a non-terminal state".into()));
                }
                covered.insert(d.clone());
            }
            for (ig, igline) in &sb.ignores {
                if !all_known_events.contains(ig) {
                    self.err("E0607", *igline, format!("unknown event `{}` in `ignore`", ig), self.lane_help(ig));
                }
                if let Some(vp) = self.event_payloads.get(ig).cloned() {
                    self.require_payload_binding(ig, &vp, *igline);
                }
                covered.insert(ig.clone());
            }
            for on in &sb.ons {
                for pat in &on.patterns {
                    if !all_known_events.contains(&pat.event_key) {
                        self.err("E0607", pat.line, format!("unknown event `{}` in `on` handler", pat.event_key), self.lane_help(&pat.event_key));
                    }
                    covered.insert(pat.event_key.clone());
                }
            }

            let mut required: BTreeSet<String> = global_events.clone();
            if let Some(t) = &sb.timer {
                required.insert(t.event_name.clone());
            }
            if let Some(ops) = inflight_sends.get(&sb.state_tag) {
                for op_key in ops.keys() {
                    if let Some(rkeys) = self.op_reply_keys.get(op_key) {
                        for rk in rkeys {
                            required.insert(rk.clone());
                        }
                    }
                }
            }

            for ev in &required {
                if !covered.contains(ev) {
                    self.err(
                        "E0602",
                        sb.line,
                        format!("unhandled event `{}` in state `{}`", ev, sb.state_tag),
                        Some(format!("add `on {} => ...`, `defer {}`, or `ignore {}` inside `state {}`", ev, ev, ev, sb.state_tag)),
                    );
                }
            }

            let mut state_env = base_env.clone();
            let mut base_live: Obligations = BTreeMap::new();
            if let Some(bind) = &sb.binding {
                self.check_binding(bind, sb.line);
                state_env.insert(bind.clone(), self.resolve_variant_payload_ty(&st_decl.payload));
                self.track_binding(bind, &self.resolve_variant_payload_ty(&st_decl.payload), sb.line, &mut base_live);
            } else {
                self.require_payload_binding(&sb.state_tag, &st_decl.payload, sb.line);
            }
            let state_fields = self.fields_of_payload(&st_decl.payload);

            for on in &sb.ons {
                let mut env = state_env.clone();
                let mut live = base_live.clone();
                let allowed_close_type = if on.patterns.is_empty() {
                    None
                } else {
                    let first = self.reply_closes_type.get(&on.patterns[0].event_key).cloned().flatten();
                    match first {
                        Some(ref t)
                            if on
                                .patterns
                                .iter()
                                .all(|p| self.reply_closes_type.get(&p.event_key).and_then(|o| o.as_deref()) == Some(t.as_str())) =>
                        {
                            Some(t.clone())
                        }
                        _ => None,
                    }
                };

                // One generated handler binds one payload. Alternative
                // patterns must name the same variable with the same type.
                let shape = |pat: &EventPattern| self.event_payloads.get(&pat.event_key)
                    .map(|vp| self.resolve_variant_payload_ty(vp));
                if !on.patterns.windows(2).all(|pair| pair[0].binding == pair[1].binding
                    && (pair[0].binding.is_none() || shape(&pair[0]) == shape(&pair[1]))) {
                    self.err("E0606", on.line, "grouped events must bind the same name and payload type",
                        Some("write separate handlers for different payloads".into()));
                    continue;
                }
                for pat in &on.patterns {
                    let vp = self.event_payloads.get(&pat.event_key).cloned();
                    if let Some(b) = &pat.binding {
                        self.check_binding(b, pat.line);
                        if env.get(b).is_some_and(|old| self.is_ty_linear(old)) {
                            self.err("E0204", pat.line, format!("cannot shadow linear binding `{b}`"),
                                Some("use a separate name for the incoming payload".into()));
                        }
                        if let Some(vp) = &vp {
                            env.insert(b.clone(), self.resolve_variant_payload_ty(vp));
                                self.track_binding(b, &self.resolve_variant_payload_ty(vp), pat.line, &mut live);
                        }
                        break; // all alternatives share this binding
                    } else if let Some(vp) = &vp {
                        self.require_payload_binding(&pat.event_key, vp, pat.line);
                    }
                }

                self.check_block(
                    &on.body,
                    Some(&sb.state_tag),
                    sb.binding.as_deref(),
                    state_fields.as_deref(),
                    Release { ty: allowed_close_type.as_deref(), used: None },
                    env,
                    live,
                    Obligations::new(),
                );
            }
        }
    }

    fn check_block(
        &mut self,
        block: &Block,
        enclosing_state: Option<&str>,
        state_binding: Option<&str>,
        state_fields: Option<&[FieldDecl]>,
        mut release: Release<'_>,
        mut env: BTreeMap<String, Ty>,
        mut live: Obligations,
        mut consumed: Obligations,
    ) {
        let uses = self.prog.machine.as_ref().map(|m| m.uses.clone()).unwrap_or_default();

        for stmt in &block.stmts {
            self.check_stmt(
                stmt,
                &uses,
                state_binding,
                state_fields,
                &mut release,
                &mut env,
                &mut live,
                &mut consumed,
                None,
            );
        }

        self.check_transition(&block.tail, enclosing_state, state_binding, state_fields, release, &env, live, consumed);
    }

    fn is_ty_linear(&self, ty: &Ty) -> bool {
        match ty {
            Ty::Named(n) => self.is_named_type_linear(n),
            Ty::Option(inner) | Ty::List(inner) | Ty::Set(inner) => self.is_ty_linear(inner),
            Ty::Result(ok, err) => self.is_ty_linear(ok) || self.is_ty_linear(err),
            Ty::Map(k, v) => self.is_ty_linear(k) || self.is_ty_linear(v),
            Ty::InlineStruct(fs) => fs.iter().any(|f| self.is_ty_linear(&f.resolved)),
            _ => false,
        }
    }

    fn check_if_let_tag(&mut self, scrut_ty: &Ty, tag: &str, has_binding: bool, line: usize) {
        match scrut_ty {
            Ty::Any => {}
            Ty::Option(_) => match tag {
                "Some" => {
                    if !has_binding {
                        self.err("E0606", line, "`Some(...)` pattern in `if let` requires a binding", None);
                    }
                }
                "None" => {
                    if has_binding {
                        self.err("E0606", line, "`None` pattern in `if let` takes no binding", None);
                    }
                }
                other => {
                    self.err("E0606", line, format!("unknown variant `{}` for `Option` in `if let` (expected `Some` or `None`)", other), None);
                }
            },
            Ty::Result(_, _) => match tag {
                "Ok" | "Err" => {
                    if !has_binding {
                        self.err("E0606", line, format!("`{}(...)` pattern in `if let` requires a binding", tag), None);
                    }
                }
                other => {
                    self.err("E0606", line, format!("unknown variant `{}` for `Result` in `if let` (expected `Ok` or `Err`)", other), None);
                }
            },
            Ty::Named(enum_name) => {
                if let Some((_, _, _, variants)) = self.enums.get(enum_name).cloned() {
                    if let Some(v) = variants.iter().find(|v| v.tag == tag) {
                        let expects_binding = !matches!(v.payload, VariantPayload::Unit);
                        if expects_binding && !has_binding {
                            self.err("E0606", line, format!("variant `{}` carries a payload and requires a binding in `if let`", tag), None);
                        } else if !expects_binding && has_binding {
                            self.err("E0606", line, format!("unit variant `{}` takes no binding in `if let`", tag), None);
                        }
                    } else {
                        self.err("E0606", line, format!("unknown variant `{}` for enum `{}` in `if let`", tag, enum_name), None);
                    }
                } else {
                    self.err("E0606", line, format!("cannot use `if let {}` on non-enum type `{}`", tag, scrut_ty.display()), None);
                }
            }
            other => {
                self.err("E0606", line, format!("cannot use `if let {}` on type `{}`", tag, other.display()), None);
            }
        }
    }

    fn check_stmt(
        &mut self,
        stmt: &Stmt,
        uses: &[String],
        state_binding: Option<&str>,
        state_fields: Option<&[FieldDecl]>,
        release: &mut Release<'_>,
        env: &mut BTreeMap<String, Ty>,
        live: &mut Obligations,
        consumed: &mut Obligations,
        protected_linear: Option<&Obligations>,
    ) {
        match stmt {
            Stmt::Let { name, value, annotation, line } => {
                let mut ty = self.check_expr(value, env, live, consumed, state_binding, state_fields, *line);
                if let Some(expected) = annotation {
                    self.check_type_ref(expected);
                    let declared = self.resolve_type_ref(expected);
                    if !types_compatible(&declared, &ty) {
                        self.err("E0110", *line, format!("task binding `{}` expects `{}`, found `{}`", name, declared.display(), ty.display()), None);
                    }
                    self.check_refinement_const(expected, value, *line);
                    ty = declared;
                }
                self.bind_local(name, ty, *line, env, live);
                if let Some(prot) = protected_linear {
                    self.enforce_borrowed_linear(prot, live, consumed, *line);
                }
            }
            Stmt::Reply { external, op, subject, value, line } => {
                let key = format!("{external}.{op}");
                if !uses.contains(external) || self.prog.machine.as_ref().is_some_and(|m| m.is_task) {
                    self.err("E0319", *line, "a reply must be issued by a machine using the local interface", None);
                }
                let Some(ExternalOp::Send { local: true, params, replies, .. }) = self.ext_ops.get(&key).copied() else {
                    self.err("E0319", *line, format!("`{key}` is not a local call"), None);
                    return;
                };
                let ([input], [ReplyVariant { payload: VariantPayload::Single(answer), .. }]) =
                    (params.as_slice(), replies.as_slice()) else { return; };
                for (ty, expr) in [(&input.ty, subject), (answer, value)] {
                    let expected = self.resolve_type_ref(ty);
                    let actual = self.check_expr(expr, env, live, consumed, state_binding, state_fields, *line);
                    if !types_compatible(&expected, &actual) {
                        self.err("E0110", *line, format!("reply `{key}` expects `{}`, found `{}`", expected.display(), actual.display()), None);
                    }
                    self.check_refinement_const(ty, expr, *line);
                }
                if let Some(prot) = protected_linear {
                    self.enforce_borrowed_linear(prot, live, consumed, *line);
                }
            }
            Stmt::Emit { external, op, args, line } => {
                if !uses.contains(external) {
                    self.err("E0102", *line, format!("external `{}` is not listed in `machine ... uses ...`", external), None);
                }
                let key = format!("{}.{}", external, op);
                match self.ext_ops.get(&key).copied() {
                    Some(ExternalOp::Emit { params, .. }) => {
                        let ps = params.clone();
                        self.check_call_args("emit", &key, &ps, args, env, live, consumed, state_binding, state_fields, *line);
                    }
                    _ => {
                        self.err("E0101", *line, format!("undeclared emit `{}`", key), None);
                        for (_, a) in args {
                            self.check_expr(a, env, live, consumed, state_binding, state_fields, *line);
                        }
                    }
                }
                if let Some(prot) = protected_linear {
                    self.enforce_borrowed_linear(prot, live, consumed, *line);
                }
            }
            Stmt::Send { bind, external, op, args, line } => {
                if !uses.contains(external) {
                    self.err("E0102", *line, format!("external `{}` is not listed in `machine ... uses ...`", external), None);
                }
                let key = format!("{}.{}", external, op);
                let local = matches!(self.ext_ops.get(&key), Some(ExternalOp::Send { local: true, .. }));
                if local && !self.prog.machine.as_ref().is_some_and(|m| m.is_task) {
                    self.err("E0319", *line, "a local call must be awaited in a task", None);
                }
                match self.ext_ops.get(&key).copied() {
                    Some(ExternalOp::Send { params, .. }) => {
                        let ps = params.clone();
                        self.check_call_args("send", &key, &ps, args, env, live, consumed, state_binding, state_fields, *line);
                    }
                    _ => {
                        self.err("E0101", *line, format!("undeclared send `{}`", key), self.lane_help(&key));
                        for (_, a) in args {
                            self.check_expr(a, env, live, consumed, state_binding, state_fields, *line);
                        }
                    }
                }
                let has_timeout = args.iter().any(|(l, _)| l.as_deref() == Some("timeout"));
                if !local && !has_timeout {
                    self.err("E0311", *line, format!("send `{}` requires an explicit `timeout:` argument", key), None);
                }
                if !local {
                    for (label, value) in args {
                        if label.as_deref() == Some("timeout") && eval_const_int(value)
                            .is_some_and(|n| !(1..=i32::MAX as i64).contains(&n)) {
                            self.err("E0321", value.line(),
                                format!("`{key}` timeout is outside 1..2147483647 milliseconds"),
                                Some("use a positive transport timeout and a separate timer for longer waits".into()));
                        }
                    }
                }
                if let Some(b) = bind {
                    self.bind_local(b, Ty::Int, *line, env, live);
                }
                if let Some(prot) = protected_linear {
                    self.enforce_borrowed_linear(prot, live, consumed, *line);
                }
            }
            Stmt::Cancel { attempt_expr, line } => {
                let ty = self.check_expr(attempt_expr, env, live, consumed, state_binding, state_fields, *line);
                if !types_compatible(&Ty::Int, &ty) {
                    self.err("E0110", *line, format!("`cancel` expects an `AttemptId`, found `{}`", ty.display()), None);
                }
                if let Some(prot) = protected_linear {
                    self.enforce_borrowed_linear(prot, live, consumed, *line);
                }
            }
            Stmt::Close { target, line } => {
                let path = expr_path(target);
                if let Some(prot) = protected_linear {
                    if path.as_ref().map(|p| prot.contains_key(p)).unwrap_or(true) {
                        self.err(
                            "E0209",
                            *line,
                            format!(
                                "cannot `close {}` inside non-terminating `if let`: linear obligations are borrowed read-only",
                                path.as_deref().unwrap_or("<expr>")
                            ),
                            Some("use exhaustive `match` when closing or transferring a linear handle".into()),
                        );
                        return;
                    }
                }
                let target_tr = path
                    .as_ref()
                    .and_then(|p| live.get(p).or_else(|| consumed.get(p)).cloned());

                match (release.ty, &target_tr) {
                    (Some(_), None) => {
                        self.err("E0204", *line, "`close` requires a live linear binding", None);
                    }
                    (None, _) => {
                        let expected = target_tr.as_ref().map(Ty::display).unwrap_or_else(|| "LinearType".into());
                        self.err(
                            "E0207",
                            *line,
                            format!(
                                "cannot `close {}` in this handler: only external replies declaring `closes {}` may close it",
                                path.as_deref().unwrap_or("<expr>"),
                                expected
                            ),
                            Some("move the linear handle into a durable `Draining` state and wait for an authorized `closes ...` reply".into()),
                        );
                    }
                    (Some(allowed), Some(actual)) if allowed != actual.display() => {
                        self.err(
                            "E0207",
                            *line,
                            format!(
                                "cannot `close {}` (type `{}`) in a reply declaring `closes {}`",
                                path.as_deref().unwrap_or("<expr>"),
                                actual.display(),
                                allowed
                            ),
                            Some(format!("only a reply declaring `closes {}` may close `{}`", actual.display(), path.as_deref().unwrap_or("<expr>"))),
                        );
                    }
                    (Some(_), Some(_)) => {
                        if let Some(previous) = release.used {
                            self.err(
                                "E0210", *line,
                                format!("this reply already authorized a `close` on line {previous}"),
                                Some("keep the other handle until its own reply arrives".into()),
                            );
                        } else {
                            release.used = Some(*line);
                        }
                    }
                }

                if let Some(p) = path {
                    self.consume_linear(&p, *line, live, consumed);
                } else {
                    self.err("E0204", *line, "`close` requires a linear variable or field path", None);
                }
            }
            Stmt::IfLet { tag, binding, scrutinee, then_stmts, else_stmts, line } => {
                // Inspect scrutinee read-only without moving it out of `live`
                let scrut_path = expr_path(scrutinee);
                if let Some(sp) = &scrut_path {
                    if consumed.contains_key(sp) {
                        self.err("E0205", *line, format!("cannot inspect linear obligation `{}` after it was already consumed", sp), None);
                    }
                }
                let mut peek_live = live.clone();
                let mut peek_consumed = consumed.clone();
                let scrut_ty = self.check_expr(scrutinee, env, &mut peek_live, &mut peek_consumed, state_binding, state_fields, *line);
                self.check_if_let_tag(&scrut_ty, tag, binding.is_some(), *line);
                if self.is_ty_linear(&scrut_ty) && scrut_path.is_none() {
                    self.err("E0209", *line, "cannot borrow a temporary linear value in `if let`", Some("bind it with `let` before inspecting it".into()));
                }

                // Every currently live linear obligation (plus any linear pattern binding) is borrowed read-only inside `if let`
                let mut base_protected: Obligations = protected_linear.cloned().unwrap_or_default();
                for (k, tr) in live.iter() {
                    base_protected.entry(k.clone()).or_insert_with(|| tr.clone());
                }

                // Check `then_stmts`
                let mut then_env = env.clone();
                let mut then_protected = base_protected.clone();
                let mut then_release = *release;
                let mut then_live = live.clone();
                let mut then_consumed = consumed.clone();
                if let Some(b) = binding {
                    let ty = self.match_payload_type(&scrut_ty, tag);
                    self.bind_local(b, ty, *line, &mut then_env, &mut then_live);
                    then_protected.extend(then_live.clone());
                }
                for s in then_stmts {
                    self.check_stmt(
                        s,
                        uses,
                        state_binding,
                        state_fields,
                        &mut then_release,
                        &mut then_env,
                        &mut then_live,
                        &mut then_consumed,
                        Some(&then_protected),
                    );
                }
                for (leaked, _) in &then_live {
                    if !then_protected.contains_key(leaked) {
                        self.err("E0204", *line, format!("linear obligation `{}` minted inside `if let` dropped at end of block", leaked), None);
                    }
                }

                // Check `else_stmts`
                if !else_stmts.is_empty() {
                    let mut else_env = env.clone();
                    let mut else_live = live.clone();
                    let mut else_consumed = consumed.clone();
                    for s in else_stmts {
                        self.check_stmt(
                            s,
                            uses,
                            state_binding,
                            state_fields,
                            release,
                            &mut else_env,
                            &mut else_live,
                            &mut else_consumed,
                            Some(&base_protected),
                        );
                    }
                    for (leaked, _) in &else_live {
                        if !base_protected.contains_key(leaked) {
                            self.err("E0204", *line, format!("linear obligation `{}` minted inside `if let ... else` dropped at end of block", leaked), None);
                        }
                    }
                }
                // A later statement can follow either branch.
                release.used = release.used.or(then_release.used);
            }
        }
    }

    fn enforce_borrowed_linear(
        &mut self,
        protected: &Obligations,
        live: &mut Obligations,
        consumed: &mut Obligations,
        line: usize,
    ) {
        for (k, tr) in protected {
            if !live.contains_key(k) {
                self.err(
                    "E0209",
                    line,
                    format!("cannot move borrowed linear obligation `{}` inside non-terminating `if let`", k),
                    Some("only read-only field access (e.g. `h.id`) is allowed inside `if let`; use exhaustive `match` to move or close linear values".into()),
                );
                live.insert(k.clone(), tr.clone());
                consumed.remove(k);
            }
        }
    }

    fn bind_local(&mut self, name: &str, ty: Ty, line: usize, env: &mut BTreeMap<String, Ty>, live: &mut Obligations) {
        self.check_binding(name, line);
        if env.get(name).is_some_and(|old| self.is_ty_linear(old) || self.is_ty_linear(&ty)) {
            self.err("E0204", line, format!("cannot shadow linear binding `{}`", name), None);
        }
        self.track_binding(name, &ty, line, live);
        env.insert(name.to_string(), ty);
    }

    fn check_transition(
        &mut self,
        tr: &Transition,
        enclosing_state: Option<&str>,
        state_binding: Option<&str>,
        state_fields: Option<&[FieldDecl]>,
        release: Release<'_>,
        env: &BTreeMap<String, Ty>,
        mut live: Obligations,
        mut consumed: Obligations,
    ) {
        match tr {
            Transition::Enter { state_tag, payload, line } => {
                if let Some(target_st) = self.cur_states.get(state_tag).copied() {
                    self.check_target_state_payload(
                        target_st,
                        payload,
                        env,
                        &mut live,
                        &mut consumed,
                        state_binding,
                        state_fields,
                        *line,
                        None,
                    );
                } else {
                    self.err("E0604", *line, format!("unknown target state `{}` in `enter`", state_tag), None);
                }
                for (leaked, _) in &live {
                    self.err(
                        "E0204",
                        *line,
                        format!("linear obligation `{}` dropped without closing before entering `{}`", leaked, state_tag),
                        Some(format!("move `{}` into a durable non-terminal state (e.g. `Draining`) or close it in an authorized `closes ...` reply", leaked)),
                    );
                }
            }
            Transition::Stay { state_tag, payload, line } => {
                if let Some(enc) = enclosing_state {
                    if enc != state_tag {
                        self.err(
                            "E0605",
                            *line,
                            format!("`stay {}` must match enclosing state `{}`", state_tag, enc),
                            Some(format!("use `enter {}` to change states or `stay {}` to remain", state_tag, enc)),
                        );
                    }
                }
                if let Some(target_st) = self.cur_states.get(state_tag).copied() {
                    self.check_target_state_payload(
                        target_st,
                        payload,
                        env,
                        &mut live,
                        &mut consumed,
                        state_binding,
                        state_fields,
                        *line,
                        None,
                    );
                }
                for (leaked, _) in &live {
                    self.err(
                        "E0204",
                        *line,
                        format!("linear obligation `{}` dropped without closing in `stay {}`", leaked, state_tag),
                        None,
                    );
                }
            }
            Transition::If { cond, then_block, else_block, line } => {
                let cty = self.check_expr(cond, env, &mut live, &mut consumed, state_binding, state_fields, *line);
                if !types_compatible(&Ty::Bool, &cty) {
                    self.err("E0110", cond.line(), format!("`if` condition must have type `Bool`, found `{}`", cty.display()), None);
                }
                self.check_block(then_block, enclosing_state, state_binding, state_fields, release, env.clone(), live.clone(), consumed.clone());
                self.check_block(else_block, enclosing_state, state_binding, state_fields, release, env.clone(), live, consumed);
            }
            Transition::Match { scrutinee, arms, line } => {
                let scrut_path = expr_path(scrutinee);
                let scrut_ty = self.check_expr(scrutinee, env, &mut live, &mut consumed, state_binding, state_fields, *line);
                self.check_match_exhaustiveness(
                    &scrut_ty,
                    &arms.iter().map(|a| a.tag.as_str()).collect::<Vec<_>>(),
                    *line,
                );
                for arm in arms {
                    let mut arm_env = env.clone();
                    let mut arm_live = live.clone();
                    self.bind_match_arm(&scrut_ty, &arm.tag, arm.binding.as_deref(), arm.line, &mut arm_env, &mut arm_live);
                    let mut arm_consumed = consumed.clone();
                    // A known-empty variant can still be forwarded as part of the entire state.
                    if !self.is_ty_linear(&self.match_payload_type(&scrut_ty, &arm.tag)) {
                        if let Some(path) = &scrut_path {
                            arm_consumed.remove(path);
                        }
                    }
                    self.check_block(
                        &arm.block,
                        enclosing_state,
                        state_binding,
                        state_fields,
                        release,
                        arm_env,
                        arm_live,
                        arm_consumed,
                    );
                }
            }
        }
    }

    fn match_payload_type(&self, ty: &Ty, tag: &str) -> Ty {
        match (ty, tag) {
            (Ty::Option(t), "Some") | (Ty::Result(t, _), "Ok") | (Ty::Result(_, t), "Err") => (**t).clone(),
            (Ty::Named(name), _) => self.enums.get(name)
                .and_then(|(_, _, _, variants)| variants.iter().find(|v| v.tag == tag))
                .map(|v| self.resolve_variant_payload_ty(&v.payload))
                .unwrap_or(Ty::Any),
            _ => Ty::Any,
        }
    }

    fn bind_match_arm(
        &mut self, input: &Ty, tag: &str, binding: Option<&str>, line: usize,
        env: &mut BTreeMap<String, Ty>, live: &mut Obligations,
    ) {
        let ty = self.match_payload_type(input, tag);
        if let Some(name) = binding {
            self.bind_local(name, ty, line, env, live);
        } else if self.is_ty_linear(&ty) {
            self.err("E0204", line, format!("match arm `{}` drops its linear payload", tag),
                Some(format!("bind it with `{}(value)` and move or close it", tag)));
        }
    }

    // Expression arms rejoin at a common continuation. Locals cannot escape except
    // through the result, and each incoming obligation must have the same owner there.
    fn join_ownership(&mut self, before: &Obligations, after: &Obligations, joined: &mut Option<Obligations>, line: usize) {
        for name in after.keys().filter(|k| !before.contains_key(*k)) {
            self.err("E0204", line, format!("linear binding `{}` dropped at end of branch", name), None);
        }
        if let Some(previous) = joined {
            for name in before.keys() {
                if after.contains_key(name) != previous.contains_key(name) {
                    self.err("E0205", line, format!("linear obligation `{}` moved on only some branches", name), None);
                }
            }
        } else {
            *joined = Some(after.clone());
        }
    }

    fn apply_moves(&mut self, remaining: &Obligations, live: &mut Obligations, consumed: &mut Obligations, line: usize) {
        let moved: Vec<_> = live.keys().filter(|k| !remaining.contains_key(*k)).cloned().collect();
        for name in moved {
            self.consume_linear(&name, line, live, consumed);
        }
    }

    fn consume_tree(&mut self, path: &str, line: usize, live: &mut Obligations, consumed: &mut Obligations) {
        let prefix = format!("{path}.");
        let members: Vec<_> = live.keys().chain(consumed.keys())
            .filter(|p| *p == path || p.starts_with(&prefix)).cloned().collect();
        for member in members {
            self.consume_linear(&member, line, live, consumed);
        }
    }

    fn consume_linear(
        &mut self,
        path: &str,
        line: usize,
        live: &mut Obligations,
        consumed: &mut Obligations,
    ) {
        if let Some(ty) = live.remove(path) {
            consumed.insert(path.to_string(), ty);
        } else if consumed.contains_key(path) {
            self.err("E0205", line, format!("linear obligation `{}` used more than once", path), None);
        }
    }

    fn check_expr(
        &mut self,
        expr: &Expr,
        env: &BTreeMap<String, Ty>,
        live: &mut Obligations,
        consumed: &mut Obligations,
        state_binding: Option<&str>,
        state_fields: Option<&[FieldDecl]>,
        _ctx_line: usize,
    ) -> Ty {
        if let Some(mode) = self.local_mode {
            if let Some(ty) = self.iteration_intrinsic(expr,env,mode) {
                return ty;
            }
        }
        match expr {
            Expr::IntLit(_, _) => Ty::Int,
            Expr::BoolLit(_, _) => Ty::Bool,
            Expr::StrLit(_, _) => Ty::Str,
            Expr::Ident { name, line } => {
                if name == "null" {
                    self.err(
                        "E0107",
                        *line,
                        "`null` does not exist in γ; use `Option<T>` (`Some(x)` | `None`)",
                        None,
                    );
                    return Ty::Any;
                }
                self.consume_tree(name, *line, live, consumed);
                match env.get(name) {
                    Some(ty) => ty.clone(),
                    None => {
                        self.err("E0104", *line, format!("unknown identifier `{}`", name), None);
                        Ty::Any
                    }
                }
            }
            Expr::Field { base, field, line } => {
                // Read the base without moving it. Only the final projection
                // decides whether this is a plain read or an ownership move.
                let path = expr_path(expr);
                let base_ty = if path.is_some() {
                    // Infer type without consuming base's other linear fields
                    let mut dummy_live = BTreeMap::new();
                    let mut dummy_consumed = BTreeMap::new();
                    self.check_expr(base, env, &mut dummy_live, &mut dummy_consumed, state_binding, state_fields, *line)
                } else {
                    self.check_expr(base, env, live, consumed, state_binding, state_fields, *line)
                };

                if self.is_ty_linear(&base_ty) && expr_path(base).is_none() {
                    self.err("E0204", *line, "field access would discard a temporary linear value",
                        Some("bind the result first, then read its plain fields and move or close it".into()));
                }
                let field_ty = match &base_ty {
                    Ty::Named(rname) => {
                        if let Some(f) = self.records.get(rname).and_then(|(_, _, _, fs)| fs.iter().find(|f| f.name == *field)) {
                            self.resolve_type_ref(&f.ty)
                        } else {
                            self.err("E0106", *line, format!("unknown field `{}` on record `{}`", field, rname), None);
                            Ty::Any
                        }
                    }
                    Ty::InlineStruct(fs) => {
                        if let Some(f) = fs.iter().find(|f| &f.name == field) {
                            f.resolved.clone()
                        } else {
                            self.err("E0106", *line, format!("unknown field `{}` on state binding", field), None);
                            Ty::Any
                        }
                    }
                    Ty::Any => Ty::Any,
                    other => {
                        self.err("E0106", *line, format!("cannot access field `{}` on type `{}`", field, other.display()), None);
                        Ty::Any
                    }
                };
                if let Some(full) = path {
                    for (i, _) in full.match_indices('.') {
                        let parent = &full[..i];
                        if consumed.contains_key(parent) {
                            self.err("E0205", *line, format!("cannot read `{full}` after linear `{parent}` was already consumed"), None);
                        } else if live.contains_key(parent) && self.is_ty_linear(&field_ty) {
                            self.err("E0204", *line, format!("cannot move `{full}` out of linear handle `{parent}`"),
                                Some("move the entire handle or group separate handles in an ordinary record".into()));
                        }
                    }
                    self.consume_tree(&full, *line, live, consumed);
                }
                field_ty
            }
            Expr::RecordLit { type_name, fields, line } => {
                if let Some((_, is_sealed, owner, expected_fs)) = self.records.get(type_name).cloned() {
                    if is_sealed && owner != self.prog.module_name {
                        self.err(
                            "E0503",
                            *line,
                            format!("cannot construct sealed type `{}` outside its defining module `{}`", type_name, owner),
                            Some(format!("obtain `{}` via a verified constructor function exported by module `{}`", type_name, owner)),
                        );
                    }
                    self.check_field_list(type_name, &expected_fs, fields, env, live, consumed, state_binding, state_fields, *line);
                    Ty::Named(type_name.clone())
                } else {
                    self.err("E0105", *line, format!("unknown record type `{}`", type_name), None);
                    for (_, v) in fields {
                        self.check_expr(v, env, live, consumed, state_binding, state_fields, v.line());
                    }
                    Ty::Any
                }
            }
            Expr::RecordWith { base, updates, line } => {
                let updated_names: BTreeSet<&str> = updates.iter().map(|(k, _)| k.as_str()).collect();
                if updated_names.len() != updates.len() {
                    self.err("E0106", *line, "duplicate field in record update", None);
                }
                let updating_state = matches!(base.as_ref(), Expr::Ident { name, .. }
                    if state_binding == Some(name.as_str()) && !live.contains_key(name));
                let base_ty = if let Expr::Ident { name, .. } = base.as_ref() {
                    if state_binding == Some(name.as_str()) {
                        // Consume only non-overridden linear fields of the state binding
                        let prefix = format!("{}.", name);
                        let to_consume: Vec<String> = live
                            .keys().chain(consumed.keys())
                            .filter(|k| {
                                k.strip_prefix(&prefix)
                                    .map(|f| !updated_names.contains(f.split('.').next().unwrap()))
                                    .unwrap_or(k.as_str() == name)
                            })
                            .cloned()
                            .collect();
                        for k in to_consume {
                            self.consume_linear(&k, *line, live, consumed);
                        }
                        env.get(name).cloned().unwrap_or(Ty::Any)
                    } else {
                        self.check_expr(base, env, live, consumed, state_binding, state_fields, *line)
                    }
                } else {
                    self.check_expr(base, env, live, consumed, state_binding, state_fields, *line)
                };

                if let Ty::Named(ref tn) = base_ty {
                    if let Some((_, is_sealed, owner, _)) = self.records.get(tn) {
                        if *is_sealed && owner != &self.prog.module_name {
                            self.err(
                                "E0503",
                                *line,
                                format!("cannot modify sealed type `{}` outside its defining module `{}`", tn, owner),
                                None,
                            );
                        }
                    }
                }

                // Resolve the actual operand, which can be a caller input,
                // reply, pattern binding or local alias unrelated to the state.
                let known_fields = match &base_ty {
                    Ty::Named(tn) => self.records.get(tn).map(|(_, _, _, fs)| self.checked_fields(fs)),
                    Ty::InlineStruct(fields) => Some(fields.clone()),
                    _ => None,
                };
                if known_fields.is_none() {
                    self.err("E0106", *line, format!("`with` requires a record, found `{}`", base_ty.display()), None);
                }
                for (k, v) in updates {
                    let vty = self.check_expr(v, env, live, consumed, state_binding, state_fields, v.line());
                    if let Some(ref kfs) = known_fields {
                        if let Some(ef) = kfs.iter().find(|f| f.name == *k) {
                            let exp_ty = &ef.resolved;
                            if !updating_state && self.is_ty_linear(exp_ty) {
                                self.err("E0204", *line, format!("record update would overwrite linear field `{}`", k), None);
                            }
                            if !types_compatible(exp_ty, &vty) {
                                self.err(
                                    "E0110",
                                    v.line(),
                                    format!("type mismatch for updated field `{}`: expected `{}`, found `{}`", k, exp_ty.display(), vty.display()),
                                    None,
                                );
                            }
                            self.check_declared_const(&ef.declared, v, v.line());
                        } else {
                            self.err("E0106", *line, format!("unknown field `{}` in `with {{ ... }}`", k), None);
                        }
                    }
                }
                base_ty
            }
            Expr::Variant { tag, payload, line } => {
                match tag.as_str() {
                    "None" => {
                        if !matches!(payload, TransitionPayload::Unit) {
                            self.err("E0106", *line, "`None` takes no payload", None);
                        }
                        Ty::Option(Box::new(Ty::Any))
                    }
                    "Some" => match payload {
                        TransitionPayload::Expr(inner) => {
                            let ity = self.check_expr(inner, env, live, consumed, state_binding, state_fields, *line);
                            Ty::Option(Box::new(ity))
                        }
                        _ => {
                            self.err("E0106", *line, "`Some(...)` requires a single payload expression", None);
                            Ty::Option(Box::new(Ty::Any))
                        }
                    },
                    "Ok" => match payload {
                        TransitionPayload::Expr(inner) => {
                            let ity = self.check_expr(inner, env, live, consumed, state_binding, state_fields, *line);
                            Ty::Result(Box::new(ity), Box::new(Ty::Any))
                        }
                        _ => {
                            self.err("E0106", *line, "`Ok(...)` requires a single payload expression", None);
                            Ty::Result(Box::new(Ty::Any), Box::new(Ty::Any))
                        }
                    },
                    "Err" => match payload {
                        TransitionPayload::Expr(inner) => {
                            let ity = self.check_expr(inner, env, live, consumed, state_binding, state_fields, *line);
                            Ty::Result(Box::new(Ty::Any), Box::new(ity))
                        }
                        _ => {
                            self.err("E0106", *line, "`Err(...)` requires a single payload expression", None);
                            Ty::Result(Box::new(Ty::Any), Box::new(Ty::Any))
                        }
                    },
                    other => {
                        if let Some((enum_name, vdecl)) = self.variant_index.get(other).cloned() {
                            if let Some((_, is_sealed, owner, _)) = self.enums.get(&enum_name) {
                                if *is_sealed && owner != &self.prog.module_name {
                                    self.err(
                                        "E0503",
                                        *line,
                                        format!("cannot construct sealed enum variant `{}` outside defining module `{}`", other, owner),
                                        None,
                                    );
                                }
                            }
                            match (&vdecl.payload, payload) {
                                (VariantPayload::Unit, TransitionPayload::Unit) => {}
                                (VariantPayload::Single(exp_tr), TransitionPayload::Expr(e)) => {
                                    let aty = self.check_expr(e, env, live, consumed, state_binding, state_fields, *line);
                                    let ety = self.resolve_type_ref(exp_tr);
                                    if !types_compatible(&ety, &aty) {
                                        self.err("E0110", e.line(), format!("variant `{}` expects `{}`, found `{}`", other, ety.display(), aty.display()), None);
                                    }
                                    self.check_refinement_const(exp_tr, e, e.line());
                                }
                                (VariantPayload::Fields(exp_fs), TransitionPayload::Fields(prov_fs)) => {
                                    self.check_field_list(other, exp_fs, prov_fs, env, live, consumed, state_binding, state_fields, *line);
                                }
                                _ => {
                                    self.err("E0106", *line, format!("payload shape mismatch for variant `{}`", other), None);
                                }
                            }
                            Ty::Named(enum_name)
                        } else {
                            self.err("E0105", *line, format!("unknown variant `{}`", other), None);
                            Ty::Any
                        }
                    }
                }
            }
            Expr::Match { scrutinee, arms, line } => {
                let scrut_ty = self.check_expr(scrutinee, env, live, consumed, state_binding, state_fields, *line);
                self.check_match_exhaustiveness(
                    &scrut_ty,
                    &arms.iter().map(|a| a.tag.as_str()).collect::<Vec<_>>(),
                    *line,
                );
                let mut result_ty = Ty::Any;
                let mut joined = None;
                for arm in arms {
                    let mut arm_env = env.clone();
                    let mut arm_live = live.clone();
                    let mut arm_consumed = consumed.clone();
                    self.bind_match_arm(&scrut_ty, &arm.tag, arm.binding.as_deref(), arm.line, &mut arm_env, &mut arm_live);
                    let aty = self.check_expr(&arm.body, &arm_env, &mut arm_live, &mut arm_consumed, state_binding, state_fields, arm.line);
                    self.join_ownership(live, &arm_live, &mut joined, arm.line);
                    if types_compatible(&result_ty, &aty) {
                        result_ty.fill_unknowns(&aty);
                    } else {
                        self.err(
                            "E0110",
                            arm.line,
                            format!("`match` arm type mismatch: expected `{}`, found `{}`", result_ty.display(), aty.display()),
                            None,
                        );
                    }
                }
                if let Some(remaining) = joined {
                    self.apply_moves(&remaining, live, consumed, *line);
                }
                result_ty
            }
            Expr::If { cond, then_expr, else_expr, line } => {
                let cty = self.check_expr(cond, env, live, consumed, state_binding, state_fields, *line);
                if !types_compatible(&Ty::Bool, &cty) {
                    self.err("E0110", cond.line(), format!("`if` condition must have type `Bool`, found `{}`", cty.display()), None);
                }
                let mut then_live = live.clone();
                let mut then_cons = consumed.clone();
                let mut tty = self.check_expr(then_expr, env, &mut then_live, &mut then_cons, state_binding, state_fields, then_expr.line());
                let mut else_live = live.clone();
                let mut else_cons = consumed.clone();
                let ety = self.check_expr(else_expr, env, &mut else_live, &mut else_cons, state_binding, state_fields, else_expr.line());
                let mut joined = None;
                self.join_ownership(live, &then_live, &mut joined, then_expr.line());
                self.join_ownership(live, &else_live, &mut joined, else_expr.line());
                self.apply_moves(&then_live, live, consumed, *line);
                if !types_compatible(&tty, &ety) {
                    self.err(
                        "E0110",
                        *line,
                        format!("`if`/`else` branch type mismatch: `{}` vs `{}`", tty.display(), ety.display()),
                        None,
                    );
                }
                tty.fill_unknowns(&ety);
                tty
            }
            Expr::Block { lets, tail, line } => {
                let mut block_env = env.clone();
                for l in lets {
                    let lty = self.check_expr(&l.value, &block_env, live, consumed, state_binding, state_fields, l.line);
                    self.bind_local(&l.name, lty, l.line, &mut block_env, live);
                }
                self.check_expr(tail, &block_env, live, consumed, state_binding, state_fields, *line)
            }
            Expr::UnaryOp { op, expr, line } => {
                let ity = self.check_expr(expr, env, live, consumed, state_binding, state_fields, *line);
                match op.as_str() {
                    "!" => {
                        if !types_compatible(&Ty::Bool, &ity) {
                            self.err("E0110", *line, format!("unary `!` requires `Bool`, found `{}`", ity.display()), None);
                        }
                        Ty::Bool
                    }
                    "-" => {
                        if !types_compatible(&Ty::Int, &ity) {
                            self.err("E0110", *line, format!("unary `-` requires `Int`, found `{}`", ity.display()), None);
                        }
                        Ty::Int
                    }
                    _ => Ty::Any,
                }
            }
            Expr::BinOp { op, lhs, rhs, line } => {
                let lty = self.check_expr(lhs, env, live, consumed, state_binding, state_fields, *line);
                let rty = self.check_expr(rhs, env, live, consumed, state_binding, state_fields, *line);
                match op.as_str() {
                    "+" => {
                        if types_compatible(&Ty::Int, &lty) && types_compatible(&Ty::Int, &rty) && lty != Ty::Str && rty != Ty::Str {
                            Ty::Int
                        } else if types_compatible(&Ty::Str, &lty) && types_compatible(&Ty::Str, &rty) && lty != Ty::Int && rty != Ty::Int {
                            Ty::Str
                        } else {
                            self.err(
                                "E0110",
                                *line,
                                format!("type mismatch in `+`: cannot combine `{}` and `{}`", lty.display(), rty.display()),
                                None,
                            );
                            Ty::Any
                        }
                    }
                    "-" | "*" | "/" => {
                        if !types_compatible(&Ty::Int, &lty) || !types_compatible(&Ty::Int, &rty) {
                            self.err(
                                "E0110",
                                *line,
                                format!("operator `{}` requires numeric operands, found `{}` and `{}`", op, lty.display(), rty.display()),
                                None,
                            );
                        }
                        Ty::Int
                    }
                    "<" | "<=" | ">" | ">=" => {
                        if !types_compatible(&Ty::Int, &lty) || !types_compatible(&Ty::Int, &rty) {
                            self.err(
                                "E0110",
                                *line,
                                format!("comparison `{}` requires numeric operands, found `{}` and `{}`", op, lty.display(), rty.display()),
                                None,
                            );
                        }
                        Ty::Bool
                    }
                    "==" | "!=" => {
                        if self.comparisons.is_some() {
                            self.record_comparison(expr, &lty, &rty);
                        }
                        if self.is_ty_linear(&lty) || self.is_ty_linear(&rty) {
                            self.err("E0204", *line, "comparing linear values would discard their obligations",
                                Some("compare plain fields instead".into()));
                        }
                        if !types_compatible(&lty, &rty) {
                            self.err(
                                "E0110",
                                *line,
                                format!("cannot compare `{}` and `{}` with `{}`", lty.display(), rty.display(), op),
                                None,
                            );
                        }
                        Ty::Bool
                    }
                    "&&" | "||" => {
                        if !types_compatible(&Ty::Bool, &lty) || !types_compatible(&Ty::Bool, &rty) {
                            self.err(
                                "E0110",
                                *line,
                                format!("logical `{}` requires `Bool` operands, found `{}` and `{}`", op, lty.display(), rty.display()),
                                None,
                            );
                        }
                        Ty::Bool
                    }
                    _ => Ty::Any,
                }
            }
            Expr::Call { module, callee, args, line } => {
                let target_fn = match module {
                    None => self.local_fns.get(callee).copied(),
                    Some(m) => self.imported_fns.get(&(m.clone(), callee.clone())).copied(),
                };
                if let Some(fdecl) = target_fn {
                    let params = fdecl.params.clone();
                    let ret_tr = fdecl.ret_ty.clone();
                    if args.len() != params.len() {
                        self.err(
                            "E0110",
                            *line,
                            format!(
                                "`{}{}` expects {} argument(s), found {}",
                                module.as_ref().map(|m| format!("{}.", m)).unwrap_or_default(),
                                callee,
                                params.len(),
                                args.len()
                            ),
                            None,
                        );
                    }
                    for (idx, a) in args.iter().enumerate() {
                        let aty = self.check_expr(a, env, live, consumed, state_binding, state_fields, a.line());
                        if let Some(p) = params.get(idx) {
                            let exp_ty = self.resolve_type_ref(&p.ty);
                            if !types_compatible(&exp_ty, &aty) {
                                self.err(
                                    "E0110",
                                    a.line(),
                                    format!(
                                        "type mismatch for parameter `{}` of `{}`: expected `{}`, found `{}`",
                                        p.name,
                                        callee,
                                        exp_ty.display(),
                                        aty.display()
                                    ),
                                    None,
                                );
                            }
                            self.check_refinement_const(&p.ty, a, a.line());
                        }
                    }
                    self.resolve_type_ref(&ret_tr)
                } else {
                    let qual = match module {
                        Some(m) => format!("{}.{}", m, callee),
                        None => callee.clone(),
                    };
                    self.err(
                        "E0101",
                        *line,
                        format!("ambient or undeclared function call `{}(...)` is forbidden inside pure γ code", qual),
                        Some("declare pure helpers with `fn`, import library modules with `use`, or declare side effects in `external`".into()),
                    );
                    for a in args {
                        self.check_expr(a, env, live, consumed, state_binding, state_fields, a.line());
                    }
                    Ty::Any
                }
            }
            Expr::SendExpr { line, .. } => {
                self.err("E0101", *line, "send must be a command or a statement binding, never a pure expression", None);
                Ty::Int
            }
        }
    }

    fn check_match_exhaustiveness(&mut self, scrut_ty: &Ty, arm_tags: &[&str], line: usize) {
        let expected: Vec<String> = match scrut_ty {
            Ty::Option(_) => vec!["Some".into(), "None".into()],
            Ty::Result(_, _) => vec!["Ok".into(), "Err".into()],
            Ty::Named(name) if self.enums.get(name).is_some_and(|e| e.0) => {
                // The enum itself is the handle. Destructuring it would
                // lose the obligation even in a case with no payload.
                self.err("E0204", line, format!("consuming `match` would discard the linear handle `{name}`"),
                    Some("inspect it with `if let`, or use an ordinary enum containing linear handles".into()));
                return;
            }
            Ty::Named(name) if self.enums.contains_key(name) =>
                self.enums[name].3.iter().map(|v| v.tag.clone()).collect(),
            Ty::Any => return, // avoid cascading diagnostics after an earlier error
            _ => {
                self.err("E0606", line, format!("cannot match non-variant type `{}`", scrut_ty.display()), None);
                return;
            }
        };
        let mut seen = BTreeSet::new();
        for &tag in arm_tags {
            if !expected.iter().any(|t| t == tag) || !seen.insert(tag) {
                self.err("E0606", line, format!("unexpected or duplicate variant `{}` in match on `{}`", tag, scrut_ty.display()), None);
            }
        }
        for tag in expected {
            if !seen.contains(tag.as_str()) {
                self.err("E0606", line, format!("non-exhaustive match on `{}`: missing variant `{}`", scrut_ty.display(), tag), None);
            }
        }
    }

    fn check_rule(&mut self, rule: &BoundaryRule) {
        let Some(sig) = rule.signature(self.prog) else {
            self.err("E0705", rule.line, format!("unknown or unused operation or reply `{}`", rule.target()),
                self.lane_help(&format!("{}.{}", rule.ext, rule.operation)));
            return;
        };
        let mut types: Vec<_> = sig.request.iter().map(|p| self.resolve_type_ref(&p.ty)).collect();
        if let Some(payload) = sig.answer {
            types.push(self.resolve_variant_payload_ty(payload));
        }
        if types.len() != rule.bindings.len() {
            self.err("E0705", rule.line, format!("`{}` requires {} bindings for request and answer, found {}",
                rule.target(), types.len(), rule.bindings.len()), None);
            return;
        }
        let mut env = self.base_machine_env();
        env.remove("now");
        let mut names: BTreeSet<_> = env.keys().map(|name| crate::codegen_ts::to_camel(name)).collect();
        let mut bindings: Vec<_> = rule.bindings.iter().collect();
        if let Some(source) = &rule.source {
            let Some(item) = rule.queued_type(self.prog) else {
                self.err("E0705", rule.line, "`from` needs a worker send and its declared local call", None);
                return;
            };
            let ty = self.resolve_type_ref(item);
            bindings.push(&source.head);
            types.push(ty.clone());
            if let Some(tail) = &source.tail {
                bindings.push(tail);
                types.push(Ty::Option(Box::new(ty)));
            }
        }
        for (binding, ty) in bindings.into_iter().zip(types) {
            let mapped = crate::codegen_ts::to_camel(binding);
            if binding == "now" || mapped.is_empty() || !names.insert(mapped) || self.is_ty_linear(&ty) {
                self.err("E0705", rule.line, format!("invalid or shadowing rule binding `{binding}`"), None);
                return;
            }
            env.insert(binding.clone(), ty);
        }
        let ty = self.check_expr(&rule.predicate, &env, &mut BTreeMap::new(), &mut BTreeMap::new(), None, None, rule.line);
        if ty != Ty::Bool {
            self.err("E0705", rule.line, format!("rule `{}` must return Bool, found `{}`", rule.name, ty.display()), None);
        }
    }

    fn check_contract(&mut self) {
        let Some(contract) = &self.prog.contract else {
            return;
        };
        let mut event_tags: BTreeSet<String> = self.prog.events.iter().map(|e| e.tag.clone()).collect();
        // A required answer can be absent from the implementation. The
        // declaration is the interface against which we check the contract.
        if let Some(machine) = &self.prog.machine {
            // Timers are observable when handled. They are not caller inputs.
            event_tags.extend(machine.handlers.iter().filter_map(|s| {
                s.timer.as_ref().map(|timer| timer.event_name.clone())
            }));
            for ext in self.prog.externals.iter().filter(|e| machine.uses.contains(&e.name)) {
                for op in &ext.ops {
                    if let ExternalOp::Send { name, replies, local, .. } = op {
                        if *local && !machine.is_task { continue; }
                        event_tags.extend(replies.iter().map(|r| format!("{}.{name}::{}", ext.name, r.tag)));
                    }
                }
            }
        }
        let mut names = BTreeSet::new();
        let mut fair = BTreeSet::new();
        let mut obligations = BTreeSet::new();
        for item in &contract.items {
            let key = match item {
                ContractItem::Invariant { name, line, .. } => Some(("Inv", name, line)),
                ContractItem::Liveness { name, line, .. } => Some(("Live", name, line)),
                ContractItem::Witness { name, line, .. } => Some(("Reach", name, line)),
                _ => None,
            };
            if let Some((kind, name, line)) = key {
                if !obligations.insert((kind, name)) {
                    self.err("E0707", *line, format!("duplicate contract property `{kind}_{name}`"), None);
                }
            }
            match item {
                ContractItem::FairCall { operation, line } => {
                    if let Some((op, _)) = operation.split_once("::") {
                        let handled = self.prog.machine.as_ref().is_some_and(|m|
                            m.handlers.iter().flat_map(|s| &s.ons).flat_map(|h| &h.patterns)
                                .any(|p| p.event_key == *operation));
                        if !matches!(self.ext_ops.get(op), Some(ExternalOp::Send { local: false, .. }))
                            || !event_tags.contains(operation) || !handled || !fair.insert(operation) {
                            self.err("E0706", *line, format!("`fair {operation}` needs one handled remote reply and cannot repeat"), None);
                        }
                        continue;
                    }
                    let prefix = format!("{operation}::");
                    let handled = self.prog.machine.as_ref().is_some_and(|m| m.is_task &&
                        m.handlers.iter().flat_map(|s| &s.ons).flat_map(|h| &h.patterns)
                            .any(|p| p.event_key.starts_with(&prefix)));
                    if !matches!(self.ext_ops.get(operation), Some(ExternalOp::Send { local: true, .. }))
                        || !handled || !fair.insert(operation) {
                        self.err("E0706", *line, format!("`fair {operation}` requires a single declaration for a local call awaited by the task"), None);
                    }
                }
                ContractItem::Enforce(rule) => {
                    if !names.insert(&rule.name) {
                        self.err("E0705", rule.line, format!("duplicate enforcement rule `{}`", rule.name), None);
                    }
                    self.check_rule(rule);
                }
                ContractItem::Invariant { formula, .. } | ContractItem::Witness { formula, .. } => {
                    self.check_formula(formula, &event_tags, false);
                }
                ContractItem::Liveness { formula, .. } => {
                    self.check_formula(formula, &event_tags, true);
                }
                ContractItem::Assumes { .. } => {}
            }
        }
    }

    fn check_formula(&mut self, f: &Formula, event_tags: &BTreeSet<String>, allow_temporal: bool) {
        match f {
            Formula::ViewIs(path, value, line) => {
                let Some(view) = self.prog.views.iter().find(|v| v.name == path.version) else {
                    self.err("E0710", *line, format!("unknown public view `{}`", path.version), None);
                    return;
                };
                let mut output = self.resolve_type_ref(&view.result);
                if let Some(field) = &path.field {
                    let member = match &output {
                        Ty::Named(name) => self.records.get(name).and_then(|(_, _, _, fs)|
                            fs.iter().find(|f| &f.name == field)),
                        _ => None,
                    };
                    let Some(f) = member else {
                        self.err("E0710", *line, format!("unknown public view field `{}`", path.label()), None);
                        return;
                    };
                    output = self.resolve_type_ref(&f.ty);
                }
                if !matches!((&output, value), (Ty::Str, ViewValue::Text(_)) | (Ty::Bool, ViewValue::Flag(_))) {
                    self.err("E0710", *line, format!("view({}) returns `{}`", path.label(), output.display()),
                        Some("compare a String or Bool result or field with a literal of the same type".into()));
                }
            }
            Formula::InState(st, line) => {
                if !self.cur_states.contains_key(st) {
                    self.err("E0604", *line, format!("unknown state `{}` in contract formula", st), None);
                }
            }
            Formula::IsTerminal(_) | Formula::LinearLive(_) => {}
            Formula::Holds(state, key, line) => {
                let linear = crate::projection::linear_types(self.prog);
                let valid = self.cur_states.get(state).is_some_and(|st| match &st.payload {
                    VariantPayload::Fields(fields) => fields.iter().any(|f| {
                        f.name == *key && crate::projection::optional_linear(&f.ty, &linear)
                    }),
                    _ => false,
                });
                if !valid {
                    self.err("E0704", *line,
                        format!("`holds({state}.{key})` needs a direct Option field of a declared linear type"), None);
                }
            }
            Formula::Pending(ext, op, line) |
            Formula::Sent { external: ext, operation: op, line, .. } => {
                let name = if matches!(f, Formula::Sent { .. }) { "sent" } else { "pending" };
                if matches!(f, Formula::Sent { limit, .. } if *limit >= i32::MAX as u64) {
                    self.err("E0709", *line, "the TLC send counter needs room for one value above the limit (maximum limit 2147483646)", None);
                }
                let key = format!("{ext}.{op}");
                if !matches!(self.ext_ops.get(&key), Some(ExternalOp::Send { local: false, .. }))
                    || !self.prog.machine.as_ref().is_some_and(|m| m.uses.contains(ext))
                {
                    self.err("E0704", *line,
                        format!("`{name}({key})` needs a remote send declared by a used external"), self.lane_help(&key));
                }
            }
            Formula::SeenFlag { event, field, line, .. } => {
                let accepted = event_tags.contains(event) && self.all_reply_keys.contains(event) &&
                    self.event_payloads.get(event).and_then(|p| self.fields_of_payload(p)).is_some_and(|fields|
                        fields.iter().any(|f| &f.name == field && self.resolve_type_ref(&f.ty) == Ty::Bool));
                if !accepted {
                    self.err("E0711", *line, format!("`{event}` must be a reply with a Bool field `{field}`"),
                        Some("filter a direct Boolean field of a local or remote reply".into()));
                }
            }
            Formula::Seen(ev, line) => {
                if !event_tags.contains(ev) {
                    self.err("E0607", *line, format!("unknown event `{}` in contract `seen(...)`", ev), self.lane_help(ev));
                }
            }
            Formula::SeenSince(ev, reset, line) => {
                for tag in [ev, reset] {
                    if !event_tags.contains(tag) {
                        self.err("E0607", *line, format!("unknown event `{tag}` in contract `seen_since(...)`"), None);
                    }
                }
                if ev == reset {
                    self.err("E0607", *line, "`seen_since` needs two distinct events", None);
                }
            }
            Formula::Not(inner, _) => self.check_formula(inner, event_tags, allow_temporal),
            Formula::And(a, b, _) | Formula::Or(a, b, _) | Formula::Implies(a, b, _) => {
                self.check_formula(a, event_tags, allow_temporal);
                self.check_formula(b, event_tags, allow_temporal);
            }
            Formula::LeadsTo(a, b, line) => {
                if !allow_temporal {
                    self.err("E0701", *line, "temporal operator `~>` is only allowed inside `liveness`", None);
                }
                self.check_formula(a, event_tags, allow_temporal);
                self.check_formula(b, event_tags, allow_temporal);
            }
        }
    }
}

fn eval_const_int(expr: &Expr) -> Option<i64> {
    match expr {
        Expr::IntLit(v, _) => Some(*v),
        Expr::UnaryOp { op, expr, .. } if op == "-" => eval_const_int(expr)?.checked_neg(),
        Expr::BinOp { op, lhs, rhs, .. } => {
            let l = eval_const_int(lhs)?;
            let r = eval_const_int(rhs)?;
            match op.as_str() {
                "+" => l.checked_add(r),
                "-" => l.checked_sub(r),
                "*" => l.checked_mul(r),
                "/" if r != 0 => l.checked_div(r),
                _ => None,
            }
        }
        _ => None,
    }
}

fn eval_const_int_with_self(expr: &Expr, self_val: i64) -> Option<i64> {
    match expr {
        Expr::Ident { name, .. } if name == "self" => Some(self_val),
        Expr::IntLit(v, _) => Some(*v),
        Expr::UnaryOp { op, expr, .. } if op == "-" => eval_const_int_with_self(expr, self_val)?.checked_neg(),
        Expr::BinOp { op, lhs, rhs, .. } => {
            let l = eval_const_int_with_self(lhs, self_val)?;
            let r = eval_const_int_with_self(rhs, self_val)?;
            match op.as_str() {
                "+" => l.checked_add(r),
                "-" => l.checked_sub(r),
                "*" => l.checked_mul(r),
                "/" if r != 0 => l.checked_div(r),
                _ => None,
            }
        }
        _ => None,
    }
}

fn eval_const_bool_with_self(expr: &Expr, self_val: i64) -> Option<bool> {
    match expr {
        Expr::BoolLit(b, _) => Some(*b),
        Expr::UnaryOp { op, expr, .. } if op == "!" => Some(!eval_const_bool_with_self(expr, self_val)?),
        Expr::BinOp { op, lhs, rhs, .. } => match op.as_str() {
            "&&" => Some(eval_const_bool_with_self(lhs, self_val)? && eval_const_bool_with_self(rhs, self_val)?),
            "||" => Some(eval_const_bool_with_self(lhs, self_val)? || eval_const_bool_with_self(rhs, self_val)?),
            ">" | ">=" | "<" | "<=" | "==" | "!=" => {
                let l = eval_const_int_with_self(lhs, self_val)?;
                let r = eval_const_int_with_self(rhs, self_val)?;
                Some(match op.as_str() {
                    ">" => l > r,
                    ">=" => l >= r,
                    "<" => l < r,
                    "<=" => l <= r,
                    "==" => l == r,
                    "!=" => l != r,
                    _ => unreachable!(),
                })
            }
            _ => None,
        },
        _ => None,
    }
}

// One source location per operation suffices to explain why an answer
// must be handled in this particular destination state.
type SendSites = BTreeMap<String, usize>;

fn collect_sends_in_stmts(stmts: &[Stmt], sends: &mut SendSites) {
    for stmt in stmts {
        match stmt {
            Stmt::Send { external, op, line, .. } => {
                sends.insert(format!("{}.{}", external, op), *line);
            }
            Stmt::IfLet { then_stmts, else_stmts, .. } => {
                collect_sends_in_stmts(then_stmts, sends);
                collect_sends_in_stmts(else_stmts, sends);
            }
            _ => {}
        }
    }
}

fn collect_sends_in_block(
    block: &Block,
    inherited: &SendSites,
    inflight: &mut BTreeMap<String, SendSites>,
) {
    let mut sends = inherited.clone();
    collect_sends_in_stmts(&block.stmts, &mut sends);
    collect_sends_in_transition(&block.tail, &sends, inflight);
}

fn collect_sends_in_transition(
    tr: &Transition,
    sends: &SendSites,
    inflight: &mut BTreeMap<String, SendSites>,
) {
    match tr {
        Transition::Enter { state_tag, .. } | Transition::Stay { state_tag, .. } => {
            inflight.entry(state_tag.clone()).or_default().extend(sends.clone());
        }
        Transition::If { then_block, else_block, .. } => {
            collect_sends_in_block(then_block, sends, inflight);
            collect_sends_in_block(else_block, sends, inflight);
        }
        Transition::Match { arms, .. } => {
            for arm in arms {
                collect_sends_in_block(&arm.block, sends, inflight);
            }
        }
    }
}

fn expr_path(expr: &Expr) -> Option<String> {
    match expr {
        Expr::Ident { name, .. } => Some(name.clone()),
        Expr::Field { base, field, .. } => Some(format!("{}.{}", expr_path(base)?, field)),
        _ => None,
    }
}
