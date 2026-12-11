use std::collections::{BTreeMap, BTreeSet};
use crate::ast::*;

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

pub struct Checker<'a> {
    prog: &'a Program,
    records: BTreeMap<String, (bool, Vec<FieldDecl>)>,
    enums: BTreeMap<String, (bool, Vec<VariantDecl>)>,
    /// External.op -> ExternalOp
    ext_ops: BTreeMap<String, &'a ExternalOp>,
    /// External.op::Reply -> declared `closes LinearType`
    reply_closes_type: BTreeMap<String, Option<String>>,
    /// External.op -> list of its `External.op::Reply` keys
    op_reply_keys: BTreeMap<String, Vec<String>>,
    /// All known send reply keys (External.op::Reply)
    all_reply_keys: BTreeSet<String>,
    /// Current version's states: tag -> StateVariantDecl
    cur_states: BTreeMap<String, &'a StateVariantDecl>,
    pub errors: Vec<Diagnostic>,
}

impl<'a> Checker<'a> {
    pub fn check(prog: &'a Program) -> Vec<Diagnostic> {
        let mut c = Checker {
            prog,
            records: BTreeMap::new(),
            enums: BTreeMap::new(),
            ext_ops: BTreeMap::new(),
            reply_closes_type: BTreeMap::new(),
            op_reply_keys: BTreeMap::new(),
            all_reply_keys: BTreeSet::new(),
            cur_states: BTreeMap::new(),
            errors: Vec::new(),
        };
        c.index();
        c.check_type_rules();
        c.check_externals();
        c.check_terminal_and_context_linearity();
        c.check_migrations();
        c.check_machine();
        c.check_contract();
        c.errors
    }

    fn err(&mut self, code: &'static str, line: usize, message: impl Into<String>, help: Option<String>) {
        self.errors.push(Diagnostic { code, line, message: message.into(), help });
    }

    fn index(&mut self) {
        for t in &self.prog.types {
            match t {
                TypeDecl::Record { name, is_linear, fields, .. } => {
                    self.records.insert(name.clone(), (*is_linear, fields.clone()));
                }
                TypeDecl::Enum { name, is_linear, variants, .. } => {
                    self.enums.insert(name.clone(), (*is_linear, variants.clone()));
                }
            }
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
                            rkeys.push(key);
                        }
                        self.op_reply_keys.insert(op_key, rkeys);
                    }
                }
            }
        }
        if let Some(sv) = self.prog.state_versions.iter().find(|s| s.version == self.prog.version) {
            for st in &sv.states {
                self.cur_states.insert(st.tag.clone(), st);
            }
        } else {
            self.err("E0400", 1, format!("missing `states v{}` declaration for current version", self.prog.version), None);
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
        let result = if let Some((is_lin, fields)) = self.records.get(name) {
            *is_lin || fields.iter().any(|f| self.is_type_ref_linear_rec(&f.ty, visiting))
        } else if let Some((is_lin, variants)) = self.enums.get(name) {
            *is_lin || variants.iter().any(|v| self.is_variant_payload_linear_rec(&v.payload, visiting))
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
            other => {
                if !ty.args.is_empty() {
                    self.err(
                        "E0108",
                        ty.line,
                        format!("user-defined generic type `{}<...>` is not supported", other),
                        Some("only built-in `Option<T>`, `List<T>`, `Map<K, V>`, and `Set<T>` take type arguments".into()),
                    );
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
            }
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
        for p in &self.prog.machine.params {
            self.check_type_ref(&p.ty);
        }
        for p in &self.prog.machine.init.params {
            self.check_type_ref(&p.ty);
        }
    }

    /// Returns `(field_name, field_type_name)` for every linear field of a record or inline struct variant.
    fn linear_fields_of_payload(&self, vp: &VariantPayload) -> Vec<(String, String)> {
        match vp {
            VariantPayload::Unit => Vec::new(),
            VariantPayload::Single(ty) => self.linear_fields_of_record(&ty.name),
            VariantPayload::Fields(fs) => fs
                .iter()
                .filter(|f| self.is_type_ref_linear(&f.ty))
                .map(|f| (f.name.clone(), f.ty.name.clone()))
                .collect(),
        }
    }

    fn linear_fields_of_record(&self, rec_name: &str) -> Vec<(String, String)> {
        self.records
            .get(rec_name)
            .map(|(_, fields)| {
                fields
                    .iter()
                    .filter(|f| self.is_type_ref_linear(&f.ty))
                    .map(|f| (f.name.clone(), f.ty.name.clone()))
                    .collect()
            })
            .unwrap_or_default()
    }

    fn fields_of_payload(&self, vp: &VariantPayload) -> Option<Vec<FieldDecl>> {
        match vp {
            VariantPayload::Unit => None,
            VariantPayload::Fields(fs) => Some(fs.clone()),
            VariantPayload::Single(ty) => self.records.get(&ty.name).map(|(_, fs)| fs.clone()),
        }
    }

    fn populate_live_from_payload(&self, bind: &str, vp: &VariantPayload, out: &mut BTreeMap<String, String>) {
        let lfs = self.linear_fields_of_payload(vp);
        if !lfs.is_empty() {
            for (lf, lty) in lfs {
                out.insert(format!("{}.{}", bind, lf), lty);
            }
        } else if let VariantPayload::Single(ty) = vp {
            if self.is_type_ref_linear(ty) {
                out.insert(bind.to_string(), ty.name.clone());
            }
        }
    }

    fn check_externals(&mut self) {
        for ext in &self.prog.externals {
            for op in &ext.ops {
                if let ExternalOp::Send { name, readonly, params, replies, line } = op {
                    let has_timeout = params.iter().any(|p| p.name == "timeout");
                    if !has_timeout {
                        self.err(
                            "E0311",
                            *line,
                            format!("send `{}.{}` must declare a `timeout` parameter", ext.name, name),
                            Some("add `timeout: Duration` (or `timeout: Timeout`) so remote waits are statically bounded".into()),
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

    fn check_terminal_and_context_linearity(&mut self) {
        for p in &self.prog.machine.params {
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
        line: usize,
        from_state_if_ident: Option<&StateVariantDecl>,
    ) {
        match (&state_decl.payload, provided) {
            (VariantPayload::Unit, TransitionPayload::Unit) => {}
            (VariantPayload::Unit, _) => {
                self.err("E0106", line, format!("unit state `{}` takes no payload", state_decl.tag), None);
            }
            (VariantPayload::Fields(expected_fs), TransitionPayload::Fields(prov_fs)) => {
                self.check_field_list(&state_decl.tag, expected_fs, prov_fs, line);
            }
            (VariantPayload::Fields(expected_fs), TransitionPayload::Expr(expr)) => {
                // Forwarding `r` or `r with { ... }` into an inline-struct state:
                // check field compatibility if migrating from a different schema version!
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
                        }
                    }
                }
            }
            (VariantPayload::Fields(_), TransitionPayload::Unit) => {
                self.err("E0106", line, format!("state `{}` requires inline fields `{} {{ ... }}`", state_decl.tag, state_decl.tag), None);
            }
            (VariantPayload::Single(expected_ty), TransitionPayload::Expr(expr)) => {
                if let Expr::RecordLit { type_name, fields, line: rline } = expr.as_ref() {
                    if type_name != &expected_ty.name {
                        self.err(
                            "E0402",
                            *rline,
                            format!("state `{}` expects payload `{}`, found `{}`", state_decl.tag, expected_ty.name, type_name),
                            None,
                        );
                    } else {
                        self.check_record_lit_fields(type_name, fields, *rline);
                    }
                }
            }
            (VariantPayload::Single(expected_ty), _) => {
                self.err("E0106", line, format!("state `{}` expects a single `{}` payload `{} (...)`", state_decl.tag, expected_ty.name, state_decl.tag), None);
            }
        }
    }

    fn check_field_list(&mut self, type_name: &str, expected: &[FieldDecl], provided: &[(String, Expr)], line: usize) {
        let exp_names: BTreeSet<&str> = expected.iter().map(|f| f.name.as_str()).collect();
        let prov_names: BTreeSet<&str> = provided.iter().map(|(k, _)| k.as_str()).collect();
        for f in expected {
            if !prov_names.contains(f.name.as_str()) {
                self.err("E0106", line, format!("missing field `{}` in `{}`", f.name, type_name), None);
            }
        }
        for (k, _) in provided {
            if !exp_names.contains(k.as_str()) {
                self.err("E0106", line, format!("unknown field `{}` in `{}`", k, type_name), None);
            }
        }
    }

    fn check_record_lit_fields(&mut self, type_name: &str, fields: &[(String, Expr)], line: usize) {
        let Some((_, expected)) = self.records.get(type_name).cloned() else {
            self.err("E0105", line, format!("unknown record type `{}`", type_name), None);
            return;
        };
        self.check_field_list(type_name, &expected, fields, line);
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

        let (Some(from_sv), Some(to_sv)) = (from_sv, to_sv) else {
            return;
        };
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

        for arm in &mig.arms {
            let from_st = from_map.get(arm.from_tag.as_str()).copied();
            if let Expr::Variant { tag, payload, line } = &arm.body {
                if let Some(target_st) = to_map.get(tag.as_str()).copied() {
                    self.check_target_state_payload(target_st, payload, *line, from_st);
                } else {
                    self.err("E0402", *line, format!("migration target `{}` does not exist in states v{}", tag, to_ver), None);
                }
            }

            // Enforce purity, zero `null`, and linear obligation preservation inside migrate arms
            let mut live: BTreeMap<String, String> = BTreeMap::new();
            if let (Some(fst), Some(bind)) = (from_st, &arm.binding) {
                self.populate_live_from_payload(bind, &fst.payload, &mut live);
            }
            let mut consumed: BTreeMap<String, String> = BTreeMap::new();
            let from_fields = from_st.and_then(|s| self.fields_of_payload(&s.payload));
            self.check_expr_purity_and_linear(
                &arm.body,
                &mut live,
                &mut consumed,
                arm.binding.as_deref(),
                from_fields.as_deref(),
                arm.line,
            );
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
        line: usize,
    ) {
        let param_names: BTreeSet<&str> = params.iter().map(|p| p.name.as_str()).collect();
        let mut bound: BTreeSet<&str> = BTreeSet::new();
        let mut pos_idx = 0usize;

        for (label, _) in args {
            match label {
                Some(l) => {
                    if !param_names.contains(l.as_str()) {
                        self.err(
                            "E0312",
                            line,
                            format!("undeclared named argument `{}:` on `{} {}`", l, kind, key),
                            Some(format!("declare `{}` on `{} {}` in its `external` block or remove it", l, kind, key)),
                        );
                    } else if !bound.insert(l.as_str()) {
                        self.err("E0312", line, format!("duplicate argument `{}:` on `{} {}`", l, kind, key), None);
                    }
                }
                None => {
                    if let Some(p) = params.get(pos_idx) {
                        if !bound.insert(p.name.as_str()) {
                            self.err("E0312", line, format!("argument `{}` specified both positionally and by name on `{} {}`", p.name, kind, key), None);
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

    fn collect_inflight_sends(&self) -> BTreeMap<String, BTreeSet<String>> {
        let mut inflight: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
        let empty = BTreeSet::new();
        collect_sends_in_block(&self.prog.machine.init.body, &empty, &mut inflight);
        for sb in &self.prog.machine.handlers {
            for on in &sb.ons {
                collect_sends_in_block(&on.body, &empty, &mut inflight);
            }
        }
        inflight
    }

    fn check_machine(&mut self) {
        // 1. Check init block (purity + linear handle discharge)
        let mut init_live: BTreeMap<String, String> = BTreeMap::new();
        for p in &self.prog.machine.init.params {
            if self.is_type_ref_linear(&p.ty) {
                init_live.insert(p.name.clone(), p.ty.name.clone());
            }
        }
        self.check_block(&self.prog.machine.init.body, None, None, None, None, init_live);

        // 2. Build known event universe + state-scoped inflight sends
        let mut global_events: BTreeSet<String> = BTreeSet::new();
        for ev in &self.prog.events {
            global_events.insert(ev.tag.clone());
        }
        let mut all_timer_events: BTreeSet<String> = BTreeSet::new();
        for sb in &self.prog.machine.handlers {
            if let Some(t) = &sb.timer {
                all_timer_events.insert(t.event_name.clone());
            }
        }
        let mut all_known_events: BTreeSet<String> = BTreeSet::new();
        all_known_events.extend(global_events.iter().cloned());
        all_known_events.extend(all_timer_events.iter().cloned());
        all_known_events.extend(self.all_reply_keys.iter().cloned());

        let inflight_sends = self.collect_inflight_sends();

        // 3. Check every non-terminal state has a handler block
        let handler_tags: BTreeSet<String> = self.prog.machine.handlers.iter().map(|h| h.state_tag.clone()).collect();
        let cur_states_snapshot: Vec<(String, bool, usize)> = self
            .cur_states
            .values()
            .map(|s| (s.tag.clone(), s.is_terminal, s.line))
            .collect();
        for (tag, is_term, line) in cur_states_snapshot {
            if !is_term && !handler_tags.contains(&tag) {
                self.err("E0601", line, format!("non-terminal state `{}` has no handler block in machine", tag), None);
            }
        }

        // 4. Check each state block with state-scoped timer + inflight send exhaustiveness
        for sb in &self.prog.machine.handlers {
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
                covered.insert(d.clone());
            }
            for (ig, igline) in &sb.ignores {
                if !all_known_events.contains(ig) {
                    self.err("E0607", *igline, format!("unknown event `{}` in `ignore`", ig), None);
                }
                covered.insert(ig.clone());
            }
            for on in &sb.ons {
                for pat in &on.patterns {
                    if !all_known_events.contains(&pat.event_key) {
                        self.err("E0607", pat.line, format!("unknown event `{}` in `on` handler", pat.event_key), None);
                    }
                    covered.insert(pat.event_key.clone());
                }
            }

            let mut required: BTreeSet<String> = global_events.clone();
            if let Some(t) = &sb.timer {
                required.insert(t.event_name.clone());
            }
            if let Some(ops) = inflight_sends.get(&sb.state_tag) {
                for op_key in ops {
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

            // Compute initial linear obligations carried by entering this state
            let mut base_live: BTreeMap<String, String> = BTreeMap::new();
            if let Some(bind) = &sb.binding {
                self.populate_live_from_payload(bind, &st_decl.payload, &mut base_live);
            }
            let state_fields = self.fields_of_payload(&st_decl.payload);

            for on in &sb.ons {
                let mut live = base_live.clone();
                // Handler is authorized to `close` type `T` ONLY if every matched pattern declares `closes T`!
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

                // If an event payload type is linear, add its binding to live obligations
                for pat in &on.patterns {
                    if let Some(ev_decl) = self.prog.events.iter().find(|e| e.tag == pat.event_key) {
                        if let Some(b) = &pat.binding {
                            self.populate_live_from_payload(b, &ev_decl.payload, &mut live);
                        }
                    }
                }

                self.check_block(
                    &on.body,
                    Some(&sb.state_tag),
                    sb.binding.as_deref(),
                    state_fields.as_deref(),
                    allowed_close_type.as_deref(),
                    live,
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
        allowed_close_type: Option<&str>,
        mut live: BTreeMap<String, String>,
    ) {
        let mut consumed: BTreeMap<String, String> = BTreeMap::new();

        for stmt in &block.stmts {
            match stmt {
                Stmt::Let { name, value, line } => {
                    let before_keys: BTreeMap<String, String> = live.clone();
                    self.check_expr_purity_and_linear(value, &mut live, &mut consumed, state_binding, state_fields, *line);
                    let minted_type = match value {
                        Expr::RecordLit { type_name, .. } if self.is_named_type_linear(type_name) => {
                            Some(type_name.clone())
                        }
                        _ => None,
                    };
                    if let Some(mty) = minted_type {
                        live.insert(name.clone(), mty);
                    } else {
                        for (k, vty) in before_keys {
                            if !live.contains_key(&k) {
                                live.insert(name.clone(), vty);
                                break;
                            }
                        }
                    }
                }
                Stmt::Emit { external, op, args, line } => {
                    if !self.prog.machine.uses.contains(external) {
                        self.err("E0102", *line, format!("external `{}` is not listed in `machine ... uses ...`", external), None);
                    }
                    let key = format!("{}.{}", external, op);
                    match self.ext_ops.get(&key).copied() {
                        Some(ExternalOp::Emit { params, .. }) => {
                            self.check_call_args("emit", &key, params, args, *line);
                        }
                        _ => {
                            self.err("E0101", *line, format!("undeclared emit `{}`", key), None);
                        }
                    }
                    for (_, a) in args {
                        self.check_expr_purity_and_linear(a, &mut live, &mut consumed, state_binding, state_fields, *line);
                    }
                }
                Stmt::Send { external, op, args, line, .. } => {
                    if !self.prog.machine.uses.contains(external) {
                        self.err("E0102", *line, format!("external `{}` is not listed in `machine ... uses ...`", external), None);
                    }
                    let key = format!("{}.{}", external, op);
                    match self.ext_ops.get(&key).copied() {
                        Some(ExternalOp::Send { params, .. }) => {
                            self.check_call_args("send", &key, params, args, *line);
                        }
                        _ => {
                            self.err("E0101", *line, format!("undeclared send `{}`", key), None);
                        }
                    }
                    let has_timeout = args.iter().any(|(l, _)| l.as_deref() == Some("timeout"));
                    if !has_timeout {
                        self.err("E0311", *line, format!("send `{}` requires an explicit `timeout:` argument", key), None);
                    }
                    for (_, a) in args {
                        self.check_expr_purity_and_linear(a, &mut live, &mut consumed, state_binding, state_fields, *line);
                    }
                }
                Stmt::Cancel { attempt_expr, line } => {
                    self.check_expr_purity_and_linear(attempt_expr, &mut live, &mut consumed, state_binding, state_fields, *line);
                }
                Stmt::Close { target, line } => {
                    let path = expr_path(target);
                    let target_ty = path
                        .as_ref()
                        .and_then(|p| live.get(p).or_else(|| consumed.get(p)).cloned());

                    match (allowed_close_type, &target_ty) {
                        (None, _) => {
                            let expected = target_ty.as_deref().unwrap_or("LinearType");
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
                        (Some(allowed), Some(actual)) if allowed != actual => {
                            self.err(
                                "E0207",
                                *line,
                                format!(
                                    "cannot `close {}` (type `{}`) in a reply declaring `closes {}`",
                                    path.as_deref().unwrap_or("<expr>"),
                                    actual,
                                    allowed
                                ),
                                Some(format!("only a reply declaring `closes {}` may close `{}`", actual, path.as_deref().unwrap_or("<expr>"))),
                            );
                        }
                        _ => {}
                    }

                    if let Some(p) = path {
                        self.consume_linear(&p, *line, &mut live, &mut consumed);
                    } else {
                        self.err("E0204", *line, "`close` requires a linear variable or field path", None);
                    }
                }
            }
        }

        self.check_transition(&block.tail, enclosing_state, state_binding, state_fields, allowed_close_type, live, consumed);
    }

    fn check_transition_payload_exprs(
        &mut self,
        payload: &TransitionPayload,
        live: &mut BTreeMap<String, String>,
        consumed: &mut BTreeMap<String, String>,
        state_binding: Option<&str>,
        state_fields: Option<&[FieldDecl]>,
        line: usize,
    ) {
        match payload {
            TransitionPayload::Unit => {}
            TransitionPayload::Expr(e) => {
                self.check_expr_purity_and_linear(e, live, consumed, state_binding, state_fields, line);
            }
            TransitionPayload::Fields(fs) => {
                for (_, v) in fs {
                    self.check_expr_purity_and_linear(v, live, consumed, state_binding, state_fields, line);
                }
            }
        }
    }

    fn check_transition(
        &mut self,
        tr: &Transition,
        enclosing_state: Option<&str>,
        state_binding: Option<&str>,
        state_fields: Option<&[FieldDecl]>,
        allowed_close_type: Option<&str>,
        mut live: BTreeMap<String, String>,
        mut consumed: BTreeMap<String, String>,
    ) {
        match tr {
            Transition::Enter { state_tag, payload, line } => {
                if let Some(target_st) = self.cur_states.get(state_tag).copied() {
                    self.check_target_state_payload(target_st, payload, *line, None);
                } else {
                    self.err("E0604", *line, format!("unknown target state `{}` in `enter`", state_tag), None);
                }
                self.check_transition_payload_exprs(payload, &mut live, &mut consumed, state_binding, state_fields, *line);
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
                    self.check_target_state_payload(target_st, payload, *line, None);
                }
                self.check_transition_payload_exprs(payload, &mut live, &mut consumed, state_binding, state_fields, *line);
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
                self.check_expr_purity_and_linear(cond, &mut live, &mut consumed, state_binding, state_fields, *line);
                self.check_block(then_block, enclosing_state, state_binding, state_fields, allowed_close_type, live.clone());
                self.check_block(else_block, enclosing_state, state_binding, state_fields, allowed_close_type, live);
            }
            Transition::Match { scrutinee, arms, line } => {
                self.check_expr_purity_and_linear(scrutinee, &mut live, &mut consumed, state_binding, state_fields, *line);
                self.check_enum_match_exhaustiveness(
                    &arms.iter().map(|a| a.tag.as_str()).collect::<Vec<_>>(),
                    *line,
                );
                for arm in arms {
                    self.check_block(&arm.block, enclosing_state, state_binding, state_fields, allowed_close_type, live.clone());
                }
            }
        }
    }

    fn consume_linear(
        &mut self,
        path: &str,
        line: usize,
        live: &mut BTreeMap<String, String>,
        consumed: &mut BTreeMap<String, String>,
    ) {
        if let Some(ty) = live.remove(path) {
            consumed.insert(path.to_string(), ty);
        } else if consumed.contains_key(path) {
            self.err("E0205", line, format!("linear obligation `{}` used more than once", path), None);
        }
    }

    fn check_expr_purity_and_linear(
        &mut self,
        expr: &Expr,
        live: &mut BTreeMap<String, String>,
        consumed: &mut BTreeMap<String, String>,
        state_binding: Option<&str>,
        state_fields: Option<&[FieldDecl]>,
        _ctx_line: usize,
    ) {
        match expr {
            Expr::Ident { name, line } => {
                if name == "null" {
                    self.err(
                        "E0107",
                        *line,
                        "`null` does not exist in γ; use `Option<T>` (`Some(x)` | `None`)",
                        None,
                    );
                    return;
                }
                if state_binding == Some(name.as_str()) {
                    let prefix = format!("{}.", name);
                    let matching: Vec<String> = live.keys().filter(|k| k.starts_with(&prefix)).cloned().collect();
                    if !matching.is_empty() {
                        for m in matching {
                            self.consume_linear(&m, *line, live, consumed);
                        }
                        return;
                    }
                }
                if live.contains_key(name) || consumed.contains_key(name) {
                    self.consume_linear(name, *line, live, consumed);
                }
            }
            Expr::Field { base, field, line } => {
                if let Some(full) = expr_path(expr) {
                    if live.contains_key(&full) || consumed.contains_key(&full) {
                        self.consume_linear(&full, *line, live, consumed);
                        return;
                    }
                    if let Some(base_path) = expr_path(base) {
                        if live.contains_key(&base_path) {
                            let _ = field;
                            return;
                        }
                        if consumed.contains_key(&base_path) {
                            self.err("E0205", *line, format!("cannot read `{}` after linear `{}` was already consumed", full, base_path), None);
                            return;
                        }
                    }
                }
                if let Expr::Ident { name, .. } = base.as_ref() {
                    if state_binding == Some(name.as_str()) {
                        return;
                    }
                }
                self.check_expr_purity_and_linear(base, live, consumed, state_binding, state_fields, *line);
            }
            Expr::RecordLit { type_name, fields, line } => {
                self.check_record_lit_fields(type_name, fields, *line);
                for (_, v) in fields {
                    self.check_expr_purity_and_linear(v, live, consumed, state_binding, state_fields, *line);
                }
            }
            Expr::RecordWith { base, updates, line } => {
                // Validate updated field names exist on the state record when updating state binding `r`
                if let (Expr::Ident { name, .. }, Some(sfs)) = (base.as_ref(), state_fields) {
                    if state_binding == Some(name.as_str()) {
                        let known: BTreeSet<&str> = sfs.iter().map(|f| f.name.as_str()).collect();
                        for (k, _) in updates {
                            if !known.contains(k.as_str()) {
                                self.err("E0106", *line, format!("unknown field `{}` in `{} with {{ ... }}`", k, name), None);
                            }
                        }
                    }
                }
                self.check_expr_purity_and_linear(base, live, consumed, state_binding, state_fields, *line);
                for (_, v) in updates {
                    self.check_expr_purity_and_linear(v, live, consumed, state_binding, state_fields, *line);
                }
            }
            Expr::Variant { payload, line, .. } => {
                self.check_transition_payload_exprs(payload, live, consumed, state_binding, state_fields, *line);
            }
            Expr::Match { scrutinee, arms, line } => {
                self.check_expr_purity_and_linear(scrutinee, live, consumed, state_binding, state_fields, *line);
                self.check_enum_match_exhaustiveness(
                    &arms.iter().map(|a| a.tag.as_str()).collect::<Vec<_>>(),
                    *line,
                );
                for arm in arms {
                    let mut arm_live = live.clone();
                    let mut arm_consumed = consumed.clone();
                    self.check_expr_purity_and_linear(&arm.body, &mut arm_live, &mut arm_consumed, state_binding, state_fields, arm.line);
                }
            }
            Expr::BinOp { lhs, rhs, line, .. } => {
                self.check_expr_purity_and_linear(lhs, live, consumed, state_binding, state_fields, *line);
                self.check_expr_purity_and_linear(rhs, live, consumed, state_binding, state_fields, *line);
            }
            Expr::Call { callee, args, line } => {
                self.err(
                    "E0101",
                    *line,
                    format!("ambient or undeclared function call `{}(...)` is forbidden inside pure γ machine", callee),
                    Some("declare external effects in an `external` block (`emit`/`send`) or pass deterministic values via event/init inputs".into()),
                );
                for a in args {
                    self.check_expr_purity_and_linear(a, live, consumed, state_binding, state_fields, *line);
                }
            }
            Expr::SendExpr { external, op, args, line } => {
                let key = format!("{}.{}", external, op);
                match self.ext_ops.get(&key).copied() {
                    Some(ExternalOp::Send { params, .. }) => {
                        self.check_call_args("send", &key, params, args, *line);
                    }
                    _ => {
                        self.err("E0101", *line, format!("undeclared send `{}`", key), None);
                    }
                }
                for (_, a) in args {
                    self.check_expr_purity_and_linear(a, live, consumed, state_binding, state_fields, *line);
                }
            }
            Expr::IntLit(_, _) | Expr::StrLit(_, _) => {}
        }
    }

    fn check_enum_match_exhaustiveness(&mut self, arm_tags: &[&str], line: usize) {
        let tags: BTreeSet<&str> = arm_tags.iter().copied().collect();
        if tags.contains("Some") || tags.contains("None") {
            if !(tags.contains("Some") && tags.contains("None")) {
                self.err(
                    "E0606",
                    line,
                    "non-exhaustive `match` on `Option<T>`: must cover both `Some(...)` and `None`",
                    None,
                );
            }
            return;
        }
        // Check against any declared user enum whose variants intersect `tags`
        let enum_matches: Vec<(String, Vec<String>)> = self
            .enums
            .iter()
            .filter(|(_, (_, vs))| vs.iter().any(|v| tags.contains(v.tag.as_str())))
            .map(|(name, (_, vs))| (name.clone(), vs.iter().map(|v| v.tag.clone()).collect()))
            .collect();
        for (enum_name, variants) in enum_matches {
            for v in variants {
                if !tags.contains(v.as_str()) {
                    self.err(
                        "E0606",
                        line,
                        format!("non-exhaustive `match` on enum `{}`: missing variant `{}`", enum_name, v),
                        None,
                    );
                }
            }
        }
    }

    fn check_contract(&mut self) {
        let Some(contract) = &self.prog.contract else {
            return;
        };
        let event_tags: BTreeSet<String> = self.prog.events.iter().map(|e| e.tag.clone()).collect();
        for item in &contract.items {
            match item {
                ContractItem::Invariant { formula, .. } => {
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
            Formula::InState(st, line) => {
                if !self.cur_states.contains_key(st) {
                    self.err("E0604", *line, format!("unknown state `{}` in contract formula", st), None);
                }
            }
            Formula::IsTerminal(_) | Formula::LinearLive(_) => {}
            Formula::Seen(ev, line) => {
                if !event_tags.contains(ev) {
                    self.err("E0607", *line, format!("unknown event `{}` in contract `seen(...)`", ev), None);
                }
            }
            Formula::Not(inner, _) => self.check_formula(inner, event_tags, allow_temporal),
            Formula::And(a, b, _) | Formula::Or(a, b, _) | Formula::Implies(a, b, _) => {
                self.check_formula(a, event_tags, allow_temporal);
                self.check_formula(b, event_tags, allow_temporal);
            }
            Formula::LeadsTo(a, b, line) => {
                if !allow_temporal {
                    self.err("E0701", *line, "temporal operator `~>` is only allowed inside `liveness`, not `invariant`", None);
                }
                self.check_formula(a, event_tags, allow_temporal);
                self.check_formula(b, event_tags, allow_temporal);
            }
        }
    }
}

fn collect_sends_in_block(
    block: &Block,
    inherited: &BTreeSet<String>,
    inflight: &mut BTreeMap<String, BTreeSet<String>>,
) {
    let mut sends = inherited.clone();
    for stmt in &block.stmts {
        if let Stmt::Send { external, op, .. } = stmt {
            sends.insert(format!("{}.{}", external, op));
        }
    }
    collect_sends_in_transition(&block.tail, &sends, inflight);
}

fn collect_sends_in_transition(
    tr: &Transition,
    sends: &BTreeSet<String>,
    inflight: &mut BTreeMap<String, BTreeSet<String>>,
) {
    match tr {
        Transition::Enter { state_tag, .. } | Transition::Stay { state_tag, .. } => {
            inflight.entry(state_tag.clone()).or_default().extend(sends.iter().cloned());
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
