//! Scalar cut points. A replacement must be total on its input domain,
//! including eager lets and call arguments, and produce the same value.
//! Z3 integers range over the mathematical integers. At each arithmetic
//! operation we separately require the exact safe-integer domain of Gamma.
pub(super) mod reactions;
pub(super) mod migration;
pub(crate) mod induction;
pub(crate) mod validators;
pub(crate) mod guards;
mod records;
pub(super) use records::order::call_order;

use super::{ensure, Check};
use crate::{
    ast::*,
    codegen_ts::to_camel,
    decision::{Exit, Module, Step},
    json,
};
use std::collections::BTreeMap;
use std::fmt::Write;

const MAX: i64 = 9_007_199_254_740_991;
type Env = BTreeMap<String, Value>;

// The environment can contain either a scalar name or the separate
// projections of a record. Neither may be captured by a nested let.
fn fresh(env: &Env, name: &str) -> bool {
    !env.keys().any(|k| k.split('.').next() == Some(name))
}

enum Subject<'a> {
    Initial,
    Helper(&'a str),
    Order(&'a str),
    Migration(&'a str, &'a BTreeMap<String, String>),
    Reaction { label: &'a str, reverse: bool },
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Kind {
    Number,
    Text,
    Boolean,
}

impl Kind {
    fn sort(self) -> &'static str {
        // Strings are used *only* for equality. Distinct literals get
        // distinct atoms. Other integers represent arbitrary fresh strings.
        if self == Kind::Boolean {
            "Bool"
        } else {
            "Int"
        }
    }
    fn label(self) -> &'static str {
        match self {
            Kind::Number => "number",
            Kind::Text => "string",
            Kind::Boolean => "boolean",
        }
    }
}

#[derive(Clone)]
struct Value {
    kind: Kind,
    term: String,
    ok: String,
}

fn atom(kind: Kind, term: String) -> Value {
    Value {
        kind,
        term,
        ok: "true".into(),
    }
}

fn and(items: &[String]) -> String {
    if items.is_empty() {
        "true".into()
    } else {
        format!("(and {})", items.join(" "))
    }
}

fn range(x: &str) -> String {
    format!("(<= (- {MAX}) {x} {MAX})")
}

// No user-supplied identifiers or string literals enter the SMT language.
#[derive(Default)]
struct Query {
    // Only the dedicated acceptance check follows helper calls inside
    // refinement predicates, including their own boundary checks.
    validators: bool,
    // Guard comparisons may model partial text operations.
    guard_joins: bool,
    // Keep definitions separate from the constraints of a standalone query.
    bindings: Option<Vec<String>>,
    // Complete replacement proofs cannot forget that a constructor's
    // other payload is absent on both branches of a conditional.
    keep_known_tags: bool,
    lines: String,
    variables: Vec<String>,
    strings: Vec<String>,
    // (result, left, right) of each typed string concatenation. The
    // exchange proof can add cancellation without changing scalar proofs.
    text_joins: Vec<[String; 3]>,
    // Typed operands, never an assertion that a comparison ran or held.
    // Witness proofs can restrict fresh joins. Replay uses these as hints.
    text_comparisons: Vec<[String; 2]>,
    inputs: Vec<String>,
    domains: Vec<String>,
    next: usize,
    visits: usize,
    numbers: std::collections::BTreeSet<i64>,
}

impl Query {
    fn bind(&mut self, kind: Kind, rhs: String) -> String {
        let name = format!("t{}", self.next);
        self.next += 1;
        if let Some(bindings) = &mut self.bindings {
            bindings.push(format!(r#"["{name}",{}]"#, json::string(&rhs)));
        } else {
            writeln!(self.lines, "(define-fun {name} () {} {rhs})", kind.sort()).unwrap();
        }
        name
    }

    fn value(&mut self, kind: Kind, term: String, ok: String) -> Value {
        let name = self.bind(kind, term);
        let safe = if kind == Kind::Number {
            format!("(and {ok} {})", range(&name))
        } else {
            ok
        };
        Value {
            kind,
            term: name,
            ok: self.bind(Kind::Boolean, safe),
        }
    }

    fn text(&mut self, s: &str) -> Value {
        if !self.strings.iter().any(|v| v == s) {
            self.strings.push(s.into());
        }
        let i = self.strings.iter().position(|v| v == s).unwrap();
        // A reusable predicate may have a different literal dictionary
        // from its caller. Bind these names in the surrounding query.
        atom(Kind::Text, if self.bindings.is_some() { format!("lit{i}") } else { i.to_string() })
    }

    fn domain(&mut self, p: &Program, ty: &str, x: &Value) -> Check<String> {
        self.domain_at(p, ty, x, 0)
    }

    fn domain_at(&mut self, p: &Program, ty: &str, x: &Value, depth: usize) -> Check<String> {
        let (kind, constraint) = match ty {
            "Int" | "Instant" => (Kind::Number, range(&x.term)),
            "Nat" | "Duration" | "AttemptId" => (Kind::Number, format!("(<= 0 {} {MAX})", x.term)),
            "String" => (Kind::Text, "true".into()),
            "Bool" => (Kind::Boolean, "true".into()),
            _ => {
                let (owner, base, pred) = declared_alias(p, ty)?;
                let mut constraints = vec![self.domain(owner, &base.name, x)?];
                if let Some(pred) = pred {
                    constraints.extend(self.refinement(owner, pred, x, depth)?);
                }
                return Ok(and(&constraints));
            }
        };
        ensure(kind == x.kind, "Scalar domain mismatch")?;
        Ok(constraint)
    }

    fn refinement(&mut self, owner: &Program, pred: &Expr, x: &Value, depth: usize) -> Check<[String; 2]> {
        ensure(self.validators || predicate(pred), "Unsupported refinement expression")?;
        let env = Env::from([("self".into(), x.clone())]);
        // A helper argument can itself be checked by a helper. Keep the
        // nesting budget across this edge.
        let result = self.expr(owner, &env, pred, if self.validators { depth + 1 } else { 0 })?;
        ensure(result.kind == Kind::Boolean, "Non-Boolean refinement")?;
        Ok([result.ok, result.term])
    }

    fn parameters(
        &mut self,
        a: &Program,
        b: &Program,
        fields: &[FieldDecl],
        other: &[FieldDecl],
        clock: bool,
    ) -> Check<Env> {
        ensure(fields.len() == other.len(), "Changed input arity")?;
        let mut env = Env::new();
        for (x, y) in fields.iter().zip(other) {
            ensure(
                x.name == y.name && x.ty.name == y.ty.name && x.ty.args.is_empty() && y.ty.args.is_empty(),
                "Changed input signature",
            )?;
            let kind = kind(a, &x.ty.name)?;
            let value = self.variable(kind, &to_camel(&x.name));
            let left = self.domain(a, &x.ty.name, &value)?;
            let right = self.domain(b, &y.ty.name, &value)?;
            self.inputs.push(format!("(or {left} {right})"));
            self.domains.extend([left, right]);
            ensure(env.insert(x.name.clone(), value).is_none(), "Duplicate scalar input")?;
        }
        if clock {
            let time = self.variable(Kind::Number, "now");
            self.inputs.push(range(&time.term));
            ensure(env.insert("now".into(), time).is_none(), "Reserved clock input")?;
        }
        Ok(env)
    }

    fn variable(&mut self, kind: Kind, field: &str) -> Value {
        let id = format!("x{}", self.variables.len());
        writeln!(self.lines, "(declare-const {id} {})", kind.sort()).unwrap();
        self.variables.push(format!(
            r#"{{"id":"{id}","field":{},"type":"{}"}}"#,
            json::string(field),
            kind.label()
        ));
        atom(kind, id)
    }

    fn call(&mut self, p: &Program, f: &FnDecl, args: Vec<Value>, depth: usize) -> Check<Value> {
        ensure(
            args.len() == f.params.len() && f.ret_ty.args.is_empty(),
            "Unsupported helper signature",
        )?;
        let mut env = Env::new();
        let mut safe = vec![];
        for (param, input) in f.params.iter().zip(args) {
            ensure(param.ty.args.is_empty(), "Unsupported helper argument")?;
            safe.push(input.ok.clone());
            safe.push(self.domain_at(p, &param.ty.name, &input, depth)?);
            ensure(
                env.insert(param.name.clone(), input).is_none(),
                "Duplicate helper argument",
            )?;
        }
        let output = self.expr(p, &env, &f.body, depth)?;
        safe.push(self.domain_at(p, &f.ret_ty.name, &output, depth)?);
        safe.push(output.ok);
        Ok(self.value(output.kind, output.term, and(&safe)))
    }

    fn expr(&mut self, p: &Program, env: &Env, e: &Expr, depth: usize) -> Check<Value> {
        self.visits += 1;
        ensure(depth < 48 && self.visits < 4096, "Scalar expression budget exhausted")?;
        let d = depth + 1;
        match e {
            Expr::Ident { name, .. } => env
                .get(name)
                .cloned()
                .ok_or_else(|| format!("Unsupported free variable {name}")),
            // Only projected inputs have such keys. Source-level identifiers
            // cannot contain a dot, and computed records have no entry.
            Expr::Field { base, field, .. } => {
                let Expr::Ident { name, .. } = &**base else {
                    return Err("Unsupported scalar projection".into());
                };
                env.get(&format!("{name}.{field}"))
                    .cloned()
                    .ok_or_else(|| format!("Unsupported scalar field {name}.{field}"))
            }
            Expr::BoolLit(b, _) => Ok(atom(Kind::Boolean, b.to_string())),
            Expr::IntLit(n, _) if (0..=MAX).contains(n) => {
                self.numbers.insert(*n);
                Ok(atom(Kind::Number, n.to_string()))
            }
            Expr::StrLit(s, _) => Ok(self.text(s)),
            Expr::UnaryOp { op, expr, .. } => {
                let x = self.expr(p, env, expr, d)?;
                match (op.as_str(), x.kind) {
                    ("!", Kind::Boolean) => Ok(self.value(x.kind, format!("(not {})", x.term), x.ok)),
                    ("-", Kind::Number) => Ok(self.value(x.kind, format!("(- {})", x.term), x.ok)),
                    _ => Err("Unsupported unary operation".into()),
                }
            }
            Expr::BinOp { op, lhs, rhs, .. } => {
                let a = self.expr(p, env, lhs, d)?;
                let b = self.expr(p, env, rhs, d)?;
                self.binary(op, a, b)
            }
            Expr::If {
                cond,
                then_expr,
                else_expr,
                ..
            } => {
                let guard = self.expr(p, env, cond, d)?;
                let yes = self.expr(p, env, then_expr, d)?;
                let no = self.expr(p, env, else_expr, d)?;
                ensure(
                    guard.kind == Kind::Boolean && yes.kind == no.kind,
                    "Conditional type mismatch",
                )?;
                Ok(self.value(
                    yes.kind,
                    format!("(ite {} {} {})", guard.term, yes.term, no.term),
                    format!("(and {} (ite {} {} {}))", guard.ok, guard.term, yes.ok, no.ok),
                ))
            }
            Expr::Block { lets, tail, .. } => {
                let mut local = env.clone();
                let mut safe = vec![];
                for binding in lets {
                    let value = self.expr(p, &local, &binding.value, d)?;
                    safe.push(value.ok.clone());
                    ensure(fresh(&local, &binding.name), "Shadowed scalar binding")?;
                    local.insert(binding.name.clone(), value);
                }
                let result = self.expr(p, &local, tail, d)?;
                safe.push(result.ok);
                Ok(self.value(result.kind, result.term, and(&safe)))
            }
            Expr::Call { module, callee, args, .. } if module.is_none() || self.validators => {
                // Arguments run in the calling file. The body and all
                // parameter/result validators belong to the callee.
                let owner = match module {
                    None => p,
                    Some(name) => p.imported_modules.iter().find(|m| &m.module_name == name)
                        .ok_or("Unresolved validator module")?,
                };
                let f = owner
                    .functions
                    .iter()
                    .find(|f| f.name == *callee)
                    .ok_or("Unresolved scalar helper")?;
                let args = args
                    .iter()
                    .map(|arg| self.expr(p, env, arg, d))
                    .collect::<Check<Vec<_>>>()?;
                self.call(owner, f, args, d)
            }
            _ => Err(format!("Unsupported scalar expression on line {}", e.line())),
        }
    }

    fn binary(&mut self, op: &str, a: Value, b: Value) -> Check<Value> {
        ensure(a.kind == b.kind, "Scalar operand mismatch")?;
        let (x, y) = (a.term, b.term);
        if a.kind == Kind::Text && matches!(op, "==" | "!=") {
            self.text_comparisons.push([x.clone(), y.clone()]);
        }
        let ok = format!("(and {} {})", a.ok, b.ok);
        let test = Kind::Boolean;
        let num = Kind::Number;
        Ok(match op {
            "==" => self.value(test, format!("(= {x} {y})"), ok),
            "!=" => self.value(test, format!("(distinct {x} {y})"), ok),
            "&&" if a.kind == test => self.value(
                test,
                format!("(and {x} {y})"),
                format!("(and {} (=> {x} {}))", a.ok, b.ok),
            ),
            "||" if a.kind == test => self.value(
                test,
                format!("(or {x} {y})"),
                format!("(and {} (=> (not {x}) {}))", a.ok, b.ok),
            ),
            "+" if self.guard_joins && a.kind == Kind::Text => self.guard_append(x, y, ok)?,
            "+" | "-" | "*" if a.kind == num => self.value(num, format!("({op} {x} {y})"), ok),
            "<" | "<=" | ">" | ">=" if a.kind == num => self.value(test, format!("({op} {x} {y})"), ok),
            "/" if a.kind == num => {
                // The runner divides BigInts toward zero. SMT div alone
                // rounds the wrong way for negative numerators.
                let q = self.bind(num, format!("(div (abs {x}) (abs {y}))"));
                self.value(
                    num,
                    format!("(ite (= (< {x} 0) (< {y} 0)) {q} (- {q}))"),
                    format!("(and {ok} (distinct {y} 0))"),
                )
            }
            _ => return Err(format!("Unsupported scalar operation {op}")),
        })
    }

    fn start(&mut self, p: &Program, mut env: Env) -> Check<Start> {
        let module = Module::lower(p).map_err(|d| d.to_string())?;
        let init = module.machine.ok_or("Missing machine")?.initial;
        let Exit::Commit {
            target,
            payload: TransitionPayload::Unit,
            entered: true,
            timer: None,
            ..
        } = init.exit
        else {
            return Err("Changed init requires a single untimed, payload-free destination".into());
        };
        let mut output = Start {
            target: target.tag.clone(),
            calls: vec![],
            values: vec![],
            safe: vec![],
        };
        for step in init.steps {
            let (key, mode, args) = match step {
                Step::Let {
                    name,
                    value,
                    refinement,
                } => {
                    let result = self.expr(p, &env, value, 0)?;
                    if let Some(ty) = refinement {
                        output.safe.push(self.domain(p, ty, &result)?);
                    }
                    output.safe.push(result.ok.clone());
                    ensure(
                        env.insert(name.into(), result).is_none(),
                        "Shadowed initializer binding",
                    )?;
                    continue;
                }
                Step::Send {
                    key,
                    readonly,
                    local: false,
                    bind: None,
                    args,
                    ..
                } => (key, if readonly { "read" } else { "write" }, args),
                Step::Emit { key, args, .. } => (key, "emit", args),
                _ => return Err("Unsupported instruction in changed init".into()),
            };
            let mut signature = vec![];
            for arg in args {
                let v = self.expr(p, &env, arg.value, 0)?;
                ensure(arg.param.ty.args.is_empty(), "Non-scalar effect argument")?;
                output.safe.push(self.domain(p, &arg.param.ty.name, &v)?);
                if mode != "emit" && arg.param.name == "timeout" {
                    output.safe.push(format!("(<= 1 {} 2147483647)", v.term));
                }
                signature.push((arg.param.name.clone(), arg.param.ty.name.clone()));
                output.values.push(v);
            }
            output.calls.push((key, mode, signature));
        }
        Ok(output)
    }

    fn finish(self, subject: Subject, mut safe: Vec<String>, a: &[Value], b: &[Value]) -> Check<String> {
        ensure(a.len() == b.len(), "Output arity mismatch")?;
        safe.extend(self.domains);
        let mut equal = vec![];
        for (x, y) in a.iter().zip(b) {
            ensure(x.kind == y.kind, "Output kind mismatch")?;
            safe.push(x.ok.clone());
            safe.push(y.ok.clone());
            equal.push(format!("(= {} {})", x.term, y.term));
        }
        let text = if matches!(subject, Subject::Order(_)) {
            ensure(a.is_empty(), "A call order compares unchanged computations")?;
            format!(
                concat!(
                    "(set-option :produce-models true)\n{}",
                    "(define-fun orderPreserved () Bool {})\n",
                    "(assert {})\n(check-sat)\n",
                    "(assert (not orderPreserved))\n(check-sat)\n"
                ),
                self.lines,
                and(&safe),
                and(&self.inputs)
            )
        } else {
            format!(
                concat!(
                    "(set-option :produce-models true)\n{}",
                    "(define-fun bothDefined () Bool {})\n",
                    "(define-fun equalOutputs () Bool {})\n",
                    "(assert {})\n(check-sat)\n",
                    "(assert (not (and bothDefined equalOutputs)))\n(check-sat)\n"
                ),
                self.lines,
                and(&safe),
                and(&equal),
                and(&self.inputs)
            )
        };
        // Search can ask the same question about the values an earlier
        // decision actually saves. Keep structured terms separate from the
        // proof script. Only an independently replayed history is evidence.
        let prefix = if let Subject::Migration(_, layout) = subject {
            // A continuation can use the very same masked destination
            // terms. Only a successful migration has a next state.
            ensure(layout.len() == b.len(), "Missing saved destination")?;
            let fields = layout.keys().zip(b).map(|(name, value)| {
                format!(
                    r#"{{"name":{},"type":"{}","term":{}}}"#,
                    json::string(name),
                    value.kind.label(),
                    json::string(&value.term)
                )
            }).collect::<Vec<_>>();
            let failure = format!(
                "(and {} (not (and {} {})))",
                and(&self.inputs), and(&safe), and(&equal)
            );
            format!(
                r#","search":{{"definitions":{},"failure":{},"defined":{},"fields":[{}]}}"#,
                json::string(&self.lines),
                json::string(&failure),
                json::string(&and(&safe)),
                fields.join(",")
            )
        } else {
            String::new()
        };
        let (kind, label) = match subject {
            Subject::Initial => (r#""kind":"initial""#, "init"),
            Subject::Helper(name) => (r#""kind":"helper""#, name),
            Subject::Order(name) => (r#""kind":"order""#, name),
            Subject::Migration(tag, _) => (r#""kind":"migration""#, tag),
            Subject::Reaction { label, reverse: false } => (r#""kind":"reaction","reference":"before""#, label),
            Subject::Reaction { label, reverse: true } => (r#""kind":"reaction","reference":"after""#, label),
        };
        Ok(format!(
            r#"{{{kind},"label":{},"variables":[{}],"strings":[{}],"smt":{}{prefix}}}"#,
            json::string(label),
            self.variables.join(","),
            json::strings(&self.strings),
            json::string(&text)
        ))
    }
}

struct Start {
    target: String,
    calls: Vec<(String, &'static str, Vec<(String, String)>)>,
    values: Vec<Value>,
    safe: Vec<String>,
}

fn alias<'a>(p: &'a Program, ty: &str) -> Check<(&'a TypeRef, Option<&'a Expr>)> {
    declared_alias(p, ty).map(|(_, base, pred)| (base, pred))
}

fn declared_alias<'a>(p: &'a Program, ty: &str) -> Check<(&'a Program, &'a TypeRef, Option<&'a Expr>)> {
    for module in p.imported_modules.iter().chain(std::iter::once(p)) {
        for decl in &module.types {
            if let TypeDecl::Alias {
                name, base, refinement, ..
            } = decl
            {
                if name == ty
                    && base.args.is_empty()
                    && matches!(
                        base.name.as_str(),
                        "String" | "Int" | "Nat" | "Bool" | "Duration" | "Instant" | "AttemptId"
                    )
                {
                    return Ok((module, base, refinement.as_ref()));
                }
            }
        }
    }
    Err(format!("Unsupported scalar type {ty}"))
}

fn kind(p: &Program, ty: &str) -> Check<Kind> {
    Ok(match ty {
        "Bool" => Kind::Boolean,
        "String" => Kind::Text,
        "Int" | "Nat" | "Duration" | "Instant" | "AttemptId" => Kind::Number,
        _ => kind(p, &alias(p, ty)?.0.name)?,
    })
}

pub(super) fn predicate(e: &Expr) -> bool {
    match e {
        Expr::Ident { name, .. } => name == "self",
        Expr::IntLit(..) | Expr::BoolLit(..) | Expr::StrLit(..) => true,
        // A signed literal is a constant bound. Do not admit arbitrary
        // arithmetic into the simple, total predicate fragment.
        Expr::UnaryOp { op, expr, .. } => (op == "!" && predicate(expr))
            || (op == "-" && matches!(expr.as_ref(), Expr::IntLit(n, _) if (0..=MAX).contains(n))),
        Expr::BinOp { op, lhs, rhs, .. } => {
            matches!(op.as_str(), "&&" | "||" | "==" | "!=" | "<" | ">" | "<=" | ">=")
                && predicate(lhs)
                && predicate(rhs)
        }
        _ => false,
    }
}

pub(super) fn function(a: &Program, b: &Program, x: &FnDecl, y: &FnDecl) -> Check<String> {
    simple_function(a, b, x, y).or_else(|reason| {
        Query::structured_helper(a, b, x, y).map_err(|_| reason)
    })
}

fn simple_function(a: &Program, b: &Program, x: &FnDecl, y: &FnDecl) -> Check<String> {
    ensure(x.ret_ty.name == y.ret_ty.name, "Changed helper result type")?;
    if x.params.iter().any(|f| kind(a, &f.ty.name).is_err()) {
        return records::function(a, b, x, y);
    }
    let mut q = Query::default();
    let env = q.parameters(a, b, &x.params, &y.params, false)?;
    let args = x
        .params
        .iter()
        .map(|param| env[&param.name].clone())
        .collect::<Vec<_>>();
    let left = q.call(a, x, args.clone(), 0)?;
    let right = q.call(b, y, args, 0)?;
    q.finish(Subject::Helper(&x.name), vec![], &[left], &[right])
}

pub(super) fn initial(a: &Program, b: &Program) -> Check<String> {
    fn inputs(p: &Program) -> Vec<FieldDecl> {
        let m = p.machine.as_ref().unwrap();
        m.params.iter().chain(&m.init.params).cloned().collect()
    }
    let mut q = Query::default();
    let env = q.parameters(a, b, &inputs(a), &inputs(b), true)?;
    let x = q.start(a, env.clone())?;
    let y = q.start(b, env)?;
    ensure(
        x.target == y.target && x.calls == y.calls,
        "Initial destination or effect signature changed",
    )?;
    let safe = x.safe.into_iter().chain(y.safe).collect();
    q.finish(Subject::Initial, safe, &x.values, &y.values)
}
