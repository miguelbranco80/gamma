//! Check the actual TypeScript expression before its text is inserted.
//! Recognize only this backend's expression grammar. Every operand and
//! every character must be consumed. Never call the expression printer.
pub(super) mod commands;
pub(super) mod control;
mod iteration;

use crate::ast::{Expr, TransitionPayload};
use std::collections::BTreeSet;

pub(super) struct Reader<'a> {
    text: &'a str,
    sealed: &'a BTreeSet<String>,
    owner: Option<&'a str>,
}

impl<'a> Reader<'a> {
    pub(super) fn new(text: &'a str, sealed: &'a BTreeSet<String>, owner: Option<&'a str>) -> Self {
        Self {
            text,
            sealed,
            owner,
        }
    }

    pub(super) fn expression(mut self, e: &Expr) -> bool {
        self.read(e).is_some() && self.text.is_empty()
    }

    #[cfg(test)]
    pub(super) fn state(mut self, tag: &str, payload: &TransitionPayload) -> bool {
        self.variant(tag, payload).is_some() && self.text.is_empty()
    }

    fn take(&mut self, part: &str) -> Option<()> {
        self.text = self.text.strip_prefix(part)?;
        Some(())
    }

    // Decode the emitted JSON subset instead of depending on the same
    // escaping routine as the printer. Literal Unicode scalars stay literal.
    fn string(&mut self, wanted: &str) -> Option<()> {
        self.take("\"")?;
        let mut chars = self.text.chars();
        for expected in wanted.chars() {
            let got = match chars.next()? {
                '\\' => match chars.next()? {
                    'n' => '\n',
                    'r' => '\r',
                    't' => '\t',
                    c @ ('\\' | '"') => c,
                    'u' => {
                        let mut n = 0;
                        for _ in 0..4 {
                            n = n * 16 + chars.next()?.to_digit(16)?;
                        }
                        char::from_u32(n)?
                    }
                    _ => return None,
                },
                c if c < ' ' || c == '"' => return None,
                c => c,
            };
            if got != expected {
                return None;
            }
        }
        self.text = chars.as_str();
        self.take("\"")
    }

    fn local(&mut self, name: &str) -> Option<()> {
        if name != "self" {
            self.take("g$")?;
        }
        self.take(name)
    }

    // Public fields and function names have a different spelling from
    // private locals. Check each source component against the output.
    fn public(&mut self, name: &str, method: bool) -> Option<()> {
        let mut first = method;
        for (i, part) in name.split('_').enumerate() {
            let Some(c) = part.chars().next() else {
                continue;
            };
            let expected = if first {
                c.to_ascii_lowercase()
            } else if i == 0 {
                c
            } else {
                c.to_ascii_uppercase()
            };
            first = false;
            self.text = self.text.strip_prefix(expected)?;
            self.take(&part[c.len_utf8()..])?;
        }
        Some(())
    }

    fn fields(&mut self, fs: &[(String, Expr)]) -> Option<()> {
        for (i, (key, value)) in fs.iter().enumerate() {
            if i != 0 {
                self.take(", ")?;
            }
            self.public(key, false)?;
            self.take(": ")?;
            self.read(value)?;
        }
        Some(())
    }

    fn variant(&mut self, tag: &str, payload: &TransitionPayload) -> Option<()> {
        self.take("{ tag: \"")?;
        self.take(tag)?;
        self.take("\"")?;
        match payload {
            TransitionPayload::Unit => {}
            TransitionPayload::Expr(e) => {
                self.take(", value: ")?;
                self.read(e)?;
            }
            TransitionPayload::Fields(fs) => {
                self.take(", value: { ")?;
                self.fields(fs)?;
                self.take(" }")?;
            }
        }
        self.take(" }")
    }

    fn read(&mut self, e: &Expr) -> Option<()> {
        match e {
            Expr::Ident { name, .. } if name == "now" => self.take("nowMs"),
            Expr::Ident { name, .. } => self.local(name),
            Expr::Field { base, field, .. } => {
                self.read(base)?;
                self.take(".")?;
                self.public(field, false)
            }
            Expr::IntLit(v, _) => self.take(&v.to_string()),
            Expr::BoolLit(b, _) => self.take(if *b { "true" } else { "false" }),
            Expr::StrLit(s, _) => self.string(s),
            Expr::RecordLit {
                type_name, fields, ..
            } => {
                let sealed = self.sealed.contains(type_name);
                if sealed {
                    self.take("(")?;
                }
                self.take("{ ")?;
                self.fields(fields)?;
                self.take(" }")?;
                if sealed {
                    self.take(" as ")?;
                    self.take(type_name)?;
                    self.take(")")?;
                }
                Some(())
            }
            Expr::RecordWith { base, updates, .. } => {
                self.take("{ ...")?;
                self.read(base)?;
                self.take(", ")?;
                self.fields(updates)?;
                self.take(" }")
            }
            Expr::Variant { tag, payload, .. } => {
                self.take("(")?;
                self.variant(tag, payload)?;
                self.take(" as const)")
            }
            Expr::Match {
                scrutinee, arms, ..
            } => {
                self.take("(() => { const _m = ")?;
                self.read(scrutinee)?;
                self.take("; switch (_m.tag) { ")?;
                for (i, arm) in arms.iter().enumerate() {
                    if i != 0 {
                        self.take(" ")?;
                    }
                    self.take("case \"")?;
                    self.take(&arm.tag)?;
                    self.take("\": { ")?;
                    if let Some(name) = &arm.binding {
                        self.take("const ")?;
                        self.local(name)?;
                        self.take(" = _m.value; ")?;
                    }
                    self.take("return ")?;
                    self.read(&arm.body)?;
                    self.take("; }")?;
                }
                self.take(" } })()")
            }
            Expr::If {
                cond,
                then_expr,
                else_expr,
                ..
            } => {
                self.take("((")?;
                self.read(cond)?;
                self.take(") ? (")?;
                self.read(then_expr)?;
                self.take(") : (")?;
                self.read(else_expr)?;
                self.take("))")
            }
            Expr::Block { lets, tail, .. } => {
                self.take("(() => { ")?;
                for (i, decl) in lets.iter().enumerate() {
                    self.take(&format!("const $let{i} = "))?;
                    self.read(&decl.value)?;
                    self.take("; { const ")?;
                    self.local(&decl.name)?;
                    self.take(&format!(" = $let{i}; "))?;
                }
                self.take("return ")?;
                self.read(tail)?;
                self.take(";")?;
                for _ in lets {
                    self.take(" }")?;
                }
                self.take(" })()")
            }
            Expr::UnaryOp { op, expr, .. } => match op.as_str() {
                "-" => {
                    self.take("$arith(\"-\", 0, ")?;
                    self.read(expr)?;
                    self.take(")")
                }
                "!" => {
                    self.take("(!(")?;
                    self.read(expr)?;
                    self.take("))")
                }
                _ => None,
            },
            Expr::BinOp { op, lhs, rhs, .. } => {
                // A raw JavaScript '+' can silently lose precision. A raw
                // '===' compares records by identity. Require the runtime
                // primitives, including the order of their arguments.
                let (start, between, end) = match op.as_str() {
                    "+" => ("$arith(\"+\", ", ", ", ")"),
                    "-" => ("$arith(\"-\", ", ", ", ")"),
                    "*" => ("$arith(\"*\", ", ", ", ")"),
                    "/" => ("$arith(\"/\", ", ", ", ")"),
                    "==" => ("($same(", ", ", "))"),
                    "!=" => ("(!$same(", ", ", "))"),
                    "&&" => ("(", " && ", ")"),
                    "||" => ("(", " || ", ")"),
                    "<" => ("(", " < ", ")"),
                    ">" => ("(", " > ", ")"),
                    "<=" => ("(", " <= ", ")"),
                    ">=" => ("(", " >= ", ")"),
                    _ => return None,
                };
                self.take(start)?;
                self.read(lhs)?;
                self.take(between)?;
                self.read(rhs)?;
                self.take(end)
            }
            Expr::Call {
                module,
                callee,
                args,
                ..
            } => {
                if callee == "$index" || callee == "$sorted" {
                    self.take(if callee == "$index" { "$at" } else { "$sorted" })?;
                } else if self.owner.is_some() || module.is_some() {
                    self.take("$lib$")?;
                    if let Some(owner) = self.owner {
                        self.take(owner)?;
                    }
                    if let Some(target) = module {
                        if self.owner.is_some() {
                            self.take("$")?;
                        }
                        self.take(target)?;
                    }
                    self.take(".")?;
                } else {
                    self.take("$fn$")?;
                }
                if callee != "$index" && callee != "$sorted" {
                    self.public(callee, true)?;
                }
                self.take("(")?;
                for (i, arg) in args.iter().enumerate() {
                    if i != 0 {
                        self.take(", ")?;
                    }
                    self.read(arg)?;
                }
                self.take(")")
            }
            Expr::SendExpr { .. } => self.take("allocAttemptId()"),
        }
    }
}
