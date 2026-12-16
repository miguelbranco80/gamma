//! Additional obligations for review only. Keep compat independent of
//! a solver. Never discharge a changed record by checking only the first
//! helper or the first scalar that occurs inside it.
use super::{
    super::{checked, compare},
    scan, Dependencies,
};
use crate::{
    ast::*,
    codegen_ts,
    decision::Module,
    json::{string, strings},
    refine::validator_query,
};
use std::{
    collections::{BTreeMap, BTreeSet},
    path::Path,
};

#[derive(Default)]
pub(super) struct Plan {
    roots: Vec<String>,
    checks: BTreeMap<String, Result<String, String>>,
}

impl Dependencies<'_> {
    fn blank(&self, leaves: bool) -> Dependencies<'_> {
        Dependencies {
            types: self.types.clone(),
            code: BTreeMap::new(),
            leaves: leaves.then(BTreeSet::new),
        }
    }

    fn changes(&self, other: &Self) -> BTreeSet<String> {
        self.code
            .keys()
            .chain(other.code.keys())
            .filter(|k| self.code.get(*k) != other.code.get(*k))
            .cloned()
            .collect()
    }
}

impl Plan {
    pub(super) fn add(
        &mut self,
        label: &str,
        line: usize,
        old: &Dependencies,
        new: &Dependencies,
        visit: &dyn Fn(&mut Dependencies),
    ) {
        let mut uncovered = old.changes(new);
        let mut x = old.blank(true);
        let mut y = new.blank(true);
        visit(&mut x);
        visit(&mut y);
        let same_shape = x.code == y.code && x.leaves == y.leaves;
        let mut aliases = vec![];
        for name in x.leaves.unwrap() {
            let (Some((_, a, _)), Some((_, b, _))) =
                (old.types.get(name.as_str()), new.types.get(name.as_str()))
            else {
                continue;
            };
            let root = TypeRef {
                name: name.clone(),
                args: vec![],
                line,
            };
            let mut prior = old.blank(false);
            let mut next = new.blank(false);
            prior.ty(&root);
            next.ty(&root);
            let changed = prior.changes(&next);
            if changed.is_empty() {
                continue;
            }
            uncovered.retain(|k| !changed.contains(k));
            if !self.checks.contains_key(&name) && self.checks.len() < 16 {
                self.checks.insert(name.clone(), validator_query(a, b, &name));
            }
            aliases.push(name);
        }
        let covered = same_shape && uncovered.is_empty() && !aliases.is_empty();
        self.roots.push(format!(
            r#"{{"label":{},"line":{line},"covered":{covered},"aliases":[{}]}}"#,
            string(label),
            strings(&aliases)
        ));
    }
}

// Independently replay the scalar through unwrapped public input
// channels too. Nested payloads still get the generated type assertion.
fn events(p: &Program, name: &str) -> Vec<String> {
    let direct = |payload: &VariantPayload| matches!(payload, VariantPayload::Single(t) if t.name == name && t.args.is_empty());
    let mut events: Vec<_> = p
        .events
        .iter()
        .filter(|e| direct(&e.payload))
        .map(|e| e.tag.clone())
        .collect();
    let machine = p.machine.as_ref().unwrap();
    for ext in p.externals.iter().filter(|e| machine.uses.contains(&e.name)) {
        for op in &ext.ops {
            if let ExternalOp::Send {
                name: method,
                replies,
                ..
            } = op
            {
                for r in replies.iter().filter(|r| direct(&r.payload)) {
                    events.push(format!("{}.{method}::{}", ext.name, r.tag));
                }
            }
        }
    }
    events
}

pub(in crate::compat) fn generated(p: &Program, path: &str) -> Result<String, String> {
    let label = Path::new(path)
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or("Invalid source name")?;
    let machine = Module::lower(p).map_err(|e| e.to_string())?;
    Ok(string(&codegen_ts::emit_typescript(
        &machine,
        label,
        "@gamma/runtime",
    )))
}

pub(crate) fn build(previous: &str, candidate: &str) -> Result<String, String> {
    let a = checked(previous).map_err(|_| "Invalid previous release")?;
    let b = checked(candidate).map_err(|_| "Invalid candidate release")?;
    let errors = compare(&a, &b);
    if errors.is_empty() || errors.iter().any(|e| e.code != "E0417") {
        return Err("Expected only unresolved validator dependencies".into());
    }
    let mut plan = Plan::default();
    // Use the same retained roots as compat, while binding the evidence
    // below to the original, executable candidate.
    let (aligned, _) = crate::shape::bounds::aligned(&a, &b);
    let issues = scan(&a, &aligned, Some(&mut plan));
    let diagnostics = issues
        .iter()
        .map(|d| {
            format!(
                r#"{{"line":{},"code":{},"message":{}}}"#,
                d.line,
                string(d.code),
                string(&d.message)
            )
        })
        .collect::<Vec<_>>();
    let checks = plan
        .checks
        .into_iter()
        .map(|(name, result)| {
            let result = match result {
                Ok(query) => format!(r#""query":{query}"#),
                Err(why) => format!(r#""reason":{}"#, string(&why)),
            };
            format!(
                r#"{{"name":{},"events":[{}],{result}}}"#,
                string(&name),
                strings(&events(&a, &name))
            )
        })
        .collect::<Vec<_>>();
    Ok(format!(
        r#"{{"before":{},"after":{},"versions":[{},{}],"diagnostics":[{}],"roots":[{}],"checks":[{}]}}"#,
        generated(&a, previous)?,
        generated(&b, candidate)?,
        a.version,
        b.version,
        diagnostics.join(","),
        plan.roots.join(","),
        checks.join(",")
    ))
}
