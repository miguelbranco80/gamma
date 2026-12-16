//! A validator admits a value only if every evaluated check succeeds
//! and its predicate returns true. A trap and an ordinary rejection
//! both deny admission. They need not have the same runtime error.
use super::{alias, ensure, json, kind, Check, Program, Query};

pub(crate) fn query(old: &Program, next: &Program, name: &str) -> Check<String> {
    let (base, left) = alias(old, name)?;
    let (other, right) = alias(next, name)?;
    ensure(
        left.is_some() && right.is_some() && base.name == other.name,
        "Expected two refined aliases over the same primitive",
    )?;
    let mut q = Query {
        validators: true,
        ..Query::default()
    };
    let x = q.variable(kind(old, name)?, "value");
    let base_domain = q.domain(old, &base.name, &x)?;
    let before = q.domain(old, name, &x)?;
    let after = q.domain(next, name, &x)?;
    let text = format!(
        concat!(
            "(set-option :produce-models true)\n{}",
            "(define-fun oldAccepts () Bool {})\n",
            "(define-fun newAccepts () Bool {})\n",
            "(assert {})\n"
        ),
        q.lines, before, after, base_domain
    );
    Ok(format!(
        r#"{{"base":{},"variables":[{}],"strings":[{}],"smt":{}}}"#,
        json::string(&base.name),
        q.variables.join(","),
        json::strings(&q.strings),
        json::string(&text)
    ))
}
