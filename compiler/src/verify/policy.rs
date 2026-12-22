//! A reviewed contract can add obligations but cannot change the program,
//! its scheduling assumptions, or the meaning of local state.
use super::{Diagnostic, Report};
use crate::ast::{ContractDecl, ContractItem, Formula, Program};
use crate::parser::Parser;

pub(super) struct Policy {
    pub file: String,
    pub source: String,
    // The checker uses line numbers as source locations. Reserve a separate
    // range for the second file, translating back at the report boundary.
    pub base: usize,
}

impl Policy {
    fn error(&self, line: usize, message: &str) -> Diagnostic {
        Diagnostic {
            code: "E0708",
            line: self.base + line,
            message: message.into(),
            help: None,
        }
    }

    pub fn attach(&self, program: &mut Program) -> Result<(), Diagnostic> {
        let mut extra = Parser::parse_policy(&self.source).map_err(|message| {
            let line = message
                .strip_prefix("line ")
                .and_then(|s| s.split_once(':'))
                .and_then(|(n, _)| n.parse().ok())
                .unwrap_or(1);
            self.error(line, &message)
        })?;
        if extra.items.is_empty() {
            return Err(self.error(extra.line, "a policy needs at least one public obligation"));
        }
        for item in &mut extra.items {
            match item {
                ContractItem::Invariant { formula, line, .. }
                | ContractItem::Liveness { formula, line, .. }
                | ContractItem::Witness { formula, line, .. } => {
                    *line += self.base;
                    self.public(formula)?;
                }
                ContractItem::Enforce(rule) => {
                    return Err(
                        self.error(rule.line, "execution rules belong to the implementation")
                    )
                }
                ContractItem::Assumes { line, .. } | ContractItem::FairCall { line, .. } => {
                    return Err(self.error(*line, "a separate policy cannot add assumptions"))
                }
            }
        }
        let contract = program.contract.get_or_insert_with(|| ContractDecl {
            line: self.base + extra.line,
            items: vec![],
        });
        contract.items.extend(extra.items);
        Ok(())
    }

    fn public(&self, f: &mut Formula) -> Result<(), Diagnostic> {
        match f {
            Formula::ViewIs(_, _, n) | Formula::Seen(_, n) | Formula::SeenSince(_, _, n) | Formula::Pending(_, _, n)
            | Formula::Sent { line: n, .. } | Formula::SeenFlag { line: n, .. } | Formula::IsTerminal(n) => {
                *n += self.base
            }
            Formula::Not(x, n) => {
                *n += self.base;
                self.public(x)?;
            }
            Formula::And(a, b, n)
            | Formula::Or(a, b, n)
            | Formula::Implies(a, b, n)
            | Formula::LeadsTo(a, b, n) => {
                *n += self.base;
                self.public(a)?;
                self.public(b)?;
            }
            Formula::InState(_, n) | Formula::Holds(_, _, n) | Formula::LinearLive(n) => {
                return Err(self.error(
                    *n,
                    "a public policy can observe view, seen, seen_since, pending, sent and is_terminal only",
                ))
            }
        }
        Ok(())
    }
}

impl Report<'_> {
    pub(super) fn origin(&self, line: usize) -> (&str, usize, &str) {
        if let Some(policy) = &self.policy {
            if line > policy.base {
                return (&policy.file, line - policy.base, &policy.source);
            }
        }
        if let Some(spec) = &self.spec {
            if line > spec.base {
                return (&spec.file, line - spec.base, &spec.source);
            }
        }
        (self.file, line, &self.source)
    }
}

// Verify the saved, pre-attachment source independently. Its original
// contract stays in place, including any declared scheduling assumptions.
// A companion policy may be the only claim, so do not require a claim here.
pub(super) fn preserve(
    source: &Program,
    file: &str,
    observed: &crate::codegen_tla::TlaOutput,
    checked: &super::coverage::Checked,
    jar: &std::path::Path,
    out: Option<&std::path::Path>,
) -> Result<super::coverage::Preservation, String> {
    use super::{codegen_tla, coverage, tlc, Module};
    use std::fs;

    let module = Module::lower(source).map_err(|d| d.message)?;
    let model = codegen_tla::emit_tla(&module, file).map_err(|errors| {
        format!(
            "ordinary model: {}",
            errors
                .iter()
                .map(|d| d.message.as_str())
                .collect::<Vec<_>>()
                .join(", ")
        )
    })?;
    let name = &source.module_name;
    let dir = out.map(|p| p.join("ordinary"));
    let io = |e: std::io::Error| format!("ordinary model: {e}");
    if let Some(dir) = &dir {
        fs::create_dir(dir).map_err(io)?;
        fs::write(dir.join(format!("{name}.tla")), &model.tla).map_err(io)?;
        fs::write(dir.join(format!("{name}.cfg")), &model.cfg).map_err(io)?;
    }
    let workspace = tlc::Workspace::new().map_err(io)?;
    let result = workspace
        .run(jar, name, &model, dir.as_deref())
        .map_err(io)?;
    if !result.complete {
        let reason = result.failure.clone().unwrap_or_else(|| result.error());
        return Err(format!(
            "ordinary control search did not complete. {reason}"
        ));
    }
    let graph = workspace.control(dir.as_deref()).map_err(io)?;
    let plain = coverage::check(
        source,
        &model,
        &graph,
        result.distinct.unwrap_or(0),
        result.generated.unwrap_or(0),
    )
    .map_err(|(line, message)| format!("ordinary graph at line {line}: {message}"))?;
    plain.compare_policy(&model, checked, observed)
}
