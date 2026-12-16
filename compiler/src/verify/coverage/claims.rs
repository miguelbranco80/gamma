//! Read the original contract against the finite graph. This path must
//! never invoke the TLA+ formula or history renderers.
use super::{Problem, State, TlaOutput};
use crate::ast::{ContractItem, Expr, Formula, Program, ViewDecl, ViewPath, ViewValue};
use crate::codegen_tla::booleans::Slot;
use std::collections::{BTreeMap, BTreeSet};

#[derive(Default, Debug)]
pub(super) struct Claims<'p> {
    views: &'p [ViewDecl],
    view_slot: Option<String>,
    terminal: BTreeSet<&'p str>,
    remember: BTreeSet<&'p str>,
    pub(super) flags: BTreeMap<String, String>,
    pairs: BTreeMap<String, (&'p str, &'p str)>,
    counts: BTreeMap<String, u64>,
    safety: Vec<(&'p str, &'p Formula, usize)>,
    witnesses: BTreeMap<String, (&'p Formula, usize)>,
}

impl<'p> Claims<'p> {
    pub(super) fn read(p: &'p Program, model: &TlaOutput) -> Result<Self, Problem> {
        let mut c = Self {
            views: &p.views,
            view_slot: model.views.slot.clone(),
            ..Self::default()
        };
        for v in p.state_versions.iter().filter(|v| v.version == p.version) {
            c.terminal.extend(
                v.states
                    .iter()
                    .filter(|s| s.is_terminal)
                    .map(|s| s.tag.as_str()),
            );
        }
        c.remember
            .extend(p.events.iter().map(|event| event.tag.as_str()));
        for item in p.contract.iter().flat_map(|spec| &spec.items) {
            match item {
                ContractItem::Invariant {
                    name,
                    formula,
                    line,
                } => {
                    c.observe(formula);
                    c.safety.push((name, formula, *line));
                }
                ContractItem::Witness {
                    name,
                    formula,
                    line,
                } => {
                    c.observe(formula);
                    c.witnesses
                        .insert(format!("Reach_{name}"), (formula, *line));
                }
                ContractItem::Liveness { formula, .. } => c.observe(formula),
                _ => {}
            }
        }
        let bounds: BTreeMap<_, _> = model
            .counts
            .counters()
            .map(|(key, _, n)| (key.to_owned(), n))
            .collect();
        if c.flags != model.flags {
            return Err((
                0,
                "observed Boolean fields differ from the source contract".into(),
            ));
        }
        let declared = crate::codegen_tla::reply_inputs::declared(p);
        if c.flags.iter().any(|(e, f)| {
            !model
                .reply_inputs
                .get(e)
                .is_some_and(|fields| fields.contains(&Slot::Field(f.clone())))
        }) || model.reply_inputs.iter().any(|(e, fields)| {
            fields.is_empty()
                || fields.len() > crate::codegen_tla::reply_inputs::LIMIT
                || !declared.get(e).is_some_and(|row| fields.is_subset(row))
        }) {
            return Err((
                0,
                "reply inputs differ from the declared Boolean fields".into(),
            ));
        }
        if c.counts != bounds {
            return Err((
                0,
                "issued request thresholds differ from source contract".into(),
            ));
        }
        Ok(c)
    }

    // Project an extended event history to precisely what this source
    // requested. Do not infer visibility from which events happened to run.
    pub(super) fn retain_history(&self, state: &mut State) {
        state.seen.retain(|key| {
            self.remember.contains(key.as_str())
                || key
                    .strip_suffix("=true")
                    .or_else(|| key.strip_suffix("=false"))
                    .and_then(|name| name.rsplit_once('.'))
                    .is_some_and(|(e, field)| self.flags.get(e).is_some_and(|f| f == field))
        });
        if self.pairs.is_empty() {
            state.recent = None;
        } else if let Some(recent) = &mut state.recent {
            recent.retain(|pair| self.pairs.contains_key(pair));
        }
    }

    fn observe(&mut self, f: &'p Formula) {
        use Formula::*;
        match f {
            SeenFlag { event, field, .. } => {
                self.remember.insert(event);
                self.flags.insert(event.clone(), field.clone());
            }
            Seen(e, _) => {
                self.remember.insert(e);
            }
            SeenSince(e, reset, _) => {
                self.pairs.insert(format!("{e} since {reset}"), (e, reset));
            }
            Sent {
                external,
                operation,
                limit,
                ..
            } => {
                let n = self
                    .counts
                    .entry(format!("{external}.{operation}"))
                    .or_default();
                *n = (*n).max(limit + 1);
            }
            Not(a, _) => self.observe(a),
            And(a, b, _) | Or(a, b, _) | Implies(a, b, _) | LeadsTo(a, b, _) => {
                self.observe(a);
                self.observe(b);
            }
            ViewIs(..) | InState(..) | IsTerminal(_) | LinearLive(_) | Holds(..) | Pending(..) => {}
        }
    }

    // Replay a handled event over the two sets. A deferred, ignored or
    // environmental step cannot establish that an input was handled.
    pub(super) fn history(
        &self,
        prev: Option<&State>,
        event: Option<&str>,
        flag: Option<bool>,
        next: &State,
    ) -> bool {
        let mut seen = prev.map(|s| s.seen.clone()).unwrap_or_default();
        let mut recent = prev.and_then(|s| s.recent.clone()).unwrap_or_default();
        if let Some(e) = event {
            match (self.flags.get(e), flag) {
                (Some(field), Some(bit)) => {
                    seen.insert(format!("{e}.{field}={bit}"));
                }
                (None, None) => {}
                _ => return false,
            }
            if self.remember.contains(e) {
                seen.insert(e.to_owned());
            }
            for (key, &(set, reset)) in &self.pairs {
                if e == set {
                    recent.insert(key.clone());
                } else if e == reset {
                    recent.remove(key);
                }
            }
        }
        seen == next.seen
            && match &next.recent {
                Some(value) => !self.pairs.is_empty() && value == &recent,
                None => self.pairs.is_empty(),
            }
    }

    // Look up this particular source arm, independently of the table of
    // matching tags used by the TLA+ renderer.
    fn public(&self, path: &ViewPath, s: &State) -> Option<&Expr> {
        let v = self.views.iter().find(|v| v.name == path.version)?;
        let arm = v.arms.iter().find(|a| a.tag == s.tag)?;
        let value = match &arm.value {
            Expr::Match {
                scrutinee, arms, ..
            } => {
                let Expr::Ident { name, .. } = scrutinee.as_ref() else {
                    return None;
                };
                if Some(name) != arm.binding.as_ref() || !self.terminal.contains(s.tag.as_str()) {
                    return None;
                }
                let tag = s.slots.get(self.view_slot.as_ref()?)?;
                &arms.iter().find(|a| &a.tag == tag)?.body
            }
            other => other,
        };
        match &path.field {
            None => Some(value),
            Some(name) => {
                let Expr::RecordLit { fields, .. } = value else {
                    return None;
                };
                fields.iter().find_map(|(k, v)| (k == name).then_some(v))
            }
        }
    }

    pub(super) fn eval(&self, f: &Formula, s: &State) -> Option<bool> {
        use Formula::*;
        let test = |x| self.eval(x, s);
        Some(match f {
            ViewIs(path, value, _) => match (self.public(path, s)?, value) {
                (Expr::StrLit(actual, _), ViewValue::Text(text)) => actual == text,
                (Expr::BoolLit(actual, _), ViewValue::Flag(b)) => actual == b,
                _ => return None,
            },
            InState(tag, _) => &s.tag == tag,
            IsTerminal(_) => self.terminal.contains(s.tag.as_str()),
            LinearLive(_) => s.required == Some(true) || s.handles.values().any(|v| *v),
            Holds(tag, key, _) => &s.tag == tag && *s.handles.get(key)?,
            Pending(ext, op, _) => s.pending.contains(&format!("{ext}.{op}")),
            SeenFlag {
                event,
                field,
                value,
                ..
            } => s.seen.contains(&format!("{event}.{field}={value}")),
            Seen(event, _) => s.seen.contains(event),
            SeenSince(event, reset, _) => s
                .recent
                .as_ref()?
                .contains(&format!("{event} since {reset}")),
            Sent {
                external,
                operation,
                op,
                limit,
                ..
            } => {
                let key = match operation.split_once('.') {
                    Some((method, lane)) => format!(
                        "sent_lane_{}_{external}_{}_{method}_{lane}", external.len(), method.len()
                    ),
                    None => format!("sent_{}_{external}_{operation}", external.len()),
                };
                let n = s.sent.get(&key)?;
                match op.as_str() {
                    "==" => n == limit,
                    "!=" => n != limit,
                    "<" => n < limit,
                    "<=" => n <= limit,
                    ">" => n > limit,
                    ">=" => n >= limit,
                    _ => return None,
                }
            }
            Not(a, _) => !test(a)?,
            And(a, b, _) => test(a)? & test(b)?,
            Or(a, b, _) => test(a)? | test(b)?,
            Implies(a, b, _) => !test(a)? | test(b)?,
            LeadsTo(..) => return None,
        })
    }

    pub(super) fn safety_count(&self) -> usize {
        self.safety.len()
    }

    pub(super) fn invariants(&self, state: &State) -> Result<(), Problem> {
        for &(name, f, line) in &self.safety {
            if self.eval(f, state) != Some(true) {
                return Err((
                    line,
                    format!(
                        "source invariant Inv_{name} does not hold in a TLC state tagged {}",
                        state.tag
                    ),
                ));
            }
        }
        Ok(())
    }

    pub(super) fn witness(&self, key: &str, state: &State) -> Result<bool, Problem> {
        let &(f, line) = self
            .witnesses
            .get(key)
            .ok_or_else(|| (0, format!("unknown witness {key}")))?;
        self.eval(f, state)
            .ok_or_else(|| (line, format!("missing state information for {key}")))
    }
}
