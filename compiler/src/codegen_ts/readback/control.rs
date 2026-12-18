//! A branch can call the right printer on the wrong body. Check the gaps
//! between body spans, then require each span to belong to that arm's
//! decision. No code generation, source line identity or runtime markers.
#[cfg(test)]
mod tests;

use super::Reader;
use crate::ast::Expr;
use crate::decision::{Decision, Exit, Machine, Step};
use std::collections::{BTreeMap, BTreeSet};

pub type Block<'b, 'p> = Span<'b, Decision<'p>>;

pub struct Span<'b, T: ?Sized> {
    pub source: &'b T,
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
    fn body<T: ?Sized>(&mut self, slot: &Span<T>, expected: &T) -> Option<()> {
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
    fn conditional<T>(
        &mut self,
        cond: &Expr,
        expected: [&T; 2],
        arms: &[Span<T>],
        sealed: &BTreeSet<String>,
        owner: Option<&str>,
    ) -> Option<()> {
        let [a, b] = arms else { return None };
        let expr = self.line()?.strip_prefix("if (")?.strip_suffix(") {")?;
        Reader::new(expr, sealed, owner)
            .expression(cond)
            .then_some(())?;
        self.body(a, expected[0])?;
        self.want("} else {")?;
        self.body(b, expected[1])?;
        self.want("}")
    }
    fn discriminant(
        &mut self,
        prefix: &str,
        scrutinee: &Expr,
        sealed: &BTreeSet<String>,
    ) -> Option<&'a str> {
        let (temp, expr) = self
            .line()?
            .strip_prefix("const ")?
            .strip_suffix(';')?
            .split_once(" = ")?;
        let suffix = temp.strip_prefix(prefix)?;
        if !suffix
            .split('_')
            .all(|s| !s.is_empty() && s.bytes().all(|c| c.is_ascii_digit()))
        {
            return None;
        }
        Reader::new(expr, sealed, None)
            .expression(scrutinee)
            .then_some(temp)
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

// Pure helper bodies use statements for top-level conditionals. Their
// nested expression form is handled by the expression reader.
pub fn helper(
    out: &str,
    start: usize,
    expr: &Expr,
    arms: &[Span<Expr>],
    sealed: &BTreeSet<String>,
    owner: Option<&str>,
) -> bool {
    let Expr::If {
        cond,
        then_expr,
        else_expr,
        ..
    } = expr
    else {
        return false;
    };
    let mut c = Cursor {
        output: out,
        at: start,
    };
    c.conditional(
        cond,
        [then_expr.as_ref(), else_expr.as_ref()],
        arms,
        sealed,
        owner,
    )
    .is_some()
        && c.at == out.len()
}

// An if-let borrows a payload but does not commit a transition. Both
// continuations may be empty. The discriminant must be evaluated once.
pub fn borrow(
    out: &str,
    start: usize,
    step: &Step,
    first: &Span<[Step]>,
    second: Option<&Span<[Step]>>,
    sealed: &BTreeSet<String>,
) -> bool {
    let Step::Borrow {
        tag,
        binding,
        scrutinee,
        yes,
        no,
        ..
    } = step
    else {
        return false;
    };
    let mut c = Cursor {
        output: out,
        at: start,
    };
    let mut check = || -> Option<()> {
        let temp = c.discriminant("_if", scrutinee, sealed)?;
        c.want(&format!("if ({temp}.tag === \"{tag}\") {{"))?;
        if let Some(name) = binding {
            c.binding(name, &format!("{temp}.value"))?;
        }
        if yes.is_empty() {
            (first.source.is_empty() && first.start == c.at && first.end == c.at).then_some(())?;
        } else {
            c.body(first, yes.as_slice())?;
        }
        if no.is_empty() {
            second.is_none().then_some(())?;
        } else {
            c.want("} else {")?;
            c.body(second?, no.as_slice())?;
        }
        c.want("}")
    };
    check().is_some() && c.at == out.len()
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
                return cursor.conditional(cond, [yes.as_ref(), no.as_ref()], blocks, sealed, None);
            }
            Exit::Case {
                scrutinee, arms, ..
            } => {
                let temp = cursor.discriminant("_m", scrutinee, sealed)?;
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

// The caller supplies an already checked initializer. When a name is
// reused, it must remain visible while evaluating its replacement.
pub fn declaration(output: &str, name: &str, value: &str, depth: usize, prior: bool) -> bool {
    let mut c = Cursor { output, at: 0 };
    let mut check = || -> Option<()> {
        if prior {
            let temp = format!("$let{depth}");
            let init = c
                .line()?
                .strip_prefix("const ")?
                .strip_prefix(&temp)?
                .strip_prefix(" = ")?
                .strip_suffix(';')?;
            (init == value).then_some(())?;
            c.want("{")?;
            c.binding(name, &temp)
        } else {
            c.binding(name, value)
        }
    };
    check().is_some() && c.at == output.len()
}

impl Reader<'_> {
    // A correct push can still be lost if its collection does not reach
    // the runner. Check the complete return that contains the state.
    pub fn commit(mut self, exit: &Exit, local: bool) -> bool {
        self.result(exit, local).is_some() && self.text.is_empty()
    }

    fn result(&mut self, exit: &Exit, local: bool) -> Option<()> {
        let Exit::Commit {
            target,
            payload,
            entered,
            timer,
            ..
        } = exit
        else {
            return None;
        };
        self.take("return { nextState: ")?;
        self.variant(&target.tag, payload)?;
        self.take(", entered: ")?;
        self.take(if *entered { "true" } else { "false" })?;
        self.take(", emits, outboxCmds, cancelledAttempts, ")?;
        if local {
            self.take("transfers, ")?;
        }
        self.take("timers: [")?;
        if let Some(t) = timer {
            self.take("{ name: ")?;
            self.string(&t.event_name)?;
            self.take(", delayMs: ")?;
            self.take(&t.duration_ms.to_string())?;
            self.take(" }")?;
        }
        self.take("]")?;
        if *entered || timer.is_some() {
            self.take(" as TimerSpec[]")?;
        }
        self.take(" };")
    }
}
