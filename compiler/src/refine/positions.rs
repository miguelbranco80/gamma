//! Line numbers name private temporaries for match and if-let. Assign
//! stable positions in the *checked control tree*, never by replacing
//! text in generated code. Keep the actual source metadata for replay.
use crate::decision::{Decision, Exit, Module, Step};

fn steps(body: &mut [Step<'_>], next: &mut usize) {
    for s in body {
        if let Step::Borrow { yes, no, line, .. } = s {
            *line = *next;
            *next += 1;
            steps(yes, next);
            steps(no, next);
        }
    }
}

fn decision(d: &mut Decision<'_>, next: &mut usize) {
    steps(&mut d.steps, next);
    match &mut d.exit {
        Exit::Case { line, arms, .. } => {
            *line = *next;
            *next += 1;
            for arm in arms {
                decision(&mut arm.body, next);
            }
        }
        Exit::Branch { yes, no, .. } => {
            decision(yes, next);
            decision(no, next);
        }
        Exit::Commit { .. } => {}
    }
}

pub(super) fn canonicalize(module: &mut Module<'_>) {
    if let Some(m) = &mut module.machine {
        let mut next = 0;
        decision(&mut m.initial, &mut next);
        for s in &mut m.states {
            for on in &mut s.reactions {
                decision(&mut on.body, &mut next);
            }
        }
    }
}
