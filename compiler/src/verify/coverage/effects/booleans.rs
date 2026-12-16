//! Re-evaluate the pre-render terms with Option<bool>, independent of
//! the arithmetic encoding and operator definitions emitted for TLC.
use super::{Route, State, TlaOutput};
use crate::codegen_tla::booleans::Term;

pub(super) fn evaluate(before: Option<&State>, term: &Term) -> Option<bool> {
    let value = |t| evaluate(before, t);
    match term {
        Term::Unknown | Term::Input(_) => None,
        Term::Constant(b) => Some(*b),
        Term::Read(slot) => *before?.bits.get(&slot.key())?,
        Term::Not(x) => Some(!value(x)?),
        Term::Equal(a, b) => Some(value(a)? == value(b)?),
        Term::And(a, b) => match (value(a), value(b)) {
            (Some(false), _) | (_, Some(false)) => Some(false),
            (Some(true), Some(true)) => Some(true),
            _ => None,
        },
        Term::Or(a, b) => match (value(a), value(b)) {
            (Some(true), _) | (_, Some(true)) => Some(true),
            (Some(false), Some(false)) => Some(false),
            _ => None,
        },
    }
}

pub(super) fn update(
    model: &TlaOutput,
    before: Option<&State>,
    after: &State,
    branch: Option<&Route>,
) -> bool {
    let Some(route) = branch else {
        return before.is_some_and(|s| s.bits == after.bits);
    };
    let active = &model.booleans.active;
    active.len() == after.bits.len()
        && active.iter().all(|(slot, states)| {
            let value = if states.contains(&route.to) {
                evaluate(before, &route.fields.boolean(slot))
            } else {
                None
            };
            after.bits.get(&slot.key()) == Some(&value)
        })
}
