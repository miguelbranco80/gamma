//! Validate one emitted command against its already validated decision.
//! Label resolution belongs in decision::validate. Here a request must
//! use that value under that key, including metadata outside the payload.
use super::Reader;
use crate::codegen_ts::field_reads::Reads;
use crate::decision::{Argument, Step};
use std::collections::BTreeSet;

#[cfg(test)]
mod tests;

pub(in crate::codegen_ts) fn mismatch(
    output: &str,
    step: &Step,
    sealed: &BTreeSet<String>,
    reads: Option<&Reads>,
    indent: usize,
    index: usize,
    shadowed: bool,
) -> Option<usize> {
    let line = match step {
        Step::Emit { line, .. }
        | Step::Reply { line, .. }
        | Step::Send { line, .. }
        | Step::Cancel { line, .. } => *line,
        Step::Borrow { .. } | Step::Let { .. } | Step::Close { .. } => return None,
    };
    // Bindings, scopes and the private observer's bookkeeping are separate
    // statements. The four queues use one complete push per source action.
    let mut pushes = output.lines().map(str::trim_start).filter(|s| {
        ["outboxCmds.", "emits.", "transfers.", "cancelledAttempts."]
            .iter()
            .any(|prefix| s.starts_with(prefix))
    });
    let text = pushes.next().unwrap_or_default();
    let mut reader = Reader::new(text, sealed, None);
    let probe = reads.map(|r| (r, format!("$fields{indent}_{index}")));
    let valid = pushes.next().is_none()
        && reader
            .push(step, indent, shadowed, probe.as_ref())
            .is_some()
        && reader.text.is_empty();
    (!valid).then_some(line)
}

type Probe<'a> = (&'a Reads, String);

impl Reader<'_> {
    fn push(
        &mut self,
        step: &Step,
        indent: usize,
        shadowed: bool,
        probe: Option<&Probe>,
    ) -> Option<()> {
        match step {
            Step::Emit { key, args, .. } => {
                self.take("emits.push({ kind: ")?;
                self.string(key)?;
                self.payload(args.iter(), None)?;
            }
            Step::Reply {
                key,
                subject,
                value,
                ..
            } => {
                self.take("transfers.push({ kind: \"reply\", operation: ")?;
                self.string(key)?;
                self.take(", subject: ")?;
                self.read(subject)?;
                self.take(", value: ")?;
                self.read(value)?;
            }
            Step::Send {
                local: true,
                key,
                args,
                ..
            } => {
                let [subject] = args.as_slice() else {
                    return None;
                };
                self.take("transfers.push({ kind: \"call\", operation: ")?;
                self.string(key)?;
                self.take(", attemptId: allocAttemptId(), subject: ")?;
                self.argument(subject, None)?;
            }
            Step::Send {
                key,
                bind,
                args,
                readonly,
                ..
            } => {
                self.take("outboxCmds.push({ attemptId: ")?;
                match bind {
                    None => self.take("allocAttemptId()")?,
                    Some(_) if shadowed => self.take(&format!("$attempt{indent}"))?,
                    Some(name) => self.local(name)?,
                }
                self.take(", kind: ")?;
                self.string(key)?;
                self.payload(
                    args.iter()
                        .filter(|a| !matches!(a.param.name.as_str(), "timeout" | "safe_until")),
                    probe,
                )?;
                self.take(if *readonly {
                    ", readonly: true"
                } else {
                    ", readonly: false"
                })?;
                self.take(", timeoutMs: ")?;
                self.argument(args.iter().find(|a| a.param.name == "timeout")?, None)?;
                if let Some(cutoff) = args.iter().find(|a| a.param.name == "safe_until") {
                    self.take(", safeUntilMs: ")?;
                    self.argument(cutoff, None)?;
                }
            }
            Step::Cancel { attempt, .. } => {
                self.take("cancelledAttempts.push(")?;
                self.read(attempt)?;
                return self.take(");");
            }
            _ => return None,
        }
        self.take(" });")
    }

    fn payload<'a, 'p: 'a>(
        &mut self,
        args: impl Iterator<Item = &'a Argument<'p>>,
        probe: Option<&Probe>,
    ) -> Option<()> {
        self.take(", payload: { ")?;
        for (i, arg) in args.enumerate() {
            if i != 0 {
                self.take(", ")?;
            }
            self.public(&arg.param.name, false)?;
            self.take(": ")?;
            self.argument(arg, probe)?;
        }
        self.take(" }")
    }

    fn argument(&mut self, arg: &Argument, probe: Option<&Probe>) -> Option<()> {
        if arg.refined {
            self.take("assert")?;
            self.take(&arg.param.ty.name)?;
            self.take("(")?;
        }
        // The disposable release build instruments selected reads. Trust
        // that private projection, but check which slot receives it.
        if let Some((fields, read)) =
            probe.and_then(|(r, fields)| r.project(arg.value, self.sealed).map(|s| (fields, s)))
        {
            self.take("$argument(")?;
            self.take(fields)?;
            self.take(", \"")?;
            self.public(&arg.param.name, false)?;
            self.take("\", ")?;
            self.take(&read)?;
            self.take(")")?;
        } else {
            self.read(arg.value)?;
        }
        if arg.refined {
            self.take(")")?;
        }
        Some(())
    }
}
