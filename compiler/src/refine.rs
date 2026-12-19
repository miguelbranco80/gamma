//! A sufficient, intentionally incomplete test for equal fresh decisions.
//! Never infer a global relation from examples. Compare complete generated
//! programs after a closed set of transformations, each with a checked
//! precondition. Scalar replacements additionally need total equality proofs.
mod carried;
mod frames;
mod migration;
mod normalize;
mod positions;
mod scalar;

pub(crate) use normalize::projected::plan as projected_plan;
pub(crate) use scalar::induction::launch::{inputs as input_plan, plan as launch_plan};
pub(crate) use scalar::induction::{
    event_plan, observation_plan, plan as induction_plan, receipt_plan, witness_plan,
};
pub(crate) use scalar::validators::query as validator_query;
pub(crate) use scalar::guards::{inventory as guard_inventory, query as guard_query};

use crate::{ast::*, checker::Checker, codegen_ts, decision::Module, json, load_program_recursive};
use std::path::Path;

type Check<T> = Result<T, String>;

fn ensure(ok: bool, message: &str) -> Check<()> {
    if ok {
        Ok(())
    } else {
        Err(message.into())
    }
}

fn checked(p: &Program) -> Check<Module<'_>> {
    if let Some(d) = Checker::check(p).first() {
        return Err(d.to_string());
    }
    Module::lower(p).map_err(|d| d.to_string())
}

struct Input {
    source: String,
    program: Program,
    standalone: bool,
    enforcement: Option<ContractDecl>,
    slots: Vec<String>,
    release: migration::Release,
}

fn input(path: &str) -> Check<Input> {
    let file = Path::new(path);
    let mut p = load_program_recursive(file, &mut Default::default())?;
    let module = checked(&p)?;
    let label = file.file_name().and_then(|s| s.to_str()).ok_or("Invalid file name")?;
    let source = codegen_ts::emit_typescript(&module, label, "@gamma/runtime");
    let standalone = crate::shape::bounds::standalone(&p);
    ensure(
        !source.contains("gammaProofSlot"),
        "A generated private name would collide",
    )?;
    // Starts are fresh. Compare executable rules separately from the
    // decisions so only an explicit request may exclude enforcement.
    let mut enforcement = p.contract.take();
    if let Some(contract) = &mut enforcement {
        contract.items.retain_mut(|item| {
            if let ContractItem::Enforce(rule) = item {
                rule.line = 0; // A source location only changes diagnostics.
                true
            } else {
                false
            }
        });
    }
    let machine = p.machine.as_mut().ok_or("Expected an executable machine or task")?;
    machine.init.line = 0;
    for state in &mut machine.handlers {
        state.line = 0;
        for reaction in &mut state.ons {
            reaction.line = 0;
        }
    }
    let release = migration::Release::capture(&mut p);
    p.state_versions.retain(|s| s.version == p.version);
    ensure(p.state_versions.len() == 1, "Expected one current state schema")?;
    p.state_versions[0].version = 1;
    p.version = 1;
    let slots = frames::canonicalize(&mut p)?;
    checked(&p)?;
    Ok(Input {
        source,
        program: p,
        standalone,
        enforcement,
        slots,
        release,
    })
}

fn emitted(p: &Program) -> Check<String> {
    // Remove only source annotations produced with this exact fixed label.
    // There is no text substitution inside expressions or string literals.
    let mut module = checked(p)?;
    positions::canonicalize(&mut module);
    Ok(
        codegen_ts::emit_typescript(&module, "proof.gamma", "@gamma/runtime")
            .lines()
            .filter(|line| !line.trim_start().starts_with("// proof.gamma:"))
            .collect::<Vec<_>>()
            .join("\n"),
    )
}

// Reattach each side's executable guards to the corresponding normalized
// program. Recheck them after helper substitution. A guard that still
// needs a removed helper cannot be discharged by the common program.
fn guarded(p: &Program, input: &Input) -> Check<String> {
    let mut p = p.clone();
    p.contract = input.enforcement.clone();
    emitted(&p)
}

pub fn plan(before: &str, after: &str) -> Check<String> {
    let left = input(before)?;
    let right = input(after)?;
    let a = &left.program;
    let (aligned, aliases) = crate::shape::bounds::aligned(a, &right.program);
    let b = aligned.as_ref();
    if !aliases.is_empty() {
        // Check original versions, before normalization to v1. The driver
        // also checks every modeled decision and view on the real candidate.
        ensure(left.standalone && right.standalone, "Changed bounds across a release")?;
        ensure(
            right.enforcement.as_ref().is_none_or(|c| c.items.is_empty())
                && b.types.iter().all(|t| !matches!(t,
                    TypeDecl::Alias { refinement: Some(e), .. } if !scalar::predicate(e))),
            "Executable guards or complex predicates may expose a changed refinement error",
        )?;
    }
    let ma = a.machine.as_ref().unwrap();
    let mb = b.machine.as_ref().unwrap();
    ensure(
        (ma.is_task, &ma.service_key, &ma.name) == (mb.is_task, &mb.service_key, &mb.name),
        "Machine, task or public key changed",
    )?;
    let baseline = emitted(a)?;
    let same = baseline == emitted(b)?;
    // Every proof attempt starts from the original checked pair. A failed
    // normalization must never alter the inputs of a scalar obligation.
    let mut queries = vec![];
    let normalized = if same {
        None
    } else {
        normalize::common(a, b).or_else(|| {
            if left.standalone && right.standalone && aliases.is_empty() {
                if let Some(pair) = carried::common(a, b) {
                    return Some(pair);
                }
                if let Some((pair, obligations)) = carried::fields::common(a, b) {
                    queries = obligations;
                    return Some(pair);
                }
            }
            let (pair, obligations) = scalar::reactions::common(a, b)
                .or_else(|| normalize::order::common(a, b))
                .or_else(|| scalar::reactions::commits(a, b))?;
            queries = obligations;
            Some(pair)
        })
    };
    let (common, next, source, normalizations) = match &normalized {
        Some(pair) => (&pair.left, &pair.right, &pair.source, pair.rules.as_slice()),
        None => (a, b, &baseline, &[][..]),
    };
    let mut candidate = next.clone();
    if !same && normalized.is_none() {
        // Replace only the body, never an interface or its validators. The
        // candidate may call a new private helper inside a replaced body.
        for original in &a.functions {
            let Some(i) = b.functions.iter().position(|f| f.name == original.name) else {
                return Err(format!("Removed helper {}", original.name));
            };
            let prev = emitted(&candidate)?;
            candidate.functions[i].body = original.body.clone();
            if prev != emitted(&candidate)? {
                queries.push(scalar::function(a, b, original, &b.functions[i])?);
            }
        }
        let prev = emitted(&candidate)?;
        candidate.machine.as_mut().unwrap().init.body = ma.init.body.clone();
        if prev != emitted(&candidate)? {
            queries.push(scalar::initial(a, b)?);
        }
        // Removing an extra helper must leave a complete checked program.
        // All uses in replaced bodies were inlined into their obligations.
        candidate
            .functions
            .retain(|f| a.functions.iter().any(|g| g.name == f.name));
        ensure(
            emitted(&candidate).map_err(|_| {
                "Remaining decision code still depends on an unmatched helper".to_owned()
            })? == baseline,
            "Remaining decision code or public protocol differs",
        )?;
    }
    let guarded_common = match (guarded(common, &left), guarded(&candidate, &right)) {
        (Ok(x), Ok(y)) if x == y => json::string(&x),
        _ => "null".to_owned(),
    };
    // Bind the independent runtime builds to the exact inputs just checked.
    Ok(format!(
        r#"{{"before":{},"after":{},"slots":[[{}],[{}]],"common":{},"guardedCommon":{},"migration":{},"incomingMigration":{},"normalizations":[{}],"queries":[{}],"equalBounds":[{}]}}"#,
        json::string(&left.source),
        json::string(&right.source),
        json::strings(&left.slots),
        json::strings(&right.slots),
        json::string(source),
        guarded_common,
        migration::report(&left, &right),
        migration::incoming(&left, &right),
        json::strings(normalizations),
        queries.join(","),
        json::strings(&aliases)
    ))
}
