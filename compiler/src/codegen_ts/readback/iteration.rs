//! Read the emitted control structure independently. In particular, keep
//! assignment targets, statement order and branch membership observable.
use super::Reader;
use crate::ast::{FnLet, Iteration, LocalStep};

impl Reader<'_> {
    fn next_line(&mut self, s: &str) -> Option<()> {
        self.text = self.text.trim_start();
        self.take(s)
    }

    fn binding(&mut self, l: &FnLet) -> Option<()> {
        self.local(&l.name)?;
        self.take(" = ")?;
        self.read(&l.value)?;
        self.take(";")
    }

    fn body(&mut self, steps: &[LocalStep]) -> Option<()> {
        for step in steps {
            match step {
                LocalStep::Let(l) => {
                    self.next_line("const ")?;
                    self.binding(l)?;
                }
                LocalStep::Assign(l) => {
                    self.next_line("")?;
                    self.binding(l)?;
                }
                LocalStep::If { condition, yes, no } => {
                    self.next_line("if (")?;
                    self.read(condition)?;
                    self.take(") {")?;
                    self.body(yes)?;
                    self.take(" else {")?;
                    self.body(no)?;
                }
            }
        }
        self.next_line("}")
    }

    fn loop_prefix(&mut self, iter: &Iteration) -> Option<()> {
        for pre in &iter.requires {
            self.next_line("if (!(")?;
            self.read(pre)?;
            self.take(")) throw new RangeError(")?;
            self.string(&format!("requires failed at line {}", pre.line()))?;
            self.take(");")?;
        }
        for init in &iter.initial {
            self.next_line("let ")?;
            self.binding(init)?;
        }
        self.next_line("while (")?;
        self.read(&iter.condition)?;
        self.take(") {")?;
        self.body(&iter.steps)
    }

    pub(in crate::codegen_ts) fn iteration(mut self, iter: &Iteration) -> bool {
        self.loop_prefix(iter).is_some() && self.text.trim().is_empty()
    }
}
