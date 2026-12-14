//! A proof of a helper alone cannot establish which arguments its callers
//! supplied. Collect the selected argument from *every* matching task edge.
//! Only a uniform expression over the immutable task inputs is supported.
use super::{project, Check, Diagnostic, Module};
use crate::ast::*;
use crate::decision::{Decision, Exit, Step};

fn missing(line: usize, reason: &str) -> Diagnostic {
    Diagnostic {
        code: "E0811",
        line,
        message: format!("Cannot cover the requested task argument: {reason}"),
        help: Some("Select an existing External.method.argument[.field] built by a direct pure function call in every occurrence.".into()),
    }
}

fn field<'a>(program: &'a Program, ty: &TypeRef, key: &str, line: usize) -> Check<&'a TypeRef> {
    let mut schemas = std::iter::once(program)
        .chain(&program.imported_modules)
        .flat_map(|m| &m.types)
        .filter_map(|d| match d {
            TypeDecl::Record {
                name,
                fields,
                is_linear: false,
                is_sealed: false,
                ..
            } if name == &ty.name && ty.args.is_empty() => Some(fields),
            _ => None,
        });
    if let (Some(schema), None) = (schemas.next(), schemas.next()) {
        if let Some(f) = schema.iter().find(|f| f.name == key) {
            return Ok(&f.ty);
        }
    }
    Err(missing(line, "missing or ambiguous record field"))
}

pub fn emit_argument(module: &Module<'_>, path: &str) -> Check<String> {
    let Some(machine) = &module.machine else {
        return Err(missing(1, "expected a task"));
    };
    let task = machine.decl;
    if !task.is_task {
        return Err(missing(task.line, "expected a task"));
    }
    let parts = path.split('.').collect::<Vec<_>>();
    let [external, method, param, fields @ ..] = parts.as_slice() else {
        return Err(missing(task.line, "missing selector"));
    };
    let operation = format!("{external}.{method}");
    let shadows = |name: &str| task.params.iter().any(|p| p.name == name);
    let mut sites = Vec::new();
    let mut projection = None;
    let mut visit = |decision: &Decision<'_>, line: usize| -> Check<()> {
        if !matches!(decision.exit, Exit::Commit { .. }) {
            return Err(missing(
                line,
                "a branching decision needs separate coverage",
            ));
        }
        for step in &decision.steps {
            let (key, args, at) = match step {
                Step::Let { name, .. } if !shadows(name) => continue,
                Step::Send {
                    key,
                    args,
                    line,
                    bind: None,
                    ..
                } => (key, args, *line),
                _ => return Err(missing(line, "a shadowed input or unsupported decision")),
            };
            if key != &operation {
                continue;
            }
            let mut matches = args.iter().filter(|a| a.param.name == *param);
            let (Some(arg), None) = (matches.next(), matches.next()) else {
                return Err(missing(at, "missing or ambiguous operation parameter"));
            };
            let mut value = arg.value;
            let mut ty = &arg.param.ty;
            for field_name in fields {
                let Expr::RecordLit {
                    type_name,
                    fields: items,
                    ..
                } = value
                else {
                    return Err(missing(at, "expected an explicit record"));
                };
                if type_name != &ty.name {
                    return Err(missing(at, "record type mismatch"));
                }
                ty = field(module.program, ty, field_name, at)?;
                let mut xs = items.iter().filter(|(name, _)| name == field_name);
                let (Some((_, expr)), None) = (xs.next(), xs.next()) else {
                    return Err(missing(at, "missing or ambiguous record argument"));
                };
                value = expr;
            }
            let Expr::Call {
                module: None,
                callee,
                args,
                ..
            } = value
            else {
                return Err(missing(
                    at,
                    "expected a direct call to a local pure function",
                ));
            };
            // No event, frame or step-local value is in scope for project().
            // Unknown dependencies stop the export rather than becoming inputs.
            let text = project(module.program, callee, Some((&task.params, args, ty)))?;
            if projection
                .as_ref()
                .is_some_and(|previous| previous != &text)
            {
                return Err(missing(at, "different constructions across sends"));
            }
            projection = Some(text);
            sites.push(format!("L{line}->L{at}"));
        }
        Ok(())
    };
    visit(&machine.initial, task.init.line)?;
    for state in &machine.states {
        if state.source.binding.as_deref().is_some_and(shadows) {
            return Err(missing(
                state.source.line,
                "a state shadows a task parameter",
            ));
        }
        for r in &state.reactions {
            if r.patterns
                .iter()
                .any(|p| p.binding.as_deref().is_some_and(shadows))
            {
                return Err(missing(r.line, "a reply shadows a task parameter"));
            }
            visit(&r.body, r.line)?;
        }
    }
    let Some(text) = projection else {
        return Err(missing(task.line, "no matching send or local call"));
    };
    Ok(format!(
        "-- Argument {path} at {}\n{text}",
        sites.join(", ")
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{checker::Checker, parser::Parser};

    const PROGRAM: &str = r#"module Charges
version 1
fn keep(n: Int) -> Int { n }
external Bank {
  send readonly quote(cents: Int, timeout: Duration) -> Value(Int) | TimedOut
}
task Charges(gross: Int) -> Int uses Bank {
  let first: Int = await Bank.quote(keep(gross), timeout: 1s) as Asking {
    Value(n) => resume n
    TimedOut => retry
  }
  let second: Int = await Bank.quote(keep(gross), timeout: 1s) as Checking {
    Value(n) => resume n
    TimedOut => retry
  }
  return second
}"#;

    fn export(src: &str, path: &str) -> Check<String> {
        let p = Parser::parse_source(src).unwrap();
        let errors = Checker::check(&p);
        assert!(errors.is_empty(), "{errors:?}");
        emit_argument(&Module::lower(&p).unwrap(), path)
    }

    #[test]
    fn every_send_and_retry_must_have_a_uniform_argument() {
        let path = "Bank.quote.cents";
        let text = export(PROGRAM, path).unwrap();
        assert_eq!(text.matches("->L").count(), 4);
        let changed = export(&PROGRAM.replace("keep(gross)", "keep(gross + 1)"), path).unwrap();
        assert!(changed.contains(" + 1)"));
        let different = PROGRAM.replacen("keep(gross)", "keep(gross + 1)", 1);
        assert_eq!(export(&different, path).unwrap_err().code, "E0811");
    }

    #[test]
    fn no_missing_arguments_or_implicit_frame_assumptions() {
        for path in [
            "Bank.missing.cents",
            "Bank.quote",
            "Bank.quote.missing",
            "Bank.quote.cents.unknown",
        ] {
            assert_eq!(export(PROGRAM, path).unwrap_err().code, "E0811");
        }
        let frame = PROGRAM.replace(
            "keep(gross), timeout: 1s) as Checking",
            "keep(first), timeout: 1s) as Checking",
        );
        assert_eq!(
            export(&frame, "Bank.quote.cents").unwrap_err().code,
            "E0810"
        );
    }
}
