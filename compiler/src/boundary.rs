//! A predicate observes only the public exchange and immutable inputs.
//! Share its argument selection between checking and executable code generation.
use crate::ast::*;

pub struct Signature<'a> {
    pub request: Vec<&'a FieldDecl>,
    pub local: bool,
    pub answer: Option<&'a VariantPayload>,
}

impl BoundaryRule {
    pub fn target(&self) -> String {
        let mut target = format!("{}.{}", self.ext, self.operation);
        if let Some(tag) = &self.reply {
            target.push_str("::");
            target.push_str(tag);
        }
        if let Some(source) = &self.source {
            target.push_str(" from ");
            target.push_str(&source.operation);
        }
        target
    }

    pub fn queued_type<'a>(&self, p: &'a Program) -> Option<&'a TypeRef> {
        let source = self.source.as_ref()?;
        let machine = p.machine.as_ref()?;
        if machine.is_task || self.reply.is_some() {
            return None;
        }
        let remote = p.externals.iter().any(|e| {
            e.name == self.ext && e.ops.iter().any(|op|
            matches!(op, ExternalOp::Send { local: false, name, .. } if *name == self.operation))
        });
        if !remote {
            return None;
        }
        for ext in p
            .externals
            .iter()
            .filter(|e| machine.uses.contains(&e.name))
        {
            for op in &ext.ops {
                if let ExternalOp::Send {
                    local: true,
                    name,
                    params,
                    ..
                } = op
                {
                    if format!("{}.{name}", ext.name) == source.operation {
                        return params.first().map(|field| &field.ty);
                    }
                }
            }
        }
        None
    }

    pub fn signature<'a>(&self, p: &'a Program) -> Option<Signature<'a>> {
        if !p.machine.as_ref()?.uses.contains(&self.ext) {
            return None;
        }
        let ext = p.externals.iter().find(|e| e.name == self.ext)?;
        for op in &ext.ops {
            match op {
                ExternalOp::Emit { name, params, .. }
                    if *name == self.operation && self.reply.is_none() =>
                {
                    return Some(Signature {
                        request: params.iter().collect(),
                        local: false,
                        answer: None,
                    });
                }
                ExternalOp::Send {
                    name,
                    params,
                    local,
                    replies,
                    ..
                } if *name == self.operation => {
                    let answer = if let Some(tag) = &self.reply {
                        match &replies.iter().find(|r| &r.tag == tag)?.payload {
                            VariantPayload::Unit => None,
                            value => Some(value),
                        }
                    } else {
                        None
                    };
                    let request = params
                        .iter()
                        .filter(|a| *local || !matches!(a.name.as_str(), "timeout" | "safe_until"))
                        .collect();
                    return Some(Signature {
                        request,
                        local: *local,
                        answer,
                    });
                }
                _ => {}
            }
        }
        None
    }
}

#[cfg(test)]
mod tests {
    use crate::{checker::Checker, parser::Parser};

    fn check(rules: &str, error: Option<&str>) {
        let text = format!(
            r#"
            module File
            version 1
            external Store {{ call save(id: String) -> Stored(String) }}
            task Put(file_id: String) -> String uses Store {{
              let answer: String = await Store.save(file_id) as Saving {{
                Stored(receipt) => resume receipt
              }}
              return answer
            }}
            contract {{ {rules} }}
        "#
        );
        let program = Parser::parse_source(&text).unwrap();
        let errors = Checker::check(&program);
        if let Some(code) = error {
            assert!(errors.iter().any(|e| e.code == code), "{rules}: {errors:?}");
        } else {
            assert!(errors.is_empty(), "{rules}: {errors:?}");
        }
    }

    #[test]
    fn predicate_scope_is_the_public_exchange_and_context() {
        let valid = "enforce target on Store.save(sent) => sent == file_id";
        check(
            &format!("{valid} enforce receipt on Store.save::Stored(sent, got) => sent == got"),
            None,
        );
        check(&format!("{valid} {valid}"), Some("E0705"));
        for invalid in [
            "Store.save(file_id) => true",
            "Store.save(fileId) => true",
            "Store.save() => true",
            "Store.save(sent) => sent",
            "Store.save::Stored(sent) => true",
            "Store.save::Other(sent, answer) => true",
            "Store.save::Stored(sent, sent) => true",
            "Store.write(sent) => true",
            "Other.save(sent) => true",
        ] {
            check(&format!("enforce check on {invalid}"), Some("E0705"));
        }
        for name in ["now", "answer", "hidden"] {
            check(
                &format!("enforce check on Store.save(sent) => {name} == sent"),
                Some("E0104"),
            );
        }
        check(
            "enforce check on Store.save(sent) => sent == 2",
            Some("E0110"),
        );
    }
}
