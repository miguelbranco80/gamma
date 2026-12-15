//! Reject competing definitions before a lookup map, TypeScript switch and
//! TLA+ disjunction can disagree on which one was selected.
mod names;
use crate::ast::*;
use crate::checker::Diagnostic;
use std::collections::BTreeSet;

pub fn check(p: &Program) -> Vec<Diagnostic> {
    let mut errors = names::check(p);
    let mut error = |code, line, message| {
        errors.push(Diagnostic {
            code,
            line,
            message,
            help: None,
        })
    };
    let mut versions = BTreeSet::new();
    for v in &p.state_versions {
        if !versions.insert(v.version) {
            error("E0403", v.line, format!("duplicate states v{}", v.version));
        }
        let mut tags = BTreeSet::new();
        for s in &v.states {
            if !tags.insert(&s.tag) {
                error(
                    "E0403",
                    s.line,
                    format!("duplicate state `{}` in v{}", s.tag, v.version),
                );
            }
        }
    }
    let mut edges = BTreeSet::new();
    for migration in &p.migrations {
        let (from, to) = (migration.from_ver, migration.to_ver);
        if !edges.insert((from, to)) {
            error(
                "E0403",
                migration.line,
                format!("duplicate migration v{from} to v{to}"),
            );
        }
        let mut seen = BTreeSet::new();
        for arm in &migration.arms {
            let known = p
                .state_versions
                .iter()
                .any(|v| v.version == from && v.states.iter().any(|s| s.tag == arm.from_tag));
            if !seen.insert(&arm.from_tag) || !known {
                error(
                    "E0403",
                    arm.line,
                    format!(
                        "unknown or repeated state `{}` in migration from v{from}",
                        arm.from_tag
                    ),
                );
            }
        }
    }
    for ext in &p.externals {
        let mut ops = BTreeSet::new();
        for op in &ext.ops {
            let (ExternalOp::Emit { name, line, .. } | ExternalOp::Send { name, line, .. }) = op;
            if !ops.insert(name) {
                error(
                    "E0608",
                    *line,
                    format!("duplicate operation `{}.{name}`", ext.name),
                );
            }
            if let ExternalOp::Send { replies, .. } = op {
                let mut names = BTreeSet::new();
                for r in replies {
                    if !names.insert(&r.tag) {
                        error(
                            "E0608",
                            r.line,
                            format!("duplicate reply `{}.{name}::{}`", ext.name, r.tag),
                        );
                    }
                }
            }
        }
    }
    let mut events = BTreeSet::new();
    for e in &p.events {
        if !events.insert(&e.tag) {
            error("E0608", e.line, format!("duplicate event `{}`", e.tag));
        }
    }
    let Some(m) = &p.machine else { return errors };
    let mut blocks = BTreeSet::new();
    for h in &m.handlers {
        if !blocks.insert(&h.state_tag) {
            error(
                "E0608",
                h.line,
                format!("duplicate state block `{}`", h.state_tag),
            );
        }
        if let Some(t) = &h.timer {
            if events.contains(&t.event_name) {
                error(
                    "E0608",
                    t.line,
                    format!("timer `{}` is also a public event", t.event_name),
                );
            }
        }
        let mut names = BTreeSet::new();
        let on = h
            .ons
            .iter()
            .flat_map(|o| &o.patterns)
            .map(|e| (&e.event_key, e.line));
        let silent = h
            .defers
            .iter()
            .chain(&h.ignores)
            .map(|(key, line)| (key, *line));
        for (key, line) in silent.chain(on) {
            if !names.insert(key) {
                error(
                    "E0608",
                    line,
                    format!("more than one rule for `{key}` in `{}`", h.state_tag),
                );
            }
        }
    }
    errors
}

#[cfg(test)]
mod tests {
    use crate::{checker::Checker, parser::Parser};

    const BASE: &str = r#"
module Probe
version 2
event { Cancel }
states v1 { Running terminal Done }
states v2 { Running terminal Done }
migrate v1 -> v2 { Running => Running Done => Done }
machine Probe {
  init() => enter Running
  state Running after 1h => Expired {
    on Expired => enter Done
    on Cancel => enter Done
  }
}"#;

    #[test]
    fn one_handler_and_one_migration_per_input() {
        assert!(Checker::check(&Parser::parse_source(BASE).unwrap()).is_empty());
        for (old, new, code) in [
            ("event { Cancel }", "event { Cancel Expired }", "E0608"),
            ("on Cancel", "ignore Cancel on Cancel", "E0608"),
            ("on Cancel", "on Cancel => enter Running on Cancel", "E0608"),
            ("on Cancel", "defer Cancel on Cancel", "E0608"),
            (
                "Running => Running",
                "Running => Running Running => Done",
                "E0403",
            ),
            ("Done => Done", "Other => Done Done => Done", "E0403"),
            (
                "states v2",
                "states v1 { Running terminal Done } states v2",
                "E0403",
            ),
            ("terminal Done", "terminal Done terminal Done", "E0403"),
        ] {
            let source = BASE.replace(old, new);
            let p = Parser::parse_source(&source).unwrap();
            assert!(
                Checker::check(&p).iter().any(|e| e.code == code),
                "{source}"
            );
        }
    }
}
