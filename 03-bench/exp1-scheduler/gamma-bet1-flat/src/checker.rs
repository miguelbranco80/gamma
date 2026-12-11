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
    /// External.op::Reply -> declared `settles(LinearType)`
    reply_settles_type: BTreeMap<String, Option<String>>,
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
            reply_settles_type: BTreeMap::new(),
            op_reply_keys: BTreeMap::new(),
            all_reply_keys: BTreeSet::new(),
            cur_states: BTreeMap::new(),
            errors: Vec::new(),
        };
        c.index();
        c.check_type_rules();
        c.check_externals();
        c.check_terminal_linear_fields();
        c.check_migrations();
        c.check_machine();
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
                            self.reply_settles_type.insert(key.clone(), r.settles_type.clone());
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
            *is_lin
                || variants
                    .iter()
                    .any(|v| v.payload.as_ref().map(|p| self.is_type_ref_linear_rec(p, visiting)).unwrap_or(false))
        } else {
            false
        };
        visiting.remove(name);
        result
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
                        if let Some(p) = &v.payload {
                            self.check_type_ref(p);
                        }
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
                            if let Some(p) = &r.payload {
                                self.check_type_ref(p);
                            }
                        }
                    }
                }
            }
        }
        for ev in &self.prog.events {
            if let Some(p) = &ev.payload {
                self.check_type_ref(p);
            }
        }
        for sv in &self.prog.state_versions {
            for st in &sv.states {
                if let Some(p) = &st.payload {
                    self.check_type_ref(p);
                }
            }
        }
        for p in &self.prog.machine.init.params {
            self.check_type_ref(&p.ty);
        }
    }

    /// Returns `(field_name, field_type_name)` for every field of `rec_name` whose type is linear.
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
                        if let Some(ty_name) = &r.settles_type {
                            if !self.is_named_type_linear(ty_name) {
                                self.err(
                                    "E0207",
                                    r.line,
                                    format!("`settles({})` on `{}.{}::{}` must reference a declared `linear` type", ty_name, ext.name, name, r.tag),
                                    None,
                                );
                            }
                        }
                    }
                }
            }
        }
    }

    fn check_terminal_linear_fields(&mut self) {
        for sv in &self.prog.state_versions {
            for st in &sv.states {
                if st.is_terminal {
                    if let Some(ty) = &st.payload {
                        if self.is_type_ref_linear(ty) {
                            let lins = self.linear_fields_of_record(&ty.name);
                            let detail = if !lins.is_empty() {
                                let names: Vec<&str> = lins.iter().map(|(n, _)| n.as_str()).collect();
                                format!("field(s): {}", names.join(", "))
                            } else {
                                format!("type `{}`", ty.name)
                            };
                            self.err(
                                "E0206",
                                st.line,
                                format!("terminal state `{}` (v{}) cannot hold linear {}", st.tag, sv.version, detail),
                                Some("route through a non-terminal durable Draining state until obligations settle".into()),
                            );
                        }
                    }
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
            if let Expr::Variant { tag, payload, line } = &arm.body {
                if let Some(target_st) = to_map.get(tag.as_str()) {
                    if let (Some(Expr::RecordLit { type_name, fields, line: rline }), Some(expected_ty)) =
                        (payload.as_deref(), &target_st.payload)
                    {
                        if type_name != &expected_ty.name {
                            self.err(
                                "E0402",
                                *rline,
                                format!("migration target `{}` expects payload record `{}`, found `{}`", tag, expected_ty.name, type_name),
                                None,
                            );
                        } else {
                            self.check_record_lit_fields(type_name, fields, *rline);
                        }
                    }
                } else {
                    self.err("E0402", *line, format!("migration target `{}` does not exist in states v{}", tag, to_ver), None);
                }
            }

            // Enforce purity, zero `null`, and linear obligation preservation inside migrate arms
            let mut live: BTreeMap<String, String> = BTreeMap::new();
            if let (Some(from_st), Some(bind)) = (from_map.get(arm.from_tag.as_str()), &arm.binding) {
                if let Some(ty) = &from_st.payload {
                    let lfs = self.linear_fields_of_record(&ty.name);
                    if !lfs.is_empty() {
                        for (lf, lty) in lfs {
                            live.insert(format!("{}.{}", bind, lf), lty);
                        }
                    } else if self.is_type_ref_linear(ty) {
                        live.insert(bind.clone(), ty.name.clone());
                    }
                }
            }
            let mut consumed: BTreeMap<String, String> = BTreeMap::new();
            self.check_expr_purity_and_linear(&arm.body, &mut live, &mut consumed, arm.binding.as_deref(), arm.line);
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

    fn check_record_lit_fields(&mut self, type_name: &str, fields: &[(String, Expr)], line: usize) {
        let Some((_, expected)) = self.records.get(type_name).cloned() else {
            self.err("E0105", line, format!("unknown record type `{}`", type_name), None);
            return;
        };
        let provided: BTreeSet<&str> = fields.iter().map(|(k, _)| k.as_str()).collect();
        for f in &expected {
            if !provided.contains(f.name.as_str()) {
                self.err("E0106", line, format!("missing field `{}` in `{}` record literal", f.name, type_name), None);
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

    /// Collect which `External.op` sends can be in flight in each target state by tracing `send` statements
    /// along every path to `enter <State>` / `stay <State>`.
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
        self.check_block(&self.prog.machine.init.body, None, None, None, init_live);

        // 2. Build known event universe (for typo detection) and state-scoped inflight sends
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

            // Required events for THIS state:
            //   1. Every global `event { ... }`
            //   2. This state's own `after D => Timer` (if any)
            //   3. Every reply of any `send` that can be in flight in this state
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
            if let (Some(bind), Some(ty)) = (&sb.binding, &st_decl.payload) {
                let lfs = self.linear_fields_of_record(&ty.name);
                if !lfs.is_empty() {
                    for (lf, lty) in lfs {
                        base_live.insert(format!("{}.{}", bind, lf), lty);
                    }
                } else if self.is_type_ref_linear(ty) {
                    base_live.insert(bind.clone(), ty.name.clone());
                }
            }

            for on in &sb.ons {
                let mut live = base_live.clone();
                // Handler is authorized to `settle` type `T` ONLY if every matched pattern declares `settles(T)`!
                let allowed_settle_type = if on.patterns.is_empty() {
                    None
                } else {
                    let first = self.reply_settles_type.get(&on.patterns[0].event_key).cloned().flatten();
                    match first {
                        Some(ref t)
                            if on
                                .patterns
                                .iter()
                                .all(|p| self.reply_settles_type.get(&p.event_key).and_then(|o| o.as_deref()) == Some(t.as_str())) =>
                        {
                            Some(t.clone())
                        }
                        _ => None,
                    }
                };

                // If an event payload type is linear (directly or by propagation), add its binding to live obligations
                for pat in &on.patterns {
                    if let Some(ev_decl) = self.prog.events.iter().find(|e| e.tag == pat.event_key) {
                        if let Some(p_ty) = &ev_decl.payload {
                            if self.is_type_ref_linear(p_ty) {
                                if let Some(b) = &pat.binding {
                                    live.insert(b.clone(), p_ty.name.clone());
                                }
                            }
                        }
                    }
                }

                self.check_block(
                    &on.body,
                    Some(&sb.state_tag),
                    sb.binding.as_deref(),
                    allowed_settle_type.as_deref(),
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
        allowed_settle_type: Option<&str>,
        mut live: BTreeMap<String, String>,
    ) {
        let mut consumed: BTreeMap<String, String> = BTreeMap::new();

        for stmt in &block.stmts {
            match stmt {
                Stmt::Let { name, value, line } => {
                    let before_keys: BTreeMap<String, String> = live.clone();
                    self.check_expr_purity_and_linear(value, &mut live, &mut consumed, state_binding, *line);
                    let minted_type = match value {
                        Expr::RecordLit { type_name, .. } if self.is_named_type_linear(type_name) => {
                            Some(type_name.clone())
                        }
                        _ => None,
                    };
                    if let Some(mty) = minted_type {
                        live.insert(name.clone(), mty);
                    } else {
                        // If a linear value was moved out of `live` into `value`, transfer ownership to `name`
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
                        self.check_expr_purity_and_linear(a, &mut live, &mut consumed, state_binding, *line);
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
                        self.check_expr_purity_and_linear(a, &mut live, &mut consumed, state_binding, *line);
                    }
                }
                Stmt::Cancel { attempt_expr, line } => {
                    self.check_expr_purity_and_linear(attempt_expr, &mut live, &mut consumed, state_binding, *line);
                }
                Stmt::Settle { target, line } => {
                    let path = expr_path(target);
                    let target_ty = path
                        .as_ref()
                        .and_then(|p| live.get(p).or_else(|| consumed.get(p)).cloned());

                    match (allowed_settle_type, &target_ty) {
                        (None, _) => {
                            let expected = target_ty.as_deref().unwrap_or("LinearType");
                            self.err(
                                "E0207",
                                *line,
                                format!(
                                    "cannot `settle {}` in this handler: only external replies declaring `settles({})` may discharge it",
                                    path.as_deref().unwrap_or("<expr>"),
                                    expected
                                ),
                                Some("move the linear handle into a durable `Draining` state and wait for an authorized `settles(...)` reply".into()),
                            );
                        }
                        (Some(allowed), Some(actual)) if allowed != actual => {
                            self.err(
                                "E0207",
                                *line,
                                format!(
                                    "cannot `settle {}` (type `{}`) in a reply declaring `settles({})`",
                                    path.as_deref().unwrap_or("<expr>"),
                                    actual,
                                    allowed
                                ),
                                Some(format!("only a reply declaring `settles({})` may discharge `{}`", actual, path.as_deref().unwrap_or("<expr>"))),
                            );
                        }
                        _ => {}
                    }

                    if let Some(p) = path {
                        self.consume_linear(&p, *line, &mut live, &mut consumed);
                    } else {
                        self.err("E0204", *line, "`settle` requires a linear variable or field path", None);
                    }
                }
            }
        }

        self.check_transition(&block.tail, enclosing_state, state_binding, allowed_settle_type, live, consumed);
    }

    fn check_transition(
        &mut self,
        tr: &Transition,
        enclosing_state: Option<&str>,
        state_binding: Option<&str>,
        allowed_settle_type: Option<&str>,
        mut live: BTreeMap<String, String>,
        mut consumed: BTreeMap<String, String>,
    ) {
        match tr {
            Transition::Enter { state_tag, payload, line } => {
                if !self.cur_states.contains_key(state_tag) {
                    self.err("E0604", *line, format!("unknown target state `{}` in `enter`", state_tag), None);
                }
                if let Some(e) = payload {
                    self.check_expr_purity_and_linear(e, &mut live, &mut consumed, state_binding, *line);
                }
                for (leaked, _) in &live {
                    self.err(
                        "E0204",
                        *line,
                        format!("linear obligation `{}` dropped without discharge before entering `{}`", leaked, state_tag),
                        Some(format!("move `{}` into a durable non-terminal state (e.g. `Draining`) or discharge it in an authorized `settles(...)` reply", leaked)),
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
                if let Some(e) = payload {
                    self.check_expr_purity_and_linear(e, &mut live, &mut consumed, state_binding, *line);
                }
                for (leaked, _) in &live {
                    self.err(
                        "E0204",
                        *line,
                        format!("linear obligation `{}` dropped without discharge in `stay {}`", leaked, state_tag),
                        None,
                    );
                }
            }
            Transition::If { cond, then_block, else_block, line } => {
                self.check_expr_purity_and_linear(cond, &mut live, &mut consumed, state_binding, *line);
                // Each branch independently starts from the exact same remaining `live` map
                self.check_block(then_block, enclosing_state, state_binding, allowed_settle_type, live.clone());
                self.check_block(else_block, enclosing_state, state_binding, allowed_settle_type, live);
            }
            Transition::Match { scrutinee, arms, line } => {
                self.check_expr_purity_and_linear(scrutinee, &mut live, &mut consumed, state_binding, *line);
                for arm in arms {
                    self.check_block(&arm.block, enclosing_state, state_binding, allowed_settle_type, live.clone());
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
                // Moving the whole state binding `r` moves all of its remaining linear fields `r.*`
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
                // Exact path match (e.g. `r.child`): moves the linear field itself!
                if let Some(full) = expr_path(expr) {
                    if live.contains_key(&full) || consumed.contains_key(&full) {
                        self.consume_linear(&full, *line, live, consumed);
                        return;
                    }
                    // Reading a plain sub-field of a linear handle (e.g., `r.child.child_id`) borrows its ID without consuming the obligation!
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
                // Ordinary field read on `r` (e.g. `r.task_id`) does NOT consume `r.child`!
                if let Expr::Ident { name, .. } = base.as_ref() {
                    if state_binding == Some(name.as_str()) {
                        return;
                    }
                }
                self.check_expr_purity_and_linear(base, live, consumed, state_binding, *line);
            }
            Expr::RecordLit { type_name, fields, line } => {
                self.check_record_lit_fields(type_name, fields, *line);
                for (_, v) in fields {
                    self.check_expr_purity_and_linear(v, live, consumed, state_binding, *line);
                }
            }
            Expr::RecordWith { base, updates, line } => {
                // Moving `r with { field: val }` preserves any un-overwritten linear fields on `r`
                self.check_expr_purity_and_linear(base, live, consumed, state_binding, *line);
                for (_, v) in updates {
                    self.check_expr_purity_and_linear(v, live, consumed, state_binding, *line);
                }
            }
            Expr::Variant { payload, line, .. } => {
                if let Some(p) = payload {
                    self.check_expr_purity_and_linear(p, live, consumed, state_binding, *line);
                }
            }
            Expr::Match { scrutinee, arms, line } => {
                self.check_expr_purity_and_linear(scrutinee, live, consumed, state_binding, *line);
                let tags: BTreeSet<&str> = arms.iter().map(|a| a.tag.as_str()).collect();
                if (tags.contains("Some") || tags.contains("None")) && !(tags.contains("Some") && tags.contains("None")) {
                    self.err(
                        "E0606",
                        *line,
                        "non-exhaustive `match` on `Option<T>`: must cover both `Some(...)` and `None`",
                        None,
                    );
                }
                for arm in arms {
                    let mut arm_live = live.clone();
                    let mut arm_consumed = consumed.clone();
                    self.check_expr_purity_and_linear(&arm.body, &mut arm_live, &mut arm_consumed, state_binding, arm.line);
                }
            }
            Expr::BinOp { lhs, rhs, line, .. } => {
                self.check_expr_purity_and_linear(lhs, live, consumed, state_binding, *line);
                self.check_expr_purity_and_linear(rhs, live, consumed, state_binding, *line);
            }
            Expr::Call { callee, args, line } => {
                // Closed purity: reject undeclared ambient calls like Date.now(), fetch(), console.log()
                self.err(
                    "E0101",
                    *line,
                    format!("ambient or undeclared function call `{}(...)` is forbidden inside pure γ machine", callee),
                    Some("declare external effects in an `external` block (`emit`/`send`) or pass deterministic values via event/init inputs".into()),
                );
                for a in args {
                    self.check_expr_purity_and_linear(a, live, consumed, state_binding, *line);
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
                    self.check_expr_purity_and_linear(a, live, consumed, state_binding, *line);
                }
            }
            Expr::IntLit(_, _) | Expr::StrLit(_, _) => {}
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
