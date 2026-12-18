//! Conservative structural comparison of two real releases, before opening a
//! database. Successful comparison says nothing about the *values* a handler
//! computes. Keep behavior tests, model checking and admission guards separate.
mod guards;
mod validators;
use crate::ast::*;
use crate::checker::{Checker, Diagnostic};
use crate::json::string;
use crate::shape::release_type;
pub(crate) use guards::{
    build as guard_plan, calculations as calculation_plan, prior_reply_plan, requests as request_plan,
};
use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;
pub(crate) use validators::plan::build as validator_plan;

fn fields(p: &Program, fs: &[FieldDecl]) -> Vec<(String, String)> {
    fs.iter()
        .map(|f| (f.name.clone(), release_type(p, &f.ty)))
        .collect()
}

fn shape(p: &Program, payload: &VariantPayload) -> String {
    match payload {
        VariantPayload::Unit => "()".into(),
        VariantPayload::Fields(fs) => format!("{:?}", fields(p, fs)),
        VariantPayload::Single(t) => release_type(p, t),
    }
}

#[derive(PartialEq, Eq)]
struct Channel {
    local: bool,
    readonly: bool,
    params: Vec<(String, String)>,
    replies: BTreeMap<String, (String, Option<String>, Option<(String, String)>)>,
}

fn channels(p: &Program, m: &MachineDecl) -> BTreeMap<String, (usize, Channel)> {
    let mut result = BTreeMap::new();
    for ext in p.externals.iter().filter(|e| m.uses.contains(&e.name)) {
        for op in &ext.ops {
            let ExternalOp::Send {
                name,
                local,
                readonly,
                params,
                replies,
                line,
            } = op
            else {
                continue;
            };
            let replies = replies
                .iter()
                .map(|r| {
                    let closes = r.closes_type.as_ref().map(|name| {
                        release_type(
                            p,
                            &TypeRef {
                                name: name.clone(),
                                args: vec![],
                                line: r.line,
                            },
                        )
                    });
                    (r.tag.clone(), (shape(p, &r.payload), closes, r.closes_key.clone()))
                })
                .collect();
            result.insert(
                format!("{}.{name}", ext.name),
                (
                    *line,
                    Channel {
                        local: *local,
                        readonly: *readonly,
                        params: fields(p, params),
                        replies,
                    },
                ),
            );
        }
    }
    result
}

fn issue(code: &'static str, line: usize, message: impl Into<String>) -> Diagnostic {
    Diagnostic {
        code,
        line,
        message: message.into(),
        help: None,
    }
}

fn compare(a: &Program, b: &Program) -> Vec<Diagnostic> {
    let (candidate, _) = crate::shape::bounds::aligned(a, b);
    let b = candidate.as_ref();
    let (Some(old), Some(new)) = (&a.machine, &b.machine) else {
        return vec![issue(
            "E0410",
            1,
            "both releases must define a task or machine",
        )];
    };
    let mut errors = vec![];
    if b.version != a.version && Some(b.version) != a.version.checked_add(1) {
        return vec![issue(
            "E0410",
            new.line,
            "compare the same version or adjacent versions in ascending order",
        )];
    }
    if old.name != new.name
        || old.is_task != new.is_task
        || old.service_key != new.service_key
        || fields(a, &old.params) != fields(b, &new.params)
        || fields(a, &old.init.params) != fields(b, &new.init.params)
    {
        errors.push(issue(
            "E0410",
            new.line,
            "machine identity, task key or input shape changed",
        ));
    }
    let before = channels(a, old);
    let after = channels(b, new);
    for (name, (_, channel)) in &before {
        match after.get(name) {
            None if after.keys().any(|key| key.starts_with(&format!("{name}."))) =>
                errors.push(issue("E0412", new.line, format!("outstanding `{name}` calls have no lane. Drain them before switching to named lanes"))),
            None => errors.push(issue("E0412",new.line,format!("removed operation `{name}` can strand an outstanding call"))),
            Some((line,replacement)) if channel != replacement => errors.push(issue("E0412",*line,format!(
                "operation `{name}` changed arguments, local or readonly status, reply variants or closure types"))),
            _ => {}
        }
    }
    for event in &a.events {
        let found = b.events.iter().find(|e| e.tag == event.tag);
        if !found.is_some_and(|e| shape(a, &event.payload) == shape(b, &e.payload)) {
            errors.push(issue(
                "E0413",
                found.map_or(new.line, |e| e.line),
                format!("removed or reshaped caller event `{}`", event.tag),
            ));
        }
    }
    for view in &a.views {
        let found = b.views.iter().find(|v| v.name == view.name);
        if !found.is_some_and(|v| release_type(a, &view.result) == release_type(b, &v.result)) {
            errors.push(issue(
                "E0416",
                found.map_or(new.line, |v| v.line),
                format!("removed or reshaped public view `{}`", view.name),
            ));
        }
    }

    // Check the candidate's account of the past against the actual previous
    // program. A migration can type-check against a fictional old frame.
    let (Some(previous), Some(claimed), Some(current)) = (
        a.state_versions.iter().find(|s| s.version == a.version),
        b.state_versions.iter().find(|s| s.version == a.version),
        b.state_versions.iter().find(|s| s.version == b.version),
    ) else {
        errors.push(issue("E0411", new.line, "no matching saved schema"));
        return errors;
    };
    let migration = b
        .migrations
        .iter()
        .find(|m| m.from_ver == a.version && m.to_ver == b.version);
    for prior in &previous.states {
        let tag = &prior.tag;
        let stored = claimed.states.iter().find(|s| s.tag == *tag);
        if !stored.is_some_and(|s| {
            prior.is_terminal == s.is_terminal && shape(a, &prior.payload) == shape(b, &s.payload)
        }) {
            errors.push(issue(
                "E0411",
                stored.map_or(claimed.line, |s| s.line),
                format!(
                    "declared previous frame `{tag}` differs from the released v{} schema",
                    a.version
                ),
            ));
        }
        let (dest, line) = if a.version == b.version {
            (tag, new.line)
        } else if let Some(arm) = migration.and_then(|m| m.arms.iter().find(|x| x.from_tag == *tag))
        {
            let Expr::Variant { tag, .. } = &arm.body else {
                errors.push(issue("E0411", arm.line, "unknown migration target"));
                continue;
            };
            (tag, arm.line)
        } else {
            errors.push(issue(
                "E0411",
                new.line,
                format!("no migration for `{tag}`"),
            ));
            continue;
        };
        if !current
            .states
            .iter()
            .any(|s| s.tag == *dest && s.is_terminal == prior.is_terminal)
        {
            errors.push(issue(
                "E0411",
                line,
                format!("`{tag}` to `{dest}` changes terminal status or loses a state"),
            ));
            continue;
        }
        if prior.is_terminal {
            continue;
        }
        let (Some(from), Some(to)) = (
            old.handlers.iter().find(|h| h.state_tag == *tag),
            new.handlers.iter().find(|h| h.state_tag == *dest),
        ) else {
            errors.push(issue(
                "E0411",
                line,
                format!("no handler for `{tag}` to `{dest}`"),
            ));
            continue;
        };
        let line = if tag == dest { to.line } else { line };
        let prior_timer = from.timer.as_ref().map(|t| t.event_name.as_str());
        let next_timer = to.timer.as_ref().map(|t| t.event_name.as_str());
        if prior_timer != next_timer {
            errors.push(issue(
                "E0414",
                line,
                format!(
                    "`{tag}` to `{dest}` changes the saved timer from {} to {}",
                    prior_timer.unwrap_or("(none)"),
                    next_timer.unwrap_or("(none)")
                ),
            ));
        }
        if prior_timer == next_timer && !from.needs_active_timer() && to.needs_active_timer() {
            errors.push(issue("E0414", line, format!(
                "`{tag}` can consume `{}` without leaving. `{dest}` requires that timer and migration does not arm it",
                next_timer.unwrap()
            )));
        }
        let handles = |key: &str| {
            to.ons
                .iter()
                .flat_map(|on| &on.patterns)
                .any(|p| p.event_key == key)
        };
        for (event, _) in &from.defers {
            // Migration changes the saved state without entering it.
            // A direct handler can overtake an event still in the queue.
            if !to.defers.iter().any(|(e, _)| e == event) {
                errors.push(issue(
                    "E0413",
                    line,
                    format!("`{tag}` to `{dest}` must keep deferring `{event}` because migration does not trigger replay"),
                ));
            }
        }
        // A request may still be waiting even when one of its outcomes
        // is deliberately ignored. Implicit fallthroughs count for neither.
        for (key, _) in from.ignores.iter().filter(|(k, _)| k.contains("::")) {
            if !handles(key) && !to.ignores.iter().any(|(k, _)| k == key) {
                errors.push(issue(
                    "E0415", line,
                    format!("`{tag}` to `{dest}` loses the explicit ignore or handler for `{key}`"),
                ));
            }
        }
        for pattern in from.ons.iter().flat_map(|on| &on.patterns) {
            let key = &pattern.event_key;
            if !handles(key) {
                errors.push(issue(
                    "E0415",
                    line,
                    format!("`{tag}` to `{dest}` loses the handler for `{key}`"),
                ));
            }
            if tag != dest
                && key
                    .split_once("::")
                    .and_then(|(op, _)| before.get(op))
                    .is_some_and(|(_, c)| c.local)
            {
                errors.push(issue(
                    "E0415",
                    line,
                    format!("outstanding local replies still address `{tag}`, not `{dest}`"),
                ));
            }
        }
    }
    if errors.is_empty() {
        validators::check(a, b)
    } else {
        errors
    }
}

fn checked(path: &str) -> Result<Program, Vec<Diagnostic>> {
    let p = crate::load_program_recursive(Path::new(path), &mut BTreeSet::new())
        .map_err(|e| vec![issue("E0001", 0, e)])?;
    let errors = Checker::check(&p);
    if !errors.is_empty() {
        return Err(errors);
    }
    crate::decision::Module::lower(&p).map_err(|e| vec![e])?;
    Ok(p)
}

pub fn run(previous: &str, args: &[String]) -> i32 {
    if args.len() != 1 && !(args.len() == 2 && args[1] == "--json") {
        eprintln!("usage: gamma compat <previous.gamma> <candidate.gamma> [--json]");
        return 2;
    }
    let candidate = args[0].as_str();
    let pair = (checked(previous), checked(candidate));
    let versions = match &pair {
        (Ok(a), Ok(b)) => format!("[{},{}]", a.version, b.version),
        _ => "null".to_string(),
    };
    let (status, file, errors) = match pair {
        (Err(e), _) => ("invalid", previous, e),
        (_, Err(e)) => ("invalid", candidate, e),
        (Ok(a), Ok(b)) => {
            let errors = compare(&a, &b);
            (
                if errors.is_empty() {
                    "compatible"
                } else if errors.iter().all(|e| e.code == "E0417") {
                    "unverified"
                } else {
                    "incompatible"
                },
                candidate,
                errors,
            )
        }
    };
    let scope = "Conservative declaration and handler comparison. Values, helper semantics, adapter behavior, timing and progress require independent checks.";
    if args.len() == 2 {
        let issues = errors
            .iter()
            .map(|d| {
                format!(
                    r#"{{"file":{},"line":{},"code":{},"message":{}}}"#,
                    string(file),
                    d.line,
                    string(d.code),
                    string(&d.message)
                )
            })
            .collect::<Vec<_>>()
            .join(",");
        println!(
            r#"{{"status":"{status}","previous":{},"candidate":{},"versions":{versions},"scope":{},"diagnostics":[{issues}]}}"#,
            string(previous),
            string(candidate),
            string(scope)
        );
    } else {
        println!("{}  {previous} -> {candidate}", status.to_uppercase());
        for d in &errors {
            eprintln!("{file}: {d}");
        }
        println!("{scope}");
    }
    match status {
        "compatible" => 0,
        "unverified" => 2,
        _ => 1,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::parser::Parser;

    const OLD: &str = r#"
module Work
version 1
type Amount = Int where self > 0
type Answer { amount: Amount }
external Pay {
  send charge(n: Amount, timeout: Duration) -> OkCharge(String) | TimedOut | UncertainCrash
}
event { Approve(String) }
states v1 { Paying terminal Done }
machine Work(n: Amount) uses Pay {
  init() => {
    send Pay.charge(n, timeout: 1s)
    enter Paying
  }
  state Paying after 1h => Alarm {
    defer Approve
    on Alarm => enter Done
    on Pay.charge::{OkCharge | TimedOut | UncertainCrash} => enter Done
  }
}
view v1 -> Answer { Paying | Done => Answer { amount: 1 } }
"#;

    fn parse(source: &str) -> Program {
        let p = Parser::parse_source(source).unwrap();
        assert!(Checker::check(&p).is_empty(), "{:?}", Checker::check(&p));
        crate::decision::Module::lower(&p).unwrap();
        p
    }

    #[test]
    fn an_old_firing_can_leave_a_snapshot_without_a_clock() {
        let old = parse(&OLD.replace("on Alarm => enter Done",
            "on Alarm => if n > 10 { enter Done } else { stay Paying }"));
        assert!(compare(&old, &old).is_empty());
        let errors = compare(&old, &parse(OLD));
        assert!(errors.iter().any(|e| e.code == "E0414" && e.message.contains("does not arm")));
        assert!(compare(&parse(OLD), &old).is_empty());
    }

    #[test]
    fn a_fired_timer_needs_continued_deferral_in_the_mapped_state() {
        let old = parse(&OLD.replace("on Alarm => enter Done", "defer Alarm"));
        assert!(compare(&old, &old).is_empty());
        let lost = compare(&old, &parse(OLD));
        assert!(lost
            .iter()
            .any(|e| e.code == "E0413" && e.message.contains("Alarm")));
    }

    #[test]
    fn compare_real_frames_and_deliveries_before_deployment() {
        let old = parse(OLD);
        let next = OLD.replace("version 1", "version 2").replace(
            "machine Work",
            r#"
states v2 { Paying terminal Done }
migrate v1 -> v2 { Paying => Paying Done => Done }
machine Work"#,
        );
        assert!(compare(&old, &parse(&next)).is_empty());
        assert!(compare(&old, &parse(&OLD.replace("1h", "2h"))).is_empty());
        for (from, to, code) in [
            ("Alarm", "AlarmRenamed", "E0414"),
            ("defer Approve", "ignore Approve", "E0413"),
            ("defer Approve", "on Approve(who) => enter Done", "E0413"),
            ("Approve(String)", "Approve(Int)", "E0413"),
            ("OkCharge(String)", "OkCharge(Int)", "E0412"),
            ("send charge", "send readonly charge", "E0412"),
            ("charge", "debit", "E0412"),
            ("self > 0", "self > -1", "E0410"),
            (
                "type Answer { amount: Amount }",
                "type Answer { amount: Int }",
                "E0416",
            ),
            ("view v1", "view v2", "E0416"),
            (
                "states v1 { Paying",
                "states v1 { Paying { omitted: Int }",
                "E0411",
            ),
            ("Paying => Paying", "Paying => Done", "E0411"),
        ] {
            let candidate = parse(&next.replace(from, to));
            let errors = compare(&old, &candidate);
            assert!(errors.iter().any(|d| d.code == code), "{from} {errors:?}");
        }
        // A body-only change may break the client while keeping its shape.
        let changed = next.replace("amount: 1", "amount: 2");
        assert!(compare(&old, &parse(&changed)).is_empty());
    }
}
