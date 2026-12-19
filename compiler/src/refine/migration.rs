//! A separate saved-data obligation. Accept direct copies or generate
//! scalar queries for the driver. Never infer a safe upgrade from fresh
//! behavior or from successful sample histories.
use super::{ensure, scalar, Check, Input};
use crate::{ast::*, json, shape::release_type};

pub(super) struct Release {
    version: u32,
    states: Vec<StateVersionDecl>,
    migrations: Vec<MigrateDecl>,
    // Original frame spellings, prior schema and migration code are
    // deliberately absent from the fresh-decision comparison.
    original: Option<Box<Program>>,
}

impl Release {
    // Capture the actual declarations before frame renaming and v1
    // normalization. The emitted program digest still binds both versions.
    pub(super) fn capture(p: &mut Program) -> Self {
        Self {
            version: p.version,
            states: p.state_versions.clone(),
            original: (!p.migrations.is_empty() || p.state_versions.len() > 1)
                .then(|| Box::new(p.clone())),
            migrations: std::mem::take(&mut p.migrations),
        }
    }

    fn schema(&self, v: u32) -> Check<&StateVersionDecl> {
        self.states
            .iter()
            .find(|s| s.version == v)
            .ok_or_else(|| format!("Missing states v{v}"))
    }
}

fn state<'a>(schema: &'a StateVersionDecl, tag: &str) -> Check<&'a StateVariantDecl> {
    schema
        .states
        .iter()
        .find(|s| s.tag == tag)
        .ok_or_else(|| format!("Missing state {tag}"))
}

fn same_fields(a: &Program, x: &[FieldDecl], b: &Program, y: &[FieldDecl]) -> bool {
    x.len() == y.len()
        && x.iter()
            .zip(y)
            .all(|(l, r)| l.name == r.name && release_type(a, &l.ty) == release_type(b, &r.ty))
}

fn same_shape(a: &Program, x: &StateVariantDecl, b: &Program, y: &StateVariantDecl) -> bool {
    x.is_terminal == y.is_terminal
        && match (&x.payload, &y.payload) {
            (VariantPayload::Unit, VariantPayload::Unit) => true,
            (VariantPayload::Single(l), VariantPayload::Single(r)) => {
                release_type(a, l) == release_type(b, r)
            }
            (VariantPayload::Fields(l), VariantPayload::Fields(r)) => same_fields(a, l, b, r),
            _ => false,
        }
}

// release_type accounts for direct library declarations, literal
// predicates, nested record and enum shapes and ownership qualifiers.
// The same helper name in a validator need not mean the same computation.
fn supported(p: &Program) -> Check<()> {
    for module in std::iter::once(p).chain(&p.imported_modules) {
        for decl in &module.types {
            if let TypeDecl::Alias {
                name,
                refinement: Some(test),
                ..
            } = decl
            {
                ensure(
                    scalar::predicate(test),
                    &format!("Unsupported refinement of {name}"),
                )?;
            }
        }
    }
    for lib in crate::codegen_ts::modules::libraries(p) {
        ensure(
            lib.public || lib.program.types.is_empty(),
            "Transitive type declarations are outside the migration check",
        )?;
    }
    Ok(())
}

// Declaration order gives the correspondence after canonicalization.
// A reconstruction may write fields in any order. Compare *origins*,
// even when several different slots currently contain the same value.
fn fields(
    binding: &str,
    old: &[FieldDecl],
    new: &[FieldDecl],
    writes: &[(String, Expr)],
) -> Check<()> {
    ensure(
        old.len() == new.len() && new.len() == writes.len(),
        "Field count changed",
    )?;
    for (source, target) in old.iter().zip(new) {
        let entry = writes.iter().find(|(key, _)| *key == target.name);
        ensure(
            matches!(entry,
                Some((_, Expr::Field { base, field, .. })) if *field == source.name
                    && matches!(&**base, Expr::Ident { name, .. } if name == binding)
            ),
            &format!(
                "{} must copy {binding}.{} directly",
                target.name, source.name
            ),
        )?;
    }
    Ok(())
}

fn copy(
    a: &Program,
    old: &StateVariantDecl,
    b: &Program,
    new: &StateVariantDecl,
    arm: &MigrateArm,
) -> Check<()> {
    let Expr::Variant { tag, payload, .. } = &arm.body else {
        return Err("Unknown migration target".into());
    };
    ensure(tag == &old.tag, "State tag changed")?;
    if matches!(old.payload, VariantPayload::Unit) {
        return ensure(
            arm.binding.is_none() && matches!(payload, TransitionPayload::Unit),
            "Expected a unit move",
        );
    }
    let binding = arm
        .binding
        .as_deref()
        .ok_or("Missing old payload binding")?;
    match (&old.payload, &new.payload, payload) {
        (_, _, TransitionPayload::Expr(e)) if matches!(&**e, Expr::Ident { name, .. } if name == binding) =>
        {
            // Whole-frame forwarding cannot implement a private rename.
            ensure(
                same_shape(a, old, b, new),
                "Frame fields changed, copy each slot explicitly",
            )
        }
        (
            VariantPayload::Fields(l),
            VariantPayload::Fields(r),
            TransitionPayload::Fields(writes),
        ) => fields(binding, l, r, writes),
        (VariantPayload::Single(t), _, TransitionPayload::Expr(e)) => {
            if let Expr::RecordLit {
                type_name,
                fields: writes,
                ..
            } = &**e
            {
                for decl in std::iter::once(b)
                    .chain(&b.imported_modules)
                    .flat_map(|m| &m.types)
                {
                    if let TypeDecl::Record {
                        name, fields: fs, ..
                    } = decl
                    {
                        if name == type_name && name == &t.name && t.args.is_empty() {
                            return fields(binding, fs, fs, writes);
                        }
                    }
                }
            }
            Err(format!("Expected {binding} or a direct record copy"))
        }
        _ => Err("Expected a direct copy of the old payload".into()),
    }
}

fn plan(left: &Input, right: &Input) -> Check<(Vec<String>, Vec<String>)> {
    let (from, to) = (left.release.version, right.release.version);
    ensure(
        from > 0 && from.checked_add(1) == Some(to),
        "Expected adjacent versions in ascending order",
    )?;
    // The emitter selects by destination. A different incoming edge must
    // never shadow the adjacent migration checked here.
    let mut incoming = right.release.migrations.iter().filter(|m| m.to_ver == to);
    let edge = incoming.next().ok_or("Missing migration")?;
    ensure(
        edge.from_ver == from && incoming.next().is_none(),
        "Ambiguous migration into the new version",
    )?;
    let (a, b) = (&left.program, &right.program);
    supported(a)?;
    supported(b)?;
    let (ma, mb) = (a.machine.as_ref().unwrap(), b.machine.as_ref().unwrap());
    // refine::plan has already required identical machine and key names.
    ensure(
        same_fields(a, &ma.params, b, &mb.params)
            && same_fields(a, &ma.init.params, b, &mb.init.params),
        "Input or context changed",
    )?;
    let prior = left.release.schema(from)?;
    let claimed = right.release.schema(from)?;
    let current = right.release.schema(to)?;
    let n = prior.states.len();
    ensure(
        n > 0
            && [claimed.states.len(), current.states.len(), edge.arms.len()]
                .iter()
                .all(|&m| m == n),
        "State or migration coverage differs",
    )?;
    let mut tags = vec![];
    let mut checks = vec![];
    // The checker separately rejects duplicate schemas, tags and arms.
    for old in &prior.states {
        let tag = &old.tag;
        let new = state(current, tag)?;
        ensure(
            same_shape(a, old, b, state(claimed, tag)?),
            &format!("{tag} differs from the released v{from} schema"),
        )?;
        // Only frames::canonicalize can admit a rename. Real machine fields
        // and all public result fields retain their original names.
        ensure(
            same_shape(
                a,
                state(&a.state_versions[0], tag)?,
                b,
                state(&b.state_versions[0], tag)?,
            ),
            &format!("{tag} changed terminal status or payload type"),
        )?;
        let arm = edge
            .arms
            .iter()
            .find(|arm| &arm.from_tag == tag)
            .ok_or_else(|| format!("Missing migration for {tag}"))?;
        if let Err(why) = copy(a, old, b, new, arm) {
            let reason = format!("{tag} on line {}. {why}", arm.line);
            let source = right.release.original.as_deref().ok_or("Missing source migration")?;
            let original = source
                .migrations
                .iter()
                .find(|m| m.to_ver == to)
                .and_then(|m| m.arms.iter().find(|s| s.from_tag == *tag))
                .ok_or("Missing original arm")?;
            // An opaque expression blocks the release claim. It must not
            // discard the independent checks on the other states.
            checks.push(match scalar::migration::query(a, source, old, original) {
                Ok(query) => format!(
                    r#"{{"reason":{},"query":{query}}}"#,
                    json::string(&reason)
                ),
                Err(detail) => format!(
                    r#"{{"label":{},"reason":{}}}"#,
                    json::string(tag),
                    json::string(&format!("{reason}. {detail}"))
                ),
            });
        }
        tags.push(tag.clone());
    }
    Ok((tags, checks))
}

pub(super) fn report(left: &Input, right: &Input) -> String {
    let result = match plan(left, right) {
        Ok((tags, checks)) if checks.is_empty() => format!(
            r#""status":"proved","tags":[{}],"reason":null"#,
            json::strings(&tags)
        ),
        // Until the driver proves every obligation, no tag is certified.
        Ok((tags, checks)) => format!(
            r#""status":"unverified","tags":[],"reason":"Pending scalar checks","pending":{{"tags":[{}],"checks":[{}]}}"#,
            json::strings(&tags),
            checks.join(",")
        ),
        Err(why) => format!(
            r#""status":"unverified","tags":[],"reason":{}"#,
            json::string(&why)
        ),
    };
    format!(
        r#"{{"from":{},"to":{},{result}}}"#,
        left.release.version, right.release.version
    )
}

// For two implementations of vN, a v(N-1) ticket may still arrive.
// Compare the actual historical definitions on both sides. Suppress
// only the fresh handlers (checked independently) by using one set on
// both sides. Recheck the entire combined program. If it fails, or its
// helper bodies differ, only the direct-copy fragment below can pass.
fn matching_code(a: &Program, b: &Program) -> Check<bool> {
    let mut second = b.clone();
    let old = a.machine.as_ref().unwrap();
    let new = second.machine.as_mut().unwrap();
    new.init.body = old.init.body.clone();
    new.handlers = old.handlers.clone();
    Ok(super::emitted(a)? == super::emitted(&second)?)
}

fn incoming_edge(release: &Release) -> Check<&MigrateDecl> {
    let [edge] = release.migrations.as_slice() else {
        return Err("Expected a single incoming migration".into());
    };
    ensure(
        edge.to_ver == release.version
            && edge.from_ver.checked_add(1) == Some(edge.to_ver)
            && release.states.len() == 2,
        "Expected only the current and immediately preceding schemas",
    )?;
    Ok(edge)
}

fn compare_incoming(left: &Release, right: &Release) -> Check<&'static str> {
    let (Some(a), Some(b)) = (&left.original, &right.original) else {
        return Err(
            "The previous state declaration or incoming migration was added or removed".into(),
        );
    };
    if matching_code(a, b) == Ok(true) {
        return Ok("matchingCode");
    }
    let (x, y) = (incoming_edge(left)?, incoming_edge(right)?);
    supported(a)?;
    supported(b)?;
    // Even when a fresh helper changed, a direct projection can prove
    // equality without calling that helper. Compare both the incoming
    // and outgoing schemas, under their actual (not normalized) names.
    for v in [x.from_ver, x.to_ver] {
        let (prior, next) = (left.schema(v)?, right.schema(v)?);
        ensure(
            prior.states.len() == next.states.len(),
            &format!("State count changed in v{v}"),
        )?;
        for state_a in &prior.states {
            let state_b = state(next, &state_a.tag)?;
            ensure(
                same_shape(a, state_a, b, state_b),
                &format!("Stored schema v{v}.{} changed", state_a.tag),
            )?;
        }
    }
    for (release, p, edge) in [(left, a, x), (right, b, y)] {
        let prior = release.schema(edge.from_ver)?;
        let current = release.schema(edge.to_ver)?;
        ensure(
            !prior.states.is_empty() && edge.arms.len() == prior.states.len(),
            "Incomplete incoming migration",
        )?;
        for old in &prior.states {
            let new = state(current, &old.tag)?;
            let arm = edge
                .arms
                .iter()
                .find(|arm| arm.from_tag == old.tag)
                .ok_or("Missing migration arm")?;
            copy(p, old, p, new, arm)
                .map_err(|why| format!("{} at L{}. {why}", old.tag, arm.line))?;
        }
    }
    Ok("directCopies")
}

pub(super) fn incoming(left: &Input, right: &Input) -> String {
    let (a, b) = (&left.release, &right.release);
    if a.version != b.version {
        return r#"{"status":"differentVersions"}"#.into();
    }
    if a.original.is_none() && b.original.is_none() {
        return r#"{"status":"none"}"#.into();
    }
    match compare_incoming(a, b) {
        Ok(basis) => format!(r#"{{"status":"matched","basis":"{basis}"}}"#),
        Err(why) => format!(
            r#"{{"status":"unverified","reason":{}}}"#,
            json::string(&why)
        ),
    }
}
