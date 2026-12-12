use std::collections::{BTreeMap, BTreeSet};
use std::fmt::Write;
use crate::ast::*;

pub struct TlaOutput {
    pub tla: String,
    pub cfg: String,
}

#[derive(Debug, Clone)]
struct LeafTransition {
    guard: Option<String>,
    next_state: String,
    entered: bool,
    closes_linear: bool,
    sent_op: Option<String>,
    enum_updates: BTreeMap<String, String>,
}

/// Compiles a checked flat Bet 1 `Program` directly into a runnable TLA+ specification and `.cfg`
/// from the exact same AST that emits TypeScript — guaranteeing zero spec drift.
pub fn emit_tla(prog: &Program, source_filename: &str) -> TlaOutput {
    let machine = prog.machine.as_ref().expect("tla codegen requires a machine block");
    let cur_sv = prog
        .state_versions
        .iter()
        .find(|sv| sv.version == prog.version)
        .expect("checker guarantees current state version exists");

    let all_states: Vec<String> = cur_sv.states.iter().map(|s| s.tag.clone()).collect();
    let terminal_states: Vec<String> = cur_sv
        .states
        .iter()
        .filter(|s| s.is_terminal)
        .map(|s| s.tag.clone())
        .collect();
    let global_events: Vec<String> = prog.events.iter().map(|e| e.tag.clone()).collect();
    let global_event_set: BTreeSet<String> = global_events.iter().cloned().collect();

    // Collect all declared send op keys and which replies declare `closes ...`
    let mut send_ops: Vec<String> = Vec::new();
    let mut reply_closes: BTreeSet<String> = BTreeSet::new();
    let mut all_reply_keys: BTreeSet<String> = BTreeSet::new();
    for ext in &prog.externals {
        for op in &ext.ops {
            if let ExternalOp::Send { name, replies, .. } = op {
                let op_key = format!("{}.{}", ext.name, name);
                send_ops.push(op_key.clone());
                for r in replies {
                    let rkey = format!("{}::{}", op_key, r.tag);
                    all_reply_keys.insert(rkey.clone());
                    if r.closes_type.is_some() {
                        reply_closes.insert(rkey);
                    }
                }
            }
        }
    }

    // Collect all declared unit-variant user enums (e.g. DrainTarget = ToCancelled | ToTimedOut)
    let mut unit_enums: BTreeMap<String, Vec<String>> = BTreeMap::new();
    for td in &prog.types {
        if let TypeDecl::Enum { name, variants, .. } = td {
            if variants.iter().all(|v| matches!(v.payload, VariantPayload::Unit)) {
                unit_enums.insert(name.clone(), variants.iter().map(|v| v.tag.clone()).collect());
            }
        }
    }

    // Find every state field whose type is one of those unit enums (e.g. `target: DrainTarget`)
    let mut enum_slots: BTreeMap<String, Vec<String>> = BTreeMap::new(); // field_name -> enum variant tags
    let mut state_enum_fields: BTreeMap<String, BTreeSet<String>> = BTreeMap::new(); // state_tag -> field names
    for st in &cur_sv.states {
        if let VariantPayload::Fields(fs) = &st.payload {
            for f in fs {
                if let Some(variants) = unit_enums.get(&f.ty.name) {
                    enum_slots.insert(f.name.clone(), variants.clone());
                    state_enum_fields.entry(st.tag.clone()).or_default().insert(f.name.clone());
                }
            }
        }
    }

    // Collect all linear type names for checking whether `init` mints a linear handle
    let mut linear_types: BTreeSet<String> = BTreeSet::new();
    for td in &prog.types {
        match td {
            TypeDecl::Record { name, is_linear: true, .. }
            | TypeDecl::Enum { name, is_linear: true, .. } => {
                linear_types.insert(name.clone());
            }
            _ => {}
        }
    }

    // Track which states handle (`on`), defer (`defer`), or have timers
    let mut deferrable_events: BTreeSet<String> = BTreeSet::new();
    let mut state_handled_global: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
    let mut timer_events_by_state: BTreeMap<String, String> = BTreeMap::new();
    for sb in &machine.handlers {
        for (d, _) in &sb.defers {
            deferrable_events.insert(d.clone());
        }
        if let Some(t) = &sb.timer {
            timer_events_by_state.insert(sb.state_tag.clone(), t.event_name.clone());
        }
        let mut handled = BTreeSet::new();
        for on in &sb.ons {
            for p in &on.patterns {
                if global_event_set.contains(&p.event_key) {
                    handled.insert(p.event_key.clone());
                }
            }
        }
        state_handled_global.insert(sb.state_tag.clone(), handled);
    }

    // Build variable list
    let mut var_names: Vec<String> = vec![
        "state".into(),
        "linear_live".into(),
        "outbox".into(),
        "deferred".into(),
        "replay_pending".into(),
        "seen".into(),
        "past_safe_until".into(),
    ];
    let slot_fields: Vec<String> = enum_slots.keys().cloned().collect();
    for sf in &slot_fields {
        var_names.push(format!("slot_{}", sf));
    }

    let mut tla = String::new();
    let _ = writeln!(tla, "---- MODULE {} ----", prog.module_name);
    let _ = writeln!(tla, "\\* GENERATED by `gamma tla` from `{}` (v{}) — DO NOT HAND-EDIT.", source_filename, prog.version);
    let _ = writeln!(tla, "\\* Single-source formal model derived directly from the flat Bet 1 AST.\n");
    let _ = writeln!(tla, "EXTENDS FiniteSets\n");

    let _ = writeln!(tla, "VARIABLES");
    for (idx, v) in var_names.iter().enumerate() {
        let sep = if idx + 1 < var_names.len() { "," } else { "" };
        let _ = writeln!(tla, "  {}{}", v, sep);
    }
    let _ = writeln!(tla, "\nvars == <<{}>>\n", var_names.join(", "));

    let _ = writeln!(tla, "States == {{{}}}", quote_set(&all_states));
    let _ = writeln!(tla, "TerminalStates == {{{}}}", quote_set(&terminal_states));
    let _ = writeln!(tla, "GlobalEvents == {{{}}}", quote_set(&global_events));
    let mut outbox_domain = vec!["NONE".to_string()];
    outbox_domain.extend(send_ops.iter().cloned());
    let _ = writeln!(tla, "OutboxOps == {{{}}}", quote_set(&outbox_domain));
    let defer_vec: Vec<String> = deferrable_events.iter().cloned().collect();
    let _ = writeln!(tla, "DeferrableEvents == {{{}}}", quote_set(&defer_vec));
    for (sf, variants) in &enum_slots {
        let mut dom = vec!["NONE".to_string()];
        dom.extend(variants.iter().cloned());
        let _ = writeln!(tla, "Slot_{}_Values == {{{}}}", sf, quote_set(&dom));
    }
    let _ = writeln!(tla);

    // Per-state set of deferrable events that are actively handled (`on`, not `defer`/`ignore`)
    for st in &all_states {
        let active: Vec<String> = state_handled_global
            .get(st)
            .map(|h| h.intersection(&deferrable_events).cloned().collect())
            .unwrap_or_default();
        let _ = writeln!(tla, "ReplayableIn_{} == {{{}}}", st, quote_set(&active));
    }
    let _ = writeln!(tla);

    // TypeOK invariant
    let _ = writeln!(tla, "TypeOK ==");
    let _ = writeln!(tla, "  /\\ state \\in States");
    let _ = writeln!(tla, "  /\\ linear_live \\in BOOLEAN");
    let _ = writeln!(tla, "  /\\ outbox \\in OutboxOps");
    let _ = writeln!(tla, "  /\\ deferred \\subseteq DeferrableEvents");
    let _ = writeln!(tla, "  /\\ replay_pending \\in BOOLEAN");
    let _ = writeln!(tla, "  /\\ seen \\subseteq GlobalEvents");
    let _ = writeln!(tla, "  /\\ past_safe_until \\in BOOLEAN");
    for sf in &slot_fields {
        let _ = writeln!(tla, "  /\\ slot_{} \\in Slot_{}_Values", sf, sf);
    }
    let _ = writeln!(tla);

    // Init derived directly from `machine.init.body`
    let init_mints_linear = block_mints_linear(&machine.init.body, &linear_types);
    let init_leaves = collect_leaf_transitions(&machine.init.body, &enum_slots, None, false, None);
    let init_leaf = init_leaves.first().expect("init block must have a transition");
    let _ = writeln!(tla, "Init ==");
    let _ = writeln!(tla, "  /\\ state = \"{}\"", init_leaf.next_state);
    let _ = writeln!(
        tla,
        "  /\\ linear_live = {}",
        if init_mints_linear && !init_leaf.closes_linear { "TRUE" } else { "FALSE" }
    );
    let _ = writeln!(
        tla,
        "  /\\ outbox = \"{}\"",
        init_leaf.sent_op.as_deref().unwrap_or("NONE")
    );
    let _ = writeln!(tla, "  /\\ deferred = {{}}");
    let _ = writeln!(tla, "  /\\ replay_pending = FALSE");
    let _ = writeln!(tla, "  /\\ seen = {{}}");
    let _ = writeln!(tla, "  /\\ past_safe_until = FALSE");
    for sf in &slot_fields {
        let init_val = init_leaf.enum_updates.get(sf).map(|s| s.as_str()).unwrap_or("NONE");
        let _ = writeln!(tla, "  /\\ slot_{} = \"{}\"", sf, init_val);
    }
    let _ = writeln!(tla);

    // Collect all generated actions + fairness actions + event-keyed actions for trace validation
    let mut all_actions: Vec<String> = Vec::new();
    let mut fair_actions: Vec<String> = Vec::new();
    let mut actions_by_event: BTreeMap<String, Vec<String>> = BTreeMap::new();

    // Environment clock progress past `safe_until`
    let _ = writeln!(tla, "\\* Environment clock monotonically crossing `safe_until` cutoff");
    let _ = writeln!(tla, "ClockAdvancePastSafe ==");
    let _ = writeln!(tla, "  /\\ ~replay_pending");
    let _ = writeln!(tla, "  /\\ ~past_safe_until");
    let _ = writeln!(tla, "  /\\ state \\notin TerminalStates");
    let _ = writeln!(tla, "  /\\ past_safe_until' = TRUE");
    let mut unch_clock: Vec<String> = var_names.iter().filter(|v| v.as_str() != "past_safe_until").cloned().collect();
    let _ = writeln!(tla, "  /\\ UNCHANGED <<{}>>\n", unch_clock.join(", "));
    all_actions.push("ClockAdvancePastSafe".into());
    fair_actions.push("ClockAdvancePastSafe".into());
    unch_clock.clear();

    // Emit transitions for every non-terminal state block directly from AST
    for sb in &machine.handlers {
        let s_tag = &sb.state_tag;
        let has_timer = sb.timer.is_some();

        // 1. `defer` actions
        for (def_ev, _) in &sb.defers {
            let act = format!("Defer_{}_{}", s_tag, sanitize(def_ev));
            let _ = writeln!(tla, "{} ==", act);
            let _ = writeln!(tla, "  /\\ state = \"{}\"", s_tag);
            let _ = writeln!(tla, "  /\\ ~replay_pending");
            let _ = writeln!(tla, "  /\\ \"{}\" \\notin deferred", def_ev);
            let _ = writeln!(tla, "  /\\ deferred' = deferred \\cup {{\"{}\"}}", def_ev);
            let unch: Vec<&str> = var_names.iter().map(|s| s.as_str()).filter(|v| *v != "deferred").collect();
            let _ = writeln!(tla, "  /\\ UNCHANGED <<{}>>\n", unch.join(", "));
            all_actions.push(act.clone());
            actions_by_event.entry(def_ev.clone()).or_default().push(act);
        }

        // 2. `on` handler actions (flattened over `if` / `match` branches)
        for on in &sb.ons {
            let leaves = collect_leaf_transitions(&on.body, &enum_slots, None, false, None);
            for pat in &on.patterns {
                let ev_key = &pat.event_key;
                let is_global = global_event_set.contains(ev_key);
                let is_timer = timer_events_by_state.get(s_tag).map(|t| t == ev_key).unwrap_or(false);
                let is_reply = all_reply_keys.contains(ev_key);
                let reply_op = if is_reply {
                    ev_key.split("::").next().map(|s| s.to_string())
                } else {
                    None
                };
                let is_expired_reply = ev_key.ends_with("::Expired");
                let is_closing_reply = reply_closes.contains(ev_key);

                for (li, leaf) in leaves.iter().enumerate() {
                    let suffix = if leaves.len() > 1 { format!("_{}", li) } else { String::new() };
                    let act = format!("Step_{}_{}{}", s_tag, sanitize(ev_key), suffix);

                    emit_action(
                        &mut tla,
                        &act,
                        s_tag,
                        ev_key,
                        is_global,
                        false,
                        reply_op.as_deref(),
                        is_expired_reply,
                        leaf,
                        &slot_fields,
                        &state_enum_fields,
                    );
                    all_actions.push(act.clone());
                    actions_by_event.entry(ev_key.clone()).or_default().push(act.clone());

                    // Fairness assumptions matching contract:
                    // - State timers eventually fire (`A2_timer_progress`)
                    // - In timer-less states (like `Draining`), closing replies eventually succeed under retry (`A3_drain_progress`)
                    if is_timer || (!has_timer && is_closing_reply) {
                        fair_actions.push(act.clone());
                    }

                    // If this global event can be deferred in some state, also emit its immediate Replay action!
                    if is_global && deferrable_events.contains(ev_key) {
                        let ract = format!("Replay_{}_{}{}", s_tag, sanitize(ev_key), suffix);
                        emit_action(
                            &mut tla,
                            &ract,
                            s_tag,
                            ev_key,
                            true,
                            true,
                            None,
                            false,
                            leaf,
                            &slot_fields,
                            &state_enum_fields,
                        );
                        all_actions.push(ract.clone());
                        fair_actions.push(ract.clone());
                        actions_by_event.entry(ev_key.clone()).or_default().push(ract);
                    }
                }
            }
        }
    }

    // Explicit terminal stuttering so CHECK_DEADLOCK TRUE still catches genuine non-terminal deadlocks!
    let _ = writeln!(tla, "\\* Terminal states may stutter cleanly; non-terminal states with no enabled action fail deadlock check");
    let _ = writeln!(tla, "TerminalStutter ==");
    let _ = writeln!(tla, "  /\\ state \\in TerminalStates");
    let _ = writeln!(tla, "  /\\ UNCHANGED vars\n");
    all_actions.push("TerminalStutter".into());

    // Next relation
    let _ = writeln!(tla, "Next ==");
    for act in &all_actions {
        let _ = writeln!(tla, "  \\/ {}", act);
    }
    let _ = writeln!(tla);

    // Event-indexed relation for runtime SQLite trace validation (`B_impl \subseteq B_spec`)
    let _ = writeln!(tla, "\\* Exact event-step relation used by runtime trace validation (B_impl <= B_spec)");
    let _ = writeln!(tla, "StepForEvent(ev) ==");
    let _ = writeln!(tla, "  CASE ev = \"__clock_past_safe\" -> ClockAdvancePastSafe");
    for (ev_key, acts) in &actions_by_event {
        let disj = acts.join(" \\/ ");
        let _ = writeln!(tla, "    [] ev = \"{}\" -> ({})", ev_key, disj);
    }
    let _ = writeln!(tla, "    [] OTHER -> UNCHANGED vars\n");

    // Fairness & Spec
    let _ = writeln!(tla, "Fairness ==");
    if fair_actions.is_empty() {
        let _ = writeln!(tla, "  TRUE\n");
    } else {
        for fa in &fair_actions {
            let _ = writeln!(tla, "  /\\ WF_vars({})", fa);
        }
        let _ = writeln!(tla);
    }
    let _ = writeln!(tla, "Spec == Init /\\ [][Next]_vars /\\ Fairness\n");

    // Emit contract invariants & liveness properties directly from `prog.contract`
    let mut cfg_invariants: Vec<String> = vec!["TypeOK".into()];
    let mut cfg_properties: Vec<String> = Vec::new();
    if let Some(contract) = &prog.contract {
        let _ = writeln!(tla, "\\* --- Human-owned contract properties (from `contract {{ ... }}`) ---");
        for item in &contract.items {
            match item {
                ContractItem::Invariant { name, formula, .. } => {
                    let tname = format!("Inv_{}", name);
                    let _ = writeln!(tla, "{} == {}\n", tname, emit_formula(formula));
                    cfg_invariants.push(tname);
                }
                ContractItem::Liveness { name, formula, .. } => {
                    let tname = format!("Live_{}", name);
                    let _ = writeln!(tla, "{} == {}\n", tname, emit_formula(formula));
                    cfg_properties.push(tname);
                }
                ContractItem::Assumes { name, text, .. } => {
                    let _ = writeln!(tla, "\\* ASSUMES {}: {}", name, text);
                }
            }
        }
    }

    let _ = writeln!(tla, "====");

    // Build TLC `.cfg`
    let mut cfg = String::new();
    let _ = writeln!(cfg, "\\* GENERATED by `gamma tla` from `{}` — DO NOT HAND-EDIT.", source_filename);
    let _ = writeln!(cfg, "SPECIFICATION Spec");
    let _ = writeln!(cfg, "CHECK_DEADLOCK TRUE");
    for inv in &cfg_invariants {
        let _ = writeln!(cfg, "INVARIANT {}", inv);
    }
    for prop in &cfg_properties {
        let _ = writeln!(cfg, "PROPERTY {}", prop);
    }

    TlaOutput { tla, cfg }
}

#[allow(clippy::too_many_arguments)]
fn emit_action(
    out: &mut String,
    act_name: &str,
    from_state: &str,
    ev_key: &str,
    is_global: bool,
    is_replay: bool,
    reply_op: Option<&str>,
    is_expired_reply: bool,
    leaf: &LeafTransition,
    slot_fields: &[String],
    state_enum_fields: &BTreeMap<String, BTreeSet<String>>,
) {
    let _ = writeln!(out, "{} ==", act_name);
    let _ = writeln!(out, "  /\\ state = \"{}\"", from_state);
    if is_replay {
        let _ = writeln!(out, "  /\\ replay_pending");
        let _ = writeln!(out, "  /\\ \"{}\" \\in deferred", ev_key);
    } else {
        let _ = writeln!(out, "  /\\ ~replay_pending");
    }
    if let Some(op) = reply_op {
        let _ = writeln!(out, "  /\\ outbox = \"{}\"", op);
    }
    if is_expired_reply {
        let _ = writeln!(out, "  /\\ past_safe_until");
    }
    if let Some(g) = &leaf.guard {
        let _ = writeln!(out, "  /\\ {}", g);
    }

    let _ = writeln!(out, "  /\\ state' = \"{}\"", leaf.next_state);
    if leaf.closes_linear {
        let _ = writeln!(out, "  /\\ linear_live' = FALSE");
    } else {
        let _ = writeln!(out, "  /\\ UNCHANGED linear_live");
    }

    if let Some(op) = &leaf.sent_op {
        let _ = writeln!(out, "  /\\ outbox' = \"{}\"", op);
    } else if leaf.entered || reply_op.is_some() {
        let _ = writeln!(out, "  /\\ outbox' = \"NONE\"");
    } else {
        let _ = writeln!(out, "  /\\ UNCHANGED outbox");
    }

    if is_replay {
        let _ = writeln!(out, "  /\\ deferred' = deferred \\ {{\"{}\"}}", ev_key);
        let check_state = if leaf.entered { &leaf.next_state } else { from_state };
        let _ = writeln!(
            out,
            "  /\\ replay_pending' = (((deferred \\ {{\"{}\"}}) \\cap ReplayableIn_{}) /= {{}})",
            ev_key, check_state
        );
    } else {
        let _ = writeln!(out, "  /\\ UNCHANGED deferred");
        if leaf.entered {
            let _ = writeln!(
                out,
                "  /\\ replay_pending' = ((deferred \\cap ReplayableIn_{}) /= {{}})",
                leaf.next_state
            );
        } else {
            let _ = writeln!(out, "  /\\ replay_pending' = FALSE");
        }
    }

    if is_global {
        let _ = writeln!(out, "  /\\ seen' = seen \\cup {{\"{}\"}}", ev_key);
    } else {
        let _ = writeln!(out, "  /\\ UNCHANGED seen");
    }

    let _ = writeln!(out, "  /\\ UNCHANGED past_safe_until");

    for sf in slot_fields {
        if let Some(val) = leaf.enum_updates.get(sf) {
            let _ = writeln!(out, "  /\\ slot_{}' = \"{}\"", sf, val);
        } else if leaf.entered {
            let kept = state_enum_fields
                .get(&leaf.next_state)
                .map(|fs| fs.contains(sf))
                .unwrap_or(false);
            if kept {
                let _ = writeln!(out, "  /\\ UNCHANGED slot_{}", sf);
            } else {
                let _ = writeln!(out, "  /\\ slot_{}' = \"NONE\"", sf);
            }
        } else {
            let _ = writeln!(out, "  /\\ UNCHANGED slot_{}", sf);
        }
    }
    let _ = writeln!(out);
}

fn emit_formula(f: &Formula) -> String {
    match f {
        Formula::InState(st, _) => format!("(state = \"{}\")", st),
        Formula::IsTerminal(_) => "(state \\in TerminalStates)".into(),
        Formula::LinearLive(_) => "linear_live".into(),
        Formula::Seen(ev, _) => format!("(\"{}\" \\in seen)", ev),
        Formula::Not(inner, _) => format!("(~{})", emit_formula(inner)),
        Formula::And(a, b, _) => format!("({} /\\ {})", emit_formula(a), emit_formula(b)),
        Formula::Or(a, b, _) => format!("({} \\/ {})", emit_formula(a), emit_formula(b)),
        Formula::Implies(a, b, _) => format!("({} => {})", emit_formula(a), emit_formula(b)),
        Formula::LeadsTo(a, b, _) => format!("({} ~> {})", emit_formula(a), emit_formula(b)),
    }
}

fn block_mints_linear(block: &Block, linear_types: &BTreeSet<String>) -> bool {
    for stmt in &block.stmts {
        if let Stmt::Let { value: Expr::RecordLit { type_name, .. }, .. } = stmt {
            if linear_types.contains(type_name) {
                return true;
            }
        }
    }
    false
}

fn collect_leaf_transitions(
    block: &Block,
    enum_slots: &BTreeMap<String, Vec<String>>,
    inherited_guard: Option<String>,
    inherited_closes: bool,
    inherited_send: Option<String>,
) -> Vec<LeafTransition> {
    let mut closes = inherited_closes;
    let mut sent = inherited_send;
    for stmt in &block.stmts {
        match stmt {
            Stmt::Close { .. } => closes = true,
            Stmt::Send { external, op, .. } => sent = Some(format!("{}.{}", external, op)),
            _ => {}
        }
    }

    match &block.tail {
        Transition::Enter { state_tag, payload, .. } => {
            let enum_updates = extract_enum_updates(payload, enum_slots);
            vec![LeafTransition {
                guard: inherited_guard,
                next_state: state_tag.clone(),
                entered: true,
                closes_linear: closes,
                sent_op: sent,
                enum_updates,
            }]
        }
        Transition::Stay { state_tag, payload, .. } => {
            let enum_updates = extract_enum_updates(payload, enum_slots);
            vec![LeafTransition {
                guard: inherited_guard,
                next_state: state_tag.clone(),
                entered: false,
                closes_linear: closes,
                sent_op: sent,
                enum_updates,
            }]
        }
        Transition::If { cond, then_block, else_block, .. } => {
            let (then_g, else_g) = if expr_mentions_now(cond) {
                (
                    combine_guard(inherited_guard.clone(), "past_safe_until"),
                    combine_guard(inherited_guard, "~past_safe_until"),
                )
            } else {
                (inherited_guard.clone(), inherited_guard)
            };
            let mut out = collect_leaf_transitions(then_block, enum_slots, then_g, closes, sent.clone());
            out.extend(collect_leaf_transitions(else_block, enum_slots, else_g, closes, sent));
            out
        }
        Transition::Match { scrutinee, arms, .. } => {
            let slot_field = match scrutinee {
                Expr::Field { field, .. } if enum_slots.contains_key(field) => Some(field.clone()),
                _ => None,
            };
            let mut out = Vec::new();
            for arm in arms {
                let arm_guard = match &slot_field {
                    Some(sf) => combine_guard(inherited_guard.clone(), &format!("slot_{} = \"{}\"", sf, arm.tag)),
                    None => inherited_guard.clone(),
                };
                out.extend(collect_leaf_transitions(&arm.block, enum_slots, arm_guard, closes, sent.clone()));
            }
            out
        }
    }
}

fn extract_enum_updates(payload: &TransitionPayload, enum_slots: &BTreeMap<String, Vec<String>>) -> BTreeMap<String, String> {
    let mut updates = BTreeMap::new();
    let check_fields = |fs: &[(String, Expr)], out: &mut BTreeMap<String, String>| {
        for (k, v) in fs {
            if enum_slots.contains_key(k) {
                if let Expr::Variant { tag, .. } = v {
                    out.insert(k.clone(), tag.clone());
                }
            }
        }
    };
    match payload {
        TransitionPayload::Fields(fs) => check_fields(fs, &mut updates),
        TransitionPayload::Expr(e) => match e.as_ref() {
            Expr::RecordLit { fields, .. } => check_fields(fields, &mut updates),
            Expr::RecordWith { updates: up, .. } => check_fields(up, &mut updates),
            _ => {}
        },
        TransitionPayload::Unit => {}
    }
    updates
}

fn expr_mentions_now(expr: &Expr) -> bool {
    match expr {
        Expr::Ident { name, .. } => name == "now",
        Expr::BinOp { lhs, rhs, .. } => expr_mentions_now(lhs) || expr_mentions_now(rhs),
        Expr::Field { base, .. } => expr_mentions_now(base),
        _ => false,
    }
}

fn combine_guard(existing: Option<String>, added: &str) -> Option<String> {
    match existing {
        None => Some(added.to_string()),
        Some(prev) => Some(format!("({} /\\ {})", prev, added)),
    }
}

fn quote_set(items: &[String]) -> String {
    items.iter().map(|s| format!("\"{}\"", s)).collect::<Vec<_>>().join(", ")
}

fn sanitize(s: &str) -> String {
    s.chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '_' })
        .collect()
}
