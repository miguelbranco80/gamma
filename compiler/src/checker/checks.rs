//! Commit claims are pure reads. Keep the proof environment separate
//! from the bindings, ownership and equality tables of executable code.
use super::*;

impl Checker<'_> {
    pub(super) fn check_commits(&mut self) {
        let Some(first) = self.prog.checks.first() else {
            return;
        };
        let Some(m) = &self.prog.machine else {
            self.err("E0740", first.line, "commit checks need a machine", None);
            return;
        };
        let comparisons = self.comparisons.take();
        let mut names = BTreeSet::new();
        for c in &self.prog.checks {
            if !names.insert(&c.name) {
                self.err(
                    "E0740",
                    c.line,
                    format!("duplicate check `{}`", c.name),
                    None,
                );
            }
            let mut env = BTreeMap::from([(
                "start".to_owned(),
                Ty::InlineStruct(self.checked_fields(&m.params)),
            )]);
            let Some(target) = self.cur_states.get(&c.to) else {
                self.err(
                    "E0740",
                    c.line,
                    format!("unknown target state `{}`", c.to),
                    None,
                );
                continue;
            };
            let dest = if c.event.is_some() { "after" } else { "saved" };
            env.insert(
                dest.into(),
                self.resolve_variant_payload_ty(&target.payload),
            );
            if let Some(from) = &c.from {
                let event = c.event.as_ref().unwrap();
                let handled = m
                    .handlers
                    .iter()
                    .filter(|s| s.state_tag == *from)
                    .flat_map(|s| &s.ons)
                    .flat_map(|h| &h.patterns)
                    .any(|p| p.event_key == *event);
                let payload = self.prog.events.iter().find(|e| e.tag == *event);
                let (Some(state), Some(input), true) =
                    (self.cur_states.get(from), payload, handled)
                else {
                    self.err(
                        "E0740",
                        c.line,
                        format!("expected a handled caller event `{event}` in `{from}`"),
                        None,
                    );
                    continue;
                };
                env.insert(
                    "before".into(),
                    self.resolve_variant_payload_ty(&state.payload),
                );
                env.insert(
                    "input".into(),
                    self.resolve_variant_payload_ty(&input.payload),
                );
            } else if c.event.is_some() {
                env.insert(
                    "input".into(),
                    Ty::InlineStruct(self.checked_fields(&m.init.params)),
                );
            }
            let ty = self.check_expr(
                &c.condition,
                &env,
                &mut BTreeMap::new(),
                &mut BTreeMap::new(),
                None,
                None,
                c.line,
            );
            if ty != Ty::Bool {
                self.err("E0740", c.line, "a check needs a Boolean condition", None);
            }
            if let Err(message) = crate::verify::terms::expression(&c.condition) {
                self.err("E0740", c.line, message, None);
            }
        }
        self.comparisons = comparisons;
    }
}
