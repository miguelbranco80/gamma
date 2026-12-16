//! View reads and the emitted migration are separate functions. Each can
//! receive a snapshot no fresh instance of the new program could reach.
//! Start with declared primitive inputs alone. No state invariants,
//! previous successful decisions, queue counts or clocks are available.
use super::{
    and, clear, copy, evaluations::Target, shape, string, strings, variants, Check, Env, Plan,
    Shape,
};
use crate::ast::{Expr, ExprMatchArm, Program, TypeDecl, VariantDecl, VariantPayload, ViewArm};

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
            // Generated views assert a declared scalar refinement. They
            // don't pass the whole return record through the store.
            let refined = std::iter::once(p)
                .chain(&p.imported_modules)
                .flat_map(|p| &p.types)
                .any(|t| {
                    matches!(t, TypeDecl::Alias { name, refinement: Some(_), .. }
                    if name == &view.result.name)
                });
            let target = if refined {
                Target::Refined(&view.result.name)
            } else {
                Target::Evaluate
            };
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
        if arm.binding.is_some() {
            inputs.extend(shape(p, "saved", arm.input));
        }
        let (source, domain) = self.vars(&inputs)?;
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
        if let Target::Refined(ty) = arm.target {
            if super::super::kind(p, ty).is_err() {
                self.emit_site("validator", &label, arm.body.line(), "true", None);
            }
        }
        self.at(&env, "true", &label, arm.body, arm.target, 0);
        if !self.sites.is_empty() {
            self.rows.push(format!(
                r#"{{"from":{},"event":{},"domain":{},"shape":{{{}}},"slots":{{{}}},"vars":{{{}}},"sites":[{}]}}"#,
                string(arm.state),
                string(arm.label),
                string(&and(&domain)),
                super::primitives(p, &inputs),
                super::types(p, &inputs, true),
                super::terms(&source),
                self.sites.join(",")
            ));
        }
        Ok(())
    }
}
