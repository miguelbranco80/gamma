//! Abstract interpretation of durable enum and optional obligation tags.
//!
//! No evaluation of host functions and no substitution of parameter names into
//! source text. A call gets a fresh lexical environment. An unknown result
//! cannot be interpreted as "keep the old value".
use crate::ast::*;
use crate::checker::Diagnostic;
use crate::decision::{Decision, Exit, Machine, Step};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Tag {
    Literal(String),
    Saved(String),
}

#[derive(Clone, PartialEq, Eq)]
enum Value {
    Known(Tag),
    State,
    Unknown,
}

type Env = BTreeMap<String, Value>;

fn eval(program: &Program, expr: &Expr, env: &Env, remaining: &mut usize, depth: usize) -> Value {
    use Value::*;
    // A recursive helper or a large expression must not hang the compiler.
    if *remaining == 0 || depth >= 64 {
        return Unknown;
    }
    *remaining -= 1;
    let visit =
        |expr: &Expr, scope: &Env, fuel: &mut usize| eval(program, expr, scope, fuel, depth + 1);
    match expr {
        Expr::Ident { name, .. } => env.get(name).cloned().unwrap_or(Unknown),
        Expr::Field { base, field, .. } if visit(base, env, remaining) == State => {
            Known(Tag::Saved(field.clone()))
        }
        Expr::Variant { tag, .. } => Known(Tag::Literal(tag.clone())),
        Expr::Block { lets, tail, .. } => {
            let mut local = env.clone();
            for bind in lets {
                let value = visit(&bind.value, &local, remaining);
                local.insert(bind.name.clone(), value);
            }
            visit(tail, &local, remaining)
        }
        Expr::Call {
            module,
            callee,
            args,
            ..
        } => {
            let owner = match module {
                None => program,
                Some(name) => {
                    let Some(p) = program
                        .imported_modules
                        .iter()
                        .find(|p| &p.module_name == name)
                    else {
                        return Unknown;
                    };
                    p
                }
            };
            let Some(f) = owner.functions.iter().find(|f| &f.name == callee) else {
                return Unknown;
            };
            let frame = f
                .params
                .iter()
                .zip(args)
                .map(|(param, arg)| (param.name.clone(), visit(arg, env, remaining)))
                .collect();
            eval(owner, &f.body, &frame, remaining, depth + 1)
        }
        Expr::If {
            then_expr,
            else_expr,
            ..
        } => {
            let a = visit(then_expr, env, remaining);
            if a == visit(else_expr, env, remaining) {
                a
            } else {
                Unknown
            }
        }
        Expr::Match { arms, .. } => {
            let mut seen = None;
            for arm in arms {
                let mut local = env.clone();
                if let Some(b) = &arm.binding {
                    local.remove(b);
                }
                let value = visit(&arm.body, &local, remaining);
                if seen.as_ref().is_some_and(|v| *v != value) {
                    return Unknown;
                }
                seen = Some(value);
            }
            seen.unwrap_or(Unknown)
        }
        _ => Unknown,
    }
}

fn value(prog: &Program, expr: &Expr, env: &Env) -> Value {
    eval(prog, expr, env, &mut 2048, 0)
}

pub fn linear_types(prog: &Program) -> BTreeSet<String> {
    prog.imported_modules
        .iter()
        .chain([prog])
        .flat_map(|m| &m.types)
        .filter_map(|ty| match ty {
            TypeDecl::Record {
                name,
                is_linear: true,
                ..
            }
            | TypeDecl::Enum {
                name,
                is_linear: true,
                ..
            } => Some(name.clone()),
            _ => None,
        })
        .collect()
}

pub fn optional_linear(ty: &TypeRef, linear: &BTreeSet<String>) -> bool {
    ty.name == "Option"
        && matches!(ty.args.as_slice(), [t] if t.args.is_empty() && linear.contains(&t.name))
}

pub fn enums(prog: &Program) -> BTreeMap<String, Vec<String>> {
    enum_domains(prog, |_, _| true)
}

pub fn unit_enums(prog: &Program) -> BTreeMap<String, Vec<String>> {
    enum_domains(prog, |linear, variants| {
        !linear
            && variants
                .iter()
                .all(|v| matches!(v.payload, VariantPayload::Unit))
    })
}

fn enum_domains(
    prog: &Program,
    include: impl Fn(bool, &[VariantDecl]) -> bool,
) -> BTreeMap<String, Vec<String>> {
    let mut types: BTreeMap<_, _> = prog
        .imported_modules
        .iter()
        .chain([prog])
        .flat_map(|m| &m.types)
        .filter_map(|ty| match ty {
            TypeDecl::Enum {
                name,
                variants,
                is_linear,
                ..
            } if include(*is_linear, variants) => Some((
                name.clone(),
                variants.iter().map(|v| v.tag.clone()).collect::<Vec<_>>(),
            )),
            _ => None,
        })
        .collect();
    // Alias chains may be declared in any order.
    loop {
        let size = types.len();
        for ty in prog
            .imported_modules
            .iter()
            .chain([prog])
            .flat_map(|m| &m.types)
        {
            if let TypeDecl::Alias { name, base, .. } = ty {
                if let Some(tags) = types.get(&base.name).cloned() {
                    types.insert(name.clone(), tags);
                }
            }
        }
        if types.len() == size {
            return types;
        }
    }
}

fn field(
    prog: &Program,
    data: &TransitionPayload,
    key: &str,
    env: &Env,
    line: usize,
) -> (Value, usize) {
    let find = |items: &[(String, Expr)]| {
        items
            .iter()
            .find(|(name, _)| name == key)
            .map(|(_, e)| (value(prog, e, env), e.line()))
    };
    let saved = |base: &Expr| {
        let result = if value(prog, base, env) == Value::State {
            Value::Known(Tag::Saved(key.into()))
        } else {
            Value::Unknown
        };
        (result, base.line())
    };
    match data {
        TransitionPayload::Fields(items) => find(items),
        TransitionPayload::Expr(expr) => match expr.as_ref() {
            Expr::RecordLit { fields, .. } => find(fields),
            Expr::RecordWith { base, updates, .. } => find(updates).or_else(|| Some(saved(base))),
            _ => Some(saved(expr)),
        },
        TransitionPayload::Unit => None,
    }
    .unwrap_or((Value::Unknown, line))
}

struct Tags<'a> {
    program: &'a Program,
    types: BTreeMap<String, Vec<String>>,
    linear: BTreeSet<String>,
    missing: Vec<Diagnostic>,
}

impl Tags<'_> {
    fn annotate(&mut self, decision: &mut Decision, mut env: Env) {
        for step in &decision.steps {
            match step {
                Step::Let {
                    name, value: expr, ..
                } => {
                    env.insert((*name).into(), value(self.program, expr, &env));
                }
                Step::Send { bind: Some(b), .. } => {
                    env.remove(*b);
                }
                _ => {}
            }
        }
        match &mut decision.exit {
            Exit::Commit {
                target,
                payload,
                tags,
                obligations,
                line,
                ..
            } => {
                let VariantPayload::Fields(fields) = &target.payload else {
                    return;
                };
                for f in fields {
                    if optional_linear(&f.ty, &self.linear) {
                        let (v, at) = field(self.program, payload, &f.name, &env, *line);
                        match v {
                            Value::Known(Tag::Literal(tag)) if tag == "Some" || tag == "None" => {
                                obligations.insert(f.name.clone(), tag == "Some");
                            }
                            Value::Known(Tag::Saved(src)) if src == f.name => {}
                            _ => self.missing.push(Diagnostic {
                                code: "E0812", line: at,
                                message: format!("unverified optional obligation `{}.{}` in the TLA+ model", target.tag, f.name),
                                help: Some("Use Some, None or carry the same named field. To change slots, match the saved item and rewrap it with Some.".into()),
                            }),
                        }
                        continue;
                    }
                    if !self.types.contains_key(&f.ty.name) {
                        continue;
                    }
                    let (v, at) = field(self.program, payload, &f.name, &env, *line);
                    if let Value::Known(t) = v {
                        tags.insert(f.name.clone(), t);
                    } else {
                        self.missing.push(Diagnostic {
                            code: "E0802", line: at,
                            message: format!("unverified enum field `{}.{}` in the TLA+ model", target.tag, f.name),
                            help: Some("Use a handler branch to select each destination explicitly. No contract relying on this model has been checked.".into()),
                        });
                    }
                }
            }
            Exit::Branch { yes, no, .. } => {
                self.annotate(yes, env.clone());
                self.annotate(no, env);
            }
            Exit::Case { arms, .. } => {
                for arm in arms {
                    let mut branch = env.clone();
                    if let Some(b) = arm.binding {
                        branch.remove(b);
                    }
                    self.annotate(&mut arm.body, branch);
                }
            }
        }
    }
}

pub fn annotate(program: &Program, machine: &mut Machine) -> Vec<Diagnostic> {
    let mut tags = Tags {
        program,
        types: enums(program),
        linear: linear_types(program),
        missing: vec![],
    };
    tags.annotate(&mut machine.initial, Env::new());
    let schema = program
        .state_versions
        .iter()
        .find(|s| s.version == program.version);
    for state in &mut machine.states {
        // A single record payload is not represented as a set of named enum slots.
        // Treat reading from it as unknown even if another state uses the same field.
        let inline = schema
            .and_then(|s| s.states.iter().find(|st| st.tag == state.source.state_tag))
            .is_some_and(|st| matches!(&st.payload, VariantPayload::Fields(_)));
        for reaction in &mut state.reactions {
            let mut env = Env::new();
            if let (true, Some(b)) = (inline, &state.source.binding) {
                env.insert(b.clone(), Value::State);
            }
            for pattern in reaction.patterns {
                if let Some(b) = &pattern.binding {
                    env.remove(b);
                }
            }
            tags.annotate(&mut reaction.body, env);
        }
    }
    tags.missing
}

#[cfg(test)]
mod tests {
    use crate::{checker::Checker, decision::Module, parser::Parser};

    #[test]
    fn a_local_option_is_live_and_moving_between_fields_blocks_export() {
        let src = r#"
        module Slots
        version 1
        linear type Job { id: String }
        event { Wait }
        states v1 { Open { left: Option<Job>, right: Option<Job> } }
        machine Slots() {
          init() => {
            let job = Job { id: "a" }
            let reserved = Some(job)
            enter Open { left: reserved, right: None }
          }
          state Open(s) {
            on Wait => stay Open { left: s.left, right: s.right }
          }
        }"#;
        for moved in [false, true] {
            let program = if moved {
                src.replace(
                    "left: s.left, right: s.right",
                    "left: s.right, right: s.left",
                )
            } else {
                src.to_owned()
            };
            let prog = Parser::parse_source(&program).unwrap();
            let errors = Checker::check(&prog);
            assert!(errors.is_empty(), "{errors:?}");
            let m = Module::lower(&prog).unwrap();
            let out = crate::codegen_tla::emit_tla(&m, "slots.gamma");
            if moved {
                assert!(
                    matches!(out, Err(ref es) if es.len() == 2 && es.iter().all(|e| e.code == "E0812"))
                );
            } else {
                let tla = out.unwrap().tla;
                assert!(tla.contains("lin_left = TRUE") && tla.contains("lin_right = FALSE"));
            }
        }
    }

    #[test]
    fn a_tag_origin_can_be_a_different_saved_field_or_a_constant() {
        let src = r#"
        module Swap
        version 1
        type Status = Red | Blue
        type Color = Status
        fn keep(x: Color) -> Color { let y = x y }
        event { Swap }
        states v1 { Ready { left: Color, right: Color } }
        machine Swap() {
          init() => enter Ready { left: Red, right: Blue }
          state Ready(s) {
            on Swap => {
              let old = keep(s.right)
              stay Ready { left: old, right: keep(s.left) }
            }
          }
        }"#;
        let prog = Parser::parse_source(src).unwrap();
        let errors = Checker::check(&prog);
        assert!(errors.is_empty(), "{errors:?}");
        let m = Module::lower(&prog).unwrap();
        assert!(m.model_errors.is_empty(), "{:?}", m.model_errors);
        let tla = crate::codegen_tla::emit_tla(&m, "swap.gamma").unwrap().tla;
        assert!(tla.contains("slot_left' = slot_right") && tla.contains("slot_right' = slot_left"));
        assert!(tla.contains("slot_left = \"Red\""));
    }

    #[test]
    fn recursive_and_data_dependent_values_cannot_be_mistaken_for_carry() {
        for body in ["pick(b)", "if b { Yes } else { No }"] {
            let src = format!(
                r#"
            module Pick
            version 1
            type Choice = Yes | No
            fn pick(b: Bool) -> Choice {{ {body} }}
            event {{ Run(Bool) }}
            states v1 {{ Open {{ result: Choice }} }}
            machine Pick() {{
              init() => enter Open {{ result: Yes }}
              state Open(s) {{
                on Run(b) => stay Open {{ result: pick(b) }}
              }}
            }}"#
            );
            let prog = Parser::parse_source(&src).unwrap();
            let errors = Checker::check(&prog);
            assert!(errors.is_empty(), "{errors:?}");
            let m = Module::lower(&prog).unwrap();
            assert_eq!(m.model_errors.len(), 1);
            assert_eq!(m.model_errors[0].code, "E0802");
            assert_eq!(m.model_errors[0].line, 11);
        }
    }
}
