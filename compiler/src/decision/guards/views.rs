//! The source side of a public read. Use the selected state's declared
//! payload and the view's declared result, independently of solver slots.
use super::{expression, Inputs};
use crate::ast::{Program, ViewArm, ViewDecl};

pub(crate) fn source(p: &Program, v: &ViewDecl, a: &ViewArm) -> Option<String> {
    let mut inputs = Inputs::default();
    if a.binding.is_some() {
        let states = p.state_versions.iter().find(|s| s.version == p.version)?;
        let state = states.states.iter().find(|s| s.tag == a.tag)?;
        inputs.payload(p, "saved", &state.payload)?;
    }
    let mut result = Inputs::default();
    result.scalar(p, &v.name, &v.result, 0, &mut vec![])?;
    Some(format!(
        r#"{{"inputs":[{}],"result":[{}],"value":{}}}"#,
        inputs.declarations.join(","),
        result.declarations.join(","),
        expression(&a.value)?
    ))
}
