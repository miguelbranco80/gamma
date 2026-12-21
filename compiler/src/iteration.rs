//! One structured loop with lexical bindings. The parser preserves
//! assignment order and both branches for execution and proof.
use super::*;

impl Parser {
    fn clauses(&mut self, keyword: &str) -> Result<Vec<Expr>, String> {
        let mut rows = Vec::new();
        while self.is_kw(keyword) {
            self.bump();
            rows.push(self.parse_expr()?);
        }
        Ok(rows)
    }

    fn local_value(&mut self) -> Result<FnLet, String> {
        let (name, line) = self.expect_ident()?;
        self.expect(TokKind::Eq)?;
        Ok(FnLet {
            name,
            line,
            value: self.parse_expr()?,
        })
    }

    fn local_steps(&mut self) -> Result<Vec<LocalStep>, String> {
        self.expect(TokKind::LBrace)?;
        let mut steps = Vec::new();
        while !self.eat(TokKind::RBrace) {
            steps.push(if self.is_kw("let") {
                self.bump();
                LocalStep::Let(self.local_value()?)
            } else if self.is_kw("if") {
                self.bump();
                let condition = self.parse_expr()?;
                let yes = self.local_steps()?;
                let no = if self.is_kw("else") {
                    self.bump();
                    self.local_steps()?
                } else {
                    vec![]
                };
                LocalStep::If { condition, yes, no }
            } else {
                LocalStep::Assign(self.local_value()?)
            });
        }
        Ok(steps)
    }

    pub(super) fn parse_iteration(&mut self) -> Result<(Iteration, Expr), String> {
        let mut requires = self.clauses("requires")?;
        for rule in &mut requires {
            if let Expr::Call {
                module: None,
                callee,
                ..
            } = rule
            {
                if callee == "sorted" {
                    *callee = "$sorted".into();
                }
            }
        }
        let ensures = self.clauses("ensures")?;
        let start = self.expect(TokKind::LBrace)?;
        let mut initial = Vec::new();
        while self.is_kw("var") {
            self.bump();
            initial.push(self.local_value()?);
        }
        let line = self.expect_kw("while")?;
        let condition = self.parse_expr()?;
        let invariants = self.clauses("invariant")?;
        self.expect_kw("decreases")?;
        let decreases = self.parse_expr()?;
        let steps = self.local_steps()?;
        self.expect_kw("return")?;
        let result = self.parse_expr()?;
        self.expect(TokKind::RBrace)?;
        if ensures.is_empty() || initial.is_empty() {
            return Err(format!(
                "line {start}: a loop needs ensures and at least one local var"
            ));
        }
        if invariants.is_empty() {
            return Err(format!("line {line}: expected a loop invariant"));
        }
        Ok((
            Iteration {
                requires,
                ensures,
                initial,
                condition,
                invariants,
                decreases,
                steps,
            },
            result,
        ))
    }
}
