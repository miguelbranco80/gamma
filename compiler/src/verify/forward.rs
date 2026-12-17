//! Every incoming path must preserve a fact about a fresh instance.
//! The pass never assumes anything about an upgraded snapshot.
mod answers;
mod identity;
pub(crate) use identity::{batch_moves, check_release_keys};
mod lineage;
pub(crate) use lineage::exchange_terms;
mod origin;
mod payloads;
mod reply_data;
pub(super) use lineage::Lineage;
pub(super) use payloads::Template;
mod rules;
use crate::ast::{Program, TransitionPayload};
use crate::codegen_ts::to_camel;
use crate::decision::{Decision, Exit, Machine, Step};
use crate::json::string;
use origin::{Env, Evaluate, Origin};
pub(super) use rules::{agreements, Agreement};

struct Site {
    op: String,
    line: usize,
    local: bool,
    values: Vec<(String, Origin)>,
    destinations: std::collections::BTreeSet<String>,
}

impl Site {
    fn outcome_json(&self) -> String {
        let mut request = Vec::new();
        let mut terms = Vec::new();
        for (name, value) in &self.values {
            let field = string(&to_camel(name));
            request.push(format!("{field}:{}", value.copy_json()));
            terms.push(format!("{field}:{}", value.term_json()));
        }
        format!(
            r#"{{"op":{},"line":{},"fields":{{{}}},"terms":{{{}}}}}"#,
            string(&self.op),
            self.line,
            request.join(","),
            terms.join(",")
        )
    }
}

struct Pass<'a> {
    program: &'a Program,
    entries: Env,
    sends: Vec<Site>,
    collecting: bool,
    trace_answers: bool,
}

impl Pass<'_> {
    fn steps(&mut self, steps: &[Step], env: &mut Env) {
        for step in steps {
            match step {
                Step::Let { name, value, .. } => {
                    env.insert(
                        name.to_string(),
                        Evaluate::new(self.program).origin(value, env),
                    );
                }
                Step::Send {
                    key,
                    line,
                    args,
                    bind,
                    local,
                    ..
                } => {
                    if self.collecting {
                        let values = args
                            .iter()
                            .filter(|a| {
                                *local || !matches!(a.param.name.as_str(), "timeout" | "safe_until")
                            })
                            .map(|a| {
                                (
                                    a.param.name.clone(),
                                    Evaluate::new(self.program).origin(a.value, env),
                                )
                            })
                            .collect();
                        self.sends.push(Site {
                            op: key.clone(),
                            line: *line,
                            local: *local,
                            values,
                            destinations: Default::default(),
                        });
                    }
                    if let Some(b) = bind {
                        env.remove(*b);
                    }
                }
                Step::Borrow {
                    binding,
                    tag,
                    scrutinee,
                    yes,
                    no,
                    ..
                } => {
                    let mut branch = env.clone();
                    if let Some(b) = binding {
                        let value = Evaluate::new(self.program).origin(scrutinee, env);
                        branch.insert(b.to_string(), value.payload(tag));
                    }
                    self.steps(yes, &mut branch);
                    self.steps(no, &mut env.clone());
                }
                Step::Emit { .. }
                | Step::Reply { .. }
                | Step::Cancel { .. }
                | Step::Close { .. } => {}
            }
        }
    }

    fn decision(&mut self, decision: &Decision, mut env: Env) {
        let first = self.sends.len();
        self.steps(&decision.steps, &mut env);
        if self.trace_answers && first < self.sends.len() {
            let mut targets = std::collections::BTreeSet::new();
            answers::targets(decision, &mut targets);
            for site in &mut self.sends[first..] {
                site.destinations.clone_from(&targets);
            }
        }
        match &decision.exit {
            Exit::Commit {
                target, payload, ..
            } => {
                let value = match payload {
                    TransitionPayload::Unit => Origin::Unknown,
                    TransitionPayload::Expr(e) => Evaluate::new(self.program).origin(e, &env),
                    TransitionPayload::Fields(entries) => {
                        Evaluate::new(self.program).fields(entries, &env)
                    }
                };
                self.entries
                    .entry(target.tag.clone())
                    .and_modify(|old| old.join(value.clone()))
                    .or_insert(value);
            }
            Exit::Branch { yes, no, .. } => {
                self.decision(yes, env.clone());
                self.decision(no, env);
            }
            Exit::Case {
                scrutinee, arms, ..
            } => {
                let value = Evaluate::new(self.program).origin(scrutinee, &env);
                for arm in arms {
                    let mut branch = env.clone();
                    if let Some(b) = arm.binding {
                        branch.insert(b.to_owned(), value.payload(arm.tag));
                    }
                    self.decision(&arm.body, branch);
                }
            }
        }
    }
}

pub(super) fn sites(machine: &Machine, program: &Program) -> String {
    let rows = collect(machine, program)
        .iter()
        .filter(|site| !site.local)
        .map(Site::outcome_json)
        .collect::<Vec<_>>();
    format!("[{}]", rows.join(","))
}

fn arguments(machine: &Machine) -> Env {
    machine
        .decl
        .params
        .iter()
        .map(|p| {
            let key = to_camel(&p.name);
            (p.name.clone(), Origin::arg(key))
        })
        .collect()
}

fn collect(machine: &Machine, program: &Program) -> Vec<Site> {
    collect_paths(machine, program, false)
}

fn collect_paths(machine: &Machine, program: &Program, trace_answers: bool) -> Vec<Site> {
    let args = arguments(machine);
    let mut init = args.clone();
    for p in &machine.decl.init.params {
        let key = to_camel(&p.name);
        init.insert(p.name.clone(), Origin::arg(key));
    }
    // Discover destinations and possible variants. For any one case a
    // retained field may lose precision as more paths reach it.
    // Revisit cycles until no saved field changes, then visit
    // every syntactic send, even in a state with no incoming transition.
    let mut pass = Pass {
        program,
        entries: Env::new(),
        sends: Vec::new(),
        collecting: false,
        trace_answers,
    };
    loop {
        let previous = pass.entries.clone();
        pass.decision(&machine.initial, init.clone());
        for state in &machine.states {
            let saved = previous.get(&state.source.state_tag);
            if saved.is_none() && !pass.collecting {
                continue;
            }
            for reaction in &state.reactions {
                let mut env = args.clone();
                if let Some(b) = &state.source.binding {
                    let mut value = saved.cloned().unwrap_or_default();
                    if trace_answers {
                        answers::advance(&mut value, reaction.patterns);
                    }
                    env.insert(b.clone(), value);
                }
                for p in reaction.patterns {
                    if let Some(b) = &p.binding {
                        let value = if reaction.patterns.len() == 1 {
                            if trace_answers && p.event_key.contains("::") {
                                answers::received(&p.event_key, &state.source.state_tag)
                            } else {
                                Origin::input(&p.event_key)
                            }
                        } else {
                            Origin::Unknown
                        };
                        env.insert(b.clone(), value);
                    }
                }
                pass.decision(&reaction.body, env);
            }
        }
        if pass.collecting {
            return pass.sends;
        }
        pass.collecting = previous == pass.entries;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{checker::Checker, decision::Module, parser::Parser};

    fn scan(source: &str) -> String {
        let program = Parser::parse_source(source).unwrap();
        let errors = Checker::check(&program);
        assert!(errors.is_empty(), "{errors:?}");
        let module = Module::lower(&program).unwrap();
        sites(module.machine.as_ref().unwrap(), &program)
    }

    #[test]
    fn an_event_survives_a_suspension_and_a_pure_helper() {
        let source = r#"
        module Dispatch
        version 1
        type Pair { first: String, second: String }
        external Log { send save(text: String, timeout: Duration) -> Saved | TimedOut | UncertainCrash }
        event { Add(Pair) Confirm }
        states v1 { New Seen(Pair) Writing terminal Done }
        fn describe(items: Pair) -> String { "after:" + items.first + "," + items.second }
        machine Dispatch() uses Log {
          init() => enter New
          state New { ignore Confirm on Add(items) => enter Seen(items) }
          state Seen(values) {
            ignore Add
            on Confirm => { send Log.save(describe(values), timeout: 5s) enter Writing }
          }
          state Writing {
            ignore Add
            ignore Confirm
            on Log.save::{Saved | TimedOut | UncertainCrash} => enter Done
          }
        }"#;
        let value = scan(source);
        let term = r#"["+",["+",["+",["lit","after:"],["input","Add","first"]],["lit",","]],["input","Add","second"]]"#;
        assert_eq!(value.matches(term).count(), 1, "{value}");
        let edited = source.replace("items.first +", "items.second +");
        assert!(!scan(&edited).contains(term));
        let branch = source.replace(
            r#""after:" + items.first + "," + items.second"#,
            r#"if items.first == items.second { "short" } else { "after:" + items.first + "," + items.second }"#,
        );
        let cases = scan(&branch);
        assert!(!cases.contains(term));
        assert_eq!(cases.matches(r#""text":null"#).count(), 2, "{cases}");
    }

    #[test]
    fn a_pure_copy_is_known_but_recursive_expansion_stops() {
        let code = include_str!("../../starter/main.gamma")
            .replace(
                "task ",
                "fn pass(x: String) -> String { let original = x original }\ntask ",
            )
            .replace("Desk.lookup(operation,", "Desk.lookup(pass(operation),");
        let value = scan(&code);
        assert_eq!(value.matches(r#""key":"operation""#).count(), 3, "{value}");
        let computed = code.replace("let original = x original", "pass(x)");
        let value = scan(&computed);
        assert_eq!(
            value.matches(r#""fields":{"key":null"#).count(),
            2,
            "{value}"
        );
    }

    #[test]
    fn a_task_forwards_a_saved_alias_through_its_recovery_loop() {
        let source = include_str!("../../starter/main.gamma")
            .replace("Desk.lookup(operation,", "Desk.lookup(item,");
        let result = scan(&source);
        assert_eq!(result.matches(r#""key":"parcel""#).count(), 2, "{result}");
        let changed = source.replace("Ready => resume parcel", r#"Ready => resume "P42""#);
        let result = scan(&changed);
        assert_eq!(result.matches(r#""key":null"#).count(), 2, "{result}");
        assert!(
            result.contains(r#""key":"operation","parcel":null"#),
            "{result}"
        );
    }

    #[test]
    fn one_different_predecessor_removes_a_previously_known_origin() {
        let source = r#"
        module Carry
        version 1
        external Log { send save(case_id: String, timeout: Duration) -> Saved | TimedOut | UncertainCrash }
        event { Refresh Start }
        states v1 { Ready(String) Writing terminal Done }
        machine Carry(order_id: String) uses Log {
          init() => enter Ready(order_id)
          state Ready(saved) {
            on Refresh => stay Ready(saved)
            on Start => { send Log.save(saved, timeout: 5s) enter Writing }
          }
          state Writing {
            ignore Refresh
            ignore Start
            on Log.save::{Saved | TimedOut | UncertainCrash} => enter Done
          }
        }"#;
        assert!(scan(source).contains(r#""caseId":"orderId""#));
        let changed = source.replace("stay Ready(saved)", r#"stay Ready("constant")"#);
        assert!(scan(&changed).contains(r#""caseId":null"#));
    }
}
