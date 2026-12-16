//! Extra Boolean postconditions for named terminal results. Each one
//! asks whether a successful commit can select this particular constructor.
//! No saved input is constrained by these terms. A missing bit cannot
//! establish an exclusion, even if another path always chooses one arm.
use super::{primitives, shape, string, variants, Env, Kind, Plan, Projection};
use crate::ast::{Expr, StateVariantDecl, TransitionPayload, VariantPayload};

impl Plan<'_> {
    // Only the receipt projection unwraps a known terminal constructor.
    // Each route has one active payload. An indirect result stays opaque.
    pub(super) fn receipt_variant<'a>(
        &self,
        target: &StateVariantDecl,
        value: &'a TransitionPayload,
    ) -> Option<(&'a TransitionPayload, String)> {
        let VariantPayload::Single(ty) = &target.payload else { return None };
        if !matches!(self.projection, Projection::Receipts) || !target.is_terminal || !ty.args.is_empty() {
            return None;
        }
        let TransitionPayload::Expr(expr) = value else { return None };
        let Expr::Variant { tag, payload, .. } = expr.as_ref() else { return None };
        let arm = variants::named(self.p, &ty.name)?.iter().find(|a| a.tag == *tag)?;
        let fields = shape(self.p, "saved", &arm.payload);
        let label = format!(
            r#","variant":{{"tag":{},"shape":{{{}}}}}"#,
            string(tag),
            primitives(self.p, &fields)
        );
        Some((payload, label))
    }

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
                let bit = self.scalar(env, cond).filter(|v| v.kind == Kind::Boolean);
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
                self.gaps
                    .insert(format!("Unknown terminal result at L{}", expr.line()));
                Env::new()
            }
        }
    }
}
