//! Check each namespace at the point where names leave Gamma.
//! Host fields are camel-cased. Local parameters of pure functions are
//! positional and can safely use different spellings with the same host key.
use crate::ast::*;
use crate::checker::Diagnostic;
use crate::codegen_ts::{to_camel, to_lower_camel};
use std::collections::BTreeMap;

fn distinct<'a>(
    errors: &mut Vec<Diagnostic>,
    owner: &str,
    entries: impl Iterator<Item = (&'a String, usize)>,
    external: fn(&str) -> String,
) {
    let mut seen = BTreeMap::new();
    for (name, line) in entries {
        let key = external(name);
        let message = if !key.starts_with(|c: char| c.is_ascii_alphabetic() || c == '_') {
            format!("`{name}` in `{owner}` does not yield a valid identifier")
        } else if let Some((prior, at)) = seen.insert(key.clone(), (name, line)) {
            format!("`{name}` and `{prior}` (line {at}) in `{owner}` both map to `{key}`")
        } else {
            continue;
        };
        errors.push(Diagnostic {
            code: "E0111",
            line,
            message,
            help: Some("Give each field or declaration in this group a distinct name.".into()),
        });
    }
}

fn fields(errors: &mut Vec<Diagnostic>, owner: &str, fields: &[FieldDecl]) {
    distinct(
        errors,
        owner,
        fields.iter().map(|f| (&f.name, f.line)),
        to_camel,
    );
}

fn payload(errors: &mut Vec<Diagnostic>, tag: &str, payload: &VariantPayload) {
    if let VariantPayload::Fields(fs) = payload {
        fields(errors, tag, fs);
    }
}

pub(super) fn check(p: &Program) -> Vec<Diagnostic> {
    let mut errors = Vec::new();
    let libraries = crate::codegen_ts::modules::libraries(p);
    let types = std::iter::once(p)
        .chain(
            libraries
                .iter()
                .filter(|lib| lib.declare_types)
                .map(|lib| lib.program),
        )
        .flat_map(|m| &m.types);
    let mut exports: Vec<_> = p
        .imported_modules
        .iter()
        .zip(&p.imports)
        .filter(|(m, _)| !m.functions.is_empty())
        .map(|(m, i)| (m.module_name.clone(), i.line))
        .chain(
            p.functions
                .iter()
                .map(|f| (to_lower_camel(&f.name), f.line)),
        )
        .collect();
    // Dynamic import resolves the module namespace as a promise. A
    // callable top-level "then" would be invoked during import.
    for f in &p.functions {
        if to_lower_camel(&f.name) == "then" {
            errors.push(Diagnostic {
                code: "E0111",
                line: f.line,
                message: format!(
                    "helper `{}` exports a callable `then` during module loading",
                    f.name
                ),
                help: Some("Rename the helper so its public name is not `then`.".into()),
            });
        }
    }
    // Aliasing a private helper is safe only if its public name is free.
    for ty in types.clone() {
        if let TypeDecl::Alias {
            name,
            refinement: Some(_),
            line,
            ..
        } = ty
        {
            exports.push((format!("assert{name}"), *line));
        }
    }
    if let Some(m) = &p.machine {
        let base = to_lower_camel(&m.name);
        exports.push((format!("{base}Machine"), m.line));
        exports.push((format!("create{}", m.name), m.line));
        exports.push(("default".into(), m.line));
        if m.service_key.is_some() {
            exports.push((format!("open{}", m.name), m.line));
            exports.push(("gammaEntry".into(), m.line));
        } else {
            exports.push((format!("{base}Program"), m.line));
        }
        if !p.views.is_empty() {
            exports.push((format!("{base}Views"), m.line));
        }
        for mig in &p.migrations {
            exports.push((
                format!("migrateV{}ToV{}", mig.from_ver, mig.to_ver),
                mig.line,
            ));
        }
    }
    distinct(
        &mut errors,
        "helper exports",
        exports.iter().map(|(name, line)| (name, *line)),
        str::to_owned,
    );
    distinct(
        &mut errors,
        "types",
        types.map(|t| match t {
            TypeDecl::Record { name, line, .. }
            | TypeDecl::Enum { name, line, .. }
            | TypeDecl::Alias { name, line, .. } => (name, *line),
        }),
        str::to_owned,
    );
    for t in &p.types {
        let (TypeDecl::Record { name, line, .. }
        | TypeDecl::Enum { name, line, .. }
        | TypeDecl::Alias { name, line, .. }) = t;
        if matches!(
            name.as_str(),
            "Int"
                | "Nat"
                | "String"
                | "Bool"
                | "Instant"
                | "Duration"
                | "AttemptId"
                | "Option"
                | "Result"
                | "List"
                | "Map"
                | "Set"
        ) {
            errors.push(Diagnostic {
                code: "E0111",
                line: *line,
                message: format!("`{name}` is already a built-in type"),
                help: Some("Give the new type a distinct name.".into()),
            });
        }
        match t {
            TypeDecl::Record {
                name, fields: fs, ..
            } => fields(&mut errors, name, fs),
            TypeDecl::Enum { name, variants, .. } => {
                distinct(
                    &mut errors,
                    name,
                    variants.iter().map(|v| (&v.tag, v.line)),
                    str::to_owned,
                );
                for v in variants {
                    payload(&mut errors, &v.tag, &v.payload);
                }
            }
            TypeDecl::Alias { .. } => {}
        }
    }
    for v in &p.events {
        payload(&mut errors, &v.tag, &v.payload);
    }
    for v in p.state_versions.iter().flat_map(|v| &v.states) {
        payload(&mut errors, &v.tag, &v.payload);
    }
    for ext in &p.externals {
        let methods: Vec<_> = ext
            .methods()
            .map(|(name, op)| match op {
                ExternalOp::Emit { line, .. } | ExternalOp::Send { line, .. } => {
                    (name.to_owned(), *line)
                }
            })
            .collect();
        distinct(
            &mut errors,
            &ext.name,
            methods.iter().map(|(n, line)| (n, *line)),
            to_lower_camel,
        );
        for op in &ext.ops {
            let (ExternalOp::Send { name, params, .. } | ExternalOp::Emit { name, params, .. }) =
                op;
            fields(&mut errors, name, params);
            if let ExternalOp::Send { replies, .. } = op {
                for r in replies {
                    payload(&mut errors, &r.tag, &r.payload);
                }
            }
        }
    }
    for f in &p.functions {
        distinct(
            &mut errors,
            &f.name,
            f.params.iter().map(|a| (&a.name, a.line)),
            str::to_owned,
        );
    }
    if let Some(m) = &p.machine {
        let args = m.params.iter().chain(&m.init.params);
        distinct(
            &mut errors,
            &m.name,
            args.map(|a| (&a.name, a.line)),
            to_camel,
        );
    }
    errors
}

#[cfg(test)]
mod tests {
    use crate::{checker::Checker, parser::Parser};

    fn rejects(source: &str) -> bool {
        let p = Parser::parse_source(&format!("module Names\nversion 1\n{source}")).unwrap();
        Checker::check(&p).iter().any(|d| d.code == "E0111")
    }

    #[test]
    fn builtin_types_have_one_meaning() {
        for name in [
            "Int",
            "Nat",
            "String",
            "Bool",
            "Instant",
            "Duration",
            "AttemptId",
            "Option",
            "Result",
            "List",
            "Map",
            "Set",
        ] {
            assert!(rejects(&format!("type {name} = Bool")), "{name}");
            assert!(rejects(&format!("type {name} {{ ok: Bool }}")), "{name}");
            assert!(rejects(&format!("type {name} = Up | Down")), "{name}");
        }
        assert!(!rejects("type Id = String"));
    }

    #[test]
    fn public_helpers_cannot_replace_runtime_exports() {
        for name in [
            "then",
            "Then",
            "default",
            "create_trial",
            "trial_machine",
            "trial_program",
            "assert_limit",
        ] {
            let source = format!(
                "type Limit = Int where self > 0
                fn {name}(n: Int) -> Int {{ n }}
                states v1 {{ terminal Done }} machine Trial() {{ init() => enter Done }}"
            );
            assert!(rejects(&source), "{name}");
        }
        assert!(!rejects("fn then_next(x: Int) -> Int { x }"));
    }

    #[test]
    fn now_is_a_clock_even_if_a_local_would_be_well_typed() {
        for body in [
            "fn clock(now: Int) -> Int { now }",
            "fn clock() -> Int { let now = 0 now }",
            "states v1 { terminal Done(Int) } machine C(now: Int) { init() => enter Done(now) }",
            "states v1 { terminal Done(Int) } machine C() { init(now: Int) => enter Done(now) }",
            "event { Go } states v1 { S(Int) terminal Done(Int) } machine C() {
                init() => enter S(1) state S(now) { on Go => enter Done(now) }
            }",
        ] {
            let p = Parser::parse_source(&format!("module Clock\nversion 1\n{body}")).unwrap();
            assert!(
                Checker::check(&p).iter().any(|e| e.code == "E0112"),
                "{body}"
            );
        }
        let p = Parser::parse_source(
            "module C\nversion 1\ntype T { now: Int } fn get(t: T) -> Int { t.now }",
        )
        .unwrap();
        assert!(Checker::check(&p).is_empty());
    }

    #[test]
    fn host_keys_are_injective_within_each_object() {
        for source in [
            "type Pair { saved_id: String, savedId: String }",
            "type Pair { _: String }",
            "event { Pair { saved_id: String, savedId: String } }",
            "states v1 { Saved { saved_id: String, savedId: String } terminal Done }",
            "external Log { emit message(saved_id: String, savedId: String) }",
            "external Log { emit saved_id() emit SavedId() }",
            "external Log { send q(timeout: Duration) -> Saved { saved_id: String, savedId: String } | TimedOut | UncertainCrash }",
            "fn save_id() -> Int { 1 } fn saveId() -> Int { 2 }",
            "fn choose(x: Int, x: Int) -> Int { x }",
            "type A { id: Int } type A { id: String }",
            "states v1 { terminal Done } machine Test(savedId: String) { init(saved_id: String) => enter Done }",
        ] {
            assert!(rejects(source), "{source}");
        }
        assert!(!rejects(
            "type One { saved_id: String } type Two { savedId: String }"
        ));
        assert!(!rejects(
            "fn choose(saved_id: Int, savedId: Int) -> Int { saved_id }"
        ));
    }
}
