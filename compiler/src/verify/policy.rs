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
        (self.file, line, &self.source)
    }
}
