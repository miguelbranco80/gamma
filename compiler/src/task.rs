//! A task is a sequential way to write one machine. Each named wait becomes
//! one public schema tag. No host continuation survives an await. Recovery
//! has its own tag and rejoins the original continuation on success.
use super::{Parser, TokKind};
use crate::ast::*;
use std::collections::BTreeSet;

#[path = "task/check.rs"]
mod check;
#[cfg(test)]
#[path = "task/check_tests.rs"]
mod check_tests;

pub(super) struct Task {
    pub(super) line: usize,
    name: String,
    params: Vec<FieldDecl>,
    key: Option<String>,
    uses: Vec<String>,
    waits: Vec<(FieldDecl, Wait)>,
    result: TypeRef,
    value: Expr,
}

struct Wait {
    line: usize,
    external: String,
    op: String,
    args: Vec<(Option<String>, Expr)>,
    state: String,
    handlers: Vec<Handler>,
    ignores: Vec<(String, usize)>,
}

struct Handler {
    line: usize,
    public: bool,
    patterns: Vec<EventPattern>,
    action: Action,
}

enum Action {
    Resume(Expr),
    Return(Expr),
    Retry,
    Recover(Wait),
}

impl Parser {
    pub(super) fn parse_task(&mut self) -> Result<Task, String> {
        let line = self.expect_kw("task")?;
        let (name, _) = self.expect_ident()?;
        let params = self.parse_param_list()?;
        self.expect(TokKind::Arrow)?;
        let result = self.parse_type_ref()?;
        let key = if self.is_kw("key") {
            self.bump();
            Some(self.expect_ident()?.0)
        } else {
            None
        };
        self.expect_kw("uses")?;
        let mut uses = vec![self.expect_ident()?.0];
        while self.eat(TokKind::Comma) {
            uses.push(self.expect_ident()?.0);
        }
        self.expect(TokKind::LBrace)?;
        let mut waits = vec![];
        while self.is_kw("let") {
            self.bump();
            let binding = self.parse_field_decl()?;
            self.expect(TokKind::Eq)?;
            waits.push((binding, self.parse_wait()?));
        }
        if waits.is_empty() {
            return Err(format!(
                "line {line}: expected a typed `let name: Type = await ...` in task"
            ));
        }
        self.expect_kw("return")?;
        let value = self.parse_expr()?;
        self.expect(TokKind::RBrace)?;
        Ok(Task {
            line,
            name,
            params,
            key,
            uses,
            waits,
            result,
            value,
        })
    }

    fn parse_wait(&mut self) -> Result<Wait, String> {
        let line = self.expect_kw("await")?;
        let (external, op, args) = self.parse_qualified_call()?;
        self.expect_kw("as")?;
        let (state, _) = self.expect_ident()?;
        self.expect(TokKind::LBrace)?;
        let mut handlers = vec![];
        let mut ignores = vec![];
        let mut covered = BTreeSet::new();
        while self.peek().kind != TokKind::RBrace {
            if self.is_kw("ignore") {
                self.bump();
                let (name, at) = self.expect_ident()?;
                if !covered.insert(name.clone()) {
                    return Err(format!("line {at}: duplicate input {name}"));
                }
                ignores.push((name, at));
                continue;
            }
            let at = self.peek().line;
            let public = self.is_kw("on");
            if public {
                self.bump();
            }
            let mut patterns = vec![];
            loop {
                let (tag, line) = self.expect_ident()?;
                let event_key = if public {
                    tag
                } else {
                    format!("{external}.{op}::{tag}")
                };
                if !covered.insert(event_key.clone()) {
                    return Err(format!("line {line}: duplicate task arm {event_key}"));
                }
                let binding = if self.eat(TokKind::LParen) {
                    let name = self.expect_ident()?.0;
                    self.expect(TokKind::RParen)?;
                    Some(name)
                } else {
                    None
                };
                patterns.push(EventPattern {
                    event_key,
                    binding,
                    line,
                });
                if !self.eat(TokKind::Pipe) {
                    break;
                }
            }
            if patterns.len() > 1 && patterns.iter().any(|p| p.binding.is_some()) {
                return Err(format!(
                    "line {at}: use separate arms for replies with bindings"
                ));
            }
            self.expect(TokKind::FatArrow)?;
            let action = if self.is_kw("return") {
                self.bump();
                Action::Return(self.parse_expr()?)
            } else if self.is_kw("resume") {
                self.bump();
                Action::Resume(self.parse_expr()?)
            } else if self.is_kw("retry") {
                self.bump();
                Action::Retry
            } else if self.is_kw("await") {
                Action::Recover(self.parse_wait()?)
            } else {
                return Err(format!(
                    "line {at}: expected resume, return, retry or a recovery await"
                ));
            };
            handlers.push(Handler {
                line: at,
                public,
                patterns,
                action,
            });
        }
        self.expect(TokKind::RBrace)?;
        Ok(Wait {
            line,
            external,
            op,
            args,
            state,
            handlers,
            ignores,
        })
    }
}

fn ident(name: &str, line: usize) -> Expr {
    Expr::Ident {
        name: name.to_owned(),
        line,
    }
}

fn returned(value: &Expr) -> Transition {
    Transition::Enter {
        state_tag: "Returned".into(),
        payload: TransitionPayload::Expr(Box::new(value.clone())),
        line: value.line(),
    }
}

const FRAME: &str = "gammaFrame";

impl Wait {
    // One durable transition records the program counter, the frame and
    // the command. The normal SQLite sender owns every subsequent delivery.
    fn start(&self, saved: &[FieldDecl], mut stmts: Vec<Stmt>) -> Block {
        let line = self.line;
        stmts.push(Stmt::Send {
            external: self.external.clone(),
            op: self.op.clone(),
            args: self.args.clone(),
            bind: None,
            line,
        });
        let payload = if saved.is_empty() {
            TransitionPayload::Unit
        } else {
            TransitionPayload::Fields(
                saved
                    .iter()
                    .map(|f| (f.name.clone(), ident(&f.name, line)))
                    .collect(),
            )
        };
        Block {
            stmts,
            tail: Transition::Enter {
                state_tag: self.state.clone(),
                payload,
                line,
            },
            line,
        }
    }
}

struct Lower<'a> {
    external: &'a [ExternalDecl],
    public: &'a [VariantDecl],
    names: BTreeSet<String>,
    states: Vec<StateVariantDecl>,
    handlers: Vec<StateBlock>,
}

impl Lower<'_> {
    fn wait(
        &mut self,
        wait: &Wait,
        binding: &FieldDecl,
        saved: &[FieldDecl],
        next: &Block,
        recovering: bool,
    ) -> Result<bool, String> {
        let at = wait.line;
        if wait.state == "Returned" || self.states.iter().any(|s| s.tag == wait.state) {
            return Err(format!(
                "line {at}: duplicate task checkpoint {}",
                wait.state
            ));
        }
        let op = self
            .external
            .iter()
            .find(|d| d.name == wait.external)
            .and_then(|d| {
                d.ops
                    .iter()
                    .find(|o| matches!(o, ExternalOp::Send { name, .. } if name == &wait.op))
            });
        // Local interfaces arrive from `use` after parsing. Only an explicit
        // readonly declaration grants retry. The checker resolves every call.
        let readonly = matches!(
            op,
            Some(ExternalOp::Send {
                readonly: true,
                local: false,
                ..
            })
        );
        if recovering && !readonly {
            return Err(format!("line {at}: a recovery await must be readonly"));
        }
        self.states.push(StateVariantDecl {
            tag: wait.state.clone(),
            is_terminal: false,
            line: at,
            payload: if saved.is_empty() {
                VariantPayload::Unit
            } else {
                VariantPayload::Fields(saved.to_vec())
            },
        });
        let mut ons = vec![];
        let mut resumes = false;
        for h in &wait.handlers {
            let line = h.line;
            for p in &h.patterns {
                if p.binding.as_ref().is_some_and(|b| self.names.contains(b)) {
                    return Err(format!(
                        "line {line}: reply binding shadows a task variable"
                    ));
                }
                if h.public && !self.public.iter().any(|ev| ev.tag == p.event_key) {
                    return Err(format!(
                        "line {line}: undeclared caller event {}",
                        p.event_key
                    ));
                }
            }
            if h.public
                && (recovering
                    || !saved.is_empty()
                    || !readonly
                    || !matches!(h.action, Action::Return(_)))
            {
                return Err(format!(
                    "line {line}: caller interruption can only return from the first readonly wait"
                ));
            }
            let mut stmts: Vec<Stmt> = saved
                .iter()
                .map(|f| Stmt::Let {
                    name: f.name.clone(),
                    annotation: None,
                    line,
                    value: Expr::Field {
                        base: Box::new(ident(FRAME, line)),
                        field: f.name.clone(),
                        line,
                    },
                })
                .collect();
            let body = match &h.action {
                Action::Return(e) => Block {
                    stmts,
                    tail: returned(e),
                    line,
                },
                Action::Resume(value) => {
                    if h.patterns.iter().any(|p| {
                        matches!(
                            p.event_key.split("::").last(),
                            Some("TimedOut" | "Expired" | "UncertainCrash")
                        )
                    }) {
                        return Err(format!(
                            "line {line}: an inconclusive reply cannot resume a task as a success"
                        ));
                    }
                    resumes = true;
                    stmts.push(Stmt::Let {
                        name: binding.name.clone(),
                        annotation: Some(binding.ty.clone()),
                        value: value.clone(),
                        line,
                    });
                    stmts.extend_from_slice(&next.stmts);
                    Block {
                        stmts,
                        tail: next.tail.clone(),
                        line,
                    }
                }
                Action::Retry if !readonly => {
                    return Err(format!("line {line}: retry requires a readonly operation. Reconcile a write through a separate await."));
                }
                Action::Retry => wait.start(saved, stmts),
                Action::Recover(other) => {
                    resumes |= self.wait(other, binding, saved, next, true)?;
                    other.start(saved, stmts)
                }
            };
            ons.push(OnHandler {
                patterns: h.patterns.clone(),
                body,
                line,
            });
        }
        self.handlers.push(StateBlock {
            state_tag: wait.state.clone(),
            binding: (!saved.is_empty()).then(|| FRAME.into()),
            timer: None,
            defers: vec![],
            ignores: wait.ignores.clone(),
            ons,
            line: at,
        });
        Ok(resumes)
    }
}

impl Task {
    pub(super) fn lower(
        &self,
        version: u32,
        external: &[ExternalDecl],
        public: &[VariantDecl],
    ) -> Result<(MachineDecl, StateVersionDecl), String> {
        let mut names = BTreeSet::from([FRAME.to_owned(), "now".to_owned()]);
        for f in self.params.iter().chain(self.waits.iter().map(|(f, _)| f)) {
            if !names.insert(f.name.clone()) {
                return Err(format!(
                    "line {}: duplicate or reserved task variable {}",
                    f.line, f.name
                ));
            }
        }
        let mut lower = Lower {
            external,
            public,
            names,
            states: vec![],
            handlers: vec![],
        };
        let mut saved = vec![];
        let line = self.line;
        let initial = self.waits[0].1.start(&[], vec![]);
        for (i, (binding, wait)) in self.waits.iter().enumerate() {
            let mut frame = saved.clone();
            frame.push(binding.clone());
            let next = match self.waits.get(i + 1) {
                Some((_, w)) => w.start(&frame, vec![]),
                None => Block {
                    stmts: vec![],
                    tail: returned(&self.value),
                    line: self.value.line(),
                },
            };
            if !lower.wait(wait, binding, &saved, &next, false)? {
                return Err(format!(
                    "line {}: no arm resumes task binding {}",
                    wait.line, binding.name
                ));
            }
            saved = frame;
        }
        lower.states.push(StateVariantDecl {
            tag: "Returned".into(),
            is_terminal: true,
            line: self.result.line,
            payload: VariantPayload::Single(self.result.clone()),
        });
        Ok((
            MachineDecl {
                is_task: true,
                service_key: self.key.clone(),
                name: self.name.clone(),
                params: self.params.clone(),
                uses: self.uses.clone(),
                init: InitDecl {
                    params: vec![],
                    line,
                    body: initial,
                },
                handlers: lower.handlers,
                line,
            },
            StateVersionDecl {
                version,
                states: lower.states,
                line,
            },
        ))
    }
}
