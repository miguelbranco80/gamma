//! Compare request fields at every construction with executable equalities.
//! Conditional on the expressions evaluating. This is not a proof of the
//! external service, an upgraded snapshot, or the TypeScript translation.
use super::{collect, Env, Evaluate, Machine, Origin, Program, Site};
use crate::ast::{BoundaryRule, ContractItem, Expr};
use crate::checker::Diagnostic;
use crate::codegen_ts::to_camel;
use crate::json::{string, strings};
use std::collections::BTreeSet;

pub(in crate::verify) struct Agreement {
    pub name: String,
    target: String,
    rule: usize,
    sites: Vec<usize>,
    equalities: Vec<Equality>,
}

struct Equality {
    param: String,
    fields: Vec<String>,
    term: Origin,
    expression: String,
}

impl Origin {
    pub(super) fn describe(&self) -> String {
        match self {
            Self::Path(parts) => parts.join("."),
            Self::Choices(paths) => paths
                .iter()
                .map(|p| p.join("."))
                .collect::<Vec<_>>()
                .join(" or "),
            Self::Int(n) => n.to_string(),
            Self::Bool(b) => b.to_string(),
            Self::Literal(s) => string(s),
            Self::Binary(op, left, right) => {
                format!("({} {op} {})", left.describe(), right.describe())
            }
            Self::Record { fields, complete } => {
                let mut parts = fields
                    .iter()
                    .map(|(k, v)| format!("{k} = {}", v.describe()))
                    .collect::<Vec<_>>();
                if !complete {
                    parts.push("…".into());
                }
                format!("{{{}}}", parts.join(", "))
            }
            Self::Cases(_) => "variant".into(),
            Self::Unknown => "unknown".into(),
        }
    }

    // Only total descriptions of values in terms of immutable arguments.
    // Two occurrences of a reply need not carry the same data.
    pub(super) fn expression(&self) -> Option<String> {
        Some(match self {
            Self::Path(parts) if parts.first()?.as_str() == "arg" => {
                format!("[{}]", strings(parts))
            }
            Self::Int(i) => format!(r#"["int",{i}]"#),
            Self::Bool(b) => format!(r#"["bool",{b}]"#),
            Self::Literal(s) => format!(r#"["lit",{}]"#, string(s)),
            Self::Binary(op, a, b) => {
                format!("[{},{},{}]", string(op), a.expression()?, b.expression()?)
            }
            Self::Record {
                fields,
                complete: true,
            } => {
                let mut values = Vec::new();
                for (key, term) in fields {
                    values.push(format!("{}:{}", string(key), term.expression()?));
                }
                format!(r#"["record",{{{}}}]"#, values.join(","))
            }
            _ => return None,
        })
    }
}

impl Agreement {
    pub fn json(&self) -> String {
        let sites = self.sites.iter().map(usize::to_string).collect::<Vec<_>>();
        let equalities = self
            .equalities
            .iter()
            .map(|e| {
                format!(
                    r#"{{"field":{},"equals":{}}}"#,
                    string(&e.selector()),
                    e.expression
                )
            })
            .collect::<Vec<_>>();
        format!(
            r#"{{"name":{},"target":{},"line":{},"sites":[{}],"equalities":[{}]}}"#,
            string(&self.name),
            string(&self.target),
            self.rule,
            sites.join(","),
            equalities.join(",")
        )
    }

    pub fn summary(&self) -> String {
        format!(
            "{} on {}  ({} × {} checked when evaluated)",
            self.name,
            self.target,
            if self.equalities.len() == 1 {
                "1 equality".into()
            } else {
                format!("{} equalities", self.equalities.len())
            },
            if self.sites.len() == 1 {
                "1 send".into()
            } else {
                format!("{} sends", self.sites.len())
            }
        )
    }
}

impl Equality {
    fn selector(&self) -> String {
        std::iter::once(&self.param)
            .chain(&self.fields)
            .map(|part| to_camel(part))
            .collect::<Vec<_>>()
            .join(".")
    }

    fn value(&self, site: &Site) -> Origin {
        let Some((_, value)) = site.values.iter().find(|(key, _)| key == &self.param) else {
            return Origin::Unknown;
        };
        self.fields
            .iter()
            .fold(value.clone(), |record, field| record.get(field))
    }

    fn read(
        p: &Program,
        rule: &BoundaryRule,
        args: &Env,
        field: &Expr,
        other: &Expr,
    ) -> Option<Self> {
        let mut base = field;
        let mut fields = Vec::new();
        while let Expr::Field {
            base: next, field, ..
        } = base
        {
            fields.push(field.clone());
            base = next;
        }
        fields.reverse();
        let Expr::Ident { name, .. } = base else {
            return None;
        };
        let index = rule.bindings.iter().position(|v| v == name)?;
        let param = rule.signature(p)?.request.get(index)?.name.clone();
        let term = Evaluate::new(p).origin(other, args);
        let expression = term.expression()?;
        Some(Self {
            param,
            fields,
            term,
            expression,
        })
    }
}

fn equations(
    p: &Program,
    rule: &BoundaryRule,
    args: &Env,
    expr: &Expr,
    out: &mut Vec<Equality>,
) -> Option<()> {
    let Expr::BinOp { lhs, op, rhs, .. } = expr else {
        return None;
    };
    match op.as_str() {
        "&&" => {
            equations(p, rule, args, lhs, out)?;
            equations(p, rule, args, rhs, out)
        }
        "==" => {
            let eq = Equality::read(p, rule, args, lhs, rhs)
                .or_else(|| Equality::read(p, rule, args, rhs, lhs))?;
            out.push(eq);
            Some(())
        }
        _ => None,
    }
}

fn unavailable(line: usize, message: String) -> Diagnostic {
    Diagnostic {
        code:"E0825",line,message,
        help:Some("Use a request field equal to a known expression of immutable machine arguments. All sends of that operation must agree, including retries.".into()),
    }
}

fn establish(
    p: &Program,
    args: &Env,
    sites: &[Site],
    rule: &BoundaryRule,
) -> Result<Agreement, Diagnostic> {
    let target = rule.target();
    let name = format!("Send_{}", rule.name);
    let mut equalities = Vec::new();
    if rule.reply.is_some()
        || rule.source.is_some()
        || equations(p, rule, args, &rule.predicate, &mut equalities).is_none()
    {
        return Err(unavailable(
            rule.line,
            format!("{name} needs a conjunction of request equalities on a send or call"),
        ));
    }
    let mut lines = Vec::new();
    for site in sites.iter().filter(|s| s.op == target) {
        for eq in &equalities {
            let value = eq.value(site);
            if value != eq.term {
                let expected = eq.term.describe();
                let actual = value.describe();
                return Err(unavailable(site.line, format!(
                    "Cannot establish {name} for {target}.{} on every path. Expected {expected}, found {actual}.",
                    eq.selector()
                )));
            }
        }
        lines.push(site.line);
    }
    if lines.is_empty() {
        return Err(unavailable(
            rule.line,
            format!("No construction of {target} for {name}"),
        ));
    }
    Ok(Agreement {
        name,
        target,
        rule: rule.line,
        sites: lines,
        equalities,
    })
}

pub(in crate::verify) fn agreements(
    machine: &Machine,
    p: &Program,
    required: &[String],
) -> Result<Vec<Agreement>, Diagnostic> {
    let names = required
        .iter()
        .filter_map(|name| name.strip_prefix("Send_"))
        .collect::<BTreeSet<_>>();
    if names.is_empty() {
        return Ok(vec![]);
    }
    let sites = collect(machine, p);
    let args = super::arguments(machine);
    let mut checked = Vec::new();
    for name in names {
        let mut matching = p
            .contract
            .iter()
            .flat_map(|c| &c.items)
            .filter_map(|it| match it {
                ContractItem::Enforce(r) if r.name == name => Some(r),
                _ => None,
            });
        let (Some(rule), None) = (matching.next(), matching.next()) else {
            return Err(Diagnostic {
                code: "E0806",
                line: machine.decl.line,
                message: format!("missing or ambiguous required claim Send_{name}"),
                help: None,
            });
        };
        checked.push(establish(p, &args, &sites, rule)?);
    }
    Ok(checked)
}
