// Trial only. Parse with the same Rust frontend as the public check.
// No code generation for machines, effects, imports or user refinements.
#[path = "../../compiler/src/ast.rs"]
mod ast;
#[path = "../../compiler/src/parser.rs"]
mod parser;
use ast::*;
use std::{collections::BTreeMap, env, fs};

fn ty(t: &TypeRef) -> &str {
    assert!(t.args.is_empty());
    if t.name == "Nat" {
        "G"
    } else {
        &t.name
    }
}
fn fields(fs: &[FieldDecl]) -> String {
    fs.iter()
        .map(|f| format!("{}: {}", f.name, ty(&f.ty)))
        .collect::<Vec<_>>()
        .join(", ")
}
fn emit(e: &Expr) -> String {
    use Expr::*;
    match e {
        Ident { name, .. } => name.clone(),
        Variant {
            tag,
            payload: TransitionPayload::Expr(arg),
            ..
        } => format!("{}({})", tag, emit(arg)),
        Variant {
            tag,
            payload: TransitionPayload::Unit,
            ..
        } => tag.clone(),
        IntLit(v, _) if (0..=9007199254740991).contains(v) => v.to_string(),
        Field { base, field, .. } => format!("{}.{}", emit(base), field),
        Call {
            module: None,
            callee,
            args,
            ..
        } => format!(
            "{}({})",
            callee,
            args.iter().map(emit).collect::<Vec<_>>().join(", ")
        ),
        RecordLit {
            type_name, fields, ..
        } => format!(
            "{}({})",
            type_name,
            fields
                .iter()
                .map(|(n, v)| format!("{} := {}", n, emit(v)))
                .collect::<Vec<_>>()
                .join(", ")
        ),
        If {
            cond,
            then_expr,
            else_expr,
            ..
        } => format!(
            "(if {} then {} else {})",
            emit(cond),
            emit(then_expr),
            emit(else_expr)
        ),
        Match {
            scrutinee, arms, ..
        } => format!(
            "(match {} {})",
            emit(scrutinee),
            arms.iter()
                .map(|a| format!(
                    "case {}{} => {}",
                    a.tag,
                    a.binding
                        .as_ref()
                        .map(|n| format!("({n})"))
                        .unwrap_or_default(),
                    emit(&a.body)
                ))
                .collect::<Vec<_>>()
                .join(" ")
        ),
        Block { lets, tail, .. } => lets.iter().rev().fold(emit(tail), |acc, b| {
            format!("(var {} := {}; {acc})", b.name, emit(&b.value))
        }),
        BinOp { op, lhs, rhs, .. } => {
            let (x, y) = (emit(lhs), emit(rhs));
            match op.as_str() {
                "+" | "-" => format!("checked({x} {op} {y})"),
                "/" => format!("quotient({x}, {y})"),
                "<" | "<=" | ">" | "==" | "||" => format!("({x} {op} {y})"),
                _ => panic!("unsupported operator {op}"),
            }
        }
        _ => panic!("unsupported expression {e:?}"),
    }
}
fn main() {
    let args: Vec<_> = env::args().collect();
    let p = parser::Parser::parse_source(&fs::read_to_string(&args[1]).unwrap()).unwrap();
    assert!(
        p.machine.is_none()
            && p.imports.is_empty()
            && p.externals.is_empty()
            && p.contract.is_none()
            && p.events.is_empty()
            && p.state_versions.is_empty()
            && p.migrations.is_empty()
            && p.views.is_empty()
    );
    let text = fs::read_to_string(&args[2]).unwrap();
    let mut parts = text.split("// @");
    println!("{}", parts.next().unwrap());
    let mut specs = BTreeMap::new();
    for part in parts {
        let (name, clauses) = part.split_once('\n').unwrap();
        assert!(specs.insert(name.trim(), clauses.trim_end()).is_none());
    }
    for t in &p.types {
        match t {
            TypeDecl::Record {
                name,
                fields: fs,
                is_linear: false,
                is_sealed: false,
                ..
            } => println!("datatype {name} = {name}({})", fields(fs)),
            TypeDecl::Enum {
                name,
                variants,
                is_linear: false,
                is_sealed: false,
                ..
            } => {
                let arms = variants
                    .iter()
                    .map(|v| match &v.payload {
                        VariantPayload::Unit => v.tag.clone(),
                        VariantPayload::Single(t) => format!("{}(payload: {})", v.tag, ty(t)),
                        _ => panic!("unsupported variant"),
                    })
                    .collect::<Vec<_>>();
                println!("datatype {name} = {}", arms.join(" | "));
            }
            _ => panic!("unsupported type"),
        }
    }
    for f in &p.functions {
        let clauses = specs.remove(f.name.as_str()).expect("missing contract");
        println!(
            "\nopaque function {}({}): (r: {})\n{}\n{{ {} }}",
            f.name,
            fields(&f.params),
            ty(&f.ret_ty),
            clauses,
            emit(&f.body)
        );
    }
    assert!(specs.is_empty());
}
