mod history;
mod outbox;
mod timers;

use std::collections::{BTreeMap, BTreeSet};
use std::fmt::Write;
use crate::ast::*;
use crate::projection::Tag;
use crate::decision::{Decision, Exit, Module, Step};

use crate::checker::Diagnostic;

pub const MAX_DEFERRED: usize = 2;

#[derive(Debug, Clone)]
pub struct Location {
    pub event: String,
    pub line: usize,
}

pub struct TlaOutput {
    pub tla: String,
    pub cfg: String,
    pub witnesses: BTreeMap<String, String>,
    pub locations: BTreeMap<String, Location>,
    pub fair_actions: Vec<String>,
    pub routes: Vec<Route>,
}

/// All branch alternatives, before guards and reply enabling conditions.
/// Used only as an upper bound on how often the client may send.
pub struct Route {
    pub from: Option<String>,
    pub events: Vec<String>,
    pub to: String,
    pub line: usize,
    pub sends: Vec<String>,
}

impl Route {
    fn new(from: Option<&str>, patterns: &[EventPattern], leaf: &LeafTransition) -> Self {
        Self {
            from: from.map(str::to_owned),
            events: patterns.iter().map(|p| p.event_key.clone()).collect(),
            to: leaf.next_state.clone(),
            line: leaf.line,
            sends: leaf.sent_ops.clone(),
        }
    }
}

#[derive(Debug, Clone)]
struct LeafTransition {
    line: usize,
    guard: Option<String>,
    next_state: String,
    entered: bool,
    facts: PathFacts,
    sent_ops: Vec<String>,
    enum_updates: BTreeMap<String, Tag>,
    /// For `Option<Linear>` fields: field_name -> Some(true) for Some(...), Some(false) for None.
    opt_lin_updates: BTreeMap<String, bool>,
}

/// Projects the checked decision tree into a finite TLA+ specification.
/// Pure expressions outside the modeled fragment require a separate coverage check.
///
/// Automatically selects:
/// - Single-op mode (`outbox \in OutboxOps`, scalar `linear_live`) for single-send / single-linear machines.
/// - Multi-send / multi-linear mode (`outbox \subseteq OutboxOps`, per-slot `lin_<field> \in BOOLEAN`)
///   when a machine issues multiple concurrent `send`s in one transition or tracks `Option<Linear>` fields.
pub fn emit_tla(module: &Module, source_filename: &str) -> Result<TlaOutput, Vec<Diagnostic>> {
    // Preserve the original static checks even when a caller uses this API directly.
    if !module.model_errors.is_empty() {
        return Err(module.model_errors.clone());
    }
    let mut errors = Vec::new();
    let mut locations = BTreeMap::new();
    let source_filename = source_filename.replace(['\n', '\r'], " ");
    let prog = module.program;
    let machine = module.machine.as_ref().expect("tla codegen requires a machine block");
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

    // `closes` tells us what a reply permits, never that it will arrive.
    let mut send_ops: Vec<String> = Vec::new();
    let mut remote_ops = BTreeSet::new();
    let mut all_reply_keys: BTreeSet<String> = BTreeSet::new();
    for ext in &prog.externals {
        for op in &ext.ops {
            if let ExternalOp::Send { name, replies, local, .. } = op {
                let op_key = format!("{}.{}", ext.name, name);
                send_ops.push(op_key.clone());
                if !local { remote_ops.insert(op_key.clone()); }
                for r in replies {
                    all_reply_keys.insert(format!("{}::{}", op_key, r.tag));
                }
            }
        }
    }

    let mut timers = timers::Timers::collect(machine, &mut errors);
    // Keep lifetime facts only for reply and timer tags named by a property.
    let mut memory = history::History::default();
    for item in prog.contract.iter().flat_map(|c| &c.items) {
        if let ContractItem::Invariant { formula, .. } | ContractItem::Liveness { formula, .. } |
            ContractItem::Witness { formula, .. } = item {
            memory.collect(formula);
        }
    }
    memory.lifetime.retain(|key| all_reply_keys.contains(key) || timers.named(key));
    let observed = &memory.lifetime;

    let user_enums = crate::projection::enums(prog);

    // Collect all linear type names (across imported + current modules)
    let linear_types = crate::projection::linear_types(prog);

    // Find every state field whose type is a user enum (`slot_<field>`) or `Option<Linear>` (`lin_<field>`)
    let mut enum_slots: BTreeMap<String, Vec<String>> = BTreeMap::new();
    let mut opt_lin_slots: BTreeSet<String> = BTreeSet::new();

    for st in &cur_sv.states {
        if let VariantPayload::Fields(fs) = &st.payload {
            for f in fs {
                if let Some(variants) = user_enums.get(&f.ty.name) {
                    let domain = enum_slots.entry(f.name.clone()).or_default();
                    for tag in variants {
                        if !domain.contains(tag) { domain.push(tag.clone()); }
                    }
                }
                if crate::projection::optional_linear(&f.ty, &linear_types) {
                    opt_lin_slots.insert(f.name.clone());
                }
            }
        }
    }

    let opt_lin_list: Vec<String> = opt_lin_slots.iter().cloned().collect();
    let init_leaves = collect_leaf_transitions(&machine.initial, &enum_slots, &opt_lin_slots, None, PathFacts::default(), Vec::new());
    if init_leaves.len() != 1 {
        errors.push(Diagnostic {
            code: "E0803", line: machine.decl.init.line,
            message: "unverified branching initialization would omit possible initial states".into(),
            help: Some("Expose the choice in a handler after a single initial commit.".into()),
        });
    }
    let mut outbox = outbox::Outbox::default();
    let mut routes = Vec::new();
    for leaf in &init_leaves {
        routes.push(Route::new(None, &[], leaf));
        outbox.record(leaf, &[], &mut errors);
    }
    // Learn the cutoff from actual safe_until arguments, keyed by the persisted
    // payload type. Reconciling and RetryWait can share one payment record.
    let payload_key = |tag: &str| {
        let st = cur_sv.states.iter().find(|s| s.tag == tag);
        match st.map(|s| &s.payload) {
            Some(VariantPayload::Single(ty)) => format!("type:{}", ty.name),
            _ => format!("state:{}", tag),
        }
    };
    // A transport deadline bounds one attempt. A prompt answer can cancel
    // it and start a fresh attempt forever. Only require *some* answer for
    // a remote operation, never a particular outcome by default.
    let mut renewals = BTreeSet::new();
    let mut deadlines = BTreeSet::new();
    let mut max_sends_per_leaf = init_leaves.iter().map(|l| l.sent_ops.len()).max().unwrap_or(0);
    for state in &machine.states {
        let sb = state.source;
        for on in &state.reactions {
            let ls = collect_leaf_transitions(&on.body, &enum_slots, &opt_lin_slots, None, PathFacts::new(&sb.binding), Vec::new());
            for l in &ls {
                routes.push(Route::new(Some(&sb.state_tag), on.patterns, l));
                outbox.record(l, on.patterns, &mut errors);
                timers.record(&sb.state_tag, on.patterns, l);
                if l.next_state == sb.state_tag {
                    for op in &l.sent_ops {
                        if remote_ops.contains(op) && on.patterns.iter().any(|p|
                            p.event_key.split_once("::").is_some_and(|(source, _)| source == op)) {
                            renewals.insert(op.clone());
                        }
                    }
                }
                for field in &l.facts.sent_deadlines {
                    deadlines.insert((payload_key(&sb.state_tag), field.clone()));
                }
                if l.sent_ops.len() > max_sends_per_leaf {
                    max_sends_per_leaf = l.sent_ops.len();
                }
            }
        }
    }
    outbox.check(&mut errors);
    if !errors.is_empty() {
        return Err(errors);
    }
    // One clock bit cannot distinguish independent deadlines. Leave unrelated
    // comparisons nondeterministic instead of conflating them.
    let cutoff_for = |state: &str| {
        deadlines.iter().next()
            .filter(|(key, _)| deadlines.len() == 1 && key == &payload_key(state))
            .map(|(_, field)| field.clone())
    };
    let multi_outbox = max_sends_per_leaf > 1 || !opt_lin_list.is_empty();
    let multi_linear = !opt_lin_list.is_empty();

    // Track which states handle (`on`), defer (`defer`), or have timers
    let mut deferrable_events: BTreeSet<String> = BTreeSet::new();
    let mut state_handled_global: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
    for state in &machine.states {
        let sb = state.source;
        for (d, _) in &sb.defers {
            deferrable_events.insert(d.clone());
        }
        let mut handled: BTreeSet<String> = sb.ignores.iter().map(|(ev, _)| ev.clone()).collect();
        for on in &state.reactions {
            for p in on.patterns {
                if global_event_set.contains(&p.event_key) {
                    handled.insert(p.event_key.clone());
                }
            }
        }
        state_handled_global.insert(sb.state_tag.clone(), handled);
    }

    // Build TLA+ variable list
    let mut var_names: Vec<String> = vec!["state".into()];
    if multi_linear {
        for lf in &opt_lin_list {
            var_names.push(format!("lin_{}", lf));
        }
    } else {
        var_names.push("linear_live".into());
    }
    var_names.extend([
        "outbox".into(),
        "deferred".into(),
        "replay_pending".into(),
        "seen".into(),
        "past_safe_until".into(),
    ]);
    if timers.tracked() { var_names.push("timerTurn".into()); }
    if memory.active() { var_names.push("recent".into()); }
    if !renewals.is_empty() { var_names.push("retryTurns".into()); }
    let slot_fields: Vec<String> = enum_slots.keys().cloned().collect();
    for sf in &slot_fields {
        var_names.push(format!("slot_{}", sf));
    }

    let mut tla = String::new();
    let _ = writeln!(tla, "---- MODULE {} ----", prog.module_name);
    let _ = writeln!(tla, "\\* GENERATED by `gamma tla` from `{}` (v{}) — DO NOT HAND-EDIT.", source_filename, prog.version);
    let _ = writeln!(tla, "\\* Single-source formal model derived directly from the flat Bet 1 AST.\n");
    let _ = writeln!(tla, "EXTENDS FiniteSets, Naturals, Sequences\n");

    let _ = writeln!(tla, "VARIABLES");
    for (idx, v) in var_names.iter().enumerate() {
        let sep = if idx + 1 < var_names.len() { "," } else { "" };
        let _ = writeln!(tla, "  {}{}", v, sep);
    }
    let _ = writeln!(tla, "\nvars == <<{}>>\n", var_names.join(", "));

    if multi_linear {
        let disj: Vec<String> = opt_lin_list.iter().map(|lf| format!("lin_{}", lf)).collect();
        let _ = writeln!(tla, "linear_live == ({})\n", disj.join(" \\/ "));
    }

    let _ = writeln!(tla, "States == {{{}}}", quote_set(&all_states));
    let _ = writeln!(tla, "TerminalStates == {{{}}}", quote_set(&terminal_states));
    let _ = writeln!(tla, "GlobalEvents == {{{}}}", quote_set(&global_events));
    if memory.active() {
        let _ = writeln!(tla, "RecentFacts == {{{}}}", memory.domain());
    }
    if !renewals.is_empty() {
        let keys = renewals.iter().cloned().collect::<Vec<_>>();
        let _ = writeln!(tla, "\\* Per-operation bit makes a same-state retry visible to weak fairness.");
        let _ = writeln!(tla, "Renewable == {{{}}}", quote_set(&keys));
    }
    let mut seen_domain = vec!["GlobalEvents"];
    let (replies, firings): (Vec<_>, Vec<_>) =
        observed.iter().cloned().partition(|key| all_reply_keys.contains(key));
    for (name, keys) in [("ObservedReplies", replies), ("ObservedTimers", firings)] {
        if !keys.is_empty() {
            let _ = writeln!(tla, "{name} == {{{}}}", quote_set(&keys));
            seen_domain.push(name);
        }
    }
    if multi_outbox {
        let _ = writeln!(tla, "OutboxOps == {{{}}}", quote_set(&send_ops));
    } else {
        let mut outbox_domain = vec!["NONE".to_string()];
        outbox_domain.extend(send_ops.iter().cloned());
        let _ = writeln!(tla, "OutboxOps == {{{}}}", quote_set(&outbox_domain));
    }
    let defer_vec: Vec<String> = deferrable_events.iter().cloned().collect();
    let _ = writeln!(tla, "DeferrableEvents == {{{}}}", quote_set(&defer_vec));
    let _ = writeln!(tla, "\\* Bound event count for TLC only. The SQLite inbox is unbounded.");
    let _ = writeln!(tla, "MaxDeferred == {MAX_DEFERRED}");
    tla.push_str(r#"Eligible(q, events) == {i \in DOMAIN q : q[i] \in events}
FirstReady(q, events) ==
  LET ready == Eligible(q, events)
  IN CHOOSE i \in ready : \A j \in ready : i <= j
RemoveAt(q, i) == SubSeq(q, 1, i - 1) \o SubSeq(q, i + 1, Len(q))
"#);
    for (sf, variants) in &enum_slots {
        let mut dom = vec!["NONE".to_string()];
        dom.extend(variants.iter().cloned());
        let _ = writeln!(tla, "Slot_{}_Values == {{{}}}", sf, quote_set(&dom));
    }
    let _ = writeln!(tla);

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
    if multi_linear {
        for lf in &opt_lin_list {
            let _ = writeln!(tla, "  /\\ lin_{} \\in BOOLEAN", lf);
        }
    } else {
        let _ = writeln!(tla, "  /\\ linear_live \\in BOOLEAN");
    }
    if multi_outbox {
        let _ = writeln!(tla, "  /\\ outbox \\subseteq OutboxOps");
    } else {
        let _ = writeln!(tla, "  /\\ outbox \\in OutboxOps");
    }
    let _ = writeln!(tla, "  /\\ deferred \\in Seq(DeferrableEvents) /\\ Len(deferred) <= MaxDeferred");
    let _ = writeln!(tla, "  /\\ replay_pending \\in BOOLEAN");
    if timers.tracked() {
        let _ = writeln!(tla, "  /\\ timerTurn \\in 0..2");
    }
    if memory.active() {
        let _ = writeln!(tla, "  /\\ recent \\subseteq RecentFacts");
    }
    if !renewals.is_empty() {
        let _ = writeln!(tla, "  /\\ retryTurns \\subseteq Renewable");
    }
    let domain = if seen_domain.len() == 1 { "GlobalEvents".into() }
        else { format!("({})", seen_domain.join(" \\cup ")) };
    let _ = writeln!(tla, "  /\\ seen \\subseteq {domain}");
    let _ = writeln!(tla, "  /\\ past_safe_until \\in BOOLEAN");
    for sf in &slot_fields {
        let _ = writeln!(tla, "  /\\ slot_{} \\in Slot_{}_Values", sf, sf);
    }
    let _ = writeln!(tla);

    // Init derived directly from `machine.init.body`
    let init_mints_linear = block_mints_linear(&machine.initial, &linear_types);
    let init_leaf = init_leaves.first().expect("init block must have a transition");
    locations.insert("Init".to_owned(), Location { event: "init".into(), line: init_leaf.line });
    let _ = writeln!(tla, "Init ==");
    let _ = writeln!(tla, "  /\\ state = \"{}\"", init_leaf.next_state);
    if multi_linear {
        for lf in &opt_lin_list {
            let is_live = init_leaf.opt_lin_updates.get(lf).copied().unwrap_or(false);
            let _ = writeln!(tla, "  /\\ lin_{} = {}", lf, if is_live { "TRUE" } else { "FALSE" });
        }
    } else {
        let _ = writeln!(
            tla,
            "  /\\ linear_live = {}",
            if init_mints_linear && !init_leaf.facts.any_close { "TRUE" } else { "FALSE" }
        );
    }
    if multi_outbox {
        let _ = writeln!(tla, "  /\\ outbox = {{{}}}", quote_set(&init_leaf.sent_ops));
    } else {
        let _ = writeln!(
            tla,
            "  /\\ outbox = \"{}\"",
            init_leaf.sent_ops.last().map(|s| s.as_str()).unwrap_or("NONE")
        );
    }
    let _ = writeln!(tla, "  /\\ deferred = <<>>");
    let _ = writeln!(tla, "  /\\ replay_pending = FALSE");
    timers.init(&mut tla, &init_leaf.next_state);
    let _ = writeln!(tla, "  /\\ seen = {{}}");
    if memory.active() {
        let _ = writeln!(tla, "  /\\ recent = {{}}");
    }
    if !renewals.is_empty() {
        let _ = writeln!(tla, "  /\\ retryTurns = {{}}");
    }
    let _ = writeln!(tla, "  /\\ past_safe_until = FALSE");
    for sf in &slot_fields {
        let init_val = match init_leaf.enum_updates.get(sf) {
            Some(Tag::Literal(tag)) => tag.as_str(),
            Some(Tag::Saved(_)) => unreachable!("init has no saved state"),
            None => "NONE",
        };
        let _ = writeln!(tla, "  /\\ slot_{} = \"{}\"", sf, init_val);
    }
    let _ = writeln!(tla);

    let mut all_actions: Vec<String> = Vec::new();
    let mut fair_actions: Vec<String> = Vec::new();
    let fair_calls: BTreeSet<_> = prog.contract.iter().flat_map(|c| &c.items).filter_map(|item| match item {
        ContractItem::FairCall { operation, .. } => Some(operation),
        _ => None,
    }).collect();
    let mut actions_by_event: BTreeMap<String, Vec<String>> = BTreeMap::new();

    // Environment clock progress past `safe_until`
    let _ = writeln!(tla, "\\* Environment clock monotonically crossing `safe_until` cutoff");
    let _ = writeln!(tla, "ClockAdvancePastSafe ==");
    let _ = writeln!(tla, "  /\\ ~replay_pending");
    let _ = writeln!(tla, "  /\\ ~past_safe_until");
    let _ = writeln!(tla, "  /\\ state \\notin TerminalStates");
    if deadlines.len() == 1 {
        let active: Vec<_> = all_states.iter().filter(|tag| cutoff_for(tag).is_some()).cloned().collect();
        let _ = writeln!(tla, "  /\\ state \\in {{{}}}", quote_set(&active));
    }
    let _ = writeln!(tla, "  /\\ past_safe_until' = TRUE");
    let unch_clock: Vec<String> = var_names.iter().filter(|v| v.as_str() != "past_safe_until").cloned().collect();
    let _ = writeln!(tla, "  /\\ UNCHANGED <<{}>>\n", unch_clock.join(", "));
    all_actions.push("ClockAdvancePastSafe".into());
    fair_actions.push("ClockAdvancePastSafe".into());

    // Project non-terminal decisions to model actions
    for state in &machine.states {
        let sb = state.source;
        let s_tag = &sb.state_tag;
        let has_timer = sb.timer.is_some();

        // 1. `defer` actions
        for (def_ev, line) in &sb.defers {
            let act = format!("Defer_{}_{}", s_tag, sanitize(def_ev));
            locations.insert(act.clone(), Location { event: def_ev.clone(), line: *line });
            let _ = writeln!(tla, "{} ==", act);
            let _ = writeln!(tla, "  /\\ state = \"{}\"", s_tag);
            let _ = writeln!(tla, "  /\\ ~replay_pending");
            let _ = writeln!(tla, "  /\\ Len(deferred) < MaxDeferred");
            let _ = writeln!(tla, "  /\\ deferred' = Append(deferred, \"{}\")", def_ev);
            let unch: Vec<&str> = var_names.iter().map(|s| s.as_str()).filter(|v| *v != "deferred").collect();
            let _ = writeln!(tla, "  /\\ UNCHANGED <<{}>>\n", unch.join(", "));
            all_actions.push(act.clone());
            actions_by_event.entry(def_ev.clone()).or_default().push(act);
        }

        let mut deliveries: BTreeMap<String, Vec<String>> = BTreeMap::new();
        for (ev, line) in &sb.ignores {
            // A valid reply retires its attempt before the handler runs.
            // Even ignore has an effect, but it does not set history bits.
            if let Some((op, tag)) = ev.split_once("::") {
                // Only tasks await a local call, with a generated reply handler.
                // An unrelated machine cannot receive that reply.
                if !remote_ops.contains(op) { continue; }
                let act = format!("IgnoreReply_{}_{}", s_tag, sanitize(ev));
                locations.insert(act.clone(), Location { event: ev.clone(), line: *line });
                let stay = LeafTransition {
                    line: *line, guard: None, next_state: s_tag.clone(), entered: false,
                    facts: PathFacts::default(), sent_ops: vec![],
                    enum_updates: BTreeMap::new(), opt_lin_updates: BTreeMap::new(),
                };
                emit_action(
                    &mut tla, &act, s_tag, ev, Delivery::Ignored, &memory, &timers,
                    &renewals, Some(op), tag == "Expired", multi_outbox, multi_linear,
                    &stay, &opt_lin_list, &slot_fields,
                );
                all_actions.push(act.clone());
                if !has_timer {
                    deliveries.entry(op.into()).or_default().push(act.clone());
                }
                actions_by_event.entry(ev.clone()).or_default().push(act);
                continue;
            }
            if timers.owns(s_tag, ev) {
                // The store retires an ignored timer too. No handled-event bit is set.
                let act = format!("IgnoreTimer_{}_{}", s_tag, sanitize(ev));
                locations.insert(act.clone(), Location { event: ev.clone(), line: *line });
                let _ = writeln!(tla, "{} ==\n  /\\ state = \"{}\"", act, s_tag);
                let _ = writeln!(tla, "  /\\ ~replay_pending /\\ timerTurn # 0 /\\ timerTurn' = 0");
                let unch: Vec<_> = var_names.iter().map(String::as_str).filter(|v| *v != "timerTurn").collect();
                let _ = writeln!(tla, "  /\\ UNCHANGED <<{}>>\n", unch.join(", "));
                all_actions.push(act.clone());
                timers.fairness(s_tag, act.clone(), &mut fair_actions);
                actions_by_event.entry(ev.clone()).or_default().push(act);
                continue;
            }
            if !deferrable_events.contains(ev) {
                continue;
            }
            let act = format!("ReplayIgnore_{}_{}", s_tag, sanitize(ev));
            locations.insert(act.clone(), Location { event: ev.clone(), line: *line });
            let _ = writeln!(tla, "{} ==\n  /\\ state = \"{}\"", act, s_tag);
            emit_replay_guard(&mut tla, s_tag, ev);
            emit_dequeue(&mut tla, s_tag, s_tag);
            let unch: Vec<_> = var_names.iter().map(String::as_str)
                .filter(|v| !matches!(*v, "deferred" | "replay_pending")).collect();
            let _ = writeln!(tla, "  /\\ UNCHANGED <<{}>>\n", unch.join(", "));
            all_actions.push(act.clone());
            fair_actions.push(act.clone());
            actions_by_event.entry(ev.clone()).or_default().push(act);
        }

        // 2. `on` handler actions (flattened over `if` / `match` branches)
        for on in &state.reactions {
            let mut facts = PathFacts::new(&sb.binding);
            facts.cutoff = cutoff_for(s_tag);
            let leaves = collect_leaf_transitions(&on.body, &enum_slots, &opt_lin_slots, None, facts, Vec::new());
            for pat in on.patterns {
                let ev_key = &pat.event_key;
                let is_global = global_event_set.contains(ev_key);
                let is_timer = timers.owns(s_tag, ev_key);
                // Entry cancels the previous state's timer. A foreign handler
                // cannot receive that delivery. Deferred timers block export.
                if timers.named(ev_key) && !is_timer { continue; }
                let is_reply = all_reply_keys.contains(ev_key);
                let reply_op = if is_reply {
                    ev_key.split("::").next().map(|s| s.to_string())
                } else {
                    None
                };
                let is_expired_reply = ev_key.ends_with("::Expired");

                let mut steps = Vec::new();
                let mut replays = Vec::new();
                for (li, leaf) in leaves.iter().enumerate() {
                    let suffix = if leaves.len() > 1 { format!("_{}", li) } else { String::new() };
                    let act = format!("Step_{}_{}{}", s_tag, sanitize(ev_key), suffix);

                    let location = Location { event: ev_key.clone(), line: leaf.line };
                    locations.insert(act.clone(), location.clone());
                    emit_action(
                        &mut tla,
                        &act,
                        s_tag,
                        ev_key,
                        Delivery::Input { remember: is_global || observed.contains(ev_key) },
                        &memory,
                        &timers,
                        &renewals,
                        reply_op.as_deref(),
                        is_expired_reply,
                        multi_outbox,
                        multi_linear,
                        leaf,
                        &opt_lin_list,
                        &slot_fields,
                    );
                    all_actions.push(act.clone());
                    actions_by_event.entry(ev_key.clone()).or_default().push(act.clone());

                    steps.push(act);

                    if is_global && deferrable_events.contains(ev_key) {
                        let ract = format!("Replay_{}_{}{}", s_tag, sanitize(ev_key), suffix);
                        locations.insert(ract.clone(), location);
                        emit_action(
                            &mut tla,
                            &ract,
                            s_tag,
                            ev_key,
                            Delivery::Replay,
                            &memory,
                            &timers,
                            &renewals,
                            None,
                            false,
                            multi_outbox,
                            multi_linear,
                            leaf,
                            &opt_lin_list,
                            &slot_fields,
                        );
                        all_actions.push(ract.clone());
                        replays.push(ract.clone());
                        actions_by_event.entry(ev_key.clone()).or_default().push(ract);
                    }
                }
                // Fairness is about delivery of an event, never the choice of a
                // handler branch. Keep post-cutoff timeout progress independent
                // of whether the source inspects the clock.
                let fair_local = reply_op.as_ref().is_some_and(|op| fair_calls.contains(op));
                if is_timer {
                    timers.fairness(s_tag, steps.join(" \\/ "), &mut fair_actions);
                } else if fair_local || fair_calls.contains(ev_key) {
                    fair_actions.push(steps.join(" \\/ "));
                }
                if let Some(op) = &reply_op {
                    if !has_timer && remote_ops.contains(op) {
                        deliveries.entry(op.clone()).or_default().extend(steps);
                    }
                }
                if !replays.is_empty() {
                    fair_actions.push(replays.join(" \\/ "));
                }
            }
        }
        for answers in deliveries.into_values() {
            fair_actions.push(answers.join(" \\/ "));
        }
    }

    let _ = writeln!(tla, "\\* Terminal states may stutter cleanly; non-terminal states with no enabled action fail deadlock check");
    let _ = writeln!(tla, "TerminalStutter ==");
    let _ = writeln!(tla, "  /\\ state \\in TerminalStates");
    let _ = writeln!(tla, "  /\\ UNCHANGED vars\n");
    all_actions.push("TerminalStutter".into());

    let _ = writeln!(tla, "Next ==");
    for act in &all_actions {
        let _ = writeln!(tla, "  \\/ {}", act);
    }
    let _ = writeln!(tla);

    let _ = writeln!(tla, "\\* Exact event-step relation used by runtime trace validation (B_impl <= B_spec)");
    let _ = writeln!(tla, "StepForEvent(ev) ==");
    let _ = writeln!(tla, "  CASE ev = \"__clock_past_safe\" -> ClockAdvancePastSafe");
    for (ev_key, acts) in &actions_by_event {
        let disj = acts.join(" \\/ ");
        let _ = writeln!(tla, "    [] ev = \"{}\" -> ({})", ev_key, disj);
    }
    let _ = writeln!(tla, "    [] OTHER -> UNCHANGED vars\n");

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

    let mut cfg_invariants: Vec<String> = vec!["TypeOK".into()];
    let mut cfg_properties: Vec<String> = Vec::new();
    let mut witnesses = BTreeMap::new();
    if let Some(contract) = &prog.contract {
        let _ = writeln!(tla, "\\* --- Human-owned contract properties (from `contract {{ ... }}`) ---");
        for item in &contract.items {
            match item {
                ContractItem::Invariant { name, formula, .. } => {
                    let tname = format!("Inv_{}", name);
                    let _ = writeln!(tla, "{} == {}\n", tname, emit_formula(formula, multi_outbox));
                    cfg_invariants.push(tname);
                }
                ContractItem::Witness { name, formula, .. } => {
                    let key = format!("Reach_{name}");
                    let _ = writeln!(tla, "Never_{key} == ~({})\n", emit_formula(formula, multi_outbox));
                    let cfg = format!("SPECIFICATION Spec\nCHECK_DEADLOCK TRUE\nINVARIANT Never_{key}\n");
                    witnesses.insert(key, cfg);
                }
                ContractItem::Liveness { name, formula, .. } => {
                    let tname = format!("Live_{}", name);
                    let _ = writeln!(tla, "{} == {}\n", tname, emit_formula(formula, multi_outbox));
                    cfg_properties.push(tname);
                }
                ContractItem::FairCall { operation, .. } => {
                    let kind = if operation.contains("::") { "remote reply" } else { "local reply to" };
                    let _ = writeln!(tla, "\\* ASSUMES weak fairness for the {kind} {operation}");
                }
                ContractItem::Enforce(rule) => {
                    let _ = writeln!(tla, "\\* Runtime only (outside this model): {} on {}", rule.name, rule.target());
                }
                ContractItem::Assumes { name, text, .. } => {
                    let _ = writeln!(tla, "\\* ASSUMES {}: {}", name, text.replace(['\r', '\n'], " "));
                }
            }
        }
    }

    let _ = writeln!(tla, "====");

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

    for key in witnesses.keys() {
        let _ = writeln!(cfg, "\\* {key} requires a separate reachability run. Use gamma verify.");
    }
    Ok(TlaOutput { tla, cfg, witnesses, locations, fair_actions, routes })
}

// A still-deferred item keeps its position but does not block later eligible items.
fn emit_replay_guard(out: &mut String, state: &str, event: &str) {
    let _ = writeln!(out, "  /\\ replay_pending");
    let _ = writeln!(out, "  /\\ deferred[FirstReady(deferred, ReplayableIn_{})] = \"{}\"", state, event);
}

fn emit_dequeue(out: &mut String, from: &str, to: &str) {
    let _ = writeln!(out, "  /\\ deferred' = RemoveAt(deferred, FirstReady(deferred, ReplayableIn_{}))", from);
    let _ = writeln!(out, "  /\\ replay_pending' = (Eligible(deferred', ReplayableIn_{}) /= {{}})", to);
}

enum Delivery {
    Input { remember: bool },
    Replay,
    Ignored,
}

#[allow(clippy::too_many_arguments)]
fn emit_action(
    out: &mut String,
    act_name: &str,
    from_state: &str,
    ev_key: &str,
    delivery: Delivery,
    memory: &history::History,
    timers: &timers::Timers,
    renewals: &BTreeSet<String>,
    reply_op: Option<&str>,
    is_expired_reply: bool,
    multi_outbox: bool,
    multi_linear: bool,
    leaf: &LeafTransition,
    opt_lin_list: &[String],
    slot_fields: &[String],
) {
    let _ = writeln!(out, "{} ==", act_name);
    let _ = writeln!(out, "  /\\ state = \"{}\"", from_state);
    if matches!(delivery, Delivery::Replay) {
        emit_replay_guard(out, from_state, ev_key);
    } else {
        let _ = writeln!(out, "  /\\ ~replay_pending");
    }
    if let Some(op) = reply_op {
        if multi_outbox {
            let _ = writeln!(out, "  /\\ \"{}\" \\in outbox", op);
        } else {
            let _ = writeln!(out, "  /\\ outbox = \"{}\"", op);
        }
    }
    if is_expired_reply {
        let _ = writeln!(out, "  /\\ past_safe_until");
    }
    if let Some(g) = &leaf.guard {
        let _ = writeln!(out, "  /\\ {}", g);
    }

    let _ = writeln!(out, "  /\\ state' = \"{}\"", leaf.next_state);
    if multi_linear {
        for lf in opt_lin_list {
            // A new Some installs an obligation. Neither writing None nor leaving
            // the state is evidence that the old obligation was discharged.
            if leaf.opt_lin_updates.get(lf) == Some(&true) {
                let _ = writeln!(out, "  /\\ lin_{}' = TRUE", lf);
            } else if leaf.facts.closed.contains(lf) {
                let _ = writeln!(out, "  /\\ lin_{}' = FALSE", lf);
            } else {
                let _ = writeln!(out, "  /\\ UNCHANGED lin_{}", lf);
            }
        }
    } else if leaf.facts.any_close {
        let _ = writeln!(out, "  /\\ linear_live' = FALSE");
    } else {
        let _ = writeln!(out, "  /\\ UNCHANGED linear_live");
    }

    if multi_outbox {
        let sent_set = format!("{{{}}}", quote_set(&leaf.sent_ops));
        if leaf.entered {
            let _ = writeln!(out, "  /\\ outbox' = {}", sent_set);
        } else {
            match (reply_op, leaf.sent_ops.is_empty()) {
                (Some(op), true) => {
                    let _ = writeln!(out, "  /\\ outbox' = outbox \\ {{\"{}\"}}", op);
                }
                (Some(op), false) => {
                    let _ = writeln!(out, "  /\\ outbox' = (outbox \\ {{\"{}\"}}) \\cup {}", op, sent_set);
                }
                (None, true) => {
                    let _ = writeln!(out, "  /\\ UNCHANGED outbox");
                }
                (None, false) => {
                    let _ = writeln!(out, "  /\\ outbox' = outbox \\cup {}", sent_set);
                }
            }
        }
    } else if let Some(op) = leaf.sent_ops.last() {
        let _ = writeln!(out, "  /\\ outbox' = \"{}\"", op);
    } else if leaf.entered || reply_op.is_some() {
        let _ = writeln!(out, "  /\\ outbox' = \"NONE\"");
    } else {
        let _ = writeln!(out, "  /\\ UNCHANGED outbox");
    }

    if matches!(delivery, Delivery::Replay) {
        emit_dequeue(out, from_state, &leaf.next_state);
    } else {
        let _ = writeln!(out, "  /\\ UNCHANGED deferred");
        if leaf.entered {
            let _ = writeln!(
                out,
                "  /\\ replay_pending' = (Eligible(deferred, ReplayableIn_{}) /= {{}})",
                leaf.next_state
            );
        } else {
            let _ = writeln!(out, "  /\\ replay_pending' = FALSE");
        }
    }

    if !renewals.is_empty() {
        // WF_vars(A) counts only changes to vars. A handler can replace
        // the request without changing the abstract state or its operation.
        // Toggle its own bit, never a sibling's. No attempt number is stored.
        match reply_op.filter(|op| renewals.contains(*op)) {
            Some(op) if leaf.next_state == from_state && leaf.sent_ops.iter().any(|s| s == op) => {
                let _ = writeln!(out, "  /\\ retryTurns' = IF \"{op}\" \\in retryTurns");
                let _ = writeln!(out, "       THEN retryTurns \\ {{\"{op}\"}} ELSE retryTurns \\cup {{\"{op}\"}}");
            }
            Some(op) => { let _ = writeln!(out, "  /\\ retryTurns' = retryTurns \\ {{\"{op}\"}}"); }
            None => { let _ = writeln!(out, "  /\\ UNCHANGED retryTurns"); }
        }
    }

    timers.step(out, from_state, ev_key, leaf);
    if matches!(delivery, Delivery::Ignored) {
        if memory.active() {
            let _ = writeln!(out, "  /\\ UNCHANGED recent");
        }
    } else {
        memory.update(out, ev_key);
    }
    if matches!(delivery, Delivery::Replay | Delivery::Input { remember: true }) {
        let _ = writeln!(out, "  /\\ seen' = seen \\cup {{\"{}\"}}", ev_key);
    } else {
        let _ = writeln!(out, "  /\\ UNCHANGED seen");
    }

    let _ = writeln!(out, "  /\\ UNCHANGED past_safe_until");

    for sf in slot_fields {
        match leaf.enum_updates.get(sf) {
            Some(Tag::Literal(val)) => { let _ = writeln!(out, "  /\\ slot_{}' = \"{}\"", sf, val); }
            Some(Tag::Saved(src)) if sf != src => { let _ = writeln!(out, "  /\\ slot_{}' = slot_{}", sf, src); }
            None if leaf.entered => { let _ = writeln!(out, "  /\\ slot_{}' = \"NONE\"", sf); }
            _ => { let _ = writeln!(out, "  /\\ UNCHANGED slot_{}", sf); }
        }
    }
    let _ = writeln!(out);
}

fn emit_formula(f: &Formula, multi_outbox: bool) -> String {
    let emit = |child: &Formula| emit_formula(child, multi_outbox);
    match f {
        Formula::InState(st, _) => format!("(state = \"{}\")", st),
        Formula::IsTerminal(_) => "(state \\in TerminalStates)".into(),
        Formula::LinearLive(_) => "linear_live".into(),
        Formula::Holds(state, key, _) => format!("((state = \"{state}\") /\\ lin_{key})"),
        Formula::Pending(ext, op, _) if multi_outbox => format!("(\"{ext}.{op}\" \\in outbox)"),
        Formula::Pending(ext, op, _) => format!("(outbox = \"{ext}.{op}\")"),
        Formula::Seen(ev, _) => format!("(\"{}\" \\in seen)", ev),
        Formula::SeenSince(ev, reset, _) => format!("(\"{}\" \\in recent)", history::label(ev, reset)),
        Formula::Not(inner, _) => format!("(~{})", emit(inner)),
        Formula::And(a, b, _) => format!("({} /\\ {})", emit(a), emit(b)),
        Formula::Or(a, b, _) => format!("({} \\/ {})", emit(a), emit(b)),
        Formula::Implies(a, b, _) => format!("({} => {})", emit(a), emit(b)),
        Formula::LeadsTo(a, b, _) => format!("({} ~> {})", emit(a), emit(b)),
    }
}

fn block_mints_linear(block: &Decision, linear_types: &BTreeSet<String>) -> bool {
    for stmt in &block.steps {
        if let Step::Let { value: Expr::RecordLit { type_name, .. }, .. } = stmt {
            if linear_types.contains(type_name) {
                return true;
            }
        }
    }
    false
}

// Values relevant to the one-clock abstraction. Anything outside this fragment
// leaves both branches possible, including strict > and inclusive <= on now.
#[derive(Clone, Debug, PartialEq)]
enum ClockValue {
    Now,
    Field(String),
    Expired(bool),
    Unknown,
}

// Follow the origin of a handle through a state field, Some(binding) and
// local moves. A close on one parallel branch must never clear its sibling.
#[derive(Clone, Debug, Default)]
struct PathFacts {
    state: Option<String>,
    origins: BTreeMap<String, String>,
    aliases: BTreeMap<String, ClockValue>,
    sent_deadlines: BTreeSet<String>,
    cutoff: Option<String>,
    closed: BTreeSet<String>,
    any_close: bool,
    cancelled_at: Option<usize>,
}

impl PathFacts {
    fn new(state: &Option<String>) -> Self {
        Self { state: state.clone(), ..Self::default() }
    }

    fn clock(&self, expr: &Expr) -> ClockValue {
        use ClockValue::*;
        match expr {
            Expr::Ident { name, .. } if name == "now" => Now,
            Expr::Ident { name, .. } => self.aliases.get(name).cloned().unwrap_or(Unknown),
            Expr::Field { base, field, .. }
                if matches!(base.as_ref(), Expr::Ident { name, .. } if self.state.as_ref() == Some(name)) =>
                Field(field.clone()),
            Expr::UnaryOp { op, expr, .. } if op == "!" => match self.clock(expr) {
                Expired(polarity) => Expired(!polarity),
                _ => Unknown,
            },
            Expr::BinOp { op, lhs, rhs, .. } => match (self.clock(lhs), op.as_str(), self.clock(rhs)) {
                (Now, ">=", Field(f)) | (Field(f), "<=", Now) if Some(&f) == self.cutoff.as_ref() => Expired(true),
                (Now, "<", Field(f)) | (Field(f), ">", Now) if Some(&f) == self.cutoff.as_ref() => Expired(false),
                _ => Unknown,
            },
            _ => Unknown,
        }
    }

    fn origin(&self, expr: &Expr, slots: &BTreeSet<String>) -> Option<String> {
        match expr {
            Expr::Ident { name, .. } => self.origins.get(name).cloned(),
            Expr::Field { base, field, .. } if slots.contains(field)
                && matches!(base.as_ref(), Expr::Ident { name, .. } if self.state.as_ref() == Some(name)) =>
                Some(field.clone()),
            _ => None,
        }
    }
}

fn collect_stmt_paths(
    stmts: &[Step],
    enum_slots: &BTreeMap<String, Vec<String>>,
    opt_lin_slots: &BTreeSet<String>,
    mut paths: Vec<(Option<String>, PathFacts, Vec<String>)>,
) -> Vec<(Option<String>, PathFacts, Vec<String>)> {
    for stmt in stmts {
        match stmt {
            Step::Let { name, value, .. } => {
                for (_, flow, _) in &mut paths {
                    flow.aliases.insert((*name).to_owned(), flow.clock(value));
                    if let Some(slot) = flow.origin(value, opt_lin_slots) {
                        flow.origins.insert((*name).to_owned(), slot);
                    } else {
                        flow.origins.remove(*name);
                    }
                }
            }
            Step::Cancel { line, .. } => {
                for (_, flow, _) in &mut paths {
                    flow.cancelled_at = Some(*line);
                }
            }
            Step::Close { target, .. } => {
                for (_, flow, _) in &mut paths {
                    flow.any_close = true;
                    if let Some(slot) = flow.origin(target, opt_lin_slots) {
                        flow.closed.insert(slot);
                    }
                }
            }
            Step::Send { key, args, .. } => {
                for (_, flow, sends) in &mut paths {
                    for arg in args {
                        if arg.param.name == "safe_until" {
                            if let ClockValue::Field(field) = flow.clock(arg.value) {
                                flow.sent_deadlines.insert(field);
                            }
                        }
                    }
                    sends.push(key.clone());
                }
            }
            Step::Borrow { tag, scrutinee, yes: then_stmts, no: else_stmts, .. } => {

                let enum_field = match scrutinee {
                    Expr::Field { field, .. } if enum_slots.contains_key(field) => Some(field.clone()),
                    _ => None,
                };
                let mut next_paths = Vec::new();
                for (guard, flow, sends) in paths {
                    let opt_lin_field = flow.origin(scrutinee, opt_lin_slots);
                    let (then_g, else_g) = if let Some(lf) = &opt_lin_field {
                        match *tag {
                            "Some" => (
                                combine_guard(guard.clone(), &format!("lin_{}", lf)),
                                combine_guard(guard, &format!("~lin_{}", lf)),
                            ),
                            "None" => (
                                combine_guard(guard.clone(), &format!("~lin_{}", lf)),
                                combine_guard(guard, &format!("lin_{}", lf)),
                            ),
                            _ => (guard.clone(), guard),
                        }
                    } else if let Some(sf) = &enum_field {
                        (
                            combine_guard(guard.clone(), &format!("slot_{} = \"{}\"", sf, tag)),
                            combine_guard(guard, &format!("slot_{} /= \"{}\"", sf, tag)),
                        )
                    } else {
                        (guard.clone(), guard)
                    };
                    let then_out = collect_stmt_paths(then_stmts, enum_slots, opt_lin_slots, vec![(then_g, flow.clone(), sends.clone())]);
                    let else_out = collect_stmt_paths(else_stmts, enum_slots, opt_lin_slots, vec![(else_g, flow, sends)]);
                    next_paths.extend(then_out);
                    next_paths.extend(else_out);
                }
                paths = next_paths;
            }
            _ => {}
        }
    }
    paths
}

fn collect_leaf_transitions(
    block: &Decision,
    enum_slots: &BTreeMap<String, Vec<String>>,
    opt_lin_slots: &BTreeSet<String>,
    inherited_guard: Option<String>,
    inherited_flow: PathFacts,
    inherited_sends: Vec<String>,
) -> Vec<LeafTransition> {
    let paths = collect_stmt_paths(
        &block.steps,
        enum_slots,
        opt_lin_slots,
        vec![(inherited_guard, inherited_flow, inherited_sends)],
    );

    let mut out = Vec::new();
    for (path_guard, flow, sends) in paths {
        match &block.exit {
            Exit::Commit { target, obligations, entered, tags, line, .. } => {
                out.push(LeafTransition {
                    line: *line,
                    guard: path_guard,
                    next_state: target.tag.clone(),
                    entered: *entered,
                    facts: flow,
                    sent_ops: sends,
                    enum_updates: tags.clone(),
                    opt_lin_updates: obligations.clone(),
                });
            }
            Exit::Branch { cond, yes: then_block, no: else_block } => {
                let (then_g, else_g) = if let ClockValue::Expired(polarity) = flow.clock(cond) {
                    let past = combine_guard(path_guard.clone(), "past_safe_until");
                    let future = combine_guard(path_guard, "~past_safe_until");
                    if polarity { (past, future) } else { (future, past) }
                } else {
                    (path_guard.clone(), path_guard)
                };
                out.extend(collect_leaf_transitions(then_block, enum_slots, opt_lin_slots, then_g, flow.clone(), sends.clone()));
                out.extend(collect_leaf_transitions(else_block, enum_slots, opt_lin_slots, else_g, flow, sends));
            }
            Exit::Case { scrutinee, arms, .. } => {
                let enum_field = match scrutinee {
                    Expr::Field { field, .. } if enum_slots.contains_key(field) => Some(field.clone()),
                    _ => None,
                };
                let opt_lin_field = flow.origin(scrutinee, opt_lin_slots);
                for arm in arms {
                    let arm_guard = if let Some(sf) = &enum_field {
                        combine_guard(path_guard.clone(), &format!("slot_{} = \"{}\"", sf, arm.tag))
                    } else if let Some(lf) = &opt_lin_field {
                        match arm.tag {
                            "Some" => combine_guard(path_guard.clone(), &format!("lin_{}", lf)),
                            "None" => combine_guard(path_guard.clone(), &format!("~lin_{}", lf)),
                            _ => path_guard.clone(),
                        }
                    } else {
                        path_guard.clone()
                    };
                    let mut arm_flow = flow.clone();
                    if let Some(binding) = &arm.binding {
                        arm_flow.aliases.remove(*binding);
                    }
                    if let ("Some", Some(binding), Some(slot)) = (arm.tag, &arm.binding, &opt_lin_field) {
                        arm_flow.origins.insert((*binding).to_owned(), slot.clone());
                    }
                    out.extend(collect_leaf_transitions(&arm.body, enum_slots, opt_lin_slots, arm_guard, arm_flow, sends.clone()));
                }
            }
        }
    }
    out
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
