//! A passive, finite observer of issued commands. A value one above the
//! largest literal suffices for all comparisons, including equality.
use std::collections::BTreeMap;
use std::fmt::Write;

#[derive(Default)]
pub(crate) struct Counts(BTreeMap<String, u64>);

pub(crate) fn variable(key: &str) -> String {
    let (ext, op) = key.split_once('.').unwrap();
    if let Some((method, lane)) = op.split_once('.') {
        return format!("sent_lane_{}_{ext}_{}_{method}_{lane}", ext.len(), method.len());
    }
    format!("sent_{}_{ext}_{op}", ext.len())
}

pub(super) fn compare(op: &str) -> &str {
    match op {
        "==" => "=",
        "!=" => "/=",
        _ => op,
    }
}

impl Counts {
    pub(super) fn record(&mut self, key: String, bound: u64) {
        let limit = self.0.entry(key).or_default();
        *limit = (*limit).max(bound + 1);
    }

    pub(crate) fn counters(&self) -> impl Iterator<Item = (&str, String, u64)> {
        self.0
            .iter()
            .map(|(op, cap)| (op.as_str(), variable(op), *cap))
    }

    pub(super) fn types(&self, out: &mut String) {
        for (_, var, cap) in self.counters() {
            let _ = writeln!(out, "  /\\ {var} \\in Nat /\\ {var} <= {cap}");
        }
    }

    pub(super) fn init(&self, out: &mut String, sends: &[String]) {
        for (key, var, _) in self.counters() {
            let issued = u8::from(sends.iter().any(|op| op == key));
            let _ = writeln!(out, "  /\\ {var} = {issued}");
        }
    }

    pub(super) fn step(&self, out: &mut String, sends: &[String]) {
        // The existing overlap check excludes two sends of the same
        // operation in one commit. Account for reissue on stay as well.
        for (key, var, cap) in self.counters() {
            if sends.iter().any(|op| op == key) {
                let _ = writeln!(
                    out,
                    "  /\\ {var}' = IF {var} < {cap} THEN {var} + 1 ELSE {var}"
                );
            } else {
                let _ = writeln!(out, "  /\\ UNCHANGED {var}");
            }
        }
    }
}
