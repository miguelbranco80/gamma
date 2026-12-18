//! A second description of branch conditions, read directly from the
//! checked syntax. Keep original operators, declarations and lexical names.
//! This module must not use the decision tree or the solver translator.
use crate::{ast::*, json::string};

mod outputs;
pub(crate) mod views;

fn path(e: &Expr) -> Option<String> {
    match e {
        Expr::Ident { name, .. } => Some(name.clone()),
        Expr::Field { base, field, .. } => Some(format!("{}.{field}", path(base)?)),
        _ => None,
    }
}

fn expression(e: &Expr) -> Option<String> {
    Some(match e {
        Expr::Ident { .. } | Expr::Field { .. } => string(&path(e)?),
        Expr::IntLit(n, _) if n.unsigned_abs() <= 9_007_199_254_740_991 => n.to_string(),
        Expr::BoolLit(b, _) => b.to_string(),
        Expr::StrLit(s, _) => format!(r#"["literal",{}]"#, string(s)),
        Expr::UnaryOp { op, expr, .. } if matches!(op.as_str(), "!" | "-") => {
            format!("[{},{}]", string(op), expression(expr)?)
        }
        Expr::BinOp { op, lhs, rhs, .. }
            if matches!(
                op.as_str(),
                "+" | "-" | "*" | "/" | ">" | "<" | ">=" | "<=" | "==" | "!=" | "&&" | "||"
            ) =>
        {
            format!("[{},{},{}]", string(op), expression(lhs)?, expression(rhs)?)
        }
        Expr::Variant { tag, payload, .. } => {
            let value = match payload {
                TransitionPayload::Unit => "null".into(),
                TransitionPayload::Expr(value) => expression(value)?,
                TransitionPayload::Fields(fs) => outputs::record(fs),
            };
            format!(r#"["variant",{},{value}]"#, string(tag))
        }
        Expr::Match {
            scrutinee, arms, ..
        } => {
            let choices = arms
                .iter()
                .map(|arm| {
                    let name = arm
                        .binding
                        .as_deref()
                        .map(string)
                        .unwrap_or_else(|| "null".into());
                    Some(format!(
                        "[{},{name},{}]",
                        string(&arm.tag),
                        expression(&arm.body)?
                    ))
                })
                .collect::<Option<Vec<_>>>()?;
            format!(
                r#"["match",{},[{}]]"#,
                expression(scrutinee)?,
                choices.join(",")
            )
        }
        Expr::RecordWith { base, updates, .. } => format!(
            r#"["with",{},{}]"#,
            expression(base)?,
            outputs::record(updates)
        ),
        Expr::RecordLit { fields, .. } => {
            let values = fields
                .iter()
                .map(|(name, expr)| Some(format!("[{},{}]", string(name), expression(expr)?)))
                .collect::<Option<Vec<_>>>()?;
            format!(r#"["record",[{}]]"#, values.join(","))
        }

        Expr::Call {
            module,
            callee,
            args,
            ..
        } => {
            let owner = module
                .as_deref()
                .map(string)
                .unwrap_or_else(|| "null".into());
            let args = args.iter().map(expression).collect::<Option<Vec<_>>>()?;
            format!(
                r#"["call",{owner},{},[{}]]"#,
                string(callee),
                args.join(",")
            )
        }
        Expr::Block { lets, tail, .. } => {
            let names = lets
                .iter()
                .map(|l| Some(format!("[{},{}]", string(&l.name), expression(&l.value)?)))
                .collect::<Option<Vec<_>>>()?;
            format!(r#"["block",[{}],{}]"#, names.join(","), expression(tail)?)
        }

        Expr::If {
            cond,
            then_expr,
            else_expr,
            ..
        } => format!(
            r#"["if",{},{},{}]"#,
            expression(cond)?,
            expression(then_expr)?,
            expression(else_expr)?
        ),
        _ => return None,
    })
}

fn decision(p: &Program, block: &Block) -> Option<String> {
    let tail = match &block.tail {
        Transition::If {
            cond,
            then_block,
            else_block,
            line,
        } => format!(
            r#""line":{line},"guard":{},"yes":{},"no":{}"#,
            expression(cond)?,
            decision(p, then_block)?,
            decision(p, else_block)?
        ),
        t @ (Transition::Enter {
            state_tag,
            payload,
            line,
        }
        | Transition::Stay {
            state_tag,
            payload,
            line,
        }) => format!(
            r#""line":{line},"to":{},"entered":{},"saved":{}"#,
            string(state_tag),
            matches!(t, Transition::Enter { .. }),
            outputs::saved(payload)
        ),
        Transition::Match {
            scrutinee,
            arms,
            line,
        } => {
            let choices = arms
                .iter()
                .map(|arm| {
                    let name = arm
                        .binding
                        .as_deref()
                        .map(string)
                        .unwrap_or_else(|| "null".into());
                    Some(format!(
                        "[{},{name},{}]",
                        string(&arm.tag),
                        decision(p, &arm.block)?
                    ))
                })
                .collect::<Option<Vec<_>>>()?;
            format!(
                r#""line":{line},"subject":{},"arms":[{}]"#,
                expression(scrutinee)?,
                choices.join(",")
            )
        }
    };
    Some(format!(
        r#"{{"steps":{},{tail}}}"#,
        outputs::steps(p, &block.stmts)
    ))
}

struct Slot {
    key: String,
    ty: String,
    predicates: Vec<String>,
    // A rule on an enclosing record is attached once, on its first
    // scalar. Its own root determines whether the record is present.
    records: Vec<(String, String)>,
}

impl Slot {
    fn new(key: &str, ty: &str, predicates: &[String]) -> Self {
        Self {
            key: key.into(),
            ty: ty.into(),
            predicates: predicates.to_vec(),
            records: Vec::new(),
        }
    }

    fn json(&self) -> String {
        let extra = if self.records.is_empty() {
            String::new()
        } else {
            let rules: Vec<_> = self
                .records
                .iter()
                .map(|(root, rule)| format!("[{},{rule}]", string(root)))
                .collect();
            format!(",[{}]", rules.join(","))
        };
        format!(
            "[{},{},[{}]{extra}]",
            string(&self.key),
            string(&self.ty),
            self.predicates.join(",")
        )
    }
}

#[derive(Default)]
struct Inputs {
    declarations: Vec<Slot>,
    names: Vec<String>,
}

impl Inputs {
    fn json(&self) -> String {
        self.declarations
            .iter()
            .map(Slot::json)
            .collect::<Vec<_>>()
            .join(",")
    }

    fn bind(&mut self, name: &str, slot: &str) {
        self.names
            .push(format!("[{},{}]", string(name), string(slot)));
    }

    fn fields(&mut self, p: &Program, root: &str, fields: &[FieldDecl], depth: u8) -> Option<()> {
        for field in fields {
            let key = format!("{root}.{}", field.name);
            self.scalar(p, &key, &field.ty, depth, &mut vec![])?;
        }
        Some(())
    }

    fn payload(&mut self, p: &Program, root: &str, payload: &VariantPayload) -> Option<()> {
        match payload {
            VariantPayload::Unit => Some(()),
            VariantPayload::Fields(fs) => self.fields(p, root, fs, 1),
            VariantPayload::Single(ty) => self.scalar(p, root, ty, 0, &mut vec![]),
        }
    }

    fn flag(&mut self, key: &str, tag: &str) -> Option<()> {
        if self.declarations.len() >= 64 {
            return None;
        }
        self.declarations
            .push(Slot::new(&format!("{key}.#is{tag}"), "Bool", &[]));
        Some(())
    }

    fn scalar(
        &mut self,
        p: &Program,
        key: &str,
        ty: &TypeRef,
        depth: u8,
        predicates: &mut Vec<String>,
    ) -> Option<()> {
        self.resolve(p, key, ty, depth, predicates, 0)
    }

    // An alias consumes no field depth. For instance, the Writer's
    // second payment has a refined amount four fields below its root.
    fn resolve(
        &mut self,
        p: &Program,
        key: &str,
        ty: &TypeRef,
        depth: u8,
        predicates: &mut Vec<String>,
        aliases: u8,
    ) -> Option<()> {
        if depth > 4 || aliases > 12 || self.declarations.len() >= 64 {
            return None;
        }

        match (ty.name.as_str(), ty.args.as_slice()) {
            ("Option", [some]) if predicates.is_empty() => {
                self.flag(key, "Some")?;
                return self.scalar(p, &format!("{key}.#Some"), some, depth + 1, &mut vec![]);
            }
            ("Result", [ok, err]) if predicates.is_empty() => {
                self.flag(key, "Ok")?;
                self.scalar(p, &format!("{key}.#Ok"), ok, depth + 1, &mut vec![])?;
                return self.scalar(p, &format!("{key}.#Err"), err, depth + 1, &mut vec![]);
            }
            (_, []) => {}
            _ => return None,
        }
        if matches!(
            ty.name.as_str(),
            "Int" | "Nat" | "Duration" | "Instant" | "Bool" | "String" | "AttemptId"
        ) {
            self.declarations.push(Slot::new(key, &ty.name, predicates));
            return Some(());
        }
        // An ambiguous import, an unsupported payload or an unknown
        // refinement leaves this handler outside the independent check.
        let mut defs = std::iter::once(p)
            .chain(&p.imported_modules)
            .flat_map(|module| &module.types)
            .filter(|d| match d {
                TypeDecl::Record { name, .. }
                | TypeDecl::Alias { name, .. }
                | TypeDecl::Enum { name, .. } => name == &ty.name,
            });
        let def = defs.next()?;
        if defs.next().is_some() {
            return None;
        }
        match def {
            TypeDecl::Record { fields, .. } => {
                let start = self.declarations.len();
                self.fields(p, key, fields, depth + 1)?;
                if !predicates.is_empty() {
                    let slot = self.declarations.get_mut(start)?;
                    for rule in predicates.iter() {
                        slot.records.push((key.into(), rule.clone()));
                    }
                }
                Some(())
            }
            TypeDecl::Enum { variants, .. } if predicates.is_empty() => {
                for arm in variants {
                    self.flag(key, &format!("_{}", arm.tag))?;
                    let path = format!("{key}.#as_{}", arm.tag);
                    match &arm.payload {
                        VariantPayload::Unit => {}
                        VariantPayload::Fields(fs) => self.fields(p, &path, fs, depth + 2)?,
                        VariantPayload::Single(ty) => {
                            self.scalar(p, &path, ty, depth + 1, &mut vec![])?
                        }
                    }
                }
                Some(())
            }
            TypeDecl::Alias {
                base, refinement, ..
            } => {
                if let Some(e) = refinement {
                    predicates.push(expression(e)?);
                }
                self.resolve(p, key, base, depth, predicates, aliases + 1)
            }
            _ => None,
        }
    }
}

fn reply<'a>(p: &'a Program, event: &str) -> Option<&'a VariantPayload> {
    for ext in &p.externals {
        for op in &ext.ops {
            if let ExternalOp::Send { name, replies, .. } = op {
                for r in replies {
                    if format!("{}.{name}::{}", ext.name, r.tag) == event {
                        return Some(&r.payload);
                    }
                }
            }
        }
    }
    None
}

fn row(
    p: &Program,
    m: &MachineDecl,
    handler: Option<(&StateBlock, &EventPattern)>,
    b: &Block,
    line: usize,
    branching: bool,
) -> Option<String> {
    let branches = matches!(b.tail, Transition::If { .. })
        || matches!(&b.tail,Transition::Match{arms,..} if arms.len()>1);
    if branching != branches {
        return None;
    }
    let tree = decision(p, b)?;
    let mut inputs = Inputs::default();
    inputs.fields(p, "start", &m.params, 0)?;
    // The initial input budget covers parameters and init arguments
    // together. A large init can displace a parameter in later handlers.
    if handler.is_some() {
        let mut initial = Inputs::default();
        initial.fields(p, "init", &m.init.params, 0)?;
        if initial.declarations.len() + inputs.declarations.len() > 64 {
            return None;
        }
    }
    for f in &m.params {
        inputs.bind(&f.name, &format!("start.{}", f.name));
    }
    let (state, event) = if let Some((s, pat)) = handler {
        let schema = p.state_versions.iter().find(|v| v.version == p.version)?;
        let saved = schema.states.iter().find(|st| st.tag == s.state_tag)?;
        inputs.payload(p, "saved", &saved.payload)?;
        if let Some(name) = &s.binding {
            inputs.bind(name, "saved");
        }
        let event = &pat.event_key;
        if let Some(decl) = p.events.iter().find(|e| &e.tag == event) {
            inputs.payload(p, "input", &decl.payload)?;
        } else if event.contains("::") {
            inputs.payload(p, "input", reply(p, event)?)?;
        } else if pat.binding.is_some() {
            return None;
        }
        if let Some(name) = &pat.binding {
            inputs.bind(name, "input");
        }
        (string(&s.state_tag), string(event))
    } else {
        inputs.fields(p, "init", &m.init.params, 0)?;
        for f in &m.init.params {
            inputs.bind(&f.name, &format!("init.{}", f.name));
        }
        ("null".into(), "null".into())
    };
    inputs.bind("now", "now");
    inputs.declarations.push(Slot::new("now", "Instant", &[]));
    Some(format!(
        r#"{{"state":{state},"event":{event},"line":{line},"inputs":[{}],"bindings":[{}],"tree":{tree}}}"#,
        inputs.json(),
        inputs.names.join(",")
    ))
}

pub(crate) fn assignments(p: &Program) -> String {
    format!(
        r#"{{"task":{},"straight":{},"schemas":{}}}"#,
        p.machine.as_ref().is_some_and(|m| m.is_task),
        references(p, false),
        outputs::schemas(p)
    )
}

pub(crate) fn references(p: &Program, branching: bool) -> String {
    let Some(m) = &p.machine else {
        return "[]".into();
    };
    // Tasks already have their checkpoint machine here. This checks the
    // solver against those typed assignments, downstream of task lowering.
    let mut rows = Vec::new();
    rows.extend(row(p, m, None, &m.init.body, m.init.line, branching));
    for s in &m.handlers {
        for on in &s.ons {
            for pat in &on.patterns {
                rows.extend(row(p, m, Some((s, pat)), &on.body, on.line, branching));
            }
        }
    }
    format!("[{}]", rows.join(","))
}

// Describe the definition once, even when a helper calls another one
// repeatedly. A missing function leaves just the dependent tests open.
fn function(owner: &Program, f: &FnDecl) -> Option<String> {
    let mut params = Inputs::default();
    params.fields(owner, "arg", &f.params, 0)?;
    let mut result = Inputs::default();
    result.scalar(owner, "return", &f.ret_ty, 0, &mut vec![])?;
    let names = f.params.iter().map(|p| string(&p.name)).collect::<Vec<_>>();
    Some(format!(
        r#"{{"module":{},"name":{},"params":[{}],"inputs":[{}],"result":[{}],"body":{}}}"#,
        string(&owner.module_name),
        string(&f.name),
        names.join(","),
        params.json(),
        result.json(),
        expression(&f.body)?
    ))
}

pub(crate) fn functions(p: &Program) -> String {
    let defs = std::iter::once(p)
        .chain(&p.imported_modules)
        .flat_map(|module| {
            module
                .functions
                .iter()
                .filter_map(move |f| function(module, f))
        })
        .collect::<Vec<_>>();
    format!(
        r#"{{"module":{},"definitions":[{}]}}"#,
        string(&p.module_name),
        defs.join(",")
    )
}
