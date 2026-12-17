//! Compare views and effects under a relation on nonterminal tags. The
//! original experiment also requires every terminal payload to agree.
//! Neither relation establishes raw decision or upgrade equivalence.
mod display;
use super::split_cases;
use crate::{
    ast::*,
    json,
    refine::{emitted, ensure, input, Check, Input},
};

type Pair = (String, String);
const LIMIT: usize = 128;
const PREFIX: &str = "GammaProjectionPair";

fn states(p: &Program) -> &[StateVariantDecl] {
    &p.state_versions[0].states
}

fn state<'a>(p: &'a Program, tag: &str) -> Check<&'a StateVariantDecl> {
    states(p)
        .iter()
        .find(|s| s.tag == tag)
        .ok_or_else(|| format!("Unknown state {tag}"))
}

fn prepare(path: &str) -> Check<Input> {
    let mut side = input(path)?;
    let p = &mut side.program;
    p.contract = side.enforcement.take();
    ensure(!side.source.contains(PREFIX), "Reserved projection tag")?;
    ensure(!p.views.is_empty(), "A public view is required")?;
    ensure(
        p.imports.is_empty() && !p.externals.iter().any(ExternalDecl::is_local),
        "Expected an explicit machine without imports or local ports",
    )?;
    let m = p.machine.as_ref().ok_or("Missing machine")?;
    ensure(
        !m.is_task && m.service_key.is_none(),
        "Tickets and tasks are outside this check",
    )?;
    for h in &m.handlers {
        ensure(!state(p, &h.state_tag)?.is_terminal, "Unexpected terminal handler")?;
    }
    Ok(side)
}

// Pairs include all syntactically aligned branches, even infeasible ones.
// The same source state may have different partners on different paths.
struct Relation<'a> {
    before: &'a Program,
    after: &'a Program,
    pairs: Vec<Pair>,
}

impl Relation<'_> {
    fn target(&mut self, a: &mut String, b: &mut String) -> Check<()> {
        let x = state(self.before, a)?;
        let y = state(self.after, b)?;
        if x.is_terminal || y.is_terminal {
            return ensure(x.is_terminal && y.is_terminal && a == b, "Different terminal result");
        }
        let index = match self.pairs.iter().position(|(l, r)| l == a && r == b) {
            Some(i) => i,
            None => {
                ensure(self.pairs.len() < LIMIT, "Too many state pairs")?;
                self.pairs.push((a.clone(), b.clone()));
                self.pairs.len() - 1
            }
        };
        *a = format!("{PREFIX}{index}");
        *b = a.clone();
        Ok(())
    }

    // Traverse both continuations even for a constant guard. Never turn
    // 'stay' into 'enter'. Entry can drop pending calls and re-arm timers.
    // Every untouched test, payload and effect is compared after lowering.
    fn align(&mut self, left: &mut Block, right: &mut Block) -> Check<()> {
        use Transition::*;
        match (&mut left.tail, &mut right.tail) {
            (Enter { state_tag: a, .. }, Enter { state_tag: b, .. })
            | (Stay { state_tag: a, .. }, Stay { state_tag: b, .. }) => self.target(a, b),
            (
                If {
                    then_block: x,
                    else_block: y,
                    ..
                },
                If {
                    then_block: u,
                    else_block: v,
                    ..
                },
            ) => {
                self.align(x, u)?;
                self.align(y, v)
            }
            (Match { arms: a, .. }, Match { arms: b, .. }) => {
                ensure(a.len() == b.len(), "Changed case count")?;
                for (x, y) in a.iter_mut().zip(b) {
                    ensure(x.tag == y.tag && x.binding == y.binding, "Changed match arms")?;
                    self.align(&mut x.block, &mut y.block)?;
                }
                Ok(())
            }
            _ => Err("Different control flow or entry semantics".into()),
        }
    }
}

fn terminals(p: &Program) -> Program {
    let mut output = p.clone();
    output.state_versions[0].states.retain(|s| s.is_terminal);
    output.machine.as_mut().unwrap().handlers.clear();
    for view in &mut output.views {
        view.arms
            .retain(|arm| states(p).iter().any(|s| s.is_terminal && s.tag == arm.tag));
    }
    output
}

fn copy_state(source: &Program, output: &mut Program, tag: &str, i: usize) -> Check<StateBlock> {
    let fresh = format!("{PREFIX}{i}");
    let mut decl = state(source, tag)?.clone();
    decl.tag = fresh.clone();
    output.state_versions[0].states.push(decl);
    for (view, target) in source.views.iter().zip(&mut output.views) {
        let mut arm = view
            .arms
            .iter()
            .find(|a| a.tag == tag)
            .ok_or("Missing view case")?
            .clone();
        arm.tag = fresh.clone();
        target.arms.push(arm);
    }
    let mut handler = source
        .machine
        .as_ref()
        .unwrap()
        .handlers
        .iter()
        .find(|h| h.state_tag == tag)
        .ok_or("Missing nonterminal handler")?
        .clone();
    handler.state_tag = fresh;
    ensure(split_cases(&mut handler), "Unsupported dispatch group")?;
    Ok(handler)
}

pub(crate) fn plan(before: &str, after: &str, displays_only: bool) -> Check<String> {
    let mut first_input = prepare(before)?;
    let mut second_input = prepare(after)?;
    let omitted = if displays_only {
        let mut paths = display::erase(&mut first_input)?;
        paths.extend(display::erase(&mut second_input)?);
        format!(
            r#","omitted":[{}]"#,
            json::strings(&paths.into_iter().collect::<Vec<_>>())
        )
    } else {
        String::new()
    };
    let (a, b) = (&first_input.program, &second_input.program);
    ensure(
        a.machine.as_ref().unwrap().name == b.machine.as_ref().unwrap().name,
        "Changed machine name",
    )?;
    let mut graph = Relation {
        before: a,
        after: b,
        pairs: vec![],
    };
    let (mut left, mut right) = (terminals(a), terminals(b));
    graph.align(
        &mut left.machine.as_mut().unwrap().init.body,
        &mut right.machine.as_mut().unwrap().init.body,
    )?;
    let mut i = 0;
    while i < graph.pairs.len() {
        let (x, y) = &graph.pairs[i];
        let mut first = copy_state(a, &mut left, x, i)?;
        let mut second = copy_state(b, &mut right, y, i)?;
        ensure(first.ons.len() == second.ons.len(), "Changed handlers")?;
        for (l, r) in first.ons.iter_mut().zip(&mut second.ons) {
            ensure(l.patterns[0].event_key == r.patterns[0].event_key, "Changed event")?;
            graph.align(&mut l.body, &mut r.body)?;
        }
        left.machine.as_mut().unwrap().handlers.push(first);
        right.machine.as_mut().unwrap().handlers.push(second);
        i += 1;
    }
    ensure(
        states(a)
            .iter()
            .all(|s| s.is_terminal || graph.pairs.iter().any(|(x, _)| x == &s.tag))
            && states(b)
                .iter()
                .all(|s| s.is_terminal || graph.pairs.iter().any(|(_, y)| y == &s.tag)),
        "Unpaired nonterminal state",
    )?;
    // Recheck both copies. Pair discovery alone says nothing about the
    // tests, effects, timer metadata, declarations, guards or public views.
    let common = emitted(&left)?;
    ensure(common == emitted(&right)?, "Unequal projected programs")?;
    let pairs = graph
        .pairs
        .iter()
        .map(|(x, y)| format!("[{},{}]", json::string(x), json::string(y)))
        .collect::<Vec<_>>()
        .join(",");
    Ok(format!(
        r#"{{"before":{},"after":{},"common":{},"pairs":[{}]{omitted}}}"#,
        json::string(&first_input.source),
        json::string(&second_input.source),
        json::string(&common),
        pairs
    ))
}
