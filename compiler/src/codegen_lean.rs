//! Export one straight-line pure function for an independently written theorem.
//! The theorem must prove `safe` too. Every arithmetic intermediate, including
//! an unused let or helper argument, contributes to that obligation.
mod argument;
mod enforce;
pub use enforce::emit_enforce;
use crate::ast::*;
use crate::checker::Diagnostic;
use crate::decision::Module;
pub use argument::emit_argument;
use std::collections::{BTreeMap, BTreeSet};
use std::fmt::Write;

type Check<T> = Result<T, Diagnostic>;
type Env = BTreeMap<String, String>;
const MAX: i64 = 9_007_199_254_740_991;

fn unsupported(line: usize, what: &str) -> Diagnostic {
    Diagnostic {
        code: "E0810",
        line,
        message: format!("Cannot export {what} in the pure Lean fragment"),
        help: Some("Use straight-line integer arithmetic, string parameters and a scalar or flat record result.".into()),
    }
}

fn bound(e: &Expr, x: &str) -> Check<String> {
    match e {
        Expr::Ident { name, .. } if name == "self" => Ok(x.into()),
        Expr::IntLit(n, _) if (0..=MAX).contains(n) => Ok(n.to_string()),
        _ => Err(unsupported(e.line(), "this refinement bound")),
    }
}

fn predicate(e: &Expr, x: &str) -> Check<String> {
    let Expr::BinOp { lhs, op, rhs, line } = e else {
        return Err(unsupported(e.line(), "this refinement"));
    };
    let op = match op.as_str() {
        "&&" | "||" => {
            let op = if op == "&&" { "∧" } else { "∨" };
            return Ok(format!(
                "({} {op} {})",
                predicate(lhs, x)?,
                predicate(rhs, x)?
            ));
        }
        "==" => "=",
        "!=" => "≠",
        "<" => "<",
        ">" => ">",
        ">=" => "≥",
        "<=" => "≤",
        _ => return Err(unsupported(*line, "this refinement operator")),
    };
    Ok(format!("({} {op} {})", bound(lhs, x)?, bound(rhs, x)?))
}

struct Export<'a> {
    program: &'a Program,
    active: BTreeSet<String>,
    strings: BTreeSet<String>,
    statements: String,
    obligations: BTreeSet<String>,
    remaining: usize,
}

impl<'a> Export<'a> {
    fn declaration(&self, ty: &TypeRef) -> Check<&'a TypeDecl> {
        let mut decls = std::iter::once(self.program)
            .chain(&self.program.imported_modules)
            .flat_map(|p| &p.types)
            .filter(|d| match d {
                TypeDecl::Alias { name, .. }
                | TypeDecl::Enum { name, .. }
                | TypeDecl::Record { name, .. } => name == &ty.name,
            });
        match (decls.next(), decls.next()) {
            (Some(d), None) if ty.args.is_empty() => Ok(d),
            _ => Err(unsupported(ty.line, "an unknown or ambiguous type")),
        }
    }

    fn scalar(&mut self, ty: &TypeRef, value: &str) -> Check<&'static str> {
        if !ty.args.is_empty() {
            return Err(unsupported(ty.line, "a container"));
        }
        match ty.name.as_str() {
            "String" => return Ok("String"),
            "Int" => (),
            "Nat" => {
                self.obligations.insert(format!("0 ≤ {value}"));
            }
            _ => match self.declaration(ty)? {
                TypeDecl::Alias {
                    base, refinement, ..
                } if base.name == "Int" && base.args.is_empty() => {
                    if let Some(e) = refinement {
                        self.obligations.insert(predicate(e, value)?);
                    }
                }
                _ => return Err(unsupported(ty.line, "this scalar type")),
            },
        }
        self.obligations.insert(format!("inRange {value}"));
        Ok("Int")
    }

    fn function(&self, name: &str, line: usize) -> Check<&'a FnDecl> {
        let mut found = self.program.functions.iter().filter(|f| f.name == name);
        match (found.next(), found.next()) {
            (Some(f), None) => Ok(f),
            _ => Err(unsupported(line, "an unknown or ambiguous function")),
        }
    }

    fn lets(&mut self, bindings: &[FnLet], env: &Env) -> Check<Env> {
        let mut frame = env.clone();
        for b in bindings {
            let term = self.term(&b.value, &frame)?;
            if frame.insert(b.name.clone(), term).is_some() {
                return Err(unsupported(b.line, "a shadowed binding"));
            }
        }
        Ok(frame)
    }

    fn term(&mut self, e: &Expr, env: &Env) -> Check<String> {
        if self.remaining == 0 || self.active.len() > 32 {
            return Err(unsupported(e.line(), "a large or recursive call graph"));
        }
        self.remaining -= 1;
        match e {
            Expr::IntLit(n, _) if (0..=MAX).contains(n) => Ok(n.to_string()),
            Expr::Ident { name, line } => env
                .get(name)
                .cloned()
                .ok_or_else(|| unsupported(*line, "a free variable")),
            Expr::Block { lets, tail, .. } => {
                let frame = self.lets(lets, env)?;
                self.term(tail, &frame)
            }
            Expr::BinOp { op, lhs, rhs, line } => {
                let id = format!("_v{}", 1024 - self.remaining);
                let a = self.term(lhs, env)?;
                let b = self.term(rhs, env)?;
                if self.strings.contains(&a) || self.strings.contains(&b) {
                    return Err(unsupported(*line, "string arithmetic"));
                }
                match op.as_str() {
                    "+" | "-" | "*" => {}
                    "/" if matches!(**rhs, Expr::IntLit(1..=MAX, _)) => {
                        // Lean's Euclidean division agrees with truncation here.
                        self.obligations.insert(format!("0 ≤ ({a} : Int)"));
                    }
                    _ => return Err(unsupported(*line, "this operation or divisor")),
                }
                let _ = writeln!(
                    self.statements,
                    "  let {id} : Int := (({a} : Int) {op} {b})"
                );
                self.obligations.insert(format!("inRange {id}"));
                Ok(id)
            }
            Expr::Call {
                module: None,
                callee,
                args,
                line,
            } => {
                let f = self.function(callee, *line)?;
                if f.params.len() != args.len() {
                    return Err(unsupported(*line, "a partial call"));
                }
                let mut frame = Env::new();
                for (arg, formal) in args.iter().zip(&f.params) {
                    let actual = self.term(arg, env)?;
                    self.scalar(&formal.ty, &actual)?;
                    if frame.insert(formal.name.clone(), actual).is_some() {
                        return Err(unsupported(*line, "duplicate parameters"));
                    }
                }
                if !self.active.insert(callee.clone()) {
                    return Err(unsupported(*line, "a recursive helper"));
                }
                let result = self.term(&f.body, &frame)?;
                self.active.remove(callee);
                self.scalar(&f.ret_ty, &result)?;
                Ok(result)
            }
            _ => Err(unsupported(e.line(), "this expression")),
        }
    }
}

pub fn emit(module: &Module<'_>, name: &str) -> Check<String> {
    if let Some(f) = module.program.functions.iter().find(|f| f.iteration.is_some()) {
        return Err(unsupported(f.line,"local loops (use gamma verify --core)"));
    }
    project(module.program, name, None)
}

fn project(
    program: &Program,
    name: &str,
    call: Option<(&[FieldDecl], &[Expr], &TypeRef)>,
) -> Check<String> {
    let mut export = Export {
        program,
        active: BTreeSet::from([name.to_string()]),
        strings: BTreeSet::new(),
        statements: String::new(),
        obligations: BTreeSet::new(),
        remaining: 1024,
    };
    let function = export.function(name, 1)?;
    let mut env = Env::new();
    let mut params = String::new();
    let inputs = call
        .map(|(context, _, _)| context)
        .unwrap_or(&function.params);
    for (i, param) in inputs.iter().enumerate() {
        let id = format!("_p{i}");
        let ty = export.scalar(&param.ty, &id)?;
        if ty == "String" {
            export.strings.insert(id.clone());
        }
        let _ = write!(params, " ({id} : {ty})");
        if env.insert(param.name.clone(), id).is_some() {
            return Err(unsupported(param.line, "duplicate parameters"));
        }
    }
    if let Some((_, actual, ty)) = call {
        if function.params.len() != actual.len()
            || function.ret_ty.name != ty.name
            || !function.ret_ty.args.is_empty()
            || !ty.args.is_empty()
        {
            return Err(unsupported(ty.line, "a non-exact call signature"));
        }
        let mut frame = Env::new();
        for (param, expr) in function.params.iter().zip(actual) {
            let value = export.term(expr, &env)?;
            export.scalar(&param.ty, &value)?;
            if frame.insert(param.name.clone(), value).is_some() {
                return Err(unsupported(param.line, "duplicate parameters"));
            }
        }
        env = frame;
    }
    let mut out = format!("-- Gamma line {}. Prove both safe and the required property of compute.\nnamespace Gamma\n\
        def inRange (x : Int) : Prop := -{MAX} ≤ x ∧ x ≤ {MAX}\n\n", function.line);
    let mut body = &function.body;
    while let Expr::Block { lets, tail, .. } = body {
        env = export.lets(lets, &env)?;
        body = tail;
    }
    let (result, ty) = if let Expr::RecordLit {
        type_name,
        fields,
        line,
    } = body
    {
        let TypeDecl::Record {
            fields: schema,
            is_linear: false,
            is_sealed: false,
            ..
        } = export.declaration(&function.ret_ty)?
        else {
            return Err(unsupported(*line, "this result record"));
        };
        if type_name != &function.ret_ty.name || schema.len() != fields.len() || schema.is_empty() {
            return Err(unsupported(*line, "a mismatched record"));
        }
        out.push_str("structure Output where\n");
        let mut values = Vec::new();
        for field in schema {
            let key = &field.name;
            if !key.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_') {
                return Err(unsupported(*line, "this field name"));
            }
            let Some((_, expr)) = fields.iter().find(|(k, _)| k == key) else {
                return Err(unsupported(*line, "a missing field"));
            };
            let value = export.term(expr, &env)?;
            let ty = export.scalar(&field.ty, &value)?;
            let _ = writeln!(out, "  f_{key} : {ty}");
            values.push(format!("f_{key} := {value}"));
        }
        (format!("{{ {} }}", values.join(", ")), "Output")
    } else {
        let result = export.term(body, &env)?;
        let ty = export.scalar(&function.ret_ty, &result)?;
        (result, ty)
    };
    let obligations = if export.obligations.is_empty() {
        "True".into()
    } else {
        export
            .obligations
            .into_iter()
            .collect::<Vec<_>>()
            .join(" ∧\n  ")
    };
    let code = export.statements;
    let _ = writeln!(out, "\ndef compute{params} : {ty} :=\n{code}  {result}\n\ndef safe{params} : Prop :=\n{code}  {obligations}\nend Gamma");
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{checker::Checker, parser::Parser};

    fn translate(src: &str) -> Check<String> {
        let p = Parser::parse_source(&format!("module Test\nversion 1\n{src}")).unwrap();
        let ds = Checker::check(&p);
        assert!(ds.is_empty(), "{ds:?}");
        emit(&Module::lower(&p).unwrap(), "calculate")
    }

    #[test]
    fn range_checks_cover_unused_lets_and_helper_frames() {
        let text = translate(
            r#"
type Units = Int where self > 0 && self <= 500
type R { name: String, net: Units }
fn helper(x: Units) -> Int { x / 3 }
fn calculate(name: String, input: Units) -> R {
  let discarded = input * 9007199254740991
  let n = helper(input)
  R { name: name, net: input - n }
}"#,
        )
        .unwrap();
        let (body, safe) = text.split_once("def safe").unwrap();
        assert!(body.contains("f_name := _p0"));
        assert!(body.contains(" / 3") && body.contains(" - _v"));
        assert!(safe.contains("0 ≤ (_p1 : Int)"));
        assert_eq!(safe.matches("inRange _v").count(), 3);
        assert_eq!(safe.matches("≤ 500").count(), 2);
    }

    #[test]
    fn unsupported_inputs_do_not_produce_a_partial_projection() {
        for body in ["x / x", "x / 0", "if x > 0 { x } else { 1 }", "-x"] {
            let d = translate(&format!("fn calculate(x: Int) -> Int {{ {body} }}")).unwrap_err();
            assert_eq!((d.code, d.line), ("E0810", 3));
        }
    }
    #[test]
    fn string_concatenation_stays_outside_integer_lean_terms() {
        let d = translate("fn calculate(a: String, b: String) -> String { a + b }").unwrap_err();
        assert_eq!(d.code, "E0810");
    }
    #[test]
    fn unsafe_literals_are_rejected_before_any_backend() {
        for input in ["9007199254740992", "9007199254740991d", "9007199254741s"] {
            let err = Parser::parse_source(&format!(
                "module Test\nversion 1\nfn f() -> Int {{ {input} }}"
            ))
            .unwrap_err();
            assert!(err.contains("outside the safe"), "{err}");
        }
    }
    #[test]
    fn nested_arithmetic_has_distinct_temporaries() {
        let text = translate("fn calculate(x: Int) -> Int { x + (x / 100 + x / 20000) }").unwrap();
        let (body, safe) = text.split_once("def safe").unwrap();
        let names: BTreeSet<_> = body
            .lines()
            .filter(|s| s.contains("let "))
            .map(|s| s.split_whitespace().nth(1).unwrap())
            .collect();
        assert_eq!(names.len(), 4);
        for id in names {
            assert!(safe.contains(&format!("inRange {id}")));
        }
    }
}
