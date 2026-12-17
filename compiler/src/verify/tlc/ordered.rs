//! Check the independent temporal pass against the completed state graph.
//! A loop alone, without a full search and matching graph, is insufficient.
use super::{fs, Outcome, Path, TlaOutput, Workspace};
use crate::verify::coverage::Checked;

impl Workspace {
    pub(in crate::verify) fn batch_terminal(
        &self,
        jar: &Path,
        name: &str,
        model: &TlaOutput,
        output: Option<&Path>,
        base: &Outcome,
        checked: &Checked<'_>,
        expected: bool,
    ) -> Result<(), String> {
        let config = format!("{name}.BatchTerminal");
        let cfg = format!("{}PROPERTY BatchTerminal\n", model.cfg);
        fs::write(self.dir.join(format!("{config}.cfg")), &cfg).map_err(|e| e.to_string())?;
        let run = self.invoke(jar, name, &config).map_err(|e| e.to_string())?;
        if let Some(out) = output {
            fs::write(out.join(format!("{config}.cfg")), cfg).map_err(|e| e.to_string())?;
            fs::write(out.join("BatchTerminal.log"), &run.log).map_err(|e| e.to_string())?;
        }
        let result = run
            .batch_result(name, base)
            .ok_or_else(|| format!("unconfirmed batch terminal check. {}", run.error()))?;
        if !result {
            checked.confirm_loop(model, &run.trace(model))?;
        }
        if result != expected {
            return Err("TLC disagrees with graph on fair batch completion".into());
        }
        Ok(())
    }
}

impl Outcome {
    fn batch_result(&self, name: &str, base: &Self) -> Option<bool> {
        let lines = self.log.lines().collect::<Vec<_>>();
        let module = format!("Semantic processing of module {name}");
        if !base.complete
            || !lines.first()?.starts_with("TLC2 ")
            || lines.first().copied() != base.log.lines().next()
            || !lines.contains(&module.as_str())
            || self.distinct != base.distinct
            || self.generated != base.generated
        {
            return None;
        }
        let start = lines.iter().position(|s| {
            s.starts_with("Checking temporal properties for the complete state space with ")
        })?;
        let count = lines[start]
            .split_once(" with ")?
            .1
            .split_once(" total distinct states")?
            .0
            .replace(',', "")
            .parse::<usize>()
            .ok()?;
        if Some(count) != base.distinct {
            return None;
        }
        let finish = lines
            .iter()
            .rposition(|s| s.starts_with("Finished checking temporal properties in "))?;
        let end = lines
            .iter()
            .rposition(|s| s.contains(" distinct states found"))?;
        if !(start < finish && finish < end)
            || !lines[end].ends_with(" distinct states found, 0 states left on queue.")
            || !lines[end + 1..]
                .iter()
                .any(|s| s.starts_with("Finished in "))
        {
            return None;
        }
        let success = lines
            .iter()
            .position(|s| *s == "Model checking completed. No error has been found.");
        if self.complete {
            let done = success?;
            return (finish < done && done < end).then_some(true);
        }
        if self.success || success.is_some() {
            return None;
        }
        let errors = lines
            .iter()
            .enumerate()
            .filter_map(|(i, s)| s.strip_prefix("Error: ").map(|t| (i, t)))
            .collect::<Vec<_>>();
        let [(
            bad,
            "Temporal property BatchTerminal was violated." | "Temporal properties were violated.",
        ), (example, "The following behavior constitutes a counter-example:")] = errors.as_slice()
        else {
            return None;
        };
        let back = lines.iter().position(|s| s.starts_with("Back to state "))?;
        if !(start < *bad && *example < back && back < finish) {
            return None;
        }
        let mut count = 0;
        for (i, s) in lines
            .iter()
            .enumerate()
            .filter(|(_, s)| s.starts_with("State "))
        {
            count += 1;
            if i <= *example || i >= back || !s.starts_with(&format!("State {count}: <")) {
                return None;
            }
        }
        (count > 0).then_some(false)
    }
}

#[cfg(test)]
mod tests {
    use super::Outcome;

    #[test]
    fn demand_complete_temporal_search_for_both_verdicts() {
        let base = Outcome::read(true,"TLC2 test\nModel checking completed. No error has been found.\n5 states generated, 3 distinct states found, 0 states left on queue.".into());
        let negative = "Error: Temporal property BatchTerminal was violated.\nError: The following behavior constitutes a counter-example:\nState 1: <Initial predicate>\nBack to state 1: <Step>";
        for pass in [true, false] {
            let error = if pass { "" } else { negative };
            let success = if pass {
                "Model checking completed. No error has been found.\n"
            } else {
                ""
            };
            let raw = format!("TLC2 test\nSemantic processing of module Offers\nChecking temporal properties for the complete state space with 3 total distinct states at (today)\n{error}\nFinished checking temporal properties in 00s\n{success}5 states generated, 3 distinct states found, 0 states left on queue.\nFinished in 00s");
            let judge = |l| Outcome::read(pass, l).batch_result("Offers", &base);
            assert_eq!(judge(raw.clone()), Some(pass));
            for (before, after) in [
                ("TLC2 test", "TLC2 different"),
                ("module Offers", "module Other"),
                ("with 3 total", "with 7 total"),
                ("Finished checking", "Started checking"),
                ("5 states generated", "4 states generated"),
                ("3 distinct states found", "2 distinct states found"),
                ("0 states left", "1 states left"),
                ("Finished in", "Error: crashed after"),
            ] {
                assert_eq!(judge(raw.replace(before, after)), None, "{before}");
            }
            if !pass {
                for (before, after) in [
                    ("BatchTerminal", "Other"),
                    ("Back to state", "Last state"),
                    ("State 1:", "State 2:"),
                    ("Finished in", "Error: another error\nFinished in"),
                ] {
                    assert_eq!(judge(raw.replace(before, after)), None, "{before}");
                }
            }
        }
    }
}
