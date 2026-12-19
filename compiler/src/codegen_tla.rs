mod attempts;
mod batch;
pub(crate) mod booleans;
mod clock;
mod counts;
mod helpers;
mod history;
pub(crate) mod numbers;
mod outbox;
mod paths;
pub(crate) mod payloads;
pub(crate) use paths::Guard;
use paths::PathFacts;
mod relation;
mod replies;
pub(crate) mod reply_inputs;
mod resources;
pub(crate) use resources::inventory as resource_inventory;
mod timers;
mod values;
pub(crate) mod views;
use values::Bindings;

use std::collections::{BTreeMap, BTreeSet};
use std::fmt::Write;
use crate::ast::*;
use crate::projection::Tag;
use crate::decision::Module;

use crate::checker::Diagnostic;

pub const MAX_DEFERRED: usize = 2;
pub const MAX_DEFERRED_TIMERS: usize = 2;

/// Source choices behind one handler action. Several observed actions can
/// descend from the same choice, including branches on a single line.
#[derive(Debug, Clone)]
pub struct Choice {
    pub from: String,
    pub to: String,
    pub decisions: Vec<usize>,
    pub result: Vec<usize>,
}

#[derive(Debug, Clone)]
pub struct Location {
    pub choice: Option<Choice>,
    pub event: String,
    pub reply_inputs: reply_inputs::Assignment,
    pub line: usize,
}

pub struct TlaOutput {
    pub batch_capacity: Option<usize>,
    pub tla: String,
    pub cfg: String,
    pub witnesses: BTreeMap<String, String>,
    pub locations: BTreeMap<String, Location>,
    pub fair_actions: Vec<String>,
    pub routes: Vec<Route>,
    pub clock: clock::Clock,
    pub timer_turns: bool,
    pub deferred_timers: bool,
    pub counts: counts::Counts,
    pub numbers: numbers::Numbers,
    pub booleans: booleans::Booleans,
    pub resources: resources::Resources,
    pub slots: Vec<String>,
    pub renewals: BTreeSet<String>,
    pub views: views::Views,
    pub flags: BTreeMap<String, String>,
    pub reply_inputs: reply_inputs::Inputs,
}

/// All branch alternatives, before guards and reply enabling conditions.
/// Used to bound sends and to cross-check the updates in the rendered relation.
#[derive(Debug)]
pub struct Route {
    // Match starts before and after adding observers by actual branch
    // decisions, even when several project to the same initial state.
    pub initial_choice: Option<(Vec<usize>, Vec<usize>)>,
    pub from: Option<String>,
    pub events: Vec<String>,
    pub to: String,
    pub entered: bool,
    pub line: usize,
    pub sends: Vec<String>,
    pub fields: numbers::Fields,
    pub deadlines: BTreeMap<String, (numbers::Update, usize)>,
    pub guards: Vec<Guard>,
    pub optional: BTreeMap<String, bool>,
    pub tags: BTreeMap<String, Tag>,
    pub closed: BTreeSet<String>,
    pub reply_inputs: reply_inputs::Assignment,
}

impl Route {
    fn new(from: Option<&str>, patterns: &[EventPattern], leaf: &LeafTransition) -> Self {
        Self {
            initial_choice: from.is_none().then(|| (leaf.facts.decisions.clone(), leaf.facts.result.clone())),
            from: from.map(str::to_owned),
            events: patterns.iter().map(|p| p.event_key.clone()).collect(),
            to: leaf.next_state.clone(),
            entered: leaf.entered,
            line: leaf.line,
            sends: leaf.sent_ops.clone(),
            fields: leaf.facts.fields.clone(),
            deadlines: leaf.facts.sent_deadlines.clone(),
            guards: leaf.facts.guards.clone(),
            optional: leaf.opt_lin_updates.clone(),
            tags: leaf.enum_updates.clone(),
            closed: leaf.facts.closed.clone(),
            reply_inputs: leaf.facts.reply_inputs.clone(),
        }
    }
}

#[derive(Debug, Clone)]
struct LeafTransition {
    line: usize,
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
    projected(module, source_filename, false, false)
}

pub(crate) fn projected(module: &Module, source_filename: &str, automatic: bool, allow_batch: bool) -> Result<TlaOutput, Vec<Diagnostic>> {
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

    let mut timers = timers::Timers::collect(machine);
    let deferred_timers = !timers.deferring_states.is_empty();
    // Keep lifetime facts only for reply and timer tags named by a property.
    let mut memory = history::History::default();
    for item in prog.contract.iter().flat_map(|c| &c.items) {
        if let ContractItem::Invariant { formula, .. } | ContractItem::Liveness { formula, .. } |
            ContractItem::Witness { formula, .. } = item {
            memory.collect(formula);
        }
    }
    memory.replies.check()?;
    memory.lifetime.retain(|key| all_reply_keys.contains(key) || timers.named(key));
    let observed = &memory.lifetime;

    let user_enums = crate::projection::enums(prog);

    // Collect all linear type names (across imported + current modules)
    let linear_types = crate::projection::linear_types(prog);

    // Find every state field whose type is a user enum (`slot_<field>`) or `Option<Linear>` (`lin_<field>`)
    let mut enum_slots: BTreeMap<String, Vec<String>> = BTreeMap::new();
    let mut slot_states: BTreeMap<String, Vec<String>> = BTreeMap::new();
    let resources = resources::Resources::collect(prog, cur_sv, &linear_types, &mut errors);

    for st in &cur_sv.states {
        if let VariantPayload::Fields(fs) = &st.payload {
            for f in fs {
                if let Some(variants) = user_enums.get(&f.ty.name) {
                    if automatic {
                        slot_states.entry(format!("slot_{}", f.name)).or_default().push(st.tag.clone());
                    }
                    let domain = enum_slots.entry(f.name.clone()).or_default();
                    for tag in variants {
                        if !domain.contains(tag) { domain.push(tag.clone()); }
                    }
                }
            }
        }
    }

    if automatic {
        debug_assert!(prog.contract.is_none());
        memory.views = views::automatic(prog);
    }
    let views = views::read(prog, &memory.views, &user_enums, &mut enum_slots, automatic.then_some(machine))?;
    let mut initial = Bindings::initial(prog);
    initial.payloads = std::rc::Rc::new(payloads::Payloads::new(prog, cur_sv, &enum_slots));
    let reaction = |state: &StateBlock, patterns: &[EventPattern]| PathFacts {
        vars: initial.reaction(prog, state, patterns, cur_sv, &user_enums, &linear_types),
        ..PathFacts::default()
    };
    memory.replies.inputs = reply_inputs::infer(prog, machine, reaction, &views::Views::default())?;
    if automatic && views.slot.is_some() {
        // Observing a result must never displace an existing input.
        memory.replies.add_views(reply_inputs::infer(prog, machine, reaction, &views)?);
    }
    memory.replies.add_history();
    let mut init_leaves = paths::collect(
        &machine.initial,
        PathFacts {
            vars: initial.clone(),
            ..PathFacts::default()
        },
        &views,
    )?;
    if init_leaves.is_empty() {
        return Err(vec![Diagnostic {
            code: "E0803", line: machine.decl.init.line,
            message: "initializer has no projected decision".into(), help: None,
        }]);
    }
    let mut outbox = outbox::Outbox::default();
    for leaf in &init_leaves {
        outbox.record(leaf, &[], &mut errors);
    }
    let mut groups = vec![];
    // A transport deadline bounds one attempt. A prompt answer can cancel
    // it and start a fresh attempt forever. Only require *some* answer for
    // a remote operation, never a particular outcome by default.
    let mut attempts = attempts::Attempts::default();
    for state in &machine.states {
        let sb = state.source;
        let mut handlers = vec![];
        for (on, patterns) in state.reactions.iter().flat_map(|on|
            memory.replies.groups(on.patterns).into_iter().map(move |patterns| (on, patterns))) {
            let mut ls = Vec::new();
            for facts in memory.replies.cases(patterns, reaction(sb, patterns)) {
                ls.extend(paths::collect(&on.body, facts, &views)?);
            }
            for l in &ls {
                for guard in &l.facts.guards {
                    if let Guard::Number(test, _) = guard { memory.numbers.collect(test); }
                }
                outbox.record(l, patterns, &mut errors);
                resources.check_moves(&sb.state_tag, l, &mut errors);
                timers.record(&sb.state_tag, patterns, l);
                attempts.record(sb, patterns, l, &remote_ops);
            }
            handlers.push((patterns, ls));
        }
        groups.push((sb, handlers));
    }
    let payload_states = initial
        .payloads
        .select(&mut init_leaves, &mut groups, &mut enum_slots);
    // All alternatives contribute to the slot capacity. Analyze clocks
    // first so the route table carries the final projection of each guard.
    let clock = clock::Clock::analyze(cur_sv, &init_leaves, &mut groups);
    let mut routes: Vec<_> = init_leaves.iter().map(|leaf| Route::new(None, &[], leaf)).collect();
    for (sb, handlers) in &groups {
        for (patterns, leaves) in handlers {
            routes.extend(leaves.iter().map(|leaf| Route::new(Some(&sb.state_tag), patterns, leaf)));
        }
    }
    let batch_capacity = if automatic && allow_batch { batch::capacity(prog, &routes) } else { None };
    if batch_capacity.is_none() {
        outbox.check(&mut errors);
        memory.copies = outbox::Copies::collect(prog, &routes, &mut errors);
    }
    if !errors.is_empty() {
        return Err(errors);
    }
    let renewals = &attempts.turns;
    memory.booleans.collect(&groups);
    for item in prog.contract.iter().flat_map(|c| &c.items) {
        if let ContractItem::FairCall { operation, line } = item {
            clock.check_fair(operation, *line)?;
        }
    }
    let max_sends_per_leaf = routes.iter().map(|r| r.sends.len()).max().unwrap_or(0);
    let multi_outbox = max_sends_per_leaf > 1 || !resources.slots.is_empty();

    // Track which states handle (`on`), defer (`defer`), or have timers
    let mut deferrable_events: BTreeSet<String> = BTreeSet::new();
    let mut replayable_inputs: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
    for state in &machine.states {
        let sb = state.source;
        for (d, _) in &sb.defers {
            deferrable_events.insert(d.clone());
        }
        let mut handled: BTreeSet<String> = timers.ignored(sb).iter().map(|(ev, _)| ev.clone()).collect();
        for on in &state.reactions {
            for p in on.patterns {
                if global_event_set.contains(&p.event_key) || timers.deferrable(&p.event_key) {
                    handled.insert(p.event_key.clone());
                }
            }
        }
        replayable_inputs.insert(sb.state_tag.clone(), handled);
    }

    // Build TLA+ variable list
    let mut var_names: Vec<String> = vec!["state".into()];
    var_names.extend(resources.names());
    var_names.extend([
        "outbox".into(),
        "deferred".into(),
        "replay_pending".into(),
        "seen".into(),
    ]);
    if batch_capacity.is_some() { var_names.push("batchAction".into()); }
    if clock.field.is_some() { var_names.push("past_safe_until".into()); }
    if timers.tracked() { var_names.push("timerTurn".into()); }
    if clock.turns { var_names.push("cutoffTurn".into()); }
    if memory.active() { var_names.push("recent".into()); }
    var_names.extend(memory.counts.counters().map(|(_,name,_)| name));
    var_names.extend(memory.booleans.variables());
    var_names.extend(memory.numbers.caps.keys().map(|f| format!("num_{f}")));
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

    memory.numbers.definitions(&mut tla);
    memory.booleans.definitions(&mut tla);
    let _ = writeln!(tla, "VARIABLES");
    for (idx, v) in var_names.iter().enumerate() {
        let sep = if idx + 1 < var_names.len() { "," } else { "" };
        let _ = writeln!(tla, "  {}{}", v, sep);
    }
    let _ = writeln!(tla, "\nvars == <<{}>>\n", var_names.join(", "));

    resources.define(&mut tla);
    let _ = writeln!(tla, "States == {{{}}}", quote_set(&all_states));
    let _ = writeln!(tla, "TerminalStates == {{{}}}", quote_set(&terminal_states));
    let _ = writeln!(tla, "GlobalEvents == {{{}}}", quote_set(&global_events));
    if automatic {
        // Field names can recur with unrelated meanings in other states.
        // Record the active states without adding any history to the graph.
        for (tag, fields) in &resources.optional {
            for field in fields {
                slot_states.entry(format!("lin_{field}")).or_default().push(tag.clone());
            }
        }
        if !payload_states.is_empty() {
            let owners: Vec<_> = payload_states.into_iter().collect();
            let _ = writeln!(
                tla,
                "\\* Saved slot slot_{} in {{{}}} as payload",
                initial.payloads.slot,
                quote_set(&owners)
            );
        }
        for (slot, tags) in slot_states {
            let _ = writeln!(tla, "\\* Saved slot {slot} in {{{}}}", quote_set(&tags));
        }
        for (path, answers) in &views.answers {
            let tags: Vec<_> = answers.keys().cloned().collect();
            let _ = writeln!(tla, "\\* Public path {} in {{{}}}", path.label(), quote_set(&tags));
        }
    }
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
    for (name, keys) in [("ObservedReplies", replies), ("ObservedTimers", firings), ("ObservedFlags", memory.replies.domain())] {
        if !keys.is_empty() {
            let _ = writeln!(tla, "{name} == {{{}}}", quote_set(&keys));
            seen_domain.push(name);
        }
    }
    if multi_outbox {
        let _ = writeln!(tla, "OutboxOps == {{{}}}", quote_set(&memory.copies.domain(&send_ops)));
    } else {
        let mut outbox_domain = vec!["NONE".to_string()];
        outbox_domain.extend(send_ops.iter().cloned());
        let _ = writeln!(tla, "OutboxOps == {{{}}}", quote_set(&outbox_domain));
    }
    let defer_vec: Vec<String> = deferrable_events.iter().cloned().collect();
    let _ = writeln!(tla, "DeferrableEvents == {{{}}}", quote_set(&defer_vec));
    let _ = writeln!(tla, "\\* Bound event count for TLC only. The SQLite inbox is unbounded.");
    if deferred_timers {
        // One FIFO, with independent budgets. A caller filling its two
        // slots must not make an autonomous timer disappear from Next.
        let _ = writeln!(tla, "MaxDeferredCallers == {MAX_DEFERRED}");
        let _ = writeln!(tla, "MaxDeferredTimers == {MAX_DEFERRED_TIMERS}");
        let _ = writeln!(tla, "MaxDeferred == MaxDeferredCallers + MaxDeferredTimers");
        let _ = writeln!(tla, "QueuedTimers(q) == Cardinality({{i \\in DOMAIN q : q[i] \\notin GlobalEvents}})");
        let _ = writeln!(tla, "QueuedCallers(q) == Len(q) - QueuedTimers(q)");
        let owners: Vec<_> = timers.deferring_states.iter().cloned().collect();
        let _ = writeln!(tla, "DeferredTimerCapacity ==");
        let _ = writeln!(tla, "  (state \\in {{{}}} /\\ timerTurn # 0 /\\ ~replay_pending)", quote_set(&owners));
        let _ = writeln!(tla, "    => QueuedTimers(deferred) < MaxDeferredTimers");
    } else {
        let _ = writeln!(tla, "MaxDeferred == {MAX_DEFERRED}");
    }
    tla.push_str(r#"Eligible(q, events) == {i \in DOMAIN q : q[i] \in events}
FirstReady(q, events) ==
  LET ready == Eligible(q, events)
  IN CHOOSE i \in ready : \A j \in ready : i <= j
RemoveAt(q, i) == SubSeq(q, 1, i - 1) \o SubSeq(q, i + 1, Len(q))
"#);
    for (sf, variants) in &enum_slots {
        let mut dom = vec!["NONE".to_string()];
        dom.extend(variants.iter().filter(|tag| tag.as_str() != "NONE").cloned());
        let _ = writeln!(tla, "Slot_{}_Values == {{{}}}", sf, quote_set(&dom));
    }
    let _ = writeln!(tla);

    for st in &all_states {
        let active: Vec<String> = replayable_inputs
            .get(st)
            .map(|h| h.intersection(&deferrable_events).cloned().collect())
            .unwrap_or_default();
        let _ = writeln!(tla, "ReplayableIn_{} == {{{}}}", st, quote_set(&active));
    }
    let _ = writeln!(tla);

    // TypeOK invariant
    let _ = writeln!(tla, "TypeOK ==");
    let _ = writeln!(tla, "  /\\ state \\in States");
    for name in resources.names() {
        let _ = writeln!(tla, "  /\\ {name} \\in BOOLEAN");
    }
    if let Some(n) = batch_capacity {
        let _ = writeln!(tla, "  /\\ outbox \\in Seq(OutboxOps) /\\ Len(outbox) <= {n}");
        let _ = writeln!(tla, "  /\\ batchAction \\in STRING");
    } else if multi_outbox {
        let _ = writeln!(tla, "  /\\ outbox \\subseteq OutboxOps");
    } else {
        let _ = writeln!(tla, "  /\\ outbox \\in OutboxOps");
    }
    let _ = writeln!(tla, "  /\\ deferred \\in Seq(DeferrableEvents) /\\ Len(deferred) <= MaxDeferred");
    if deferred_timers {
        let _ = writeln!(tla, "  /\\ QueuedTimers(deferred) <= MaxDeferredTimers");
        let _ = writeln!(tla, "  /\\ QueuedCallers(deferred) <= MaxDeferredCallers");
    }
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
    if clock.field.is_some() { let _ = writeln!(tla, "  /\\ past_safe_until \\in BOOLEAN"); }
    if clock.turns { let _ = writeln!(tla, "  /\\ cutoffTurn \\in BOOLEAN"); }
    memory.counts.types(&mut tla);
    memory.numbers.types(&mut tla);
    memory.booleans.types(&mut tla);
    for sf in &slot_fields {
        let _ = writeln!(tla, "  /\\ slot_{} \\in Slot_{}_Values", sf, sf);
    }
    let _ = writeln!(tla);

    // Init is exactly the union of projected commits. There is no
    // synthetic step or pre-state visible to a temporal property. Inputs
    // outside this projection admit every arm, as in a handler.
    let branching = init_leaves.len() > 1;
    let line = if branching { machine.decl.init.line } else { init_leaves[0].line };
    locations.insert("Init".to_owned(), Location { choice: None, reply_inputs: Default::default(), event: "init".into(), line });
    for (i, init_leaf) in init_leaves.iter().enumerate() {
        if branching {
            let _ = writeln!(tla, "InitialCase_{i} ==");
        } else {
            let _ = writeln!(tla, "Init ==");
        }
        let _ = writeln!(tla, "  /\\ state = \"{}\"", init_leaf.next_state);
        resources.init(&mut tla, init_leaf);
        if batch_capacity.is_some() {
            let _ = writeln!(tla, "  /\\ outbox = <<{}>>", quote_set(&init_leaf.sent_ops));
            let _ = writeln!(tla, "  /\\ batchAction = \"Init\"");
        } else if multi_outbox {
            let _ = writeln!(tla, "  /\\ outbox = {{{}}}", memory.copies.tokens(&init_leaf.sent_ops));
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
        memory.counts.init(&mut tla, &init_leaf.sent_ops);
        memory.numbers.emit(&mut tla, &init_leaf.facts.fields, true);
        memory.booleans.emit(&mut tla, init_leaf, true);
        let _ = writeln!(tla, "  /\\ seen = {{}}");
        if memory.active() {
            let _ = writeln!(tla, "  /\\ recent = {{}}");
        }
        if !renewals.is_empty() {
            let _ = writeln!(tla, "  /\\ retryTurns = {{}}");
        }
        if let Some(f) = &clock.field {
            let initial_past = clock.states.contains(&init_leaf.next_state)
                && init_leaf.facts.fields.get(f) == numbers::Update::After(0);
            let _ = writeln!(tla, "  /\\ past_safe_until = {}", if initial_past { "TRUE" } else { "FALSE" });
        }
        if clock.turns { let _ = writeln!(tla, "  /\\ cutoffTurn = FALSE"); }
        for sf in &slot_fields {
            let init_val = match init_leaf.enum_updates.get(sf) {
                Some(Tag::Literal(tag)) => tag.as_str(),
                Some(Tag::Saved(_)) => unreachable!("init has no saved state"),
                None => "NONE",
            };
            let _ = writeln!(tla, "  /\\ slot_{} = \"{}\"", sf, init_val);
        }
        let _ = writeln!(tla);
    }
    if branching {
        let _ = writeln!(tla, "Init ==");
        for i in 0..init_leaves.len() {
            let _ = writeln!(tla, "  \\/ InitialCase_{i}");
        }
        let _ = writeln!(tla);
    }

    // Record the chosen action as a state variable. TLA+ weak fairness
    // observes state pairs, so labels alone would let a younger reply
    // count as retiring the head when their other effects coincide.
    let positions = |base: &str| (1..=batch_capacity.unwrap_or(1)).map(|i| {
        batch_capacity.map_or_else(|| (base.to_owned(), None), |_| (format!("{base}__Slot{i}"), Some(i)))
    }).collect::<Vec<_>>();
    let mut actions = Vec::new();
    let mut fair_actions: Vec<String> = Vec::new();
    let fair_calls: BTreeSet<_> = prog.contract.iter().flat_map(|c| &c.items).filter_map(|item| match item {
        ContractItem::FairCall { operation, .. } => Some(operation),
        _ => None,
    }).collect();

    if clock.field.is_some() {
        let _ = writeln!(tla, "\\* Environment clock monotonically crossing `safe_until` cutoff");
        let _ = writeln!(tla, "ClockAdvancePastSafe ==");
        let _ = writeln!(tla, "  /\\ ~replay_pending");
        let _ = writeln!(tla, "  /\\ ~past_safe_until");
        let _ = writeln!(tla, "  /\\ state \\notin TerminalStates");
        let active: Vec<_> = all_states.iter().filter(|tag| clock.states.contains(*tag)).cloned().collect();
        let _ = writeln!(tla, "  /\\ state \\in {{{}}}", quote_set(&active));
        let _ = writeln!(tla, "  /\\ past_safe_until' = TRUE");
        let unch_clock: Vec<String> = var_names.iter().filter(|v| v.as_str() != "past_safe_until").cloned().collect();
        let _ = writeln!(tla, "  /\\ UNCHANGED <<{}>>\n", unch_clock.join(", "));
        clock.fairness(&mut fair_actions);
    }

    // Use the same collected branches for counting, clock analysis and rendering.
    for (sb, handlers) in groups {
        let s_tag = &sb.state_tag;
        let has_timer = sb.timer.is_some();

        // 1. `defer` actions
        for (def_ev, line) in &sb.defers {
            let firing = timers.owns(s_tag, def_ev);
            // Redefer in another state keeps the old item in place.
            if timers.named(def_ev) && !firing { continue; }
            let act = format!("Defer_{}_{}", s_tag, sanitize(def_ev));
            actions.push((act.clone(), Location { choice: None, reply_inputs: Default::default(), event: def_ev.clone(), line: *line }));
            let _ = writeln!(tla, "{} ==", act);
            let _ = writeln!(tla, "  /\\ state = \"{}\"", s_tag);
            let _ = writeln!(tla, "  /\\ ~replay_pending");
            if firing {
                let _ = writeln!(tla, "  /\\ timerTurn # 0 /\\ timerTurn' = 0");
                let _ = writeln!(tla, "  /\\ QueuedTimers(deferred) < MaxDeferredTimers");
                timers.fairness(s_tag, act, &mut fair_actions);
            } else if deferred_timers {
                let _ = writeln!(tla, "  /\\ QueuedCallers(deferred) < MaxDeferredCallers");
            } else {
                let _ = writeln!(tla, "  /\\ Len(deferred) < MaxDeferred");
            }
            let _ = writeln!(tla, "  /\\ deferred' = Append(deferred, \"{}\")", def_ev);
            let unch: Vec<_> = var_names.iter().map(String::as_str)
                .filter(|v| *v != "deferred" && (!firing || *v != "timerTurn")).collect();
            let _ = writeln!(tla, "  /\\ UNCHANGED <<{}>>\n", unch.join(", "));
        }

        let mut deliveries: BTreeMap<String, Vec<String>> = BTreeMap::new();
        for (ev, line) in &timers.ignored(sb) {
            // A valid reply retires its attempt before the handler runs.
            // Even ignore has an effect, but it does not set history bits.
            if let Some((op, _)) = ev.split_once("::") {
                // Only tasks await a local call, with a generated reply handler.
                // An unrelated machine cannot receive that reply.
                if !remote_ops.contains(op) { continue; }
                let act = format!("IgnoreReply_{}_{}", s_tag, sanitize(ev));
                let stay = LeafTransition {
                    line: *line, next_state: s_tag.clone(), entered: false,
                    facts: PathFacts::default(), sent_ops: vec![],
                    enum_updates: BTreeMap::new(), opt_lin_updates: BTreeMap::new(),
                };
                for (act, position) in positions(&act) {
                    actions.push((act.clone(), Location { choice: None, reply_inputs: Default::default(), event: ev.clone(), line: *line }));
                    emit_action(
                        &mut tla, &act, s_tag, ev, Delivery::Ignored, &memory, &timers,
                        &attempts, Some(op), &clock, multi_outbox, &resources,
                        &stay, &slot_fields, position,
                    );
                    if !has_timer && position.is_none_or(|i| i == 1) {
                        deliveries.entry(op.into()).or_default().push(act);
                    }
                }
                continue;
            }
            if timers.owns(s_tag, ev) {
                // The store retires an ignored timer too. No handled-event bit is set.
                let act = format!("IgnoreTimer_{}_{}", s_tag, sanitize(ev));
                actions.push((act.clone(), Location { choice: None, reply_inputs: Default::default(), event: ev.clone(), line: *line }));
                let _ = writeln!(tla, "{} ==\n  /\\ state = \"{}\"", act, s_tag);
                let _ = writeln!(tla, "  /\\ ~replay_pending /\\ timerTurn # 0 /\\ timerTurn' = 0");
                let unch: Vec<_> = var_names.iter().map(String::as_str).filter(|v| *v != "timerTurn").collect();
                let _ = writeln!(tla, "  /\\ UNCHANGED <<{}>>\n", unch.join(", "));
                timers.fairness(s_tag, act, &mut fair_actions);
            }
            if !deferrable_events.contains(ev) {
                continue;
            }
            let act = format!("ReplayIgnore_{}_{}", s_tag, sanitize(ev));
            actions.push((act.clone(), Location { choice: None, reply_inputs: Default::default(), event: ev.clone(), line: *line }));
            let _ = writeln!(tla, "{} ==\n  /\\ state = \"{}\"", act, s_tag);
            emit_replay_guard(&mut tla, s_tag, ev);
            emit_dequeue(&mut tla, s_tag, s_tag);
            let unch: Vec<_> = var_names.iter().map(String::as_str)
                .filter(|v| !matches!(*v, "deferred" | "replay_pending")).collect();
            let _ = writeln!(tla, "  /\\ UNCHANGED <<{}>>\n", unch.join(", "));
            fair_actions.push(act.clone());
        }

        // 2. `on` handler actions (flattened over `if` / `match` branches)
        for (patterns, leaves) in handlers {
            for pat in patterns {
                let ev_key = &pat.event_key;
                let is_global = global_event_set.contains(ev_key);
                let is_timer = timers.owns(s_tag, ev_key);
                // An imported firing can replay here, but only the current
                // owner can take a fresh step on the state timer.
                let direct = !timers.named(ev_key) || is_timer;
                let replay = (is_global || timers.deferrable(ev_key)) && deferrable_events.contains(ev_key);
                if !direct && !replay { continue; }
                let is_reply = all_reply_keys.contains(ev_key);
                let reply_op = if is_reply {
                    ev_key.split("::").next().map(|s| s.to_string())
                } else {
                    None
                };

                let mut steps = Vec::new();
                let mut replays = Vec::new();
                for (li, leaf) in leaves.iter().enumerate() {
                    let suffix = if leaves.len() > 1 { format!("_{}", li) } else { String::new() };
                    let act = format!("Step_{}_{}{}", s_tag, sanitize(ev_key), suffix);

                    let location = Location {
                        choice: Some(Choice {
                            from: s_tag.clone(), to: leaf.next_state.clone(),
                            decisions: leaf.facts.decisions.clone(), result: leaf.facts.result.clone(),
                        }),
                        event: ev_key.clone(), line: leaf.line,
                        reply_inputs: leaf.facts.reply_inputs.clone(),
                    };
                    let remember = is_global || observed.contains(ev_key);
                    if direct {
                        for (act, position) in positions(&act) {
                            actions.push((act.clone(), location.clone()));
                            emit_action(
                                &mut tla, &act, s_tag, ev_key, Delivery::Input { remember },
                                &memory, &timers, &attempts, reply_op.as_deref(), &clock,
                                multi_outbox, &resources, leaf, &slot_fields, position,
                            );
                            if position.is_none_or(|i| i == 1 || leaf.entered) {
                                steps.push(act);
                            }
                        }
                    }

                    if replay {
                        let ract = format!("Replay_{}_{}{}", s_tag, sanitize(ev_key), suffix);
                        actions.push((ract.clone(), location));
                        emit_action(
                            &mut tla,
                            &ract,
                            s_tag,
                            ev_key,
                            Delivery::Replay { remember },
                            &memory,
                            &timers,
                            &attempts,
                            None,
                            &clock,
                            multi_outbox,
                            &resources,
                            leaf,
                            &slot_fields, None,
                        );
                        replays.push(ract.clone());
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
        for (op, answers) in deliveries {
            attempts.fairness(s_tag, &op, &answers, &mut fair_actions);
        }
    }

    let _ = writeln!(tla, "\\* Terminal states may stutter cleanly; non-terminal states with no enabled action fail deadlock check");
    let _ = writeln!(tla, "TerminalStutter ==");
    let _ = writeln!(tla, "  /\\ state \\in TerminalStates");
    let _ = writeln!(tla, "  /\\ UNCHANGED vars\n");
    relation::emit(&mut tla, prog, actions, &mut locations, clock.field.is_some())?;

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
    if deferred_timers { cfg_invariants.push("DeferredTimerCapacity".into()); }
    let mut cfg_properties: Vec<String> = Vec::new();
    let mut witnesses = BTreeMap::new();
    if let Some(contract) = &prog.contract {
        let _ = writeln!(tla, "\\* --- Human-owned contract properties (from `contract {{ ... }}`) ---");
        for item in &contract.items {
            match item {
                ContractItem::Invariant { name, formula, .. } => {
                    let tname = format!("Inv_{}", name);
                    let _ = writeln!(tla, "{} == {}\n", tname, emit_formula(formula, multi_outbox, &views));
                    cfg_invariants.push(tname);
                }
                ContractItem::Witness { name, formula, .. } => {
                    let key = format!("Reach_{name}");
                    let _ = writeln!(tla, "Never_{key} == ~({})\n", emit_formula(formula, multi_outbox, &views));
                    let capacity = if deferred_timers { "INVARIANT DeferredTimerCapacity\n" } else { "" };
                    let cfg = format!("SPECIFICATION Spec\nCHECK_DEADLOCK TRUE\n{capacity}INVARIANT Never_{key}\n");
                    witnesses.insert(key, cfg);
                }
                ContractItem::Liveness { name, formula, .. } => {
                    let tname = format!("Live_{}", name);
                    // A top-level leads-to already includes [] in its definition.
                    // A state predicate, implication or mixture does not.
                    let always = if matches!(formula, Formula::LeadsTo(..)) { "" } else { "[] " };
                    let _ = writeln!(tla, "{} == {always}{}\n", tname, emit_formula(formula, multi_outbox, &views));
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

    if batch_capacity.is_some() {
        let _ = writeln!(tla, "BatchTerminal == <>(state \\in TerminalStates)");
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
    let timer_turns = timers.tracked();
    Ok(TlaOutput { batch_capacity, tla, cfg, witnesses, locations, fair_actions, routes, clock, timer_turns, deferred_timers,
        views, flags: memory.replies.fields, reply_inputs: memory.replies.inputs,
        counts: memory.counts, numbers: memory.numbers,
        booleans: memory.booleans, resources, slots:slot_fields, renewals: attempts.turns })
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
    Replay { remember: bool },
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
    attempts: &attempts::Attempts,
    reply_op: Option<&str>,
    clock: &clock::Clock,
    multi_outbox: bool,
    resources: &resources::Resources,
    leaf: &LeafTransition,
    slot_fields: &[String],
    position: Option<usize>,
) {
    let _ = writeln!(out, "{} ==", act_name);
    for (field, bit) in &leaf.facts.reply_inputs {
        let _ = writeln!(out, "  \\* Reply input {} = {bit}", field.input_name());
    }
    let _ = writeln!(out, "  /\\ state = \"{}\"", from_state);
    if matches!(delivery, Delivery::Replay { .. }) {
        emit_replay_guard(out, from_state, ev_key);
    } else {
        let _ = writeln!(out, "  /\\ ~replay_pending");
    }
    if let Some(op) = reply_op {
        if let Some(i) = position {
            let _ = writeln!(out, "  /\\ Len(outbox) >= {i}");
            let _ = writeln!(out, "  /\\ outbox[{i}] = \"{op}\"");
        } else if multi_outbox {
            let _ = writeln!(out, "  /\\ \"{}\" \\in outbox", op);
        } else {
            let _ = writeln!(out, "  /\\ outbox = \"{}\"", op);
        }
    }
    if ev_key.ends_with("::Expired") && reply_op.is_some_and(|op| clock.linked.contains(op)) {
        let _ = writeln!(out, "  /\\ past_safe_until");
    }
    if let Some(g) = leaf.facts.condition() {
        let _ = writeln!(out, "  /\\ {}", g);
    }

    let _ = writeln!(out, "  /\\ state' = \"{}\"", leaf.next_state);
    resources.step(out,from_state,leaf);

    if let Some(i) = position {
        let _ = writeln!(out, "  /\\ batchAction' = \"{act_name}\"");
        let issued = quote_set(&leaf.sent_ops);
        if leaf.entered {
            let _ = writeln!(out, "  /\\ outbox' = <<{issued}>>");
        } else {
            let _ = writeln!(out, "  /\\ outbox' = RemoveAt(outbox, {i}) \\o <<{issued}>>");
        }
    } else if multi_outbox {
        let sent_set = format!("{{{}}}", memory.copies.tokens(&leaf.sent_ops));
        if leaf.entered {
            let _ = writeln!(out, "  /\\ outbox' = {}", sent_set);
        } else {
            match (reply_op, leaf.sent_ops.is_empty()) {
                (Some(op), true) => {
                    let _ = writeln!(out, "  /\\ outbox' = outbox \\ {{{}}}", memory.copies.retired(op));
                }
                (Some(op), false) => {
                    let _ = writeln!(out, "  /\\ outbox' = (outbox \\ {{{}}}) \\cup {}", memory.copies.retired(op), sent_set);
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

    if matches!(delivery, Delivery::Replay { .. }) {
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

    attempts.step(out, from_state, reply_op, leaf);
    timers.step(out, from_state, ev_key, matches!(delivery, Delivery::Replay { .. }), leaf);
    memory.counts.step(out, &leaf.sent_ops);
    if matches!(delivery, Delivery::Ignored) {
        for name in memory.booleans.variables() {
            let _ = writeln!(out, "  /\\ UNCHANGED {name}");
        }
        for field in memory.numbers.caps.keys() {
            let _ = writeln!(out, "  /\\ UNCHANGED num_{field}");
        }
    } else {
        memory.numbers.emit(out, &leaf.facts.fields, false);
        memory.booleans.emit(out, leaf, false);
    }
    if matches!(delivery, Delivery::Ignored) {
        if memory.active() {
            let _ = writeln!(out, "  /\\ UNCHANGED recent");
        }
    } else {
        memory.update(out, ev_key);
    }
    if matches!(delivery, Delivery::Replay { remember: true } | Delivery::Input { remember: true }) {
        let mut add = vec![ev_key.to_owned()];
        if let Some(field) = memory.replies.fields.get(ev_key) {
            let b = leaf.facts.reply_inputs[&booleans::Slot::Field(field.clone())];
            add.push(replies::label(ev_key, field, b));
        }
        let _ = writeln!(out, "  /\\ seen' = seen \\cup {{{}}}", quote_set(&add));
    } else {
        let _ = writeln!(out, "  /\\ UNCHANGED seen");
    }

    clock.step(out, from_state, leaf);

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

fn emit_formula(f: &Formula, multi_outbox: bool, views: &views::Views) -> String {
    let emit = |child: &Formula| emit_formula(child, multi_outbox, views);
    match f {
        Formula::ViewIs(path, value, _) => views::predicate(views, path, value),
        Formula::InState(st, _) => format!("(state = \"{}\")", st),
        Formula::IsTerminal(_) => "(state \\in TerminalStates)".into(),
        Formula::LinearLive(_) => "linear_live".into(),
        Formula::Holds(state, key, _) => format!("((state = \"{state}\") /\\ lin_{key})"),
        Formula::Sent { external, operation, op, limit, .. } => {
            let var = counts::variable(&format!("{external}.{operation}"));
            format!("({var} {} {limit})", counts::compare(op))
        }
        Formula::Pending(ext, op, _) if multi_outbox => format!("(\"{ext}.{op}\" \\in outbox)"),
        Formula::Pending(ext, op, _) => format!("(outbox = \"{ext}.{op}\")"),
        Formula::SeenFlag { event, field, value, .. } =>
            format!("(\"{}\" \\in seen)", replies::label(event, field, *value)),
        Formula::Seen(ev, _) => format!("(\"{}\" \\in seen)", ev),
        Formula::SeenSince(ev, reset, _) => format!("(\"{}\" \\in recent)", history::label(ev, reset)),
        Formula::Not(inner, _) => format!("(~{})", emit(inner)),
        Formula::And(a, b, _) => format!("({} /\\ {})", emit(a), emit(b)),
        Formula::Or(a, b, _) => format!("({} \\/ {})", emit(a), emit(b)),
        Formula::Implies(a, b, _) => format!("({} => {})", emit(a), emit(b)),
        Formula::LeadsTo(a, b, _) => format!("({} ~> {})", emit(a), emit(b)),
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
