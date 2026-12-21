//! Supply search hints for the public value reached by each route.
//! An unsupported projection can lose an example. These terms never
//! participate in the induction or equivalence certificate.
use super::{copy, object, terms, Env, Kind, Plan, Shape};
use crate::json::{string, strings};

impl Plan<'_> {
    // Append to the existing vocabulary only after every decision has
    // been lowered. A display label cannot displace a caller input or
    // change the solver text used to prove an invariant.
    pub(super) fn observations(&mut self) -> String {
        if self.public_reads.is_empty() {
            return "null".into();
        }
        let end = self.q.lines.len();
        let words = self.q.strings.len();
        let numbers = self.q.numbers.clone();
        let joins = self.q.text_joins.len();
        let comparisons = self.q.text_comparisons.len();
        let gaps = std::mem::take(&mut self.gaps);
        self.projections = 0;
        self.q.visits = 0;
        let rows = std::mem::take(&mut self.public_reads)
            .into_iter()
            .enumerate()
            .map(|(i, (tag, updates))| {
                format!(
                    r#"{{"index":{i},"to":{}{}}}"#,
                    string(&tag),
                    self.observation(&tag, &updates)
                )
            })
            .collect::<Vec<_>>();
        let added = std::mem::replace(&mut self.gaps, gaps);
        let extra = self.q.numbers.difference(&numbers).copied().collect::<Vec<_>>();
        self.q.numbers = numbers;
        let joins = self
            .q
            .text_joins
            .split_off(joins)
            .iter()
            .map(|row| format!("[{}]", strings(row)))
            .collect::<Vec<_>>();
        let comparisons = self
            .q
            .text_comparisons
            .split_off(comparisons)
            .iter()
            .map(|row| format!("[{}]", strings(row)))
            .collect::<Vec<_>>();
        format!(
            concat!(
                r#"{{"smt":{},"strings":[{}],"joins":[{}],"textComparisons":[{}],"#,
                r#""gaps":[{}],"constants":{:?},"rows":[{}]}}"#
            ),
            string(&self.q.lines.split_off(end)),
            strings(&self.q.strings.split_off(words)),
            joins.join(","),
            comparisons.join(","),
            strings(&added.into_iter().collect::<Vec<_>>()),
            extra,
            rows.join(",")
        )
    }

    fn observation(&mut self, tag: &str, updates: &Env) -> String {
        let mut values = Env::new();
        for view in &self.p.views {
            let Some(arm) = view.arms.iter().find(|a| a.tag == tag) else {
                continue;
            };
            let env = arm
                .binding
                .as_ref()
                .map(|binding| copy(updates, "saved", binding))
                .unwrap_or_default();
            // Execute the declared view on the destination. No unbound
            // field from the prior state or handler is available here.
            // Keep append atoms local to the public read. The scalar
            // query treats them as arbitrary. Source comparison can
            // separately require a consistent interpretation of joins.
            self.text = Some(super::text::Text::default());
            values.extend(self.value(&view.name, &env, &arm.value));
            self.text = None;
        }
        let shape: Shape = values
            .iter()
            .map(|(name, v)| {
                let ty = match v.kind {
                    Kind::Boolean => "Bool",
                    Kind::Number => "Int",
                    Kind::Text => "String",
                };
                (name.clone(), ty.to_string())
            })
            .collect();
        format!(
            r#","views":{{"shape":{{{}}},"fields":{{{}}}}}"#,
            object(shape.iter()),
            terms(&values)
        )
    }
}
