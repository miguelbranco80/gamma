//! Runtime sameValue compares all owned fields recursively. Only use a
//! fully known, statically matched pair of record layouts. An eager check
//! inside either operand still runs before comparing the two records.
use super::{and, Evaluated, Kind, Plan, ROOT};
use crate::checker::equalities::{Fields, Primitive};

impl Plan<'_> {
    pub(super) fn record_equal(&mut self, schema: &Fields, op: &str, a: Evaluated, b: Evaluated) -> Option<Evaluated> {
        if a.fields.len() != schema.len() || b.fields.len() != schema.len() || schema.is_empty() {
            return None;
        }
        let mut equal = vec![];
        for (path, ty) in schema {
            let key = format!("{ROOT}{path}");
            let left = a.fields.get(&key)?;
            let right = b.fields.get(&key)?;
            let expected = match ty {
                Primitive::Text => Kind::Text,
                Primitive::Number => Kind::Number,
                Primitive::Boolean => Kind::Boolean,
            };
            if left.kind != expected || right.kind != expected {
                return None;
            }
            if expected == Kind::Text {
                self.q.text_comparisons.push([left.term.clone(), right.term.clone()]);
            }
            equal.push(format!("(= {} {})", left.term, right.term));
        }
        let test = match op {
            "==" => and(&equal),
            "!=" => format!("(not {})", and(&equal)),
            _ => return None,
        };
        Some(Evaluated::one(self.q.value(
            Kind::Boolean,
            test,
            and(&[a.safe, b.safe]),
        )))
    }
}
