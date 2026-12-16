//! Inputs that ordinary data projection may omit. The iteration check
//! needs an absence result over the *whole* handler. Unknown guards and
//! unreachable branches cannot justify erasing a fresh ID.
//!
//! Checked functions, refinements, views and rules are pure. They only
//! learn the clock or an allocated ID via an explicit argument. Replies
//! expose their payload, never envelope metadata. A keyed close also
//! inspects the matching receipt, so iteration excludes those replies.

use crate::ast::{Expr, TransitionPayload};
use crate::decision::{Decision, Exit, Step};

#[derive(Default)]
struct Reads {
    clock: Option<usize>,
    bind: Option<usize>,
    cancel: Option<usize>,
}

impl Reads {
    fn payload(&mut self, p: &TransitionPayload) {
        match p {
            TransitionPayload::Unit => {}
            TransitionPayload::Expr(e) => self.expr(e),
            TransitionPayload::Fields(fs) => fs.iter().for_each(|(_, e)| self.expr(e)),
        }
    }

    fn expr(&mut self, e: &Expr) {
        match e {
            Expr::Ident { name, line } => {
                if name == "now" {
                    self.clock.get_or_insert(*line);
                }
            }
            Expr::Field { base, .. } | Expr::UnaryOp { expr: base, .. } => self.expr(base),
            Expr::IntLit(..) | Expr::StrLit(..) | Expr::BoolLit(..) => {}
            Expr::RecordLit { fields, .. } => fields.iter().for_each(|(_, v)| self.expr(v)),
            Expr::RecordWith { base, updates, .. } => {
                self.expr(base);
                updates.iter().for_each(|(_, v)| self.expr(v));
            }
            Expr::Variant { payload, .. } => self.payload(payload),
            Expr::Match { scrutinee, arms, .. } => {
                self.expr(scrutinee);
                arms.iter().for_each(|a| self.expr(&a.body));
            }
            Expr::If {
                cond,
                then_expr,
                else_expr,
                ..
            } => {
                self.expr(cond);
                self.expr(then_expr);
                self.expr(else_expr);
            }
            Expr::Block { lets, tail, .. } => {
                lets.iter().for_each(|v| self.expr(&v.value));
                self.expr(tail);
            }
            Expr::BinOp { lhs, rhs, .. } => {
                self.expr(lhs);
                self.expr(rhs);
            }
            Expr::Call { args, .. } => args.iter().for_each(|x| self.expr(x)),
            // Rejected before lowering today. Keep the analysis closed
            // if the checker later admits an expression-level send.
            Expr::SendExpr { line, .. } => {
                self.bind.get_or_insert(*line);
            }
        }
    }

    fn steps(&mut self, steps: &[Step]) {
        for step in steps {
            match step {
                Step::Send { bind, line, args, .. } => {
                    if bind.is_some() {
                        self.bind.get_or_insert(*line);
                    }
                    args.iter().for_each(|a| self.expr(a.value));
                }
                Step::Cancel { line, .. } => {
                    self.cancel.get_or_insert(*line);
                }
                Step::Let { value, .. } | Step::Close { target: value, .. } => self.expr(value),
                Step::Emit { args, .. } => args.iter().for_each(|a| self.expr(a.value)),
                Step::Reply { subject, value, .. } => {
                    self.expr(subject);
                    self.expr(value);
                }
                Step::Borrow {
                    scrutinee, yes, no, ..
                } => {
                    self.expr(scrutinee);
                    self.steps(yes);
                    self.steps(no);
                }
            }
        }
    }

    fn walk(&mut self, d: &Decision) {
        self.steps(&d.steps);
        match &d.exit {
            Exit::Commit { payload, .. } => self.payload(payload),
            Exit::Branch { cond, yes, no } => {
                self.expr(cond);
                self.walk(yes);
                self.walk(no);
            }
            Exit::Case { scrutinee, arms, .. } => {
                self.expr(scrutinee);
                arms.iter().for_each(|a| self.walk(&a.body));
            }
        }
    }
}

pub(super) fn reads(d: &Decision) -> String {
    let mut a = Reads::default();
    a.walk(d);
    let line = |n: Option<usize>| n.map_or("null".to_owned(), |n| n.to_string());
    format!(
        r#"{{"clock":{},"bind":{},"cancel":{}}}"#,
        line(a.clock),
        line(a.bind),
        line(a.cancel)
    )
}
