//! Keep the two issuing positions. Their payloads can agree even when
//! they read separate linear records. Consider only the prefix consisting
//! of launch and two consecutive, successful deliveries of this reply.
use super::{substitute, Commit, Exit, Flow, Issued, Machine, Origin, Release, Step};
use crate::json::string;

#[derive(PartialEq)]
enum Effect {
    Write,
    Close,
}
use Effect::{Close, Write};

// Flow also records possible sends under a conditional borrow. Before
// using its order or multiplicity, check the exact lowered decision.
// A direct commit has only one incoming edge from this handler.
fn turn<'a>(
    m: &'a Machine,
    flow: &'a Flow,
    from: &str,
    event: &str,
    operation: &str,
    expected: &[Effect],
) -> Option<(&'a str, &'a Commit)> {
    let d = if from.is_empty() {
        &m.initial
    } else {
        let state = m.states.iter().find(|s| s.source.state_tag == from)?;
        &state
            .reactions
            .iter()
            .find(|r| r.patterns.iter().any(|p| p.event_key == event))?
            .body
    };
    let Exit::Commit {
        target,
        entered: true,
        timer: None,
        ..
    } = &d.exit
    else {
        return None;
    };
    if target.is_terminal != (expected == [Close]) {
        return None;
    }
    let mut effects = expected.iter();
    for step in &d.steps {
        match step {
            Step::Let { .. } | Step::Emit { .. } => {}
            Step::Close { .. } if effects.next() == Some(&Close) => {}
            Step::Send {
                key,
                local: false,
                readonly: false,
                bind: None,
                ..
            } if key == operation && effects.next() == Some(&Write) => {}
            _ => return None,
        }
    }
    if effects.next().is_some() {
        return None;
    }
    let mut edges = flow
        .incoming
        .get(&target.tag)?
        .iter()
        .filter(|c| c.from == from && c.trigger == event);
    let only = edges.next()?;
    edges.next().is_none().then_some((&target.tag, only))
}

fn close<'a>(flow: &'a Flow, state: &str, reply: &str) -> Option<&'a Release> {
    flow.releases
        .iter()
        .find(|r| r.state == state && r.reply == reply && r.unconditional)
}

fn slot(origin: &Origin) -> Option<String> {
    let Origin::Path(path) = origin else {
        return None;
    };
    (path.first()? == "saved" && path.iter().all(|s| !s.starts_with('@'))).then(|| path.join("."))
}

fn fresh(origin: &Origin) -> bool {
    matches!(origin, Origin::Path(p) if p.len() == 2 && p[0] == "new")
}

pub(super) fn read(command: &Issued) -> Option<&(String, String, Origin)> {
    let [single] = command.reads.as_slice() else {
        return None;
    };
    if command
        .params
        .keys()
        .filter(|k| !matches!(k.as_str(), "timeout" | "safe_until"))
        .count()
        != 1
    {
        return None;
    }
    Some(single)
}

pub(super) fn proof(m: &Machine, flow: &Flow, op: &str, reply: &str) -> Option<String> {
    let (first, init) = turn(m, flow, "", "", op, &[Write, Write])?;
    let (second, advance) = turn(m, flow, first, reply, op, &[Close, Write])?;
    let (terminal, _) = turn(m, flow, second, reply, op, &[Close])?;
    let a = close(flow, first, reply)?;
    let b = close(flow, second, reply)?;
    // Trace both whole objects back to launch. A reconstructed handle,
    // a joined choice of paths or an arbitrary input is not a fresh token.
    let carried = substitute(&b.value, &advance.saved)?;
    let left = substitute(&a.value, &init.saved)?;
    let right = substitute(&carried, &init.saved)?;
    if !fresh(&left) || !fresh(&right) || left == right {
        return None;
    }
    let [x, y] = init.sent.as_slice() else {
        return None;
    };
    let [z] = advance.sent.as_slice() else {
        return None;
    };
    let (argument, field, source) = read(z)?;
    if *source != carried {
        return None;
    }
    let closed = slot(&a.value)?;
    let retained = slot(&carried)?;
    let current = slot(&b.value)?;
    let original = |cmd: &Issued| {
        let (param, name, token) = read(cmd)?;
        if param != argument || name != field {
            return None;
        }
        if *token == left {
            Some(&closed)
        } else if *token == right {
            Some(&retained)
        } else {
            None
        }
    };
    let (p, q) = (original(x)?, original(y)?);
    if p == q {
        return None;
    }
    Some(format!(
        concat!(
            r#"{{"argument":{},"field":{},"state":{},"issued":["#,
            r#"{{"line":{},"slot":{}}},{{"line":{},"slot":{}}}],"#,
            r#""closed":{},"closeLine":{},"ordinal":{},"retained":{},"sendLine":{},"#,
            r#""next":{},"carried":{},"nextCloseLine":{},"nextOrdinal":{},"terminal":{},"#,
            r#""scope":"All fresh inputs and successful decisions. Launch, then this reply from either write, then this reply from the new write. No intervening decisions. Local handles only."}}"#
        ),
        string(argument),
        string(field),
        string(first),
        x.line,
        string(p),
        y.line,
        string(q),
        string(&closed),
        a.line,
        a.ordinal,
        string(&retained),
        z.line,
        string(second),
        string(&current),
        b.line,
        b.ordinal,
        string(terminal)
    ))
}
