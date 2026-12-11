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
    /// External.op::Reply -> settles_linear
    reply_settles: BTreeMap<String, bool>,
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
            reply_settles: BTreeMap::new(),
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
                        self.ext_ops.insert(format!("{}.{}", ext.name, name), op);
                        for r in replies {
                            let key = format!("{}.{}::{}", ext.name, name, r.tag);
                            self.all_reply_keys.insert(key.clone());
                            self.reply_settles.insert(key, r.settles_linear);
                        }
                    }
                }
            }
        }
        if let Some(sv) = self.prog.state_versions.iter().find(|s| s.version == self.prog.version) {
            for st in &sv.states {
                self.cur_states.insert(st.tag.clone(), st);
            }
        } else {
            self.err("E0400", 1, format!("missing state declaration for current version v{}", self.prog.version), None);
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

    fn linear_fields_of_record(&self, rec_name: &str) -> Vec<String> {
        self.records
            .get(rec_name)
            .map(|(_, fields)| {
                fields
                    .iter()
                    .filter(|f| self.is_type_ref_linear(&f.ty))
                    .map(|f| f.name.clone())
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
                            Some("add `timeout: Timeout` so remote waits are statically bounded".into()),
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
                                format!("field(s): {}", lins.join(", "))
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
                    self.err("E0402", *line, format!("migration target `{}` does not exist in state v{}", tag, to_ver), None);
                }
            }

            // Enforce purity, zero `null`, and linear obligation preservation inside migrate arms too!
            let mut live: BTreeSet<String> = BTreeSet::new();
            if let (Some(from_st), Some(bind)) = (from_map.get(arm.from_tag.as_str()), &arm.binding) {
                if let Some(ty) = &from_st.payload {
                    let lfs = self.linear_fields_of_record(&ty.name);
                    if !lfs.is_empty() {
                        for lf in lfs {
                            live.insert(format!("{}.{}", bind, lf));
                        }
                    } else if self.is_type_ref_linear(ty) {
                        live.insert(bind.clone());
                    }
                }
            }
            let mut consumed: BTreeSet<String> = BTreeSet::new();
            self.check_expr_purity_and_linear(&arm.body, &mut live, &mut consumed, arm.binding.as_deref(), arm.line);
            for leaked in &live {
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

    fn check_machine(&mut self) {
        // 1. Check init block (check purity + linear handle discharge)
        let mut init_live = BTreeSet::new();
        for p in &self.prog.machine.init.params {
            if self.is_type_ref_linear(&p.ty) {
                init_live.insert(p.name.clone());
            }
        }
        self.check_block(&self.prog.machine.init.body, None, None, false, init_live);

        // 2. Collect all timer events declared across state blocks
        let mut all_timer_events: BTreeSet<String> = BTreeSet::new();
        for sb in &self.prog.machine.handlers {
            if let Some(t) = &sb.timer {
                all_timer_events.insert(t.event_name.clone());
            }
        }

        // Full closed event universe that every non-terminal state must cover
        let mut closed_events: BTreeSet<String> = BTreeSet::new();
        for ev in &self.prog.events {
            closed_events.insert(ev.tag.clone());
        }
        for rk in &self.all_reply_keys {
            closed_events.insert(rk.clone());
        }
        for te in &all_timer_events {
            closed_events.insert(te.clone());
        }

        // 3. Check every non-terminal state has a handler block & covers all events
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
            for (d, _) in &sb.defers {
                covered.insert(d.clone());
            }
            for (ig, _) in &sb.ignores {
                covered.insert(ig.clone());
            }
            for on in &sb.ons {
                for pat in &on.patterns {
                    covered.insert(pat.event_key.clone());
                }
            }

            for ev in &closed_events {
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
            let mut base_live: BTreeSet<String> = BTreeSet::new();
            if let (Some(bind), Some(ty)) = (&sb.binding, &st_decl.payload) {
                let lfs = self.linear_fields_of_record(&ty.name);
                if !lfs.is_empty() {
                    for lf in lfs {
                        base_live.insert(format!("{}.{}", bind, lf));
                    }
                } else if self.is_type_ref_linear(ty) {
                    base_live.insert(bind.clone());
                }
            }

            for on in &sb.ons {
                let mut live = base_live.clone();
                // Handler is authorized to call `settle(...)` ONLY if every matched pattern is a `settles` reply!
                let can_settle = !on.patterns.is_empty()
                    && on.patterns.iter().all(|p| *self.reply_settles.get(&p.event_key).unwrap_or(&false));

                // If an event payload type is linear (directly or by propagation), add its binding to live obligations
                for pat in &on.patterns {
                    if let Some(ev_decl) = self.prog.events.iter().find(|e| e.tag == pat.event_key) {
                        if ev_decl.payload.as_ref().map(|t| self.is_type_ref_linear(t)).unwrap_or(false) {
                            if let Some(b) = &pat.binding {
                                live.insert(b.clone());
                            }
                        }
                    }
                }

                self.check_block(&on.body, Some(&sb.state_tag), sb.binding.as_deref(), can_settle, live);
            }
        }
    }

    fn check_block(
        &mut self,
        block: &Block,
        enclosing_state: Option<&str>,
        state_binding: Option<&str>,
        can_settle: bool,
        mut live: BTreeSet<String>,
    ) {
        let mut consumed: BTreeSet<String> = BTreeSet::new();

        for stmt in &block.stmts {
            match stmt {
                Stmt::Let { name, value, line } => {
                    let live_before = live.len();
                    self.check_expr_purity_and_linear(value, &mut live, &mut consumed, state_binding, *line);
                    // Track newly minted linear values (any `linear type` record lit) or moved linear values
                    let minted_linear = match value {
                        Expr::RecordLit { type_name, .. } => self.is_named_type_linear(type_name),
                        _ => false,
                    };
                    if minted_linear || live.len() < live_before {
                        live.insert(name.clone());
                    }
                }
                Stmt::Emit { external, op, args, line } => {
                    if !self.prog.machine.uses.contains(external) {
                        self.err("E0102", *line, format!("external `{}` is not listed in `machine ... uses ...`", external), None);
                    }
                    let key = format!("{}.{}", external, op);
                    if !matches!(self.ext_ops.get(&key), Some(ExternalOp::Emit { .. })) {
                        self.err("E0101", *line, format!("undeclared emit `{}`", key), None);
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
                    if !matches!(self.ext_ops.get(&key), Some(ExternalOp::Send { .. })) {
                        self.err("E0101", *line, format!("undeclared send `{}`", key), None);
                    }
                    let has_timeout = args.iter().any(|(l, _)| l.as_deref() == Some("timeout"));
                    if !has_timeout {
                        self.err("E0311", *line, format!("send `{}` requires an explicit `timeout:` argument", key), None);
                    }
                    for (_, a) in args {
                        self.check_expr_purity_and_linear(a, &mut live, &mut consumed, state_binding, *line);
                    }
                }
                Stmt::CancelAttempt { attempt_expr, line } => {
                    self.check_expr_purity_and_linear(attempt_expr, &mut live, &mut consumed, state_binding, *line);
                }
                Stmt::Settle { target, line } => {
                    let path = expr_path(target);
                    if !can_settle {
                        self.err(
                            "E0207",
                            *line,
                            format!(
                                "cannot call `settle({})` in this handler: only external `settles` replies (e.g. Done, Failed, Drained) may discharge a linear obligation",
                                path.as_deref().unwrap_or("<expr>")
                            ),
                            Some("move the linear handle into a durable `Draining` state and wait for the drain reply".into()),
                        );
                    }
                    if let Some(p) = path {
                        self.consume_linear(&p, *line, &mut live, &mut consumed);
                    } else {
                        self.err("E0204", *line, "`settle(...)` requires a linear variable or field path", None);
                    }
                }
            }
        }

        self.check_transition(&block.tail, enclosing_state, state_binding, can_settle, live, consumed);
    }

    fn check_transition(
        &mut self,
        tr: &Transition,
        enclosing_state: Option<&str>,
        state_binding: Option<&str>,
        can_settle: bool,
        mut live: BTreeSet<String>,
        mut consumed: BTreeSet<String>,
    ) {
        match tr {
            Transition::Enter { state_tag, payload, line } => {
                if !self.cur_states.contains_key(state_tag) {
                    self.err("E0604", *line, format!("unknown target state `{}` in `enter`", state_tag), None);
                }
                if let Some(e) = payload {
                    self.check_expr_purity_and_linear(e, &mut live, &mut consumed, state_binding, *line);
                }
                for leaked in &live {
                    self.err(
                        "E0204",
                        *line,
                        format!("linear obligation `{}` dropped without discharge before entering `{}`", leaked, state_tag),
                        Some(format!("move `{}` into a durable non-terminal state (e.g. `Draining`) or discharge it in an authorized settlement reply", leaked)),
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
                for leaked in &live {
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
                // Each branch independently starts from the exact same remaining `live` set
                self.check_block(then_block, enclosing_state, state_binding, can_settle, live.clone());
                self.check_block(else_block, enclosing_state, state_binding, can_settle, live);
            }
            Transition::Match { scrutinee, arms, line } => {
                self.check_expr_purity_and_linear(scrutinee, &mut live, &mut consumed, state_binding, *line);
                for arm in arms {
                    self.check_block(&arm.block, enclosing_state, state_binding, can_settle, live.clone());
                }
            }
        }
    }

    fn consume_linear(
        &mut self,
        path: &str,
        line: usize,
        live: &mut BTreeSet<String>,
        consumed: &mut BTreeSet<String>,
    ) {
        if live.remove(path) {
            consumed.insert(path.to_string());
        } else if consumed.contains(path) {
            self.err("E0205", line, format!("linear obligation `{}` used more than once", path), None);
        }
    }

    fn check_expr_purity_and_linear(
        &mut self,
        expr: &Expr,
        live: &mut BTreeSet<String>,
        consumed: &mut BTreeSet<String>,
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
                    let matching: Vec<String> = live.iter().filter(|k| k.starts_with(&prefix)).cloned().collect();
                    if !matching.is_empty() {
                        for m in matching {
                            self.consume_linear(&m, *line, live, consumed);
                        }
                        return;
                    }
                }
                if live.contains(name) || consumed.contains(name) {
                    self.consume_linear(name, *line, live, consumed);
                }
            }
            Expr::Field { base, field, line } => {
                // Exact path match (e.g. `r.child`): moves the linear field itself!
                if let Some(full) = expr_path(expr) {
                    if live.contains(&full) || consumed.contains(&full) {
                        self.consume_linear(&full, *line, live, consumed);
                        return;
                    }
                    // Reading a plain sub-field of a linear handle (e.g., `r.child.child_id`) borrows its ID without consuming the obligation!
                    if let Some(base_path) = expr_path(base) {
                        if live.contains(&base_path) {
                            let _ = field;
                            return;
                        }
                        if consumed.contains(&base_path) {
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
                if !matches!(self.ext_ops.get(&key), Some(ExternalOp::Send { .. })) {
                    self.err("E0101", *line, format!("undeclared send `{}`", key), None);
                }
                for (_, a) in args {
                    self.check_expr_purity_and_linear(a, live, consumed, state_binding, *line);
                }
            }
            Expr::IntLit(_, _) | Expr::StrLit(_, _) => {}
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
