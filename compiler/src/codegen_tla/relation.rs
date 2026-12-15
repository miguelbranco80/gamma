//! One list of labelled steps for Next, trace replay and source locations.
use super::{Diagnostic, Location};
use crate::ast::Program;
use std::collections::BTreeMap;
use std::fmt::Write;

pub(super) fn emit(
    out: &mut String,
    source: &Program,
    actions: Vec<(String, Location)>,
    locations: &mut BTreeMap<String, Location>,
    has_cutoff: bool,
) -> Result<(), Vec<Diagnostic>> {
    let mut cases: BTreeMap<String, Vec<String>> = BTreeMap::new();
    let _ = writeln!(out, "Next ==");
    if has_cutoff {
        let _ = writeln!(out, "  \\/ ClockAdvancePastSafe");
    }
    for (name, at) in actions {
        if let Some(prior) = locations.get(&name) {
            return Err(vec![Diagnostic {
                code: "E0818",
                line: at.line,
                message: format!(
                    "ambiguous TLA+ action `{name}` for `{}` and `{}`",
                    prior.event, at.event
                ),
                help: Some("Rename one state or event to distinguish the two actions.".into()),
            }]);
        }
        let _ = writeln!(out, "  \\/ {name}");
        cases
            .entry(at.event.clone())
            .or_default()
            .push(name.clone());
        locations.insert(name, at);
    }
    let _ = writeln!(out, "  \\/ TerminalStutter\n");

    // Ignoring ordinary caller input is observable in a trace. Do not add a
    // self-loop to Next, which would let TLC miss an otherwise deadlocked state.
    // Ignored replies, timers and queued inputs have their own real actions.
    for block in source.machine.iter().flat_map(|m| &m.handlers) {
        for (event, _) in &block.ignores {
            if source.events.iter().any(|e| &e.tag == event) {
                cases.entry(event.clone()).or_default().push(format!(
                    "(state = \"{}\" /\\ ~replay_pending /\\ UNCHANGED vars)",
                    block.state_tag
                ));
            }
        }
    }

    let _ = writeln!(
        out,
        "\\* Projected event steps for trace validation. Unknown input cannot advance the trace."
    );
    let _ = writeln!(out, "StepForEvent(ev) ==");
    let mut prefix = "  CASE";
    if has_cutoff {
        // Outside Gamma's identifier and reply alphabets.
        let _ = writeln!(out, "{prefix} ev = \"@clock_past_safe\" -> ClockAdvancePastSafe");
        prefix = "    []";
    } else if cases.is_empty() {
        let _ = writeln!(out, "  FALSE\n");
        return Ok(());
    }
    for (event, steps) in cases {
        let _ = writeln!(out, "{prefix} ev = \"{event}\" -> ({})", steps.join(" \\/ "));
        prefix = "    []";
    }
    let _ = writeln!(out, "    [] OTHER -> FALSE\n");
    Ok(())
}

#[cfg(test)]
mod tests {
    use crate::{checker::Checker, codegen_tla::emit_tla, decision::Module, parser::Parser};

    #[test]
    fn two_source_locations_cannot_share_the_same_tlc_label() {
        let p = Parser::parse_source(
            "module Labels
             version 1
             event { B_C C }
             states v1 { A A_B terminal Done }
             machine Labels {
               init() => enter A
               state A { on B_C => enter A_B ignore C }
               state A_B { on C => enter Done ignore B_C }
             }",
        )
        .unwrap();
        let errors = Checker::check(&p);
        assert!(errors.is_empty(), "{errors:?}");
        let module = Module::lower(&p).unwrap();
        let errors = emit_tla(&module, "labels.gamma").err().unwrap();
        assert_eq!(errors[0].code, "E0818");
        assert!(errors[0].message.contains("Step_A_B_C"));
    }
}
