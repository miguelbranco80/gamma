//! View reads and the emitted migration are separate functions. Each can
//! receive a snapshot no fresh instance of the new program could reach.
//! Start with declared primitive inputs alone. No state invariants,
//! previous successful decisions, queue counts or clocks are available.
use super::{
    aliases, and, clear, components, copy, evaluations::Target, shape, string, strings, variants,
    Check, Env, Plan, Shape,
};
use crate::ast::{Expr, ExprMatchArm, Program, VariantDecl, VariantPayload, ViewArm};

struct Arm<'a> {
    label: &'a str,
    state: &'a str,
    input: &'a VariantPayload,
    binding: Option<&'a str>,
    body: &'a Expr,
    target: Target<'a>,
}

// A direct match on the input enum gives each constructor its own
// payload domain. Any computed scrutinee still needs an expression check.
fn cases<'a>(
    p: &'a Program,
    arm: &'a ViewArm,
    input: &VariantPayload,
) -> Option<(&'a [VariantDecl], &'a [ExprMatchArm])> {
    let VariantPayload::Single(ty) = input else {
        return None;
    };
    let Expr::Match {
        scrutinee, arms, ..
    } = &arm.value
    else {
        return None;
    };
    let Expr::Ident { name, .. } = scrutinee.as_ref() else {
        return None;
    };
    if arm.binding.as_ref() != Some(name) {
        return None;
    }
    Some((variants::named(p, &ty.name)?, arms))
}

impl Plan<'_> {
    pub(super) fn snapshots(mut self, context: &Shape, decisions: &super::Query) -> Check<String> {
        let p = self.p;
        // Keep the proof independent. For bounded input generation only,
        // allow this header to follow the decision header without reusing
        // identifiers or assigning a different atom to the same literal.
        if !p.views.is_empty() {
            self.q.next = decisions.next;
            self.q.variables.clone_from(&decisions.variables);
            self.q.strings.clone_from(&decisions.strings);
        }
        let payload = |n, tag: &str| {
            p.state_versions
                .iter()
                .find(|v| v.version == n)
                .and_then(|v| v.states.iter().find(|s| s.tag == tag))
                .map(|s| &s.payload)
                .ok_or("Missing input state")
        };
        for view in &p.views {
            // Views validate every field of the result independently of
            // the state that was previously committed to the store.
            let target = Target::Checked(&view.result);
            let label = format!("view {}", view.name);
            for arm in &view.arms {
                let input = payload(p.version, &arm.tag)?;
                let read = Arm {
                    label: &label,
                    state: &arm.tag,
                    input,
                    binding: arm.binding.as_deref(),
                    body: &arm.value,
                    target,
                };
                let Some((variants, branches)) = cases(p, arm, input) else {
                    self.snapshot(None, read)?;
                    continue;
                };
                for branch in branches {
                    let case = variants
                        .iter()
                        .find(|c| c.tag == branch.tag)
                        .ok_or("Missing result type")?;
                    self.snapshot(
                        None,
                        Arm {
                            state: &format!("{}.{}", arm.tag, branch.tag),
                            input: &case.payload,
                            binding: branch.binding.as_deref(),
                            body: &branch.body,
                            ..read
                        },
                    )?;
                }
            }
        }
        // Mirror the single incoming edge emitted by codegen_ts.
        if let Some(m) = p.migrations.iter().find(|m| m.to_ver == p.version) {
            let label = format!("migrate v{} to v{}", m.from_ver, m.to_ver);
            for arm in &m.arms {
                self.snapshot(
                    Some(context),
                    Arm {
                        label: &label,
                        state: &arm.from_tag,
                        input: payload(m.from_ver, &arm.from_tag)?,
                        binding: arm.binding.as_deref(),
                        body: &arm.body,
                        target: Target::Evaluate,
                    },
                )?;
            }
        }
        if self.rows.is_empty() {
            return Ok("null".into());
        }
        Ok(format!(
            r#"{{"smt":{},"strings":[{}],"handlers":[{}],"gaps":[{}]}}"#,
            string(&self.q.lines),
            strings(&self.q.strings),
            self.rows.join(","),
            strings(&self.gaps.into_iter().collect::<Vec<_>>())
        ))
    }

    fn snapshot(&mut self, context: Option<&Shape>, arm: Arm<'_>) -> Check<()> {
        let p = self.p;
        let mut inputs = context.cloned().unwrap_or_default();
        // Unwrap a refined record for a view without importing its
        // predicate into the arbitrary snapshot domain.
        let saved = match (context, arm.binding, arm.input) {
            (None, Some(_), VariantPayload::Single(ty)) if ty.args.is_empty() => {
                aliases::record(p, &ty.name).filter(|r| r.refined())
            }
            _ => None,
        };
        if let Some(row) = &saved {
            let fields = row
                .base
                .iter()
                .map(|f| (format!("saved.{}", f.name), &f.ty));
            inputs.extend(components(p, fields.collect(), 1));
        } else if arm.binding.is_some() {
            inputs.extend(shape(p, "saved", arm.input));
        }
        let (source, domain) = self.vars(&inputs)?;
        // A successful fresh write checked the chosen state payload.
        // Keep these predicates separate from arbitrary snapshot reads.
        let committed = if context.is_none() {
            let (fields, _) = self.validated(&inputs, &source);
            match saved.and_then(|r| r.check(&mut self.q, &source, "saved")) {
                Some(rule) => and(&[fields, rule]),
                None => fields,
            }
        } else {
            "true".into()
        };
        let mut env = Env::new();
        if context.is_some() {
            for f in &p.machine.as_ref().unwrap().params {
                env.extend(copy(&source, &format!("start.{}", f.name), &f.name));
            }
        }
        if let Some(name) = arm.binding {
            clear(&mut env, name);
            env.extend(copy(&source, "saved", name));
        }
        self.sites.clear();
        let label = format!("{}.{}", arm.label, arm.state);
        self.at(&env, "true", &label, arm.body, arm.target, 0);
        if !self.sites.is_empty() {
            self.rows.push(format!(
                r#"{{"from":{},"event":{},"domain":{},"committed":{},"shape":{{{}}},"slots":{{{}}},"vars":{{{}}},"sites":[{}]}}"#,
                string(arm.state),
                string(arm.label),
                string(&and(&domain)),
                string(&committed),
                super::primitives(p, &inputs),
                super::types(p, &inputs, true),
                super::terms(&source),
                self.sites.join(",")
            ));
        }
        Ok(())
    }
}
