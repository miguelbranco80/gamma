//! A must analysis for exact copies of the original arguments. One unknown
//! predecessor removes a saved fact, even if none of the examples take it.
//! Only fresh instances are in scope. No reasoning about upgraded snapshots.
use crate::ast::{Expr, TransitionPayload};
use crate::codegen_ts::to_camel;
use crate::decision::{Decision, Exit, Machine, Step};
use crate::json::string;
use std::collections::BTreeMap;

#[derive(Clone, Debug, Default, PartialEq, Eq)]
enum Origin {
    #[default]
    Unknown,
    Arg(String),
    Fields(BTreeMap<String, String>),
}

type Env = BTreeMap<String, Origin>;

impl Origin {
    fn join(&mut self, other: Self) {
        if let (Self::Fields(a), Self::Fields(b)) = (&mut *self, &other) {
            a.retain(|k, v| b.get(k) == Some(v));
        } else if *self != other {
            *self = Self::Unknown;
        }
    }
}

fn fields(values: &[(String, Expr)], env: &Env) -> Origin {
    let mut saved = BTreeMap::new();
    for (key, expr) in values {
        let key = to_camel(key);
        if let Origin::Arg(source) = origin(expr, env) {
            saved.insert(key, source);
        } else {
            saved.remove(&key);
        }
    }
    Origin::Fields(saved)
}

fn origin(expr: &Expr, env: &Env) -> Origin {
    match expr {
        Expr::Ident { name, .. } if name != "now" => {
            env.get(&to_camel(name)).cloned().unwrap_or_default()
        }
        Expr::Field { base, field, .. } => match origin(base, env) {
            Origin::Fields(mut saved) => saved
                .remove(&to_camel(field))
                .map(Origin::Arg)
                .unwrap_or_default(),
            _ => Origin::Unknown,
        },
        Expr::If {
            then_expr,
            else_expr,
            ..
        } => {
            let mut value = origin(then_expr, env);
            value.join(origin(else_expr, env));
            value
        }
        Expr::RecordLit {
            fields: entries, ..
        } => fields(entries, env),
        _ => Origin::Unknown,
    }
}

#[derive(Default)]
struct Pass {
    entries: Env,
    sends: Vec<String>,
    collecting: bool,
}

impl Pass {
    fn steps(&mut self, steps: &[Step], env: &mut Env) {
        for step in steps {
            match step {
                Step::Let { name, value, .. } => {
                    env.insert(to_camel(name), origin(value, env));
                }
                Step::Send {
                    key,
                    line,
                    args,
                    bind,
                    local,
                    ..
                } => {
                    if self.collecting && !local {
                        let mut request = Vec::new();
                        for arg in args {
                            if matches!(arg.param.name.as_str(), "timeout" | "safe_until") {
                                continue;
                            }
                            let value = match origin(arg.value, env) {
                                Origin::Arg(arg) => string(&arg),
                                _ => "null".to_owned(),
                            };
                            request.push(format!(
                                "{}:{}",
                                string(&to_camel(&arg.param.name)),
                                value
                            ));
                        }
                        self.sends.push(format!(
                            r#"{{"op":{},"line":{line},"fields":{{{}}}}}"#,
                            string(key),
                            request.join(",")
                        ));
                    }
                    if let Some(b) = bind {
                        env.remove(&to_camel(b));
                    }
                }
                Step::Borrow {
                    binding, yes, no, ..
                } => {
                    let mut branch = env.clone();
                    if let Some(b) = binding {
                        branch.remove(&to_camel(b));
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
        self.steps(&decision.steps, &mut env);
        match &decision.exit {
            Exit::Commit {
                target, payload, ..
            } => {
                let value = match payload {
                    TransitionPayload::Unit => Origin::Unknown,
                    TransitionPayload::Expr(e) => origin(e, &env),
                    TransitionPayload::Fields(entries) => fields(entries, &env),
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
            Exit::Case { arms, .. } => {
                for arm in arms {
                    let mut branch = env.clone();
                    if let Some(b) = arm.binding {
                        branch.remove(&to_camel(b));
                    }
                    self.decision(&arm.body, branch);
                }
            }
        }
    }
}

pub(super) fn sites(machine: &Machine) -> String {
    let args: Env = machine
        .decl
        .params
        .iter()
        .map(|p| {
            let key = to_camel(&p.name);
            (key.clone(), Origin::Arg(key))
        })
        .collect();
    let mut init = args.clone();
    for p in &machine.decl.init.params {
        let key = to_camel(&p.name);
        init.insert(key.clone(), Origin::Arg(key));
    }
    // First discover destinations. Thereafter a known argument can only
    // be lost. Revisit cycles until no saved field changes, then visit
    // every syntactic send, even in a state with no incoming transition.
    let mut pass = Pass::default();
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
                    env.insert(b.clone(), saved.cloned().unwrap_or_default());
                }
                for p in reaction.patterns {
                    if let Some(b) = &p.binding {
                        env.remove(&to_camel(b));
                    }
                }
                pass.decision(&reaction.body, env);
            }
        }
        if pass.collecting {
            return format!("[{}]", pass.sends.join(","));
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
        sites(module.machine.as_ref().unwrap())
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
