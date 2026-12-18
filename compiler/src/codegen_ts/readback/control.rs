//! A branch can call the right printer on the wrong body. Check the gaps
//! between body spans, then require each span to belong to that arm's
//! decision. No code generation, source line identity or runtime markers.
#[cfg(test)]
mod tests;

use super::Reader;
use crate::decision::{Decision, Exit, Machine};
use std::collections::{BTreeMap, BTreeSet};

pub struct Block<'b, 'p> {
    pub source: &'b Decision<'p>,
    pub start: usize,
    pub end: usize,
}

struct Cursor<'a> {
    output: &'a str,
    at: usize,
}

impl<'a> Cursor<'a> {
    fn line(&mut self) -> Option<&'a str> {
        loop {
            let (s, _) = self.output.get(self.at..)?.split_once('\n')?;
            self.at += s.len() + 1;
            let s = s.trim_start();
            if !s.starts_with("//") {
                return Some(s);
            }
        }
    }
    fn want(&mut self, s: &str) -> Option<()> {
        (self.line()? == s).then_some(())
    }
    fn body(&mut self, slot: &Block, expected: &Decision) -> Option<()> {
        if self.at != slot.start
            || slot.end <= slot.start
            || slot.end > self.output.len()
            || !std::ptr::eq(slot.source, expected)
        {
            return None;
        }
        self.at = slot.end;
        Some(())
    }
    fn binding(&mut self, name: &str, source: &str) -> Option<()> {
        let s = self.line()?.strip_prefix("const ")?;
        let local = if name == "self" {
            s
        } else {
            s.strip_prefix("g$")?
        };
        (local
            .strip_prefix(name)?
            .strip_prefix(" = ")?
            .strip_suffix(';')?
            == source)
            .then_some(())
    }
    fn key(&mut self) -> Option<&'a str> {
        self.line()?.strip_prefix("case \"")?.strip_suffix("\":")
    }
    fn unchanged(&mut self, defer: bool) -> Option<()> {
        let s = self
            .line()?
            .strip_prefix("return { nextState: state, entered: false, ")?;
        let rest = if defer {
            s.strip_prefix("deferred: true, ")?
        } else {
            s
        };
        (rest == "emits: [], outboxCmds: [], cancelledAttempts: [], timers: [] };").then_some(())
    }
}

pub fn branch(
    out: &str,
    start: usize,
    exit: &Exit,
    blocks: &[Block],
    sealed: &BTreeSet<String>,
) -> bool {
    let mut cursor = Cursor {
        output: out,
        at: start,
    };
    let mut ok = || -> Option<()> {
        match exit {
            Exit::Branch { cond, yes, no } => {
                let [a, b] = blocks else { return None };
                let expr = cursor.line()?.strip_prefix("if (")?.strip_suffix(") {")?;
                Reader::new(expr, sealed, None)
                    .expression(cond)
                    .then_some(())?;
                cursor.body(a, yes)?;
                cursor.want("} else {")?;
                cursor.body(b, no)?;
            }
            Exit::Case {
                scrutinee, arms, ..
            } => {
                let (temp, expr) = cursor
                    .line()?
                    .strip_prefix("const ")?
                    .strip_suffix(';')?
                    .split_once(" = ")?;
                temp.strip_prefix("_m")?;
                Reader::new(expr, sealed, None)
                    .expression(scrutinee)
                    .then_some(())?;
                cursor.want(&format!("switch ({temp}.tag) {{"))?;
                if arms.len() != blocks.len() {
                    return None;
                }
                for (arm, slot) in arms.iter().zip(blocks) {
                    cursor.want(&format!("case \"{}\": {{", arm.tag))?;
                    if let Some(name) = arm.binding {
                        cursor.binding(name, &format!("{temp}.value"))?;
                    }
                    cursor.body(slot, &arm.body)?;
                    cursor.want("}")?;
                }
            }
            Exit::Commit { .. } => return None,
        }
        cursor.want("}")
    };
    ok().is_some() && cursor.at == out.len()
}

// Explicit deferrals and handlers must precede the silent fallback for
// replies and timers. Use source keys for the dispatch association, even
// if the metadata for the same state elsewhere in the module is correct.
pub fn dispatch(
    out: &str,
    start: usize,
    machine: &Machine,
    handlers: &[Block],
    scoped: &[String],
    terminals: &[String],
    types: &BTreeMap<String, String>,
) -> Option<usize> {
    let mut cursor = Cursor {
        output: out,
        at: start,
    };
    let mut at = machine.decl.line;
    let mut blocks = handlers.iter();
    let mut ok = || -> Option<()> {
        cursor.want("switch (state.tag) {")?;
        for state in &machine.states {
            let s = state.source;
            at = s.line;
            cursor.want(&format!("case \"{}\": {{", s.state_tag))?;
            if let Some(name) = &s.binding {
                cursor.binding(name, "state.value")?;
            }
            cursor.want("switch (event.kind) {")?;
            let mut silent: BTreeSet<_> = scoped
                .iter()
                .map(String::as_str)
                .chain(s.ignores.iter().map(|(key, _)| key.as_str()))
                .collect();
            for (key, _) in &s.defers {
                (cursor.key()? == key).then_some(())?;
                cursor.unchanged(true)?;
                silent.remove(key.as_str());
            }
            for on in &state.reactions {
                at = on.line;
                for p in on.patterns {
                    (cursor.key()? == p.event_key).then_some(())?;
                    silent.remove(p.event_key.as_str());
                }
                cursor.want("{")?;
                let first = on.patterns.first()?;
                if let Some(name) = &first.binding {
                    let ty = types
                        .get(&first.event_key)
                        .map_or("unknown", String::as_str);
                    cursor.binding(name, &format!("$snapshotValue(event.payload) as {ty}"))?;
                }
                cursor.body(blocks.next()?, &on.body)?;
                cursor.want("}")?;
            }
            at = s.line;
            if !silent.is_empty() {
                // Two states can declare the same timer name. Their
                // fallback labels all point at this same silent return.
                let mut found = BTreeSet::new();
                while out.get(cursor.at..)?.trim_start().starts_with("case \"") {
                    found.insert(cursor.key()?);
                }
                (found == silent).then_some(())?;
                cursor.unchanged(false)?;
            }
            cursor.want("default:")?;
            cursor
                .line()?
                .strip_prefix("throw new Error(")?
                .strip_suffix(");")?;
            cursor.want("}")?;
            cursor.want("}")?;
        }
        for tag in terminals {
            cursor.want(&format!("case {tag}:"))?;
        }
        if !terminals.is_empty() {
            cursor.unchanged(false)?;
        }
        cursor.want("}")
    };
    (ok().is_none() || cursor.at != out.len() || blocks.next().is_some()).then_some(at)
}
