//! Necessary conditions for a successful decision, only when excluding
//! witness endpoints. A fresh, arbitrary integer still denotes each join.
//! If it equals a literal, its pieces must be able to spell that literal.
//! Only an all-literal join has a known value. Neither failed evaluations
//! nor candidate inputs tried by replay supply a premise.
use super::{text, Env, Kind, Plan, Projection, Value};
use crate::ast::Expr;
use std::collections::BTreeSet;
use std::fmt::Write;

// Bound compiler work. Incoming words themselves have no length restriction.
const EQUATIONS: usize = 32; // per plan
const PIECES: usize = 32; // per expanded join
const UNITS: usize = 128; // target and all fixed pieces of one equation

fn literal(s: &str, remaining: &mut usize) -> Option<(String, usize)> {
    let mut parts = Vec::new();
    for unit in s.encode_utf16() {
        *remaining = remaining.checked_sub(1)?;
        parts.push(format!("(seq.unit {unit})"));
    }
    let term = match parts.len() {
        0 => "(as seq.empty (Seq Int))".into(),
        1 => parts[0].clone(),
        _ => format!("(seq.++ {})", parts.join(" ")),
    };
    Some((term, parts.len()))
}

fn equation(
    id: usize,
    env: &Env,
    strings: &[String],
    joins: &[[String; 3]],
    [a, b]: &[String; 2],
) -> Option<(BTreeSet<String>, String)> {
    let (root, index) = if a.parse::<usize>().is_ok() {
        (b, a)
    } else {
        (a, b)
    };
    let children = |key: &str| joins.iter().rev().find(|[out, ..]| out == key);
    let [_, left, right] = children(root)?;
    let mut remaining = UNITS;
    let (target, size) = literal(strings.get(index.parse::<usize>().ok()?)?, &mut remaining)?;
    let mut pending = vec![right, left];
    let mut vars = BTreeSet::new();
    let mut parts = Vec::new();
    let mut lengths = Vec::new();
    while let Some(piece) = pending.pop() {
        // Count occurrences, including copies of a shared subtree.
        if parts.len() + pending.len() >= PIECES {
            return None;
        }
        if let Some([_, left, right]) = children(piece) {
            pending.extend([right, left]);
        } else if let Ok(i) = piece.parse::<usize>() {
            let (term, n) = literal(strings.get(i)?, &mut remaining)?;
            parts.push(term);
            lengths.push(n.to_string());
        } else {
            // Share only a known scalar input of this expression. A helper
            // may have received the same argument twice under different names.
            let slot = env
                .values()
                .position(|v| v.kind == Kind::Text && v.term == *piece)?;
            let var = format!("w{id}_{slot}");
            vars.insert(var.clone());
            lengths.push(format!("(seq.len {var})"));
            parts.push(var);
        }
    }
    // Arbitrary Int sequences include every JS string, even unpaired
    // surrogates. The redundant length equation helps with repeated words.
    let relation = if vars.is_empty() { "=" } else { "=>" };
    let term = format!(
        "({relation} (= {root} {index}) (and (= (+ {}) {size}) (= (seq.++ {}) {target})))",
        lengths.join(" "),
        parts.join(" ")
    );
    Some((vars, term))
}

impl Plan<'_> {
    pub(super) fn decision_test(&mut self, env: &Env, expr: &Expr) -> Option<Value> {
        self.witness_value(env, |plan| {
            plan.scalar(env, expr).filter(|v| v.kind == Kind::Boolean)
        })
    }

    // A helper can wrap the entire result as well as a Boolean guard.
    // Keep its word equations local to that evaluation in both cases.
    pub(super) fn witness_value<T>(
        &mut self,
        env: &Env,
        evaluate: impl FnOnce(&mut Self) -> Option<T>,
    ) -> Option<T> {
        if !matches!(self.projection, Projection::Witnesses) || self.text.is_some() {
            return evaluate(self);
        }
        let first = self.q.text_joins.len();
        let start = self.q.text_comparisons.len();
        self.text = Some(text::Text::default());
        let value = evaluate(self);
        self.text = None;
        let value = value?;
        (self.q.text_joins.len() == first || self.record_words(env, first, start)).then_some(value)
    }

    pub(super) fn record_words(&mut self, env: &Env, first: usize, start: usize) -> bool {
        // Refer only to joins freshly allocated in this test. If the test is
        // skipped, a symbolic join can take a nonliteral ID and a constant
        // join can take its actual value.
        // A pure guard can read the same input several times. Share that
        // word within the guard, never across evaluations or handlers.
        let before = self.word_tests.len();
        let mut declared = BTreeSet::new();
        for n in start..self.q.text_comparisons.len() {
            if self.word_tests.len() >= EQUATIONS {
                break;
            }
            let pair = &self.q.text_comparisons[n];
            let Some((vars, term)) = equation(
                before,
                env,
                &self.q.strings,
                &self.q.text_joins[first..],
                pair,
            ) else {
                continue;
            };
            for var in vars {
                if declared.insert(var.clone()) {
                    writeln!(self.q.lines, "(declare-const {var} (Seq Int))").unwrap();
                }
            }
            self.word_tests.push(self.q.bind(Kind::Boolean, term));
        }
        self.word_tests.len() > before
    }
}

#[cfg(test)]
mod tests {
    use super::{equation, Env, Kind, PIECES, UNITS};
    use crate::refine::scalar::atom;

    #[test]
    fn only_mapped_text_and_known_literals_can_supply_pieces() {
        let joins = [["x2".into(), "x0".into(), "1".into()]];
        let pair = ["x2".into(), "0".into()];
        let strings = ["ab".into(), "b".into()];
        let fields = |kind| Env::from([("data".into(), atom(kind, "x0".into()))]);
        let text = fields(Kind::Text);
        assert!(equation(0, &text, &strings, &joins, &pair).is_some());
        assert!(equation(0, &text, &strings[..1], &joins, &pair).is_none());
        assert!(equation(0, &fields(Kind::Number), &strings, &joins, &pair).is_none());
        assert!(equation(0, &Env::new(), &strings, &joins, &pair).is_none());
    }

    #[test]
    fn expansion_counts_reused_subtrees_and_utf16_units() {
        let env = Env::from([("data".into(), atom(Kind::Text, "x0".into()))]);
        let mut joins = vec![];
        let mut piece = "x0".to_string();
        for i in 1..=PIECES.ilog2() + 1 {
            let next = format!("x{i}");
            joins.push([next.clone(), piece.clone(), piece]);
            let pair = [next.clone(), "0".into()];
            let target = "😀".repeat(UNITS / 2);
            let supported = equation(0, &env, &[target.clone()], &joins, &pair);
            assert_eq!(supported.is_some(), (1 << i) <= PIECES);
            assert!(equation(0, &env, &[target + "a"], &joins, &pair).is_none());
            piece = next;
        }
    }
}
