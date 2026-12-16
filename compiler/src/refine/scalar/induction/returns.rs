//! Extra Boolean postconditions for named terminal results. Each one
//! asks whether a successful commit can select this particular constructor.
//! No saved input is constrained by these terms. A missing bit cannot
//! establish an exclusion, even if another path always chooses one arm.
use super::{primitives, shape, string, variants, Env, Kind, Plan, Projection};
use crate::ast::{Expr, StateVariantDecl, TransitionPayload, VariantPayload};

impl Plan<'_> {
    // Only receipt comparisons unwrap a terminal constructor. Keep both
    // sides of a conditional. If any guard or constructor is unknown, the
    // whole result stays opaque, including previously collected leaves.
    pub(super) fn receipt_variants<'a>(
        &mut self,
        route: &super::Route,
        target: &StateVariantDecl,
        value: &'a TransitionPayload,
    ) -> Option<Vec<(String, &'a TransitionPayload, String)>> {
        let VariantPayload::Single(ty) = &target.payload else { return None };
        if !matches!(self.projection, Projection::Receipts) || !target.is_terminal || !ty.args.is_empty() {
            return None;
        }
        let TransitionPayload::Expr(expr) = value else { return None };
        let arms = variants::named(self.p, &ty.name)?;
        let mut pending = vec![(expr.as_ref(), super::and(&route.tests), 0)];
        let mut choices = Vec::new();
        while let Some((e, when, depth)) = pending.pop() {
            if depth >= 24 || choices.len() >= 256 {
                return None;
            }
            match e {
                Expr::Variant { tag, payload, .. } => {
                    let arm = arms.iter().find(|a| a.tag == *tag)?;
                    let fields = shape(self.p, "saved", &arm.payload);
                    let label = format!(
                        r#","variant":{{"tag":{},"shape":{{{}}}}}"#,
                        string(tag),
                        primitives(self.p, &fields)
                    );
                    choices.push((when, payload, label));
                }
                Expr::If { cond, then_expr, else_expr, .. } => {
                    let bit = self.scalar(&route.env, cond).filter(|v| v.kind == Kind::Boolean)?.term;
                    pending.push((else_expr, format!("(and {when} (not {bit}))"), depth + 1));
                    pending.push((then_expr, format!("(and {when} {bit})"), depth + 1));
                }
                _ => return None,
            }
        }
        Some(choices)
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
