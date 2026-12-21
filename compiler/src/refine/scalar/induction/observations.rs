//! Supply search hints for the public value reached by each route.
//! An unsupported projection can lose an example. These terms never
//! participate in the induction or equivalence certificate.
use super::{copy, object, terms, Env, Kind, Plan, Shape};

impl Plan<'_> {
    pub(super) fn observation(&mut self, tag: &str, updates: &Env) -> String {
        if !matches!(self.projection, super::Projection::Standard) || self.p.views.is_empty() {
            return String::new();
        }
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
