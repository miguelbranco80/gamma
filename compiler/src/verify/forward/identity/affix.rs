//! Infer a reversible string transformation when direct equality fails.
//! A candidate is useful only if *all* sends, stays and closes establish
//! the same transformation. Keyed replies always require exact equality.
use super::{precise, Flow, Origin, Release, Rule};
use crate::json::string;

#[derive(PartialEq)]
pub(super) struct Affix {
    wrapped: &'static str,
    prefix: String,
    suffix: String,
}

impl Affix {
    pub(super) fn prove(flow: &Flow, closes: &[&Release], rule: &Rule) -> Option<Self> {
        let mut candidate = None;
        for close in closes {
            flow.infer(close, rule, |req, job| {
                let Some(form) = Self::read(req, job) else {
                    return false;
                };
                if let Some(known) = &candidate {
                    return known == &form;
                }
                candidate = Some(form);
                true
            })
            .ok()?;
        }
        candidate
    }

    // The hole must be the *whole* other expression. Merely sharing a
    // subexpression, such as order in two different requests, is weaker.
    fn read(request: &Origin, handle: &Origin) -> Option<Self> {
        if !precise(request, true) || !precise(handle, true) {
            return None;
        }
        Self::peel("handle", request, handle).or_else(|| Self::peel("request", handle, request))
    }

    fn peel(wrapped: &'static str, hole: &Origin, mut outer: &Origin) -> Option<Self> {
        let mut prefix = String::new();
        let mut suffix = String::new();
        while outer != hole {
            let Origin::Binary(op, left, right) = outer else {
                return None;
            };
            if op != "+" {
                return None;
            }
            outer = match (&**left, &**right) {
                (Origin::Literal(head), rest) => {
                    prefix.push_str(head);
                    rest
                }
                (rest, Origin::Literal(tail)) => {
                    suffix.insert_str(0, tail);
                    rest
                }
                _ => return None,
            };
        }
        (!prefix.is_empty() || !suffix.is_empty()).then_some(Self {
            wrapped,
            prefix,
            suffix,
        })
    }

    pub(super) fn json(&self, field: &str, param: &str) -> String {
        format!(
            r#"{{"field":{},"argument":{},"wrapped":{},"prefix":{},"suffix":{}}}"#,
            string(field),
            string(param),
            string(self.wrapped),
            string(&self.prefix),
            string(&self.suffix)
        )
    }

    pub(super) fn describe(&self, field: String, param: String) -> String {
        let (to, from) = if self.wrapped == "handle" {
            (field, param)
        } else {
            (param, field)
        };
        let mut terms = Vec::new();
        if !self.prefix.is_empty() {
            terms.push(string(&self.prefix));
        }
        terms.push(from);
        if !self.suffix.is_empty() {
            terms.push(string(&self.suffix));
        }
        format!("{to} = {}", terms.join(" + "))
    }
}
