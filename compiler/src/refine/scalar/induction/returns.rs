//! Extra Boolean postconditions for named terminal results. Each one
//! asks whether a successful commit can select this particular constructor.
//! No saved input is constrained by these terms. A missing bit cannot
//! establish an exclusion, even if another path always chooses one arm.
use super::{Env, Kind, Plan};
use crate::ast::Expr;

impl Plan<'_> {
    pub(super) fn returned_bits(
        &mut self,
        names: &[String],
        env: &Env,
        expr: &Expr,
        depth: usize,
    ) -> Env {
        if depth >= 24 || self.projections + names.len() > 8192 {
            self.gaps
                .insert("Terminal result projection budget exceeded".into());
            return Env::new();
        }
        self.projections += names.len();
        match expr {
            Expr::Variant { tag, .. } if names.contains(tag) => names
                .iter()
                .map(|name| {
                    let test = super::super::atom(Kind::Boolean, (tag == name).to_string());
                    (format!("saved.#returns.{name}"), test)
                })
                .collect(),
            Expr::If {
                cond,
                then_expr,
                else_expr,
                ..
            } => {
                let bit = self.decision_test(env, cond);
                if bit.is_none() {
                    self.gaps
                        .insert(format!("Either result branch at L{}", cond.line()));
                }
                let yes = self.returned_bits(names, env, then_expr, depth + 1);
                let no = self.returned_bits(names, env, else_expr, depth + 1);
                // An opaque test preserves only bits common to both arms.
                self.join_fields(bit.as_ref(), &yes, &no)
            }
            _ => {
                // A local helper's checked result or a copy carries one Boolean for
                // each named arm. Require the complete set and use only
                // those tags, never an opaque payload or a replay sample.
                if matches!(expr, Expr::Call { module: None, .. } | Expr::Ident { .. }) {
                    let bits = self.witness_value(env, |plan| {
                        let fields = plan.checked(env, expr)?.at("saved");
                        names.iter().map(|name| {
                            let bit = fields.get(&format!("saved.#is_{name}"))?;
                            (bit.kind == Kind::Boolean)
                                .then(|| (format!("saved.#returns.{name}"), bit.clone()))
                        }).collect::<Option<Env>>()
                    });
                    if let Some(bits) = bits {
                        return bits;
                    }
                }
                self.gaps
                    .insert(format!("Unknown terminal result at L{}", expr.line()));
                Env::new()
            }
        }
    }
}
