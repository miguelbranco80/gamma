//! Whole-object transfers for the private batch probe. No inferred key.
//! Restrict each decision to one unconditional commit and every saved
//! position to a direct slot of the same nominal linear record.
use super::{
    initial_pair::read, to_camel, Decision, Exit, ExternalOp, Flow, Machine, Origin, Program, Step,
    Tracking, VariantPayload,
};
use crate::json::string;

fn source(value: &Origin, initial: bool) -> Option<String> {
    let Origin::Path(path) = value else {
        return None;
    };
    let root = if initial { "new" } else { "saved" };
    (path.first()? == root && path.len() <= 2).then(|| string(&path.join(".")))
}

pub(crate) fn batch_moves(p: &Program, m: &Machine) -> Option<String> {
    if m.initial
        .steps
        .iter()
        .filter(|s| matches!(s, Step::Send { .. }))
        .count()
        < 2
    {
        return None;
    }
    let mut subjects = vec![];
    for ext in &p.externals {
        if !m.decl.uses.contains(&ext.name) {
            continue;
        }
        for op in &ext.ops {
            if let ExternalOp::Send { name, replies, .. } = op {
                for r in replies {
                    if let Some(ty) = &r.closes_type {
                        subjects.push((ty.as_str(), format!("{}.{name}::{}", ext.name, r.tag)));
                    }
                }
            }
        }
    }
    let [(ty, reply)] = subjects.as_slice() else {
        return None;
    };
    let flow = Flow::read(p, m, Tracking::WholeHandle);
    if !(2..=4).contains(&flow.next_handle) || !flow.handles.contains(*ty) {
        return None;
    }
    // Name a launch allocation by its actual constructor, independent
    // of the order in which handles are saved or commands are issued.
    let mut sites = vec![];
    for (index, step) in m.initial.steps.iter().enumerate() {
        if let Step::Let {
            value: crate::ast::Expr::RecordLit {
                type_name, line, ..
            },
            ..
        } = step
        {
            if type_name == ty {
                sites.push(format!(r#"{{"index":{index},"line":{line}}}"#));
            }
        }
    }
    if sites.len() != flow.next_handle {
        return None;
    }
    let mut rows = vec![];
    let mut row = |from: &str, event: &str, d: &Decision| -> Option<()> {
        let Exit::Commit {
            target, entered, ..
        } = &d.exit
        else {
            return None;
        };
        // Flow records both arms of a borrow. Those sends aren't unconditional.
        if d.steps
            .iter()
            .any(|s| !matches!(s, Step::Let { .. } | Step::Close { .. } | Step::Send { .. }))
        {
            return None;
        }
        let initial = from.is_empty();
        let edge = flow
            .incoming
            .get(&target.tag)?
            .iter()
            .find(|e| e.from == from && e.trigger == event)?;
        let mut saved = vec![];
        match &target.payload {
            VariantPayload::Unit if target.is_terminal => {}
            _ if target.is_terminal => return None,
            VariantPayload::Single(t) if t.name == *ty && t.args.is_empty() => {
                saved.push(format!(r#""saved":{}"#, source(&edge.saved, initial)?));
            }
            VariantPayload::Fields(fs) if fs.len() <= 4 => {
                for f in fs {
                    if f.ty.name != *ty || !f.ty.args.is_empty() {
                        return None;
                    }
                    let slot = string(&format!("saved.{}", to_camel(&f.name)));
                    let value = edge.saved.clone().get(&f.name);
                    saved.push(format!("{slot}:{}", source(&value, initial)?));
                }
            }
            _ => return None,
        }
        let mut sends = vec![];
        for cmd in &edge.sent {
            let (arg, field, obj) = read(cmd)?;
            sends.push(format!(
                r#"{{"line":{},"argument":{},"field":{},"source":{}}}"#,
                cmd.line,
                string(&to_camel(arg)),
                string(&to_camel(field)),
                source(obj, initial)?
            ));
        }
        let mut closes = vec![];
        for c in flow
            .releases
            .iter()
            .filter(|r| r.state == from && r.reply == event)
        {
            if !c.unconditional {
                return None;
            }
            closes.push(format!(
                r#"{{"line":{},"ordinal":{},"source":{}}}"#,
                c.line,
                c.ordinal,
                source(&c.value, false)?
            ));
        }
        if closes.len() != usize::from(event == reply) {
            return None;
        }
        rows.push(format!(
            r#"{{"from":{},"event":{},"to":{},"entered":{entered},"saved":{{{}}},"sends":[{}],"closes":[{}]}}"#,
            string(from),string(event),string(&target.tag),saved.join(","),sends.join(","),closes.join(",")
        ));
        Some(())
    };
    row("", "", &m.initial)?;
    for state in &m.states {
        for on in &state.reactions {
            for pat in on.patterns {
                row(&state.source.state_tag, &pat.event_key, &on.body)?;
            }
        }
    }
    Some(format!(
        r#"{{"resource":{},"reply":{},"allocations":{},"sites":[{}],"rows":[{}]}}"#,
        string(ty),
        string(reply),
        flow.next_handle,
        sites.join(","),
        rows.join(",")
    ))
}
