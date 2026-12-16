//! Bound distinct complete write payloads given per-input occurrence
//! limits. Syntactically equal expressions share a set of possible values,
//! not necessarily the same concrete value at each send.
mod wire;
use super::{Lineage, Origin, Program};
use crate::codegen_ts::to_camel;
use crate::json::string;
use std::collections::{BTreeMap, BTreeSet};

pub(in crate::verify) struct Template {
    pub lines: Vec<usize>,
    fields: Vec<(String, Origin, Option<usize>)>,
}

impl Lineage {
    pub(in crate::verify) fn templates(
        &self,
        p: &Program,
        operations: &BTreeSet<String>,
    ) -> Vec<Template> {
        if operations
            .iter()
            .any(|op| !self.sites.iter().any(|s| !s.local && &s.op == op))
        {
            return vec![];
        }
        let Some(schema) = wire::fields(p, operations) else {
            return vec![];
        };
        let mut templates: Vec<Template> = vec![];
        for site in self
            .sites
            .iter()
            .filter(|s| !s.local && operations.contains(&s.op))
        {
            // Missing arguments or an unrecognized site invalidate this
            // entire method, even if some other sites were fully known.
            if site.values.len() != schema.len()
                || !schema
                    .keys()
                    .all(|key| site.values.iter().any(|(name, _)| name == key))
            {
                return vec![];
            }
            let mut fields: Vec<_> = site
                .values
                .iter()
                .map(|(name, value)| (to_camel(name), value.clone(), schema[name]))
                .collect();
            fields.sort_by(|a, b| a.0.cmp(&b.0));
            if let Some(t) = templates.iter_mut().find(|t| t.fields == fields) {
                t.lines.push(site.line);
            } else {
                templates.push(Template {
                    lines: vec![site.line],
                    fields,
                });
            }
        }
        templates
    }
}

// Two reads of the same event kind can refer to different occurrences.
// Multiply independent factors, even when the paths have the same root.
fn alternatives(v: &Origin, source: &impl Fn(&str) -> Option<usize>) -> Option<usize> {
    let path = |keys: &[String]| match keys {
        [kind, ..] if kind == "arg" => Some(1),
        [kind, event, ..] if kind == "input" => source(event),
        _ => None,
    };
    match v {
        Origin::Int(_) | Origin::Bool(_) | Origin::Literal(_) => Some(1),
        Origin::Path(keys) => path(keys),
        Origin::Choices(paths) => paths
            .iter()
            .try_fold(0usize, |n, p| n.checked_add(path(p)?)),
        Origin::Binary(_, a, b) => alternatives(a, source)?.checked_mul(alternatives(b, source)?),
        Origin::Record {
            fields,
            complete: true,
        } => fields
            .values()
            .try_fold(1usize, |n, v| n.checked_mul(alternatives(v, source)?)),
        Origin::Cases(cases) => cases
            .values()
            .try_fold(0usize, |n, v| n.checked_add(alternatives(v, source)?)),
        Origin::Record {
            complete: false, ..
        }
        | Origin::Unknown => None,
    }
}

impl Template {
    pub(in crate::verify) fn inputs(&self, out: &mut BTreeSet<String>) {
        fn visit(v: &Origin, out: &mut BTreeSet<String>) {
            let add = |path: &[String], out: &mut BTreeSet<String>| {
                if let [kind, event, ..] = path {
                    if kind == "input" {
                        out.insert(event.clone());
                    }
                }
            };
            match v {
                Origin::Path(path) => add(path, out),
                Origin::Choices(set) => set.iter().for_each(|p| add(p, out)),
                Origin::Binary(_, a, b) => {
                    visit(a, out);
                    visit(b, out);
                }
                Origin::Cases(fields) | Origin::Record { fields, .. } => {
                    fields.values().for_each(|v| visit(v, out))
                }
                _ => {}
            }
        }
        for (_, v, _) in &self.fields {
            visit(v, out);
        }
    }

    pub(in crate::verify) fn wire_limit(&self) -> Option<usize> {
        self.fields
            .iter()
            .try_fold(1usize, |n, (_, _, k)| n.checked_mul((*k)?))
            .and_then(wire::exact)
    }

    pub(in crate::verify) fn bound(
        &self,
        counts: &BTreeMap<String, Option<usize>>,
        use_types: bool,
    ) -> Option<usize> {
        self.fields
            .iter()
            .try_fold(1usize, |n, (_, v, wire)| {
                let origins = alternatives(v, &|e| counts.get(e).copied().flatten());
                let upper = if use_types {
                    origins.into_iter().chain(*wire).min()
                } else {
                    origins
                };
                n.checked_mul(upper?)
            })
            .and_then(wire::exact)
    }

    pub(in crate::verify) fn fields_json(&self) -> String {
        let parts = self
            .fields
            .iter()
            .map(|(k, v, wire)| {
                format!(
                    r#"{{"name":{},"origin":{},"maxFromType":{}}}"#,
                    string(k),
                    string(&v.describe()),
                    wire.map_or_else(|| "null".into(), |n| n.to_string())
                )
            })
            .collect::<Vec<_>>();
        format!("[{}]", parts.join(","))
    }
}
