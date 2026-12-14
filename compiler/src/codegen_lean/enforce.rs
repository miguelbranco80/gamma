//! Conjunction of the actual command predicates for one endpoint. This
//! exports no control flow and makes no claim that a command was issued.
//! Scalar refinements widen to their underlying domains for the theorem.
use super::{Check, Diagnostic, Env, Module};
use crate::ast::*;
use std::collections::{BTreeMap, BTreeSet};
use std::fmt::Write;

fn error(line: usize, why: &str) -> Diagnostic {
    Diagnostic {
        code: "E0815", line, message: format!("Cannot export command rules: {why}"),
        help: Some("Use a declared request with scalar or flat record inputs, equality and Boolean connectives.".into()),
    }
}

fn scalar(p: &Program, ty: &TypeRef) -> Option<&'static str> {
    match p.service_scalar(ty)? {
        "string" => Some("String"),
        "integer" | "natural" => Some("Int"),
        "boolean" => Some("Bool"),
        _ => None,
    }
}

type Records = BTreeMap<String, Vec<(String, String)>>;

fn parameter(p: &Program, ty: &TypeRef, records: &mut Records) -> Check<String> {
    if let Some(name) = scalar(p, ty) {
        return Ok(name.into());
    }
    let mut found = std::iter::once(p)
        .chain(&p.imported_modules)
        .flat_map(|m| &m.types)
        .filter_map(|d| match d {
            TypeDecl::Record {
                name,
                fields,
                is_linear: false,
                ..
            } if name == &ty.name && ty.args.is_empty() => Some(fields),
            _ => None,
        });
    let (Some(fields), None) = (found.next(), found.next()) else {
        return Err(error(ty.line, "expected a scalar or an unambiguous record"));
    };
    if fields.is_empty() {
        return Err(error(ty.line, "empty record"));
    }
    let mut schema = Vec::new();
    for field in fields {
        let kind = scalar(p, &field.ty).ok_or_else(|| error(field.line, "non-scalar field"))?;
        schema.push((field.name.clone(), kind.to_string()));
    }
    records.insert(ty.name.clone(), schema);
    Ok(format!("R_{}", ty.name))
}

// All terms have already been type-checked. Unsupported operators fail closed.
// Encode Boolean values explicitly so nested equality is Boolean equality.
fn term(expr: &Expr, env: &Env, records: &Records) -> Check<String> {
    let emit = |e| term(e, env, records);
    let unsupported = || error(expr.line(), "expression outside the request fragment");
    match expr {
        Expr::Ident { name, .. } => env.get(name).cloned().ok_or_else(unsupported),
        Expr::Field { base, field, .. } => Ok(format!("({}).f_{field}", emit(base)?)),
        Expr::BoolLit(b, _) => Ok(b.to_string()),
        Expr::StrLit(s, _)
            if s.bytes()
                .all(|b| (32..=126).contains(&b) && !matches!(b, b'\\' | b'"')) =>
        {
            Ok(format!("\"{s}\""))
        }
        Expr::RecordLit {
            type_name, fields, ..
        } => {
            let schema = records.get(type_name).ok_or_else(unsupported)?;
            let names = fields.iter().map(|(key, _)| key).collect::<BTreeSet<_>>();
            if fields.len() != schema.len() || !schema.iter().all(|(s, _)| names.contains(s)) {
                return Err(unsupported());
            }
            let parts = fields
                .iter()
                .map(|(key, value)| Ok(format!("f_{key} := {}", emit(value)?)))
                .collect::<Check<Vec<_>>>()?;
            Ok(format!("({{ {} }} : R_{type_name})", parts.join(", ")))
        }
        Expr::BinOp { op, lhs, rhs, .. } => {
            let a = emit(lhs)?;
            let b = emit(rhs)?;
            match op.as_str() {
                "==" => Ok(format!("(decide ({a} = {b}))")),
                "!=" => Ok(format!("(decide ({a} ≠ {b}))")),
                "&&" | "||" => Ok(format!("({a} {op} {b})")),
                // A literal on one side selects string concatenation. The
                // numeric exporter handles integer overflow separately.
                "+" if matches!(**lhs, Expr::StrLit(..)) || matches!(**rhs, Expr::StrLit(..)) => {
                    Ok(format!("({a} ++ {b})"))
                }
                _ => Err(unsupported()),
            }
        }
        _ => Err(unsupported()),
    }
}

pub fn emit_enforce(module: &Module<'_>, target: &str) -> Check<String> {
    let p = module.program;
    let machine = p
        .machine
        .as_ref()
        .ok_or_else(|| error(1, "expected a machine or task"))?;
    let rules = p
        .contract
        .iter()
        .flat_map(|c| &c.items)
        .filter_map(|item| match item {
            ContractItem::Enforce(r)
                if r.reply.is_none() && format!("{}.{}", r.ext, r.operation) == target =>
            {
                Some(r)
            }
            _ => None,
        })
        .collect::<Vec<_>>();
    let first = rules
        .first()
        .ok_or_else(|| error(machine.line, "no matching request rules"))?;
    let signature = first
        .signature(p)
        .ok_or_else(|| error(first.line, "unresolved request"))?;
    let mut records = Records::new();
    let mut params = String::new();
    let mut context = Env::new();
    for f in &machine.params {
        let name = format!("_ctx_{}", f.name);
        let ty = parameter(p, &f.ty, &mut records)?;
        let _ = write!(params, " ({name} : {ty})");
        context.insert(f.name.clone(), name);
    }
    let mut args = Vec::new();
    for f in signature.request {
        let name = format!("_arg_{}", f.name);
        let ty = parameter(p, &f.ty, &mut records)?;
        let _ = write!(params, " ({name} : {ty})");
        args.push(name);
    }
    let mut queued = None;
    for rule in &rules {
        if let Some(src) = &rule.source {
            if src.tail.is_some() || queued.is_some_and(|key| key != &src.operation) {
                return Err(error(rule.line, "expected one queue and no tail binding"));
            }
            if queued.is_none() {
                let ty = rule
                    .queued_type(p)
                    .ok_or_else(|| error(rule.line, "unknown local input"))?;
                let ty = parameter(p, ty, &mut records)?;
                let _ = write!(params, " (_queued : {ty})");
                queued = Some(&src.operation);
            }
        }
    }

    let mut out = format!(
        "-- Request predicates for {target}. Domains widened to the base types.\nnamespace Gamma\n"
    );
    for (record, fields) in &records {
        let _ = writeln!(out, "structure R_{record} where");
        for (field, ty) in fields {
            let _ = writeln!(out, "  f_{field} : {ty}");
        }
        out.push_str("  deriving DecidableEq\n\n");
    }
    let mut tests = Vec::new();
    for rule in rules {
        let mut env = context.clone();
        if rule.bindings.len() != args.len() {
            return Err(error(rule.line, "argument count"));
        }
        for (id, parameter) in rule.bindings.iter().zip(&args) {
            env.insert(id.clone(), parameter.clone());
        }
        if let Some(src) = &rule.source {
            env.insert(src.head.clone(), "_queued".into());
        }
        let _ = writeln!(
            out,
            "-- {} at L{} on {}",
            rule.name,
            rule.line,
            rule.target()
        );
        tests.push(format!(
            "({} = true)",
            term(&rule.predicate, &env, &records)?
        ));
    }
    let _ = writeln!(
        out,
        "def permits{params} : Prop :=\n  {}\nend Gamma",
        tests.join(" ∧\n  ")
    );
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{checker::Checker, parser::Parser};

    const PROGRAM: &str = r#"
module Test
version 1
type Request { client: String, key: String }
external Store {
  send put(req: Request, ok: Bool, timeout: Duration) -> Done(String) | TimedOut | UncertainCrash
}
states v1 { terminal Stopped }
machine Test(owner: String) uses Store { init() => enter Stopped }
contract {
  enforce right_owner on Store.put(arg, flag) => arg.client == owner
  enforce exact on Store.put(sent, approved) => approved == (sent.key == "k:" + owner)
  enforce answer on Store.put::Done(sent, ok, receipt) => sent.key == receipt
}
"#;

    fn project(source: &str, selector: &str) -> Check<String> {
        let p = Parser::parse_source(source).unwrap();
        let ds = Checker::check(&p);
        assert!(ds.is_empty(), "{ds:?}");
        emit_enforce(&Module::lower(&p).unwrap(), selector)
    }

    #[test]
    fn all_request_rules_rebind_to_one_signature() {
        let text = project(PROGRAM, "Store.put").unwrap();
        assert!(text.contains("(_arg_req : R_Request) (_arg_ok : Bool)"));
        assert!(text.contains("(_arg_req).f_client = _ctx_owner"));
        assert!(text.contains("_arg_ok = (decide ((_arg_req).f_key = (\"k:\" ++ _ctx_owner)))"));
        assert!(text.contains(" ∧\n"));
        assert!(!text.contains("receipt") && !text.contains("timeout"));
        assert!(project(PROGRAM, "Store.put::Done").is_err());
        assert!(project(PROGRAM, "Missing.put").is_err());
    }

    #[test]
    fn one_unsupported_predicate_blocks_the_whole_export() {
        let helper = PROGRAM
            .replace(
                "contract {",
                "fn always_true() -> Bool { true }\ncontract {",
            )
            .replace("arg.client == owner", "always_true()");
        assert_eq!(project(&helper, "Store.put").unwrap_err().code, "E0815");
        assert_eq!(
            project(&PROGRAM.replace("\"k:\"", "\"γ:\""), "Store.put")
                .unwrap_err()
                .code,
            "E0815"
        );
    }
}
