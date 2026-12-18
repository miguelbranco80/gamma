//! Shared, structured decisions between checking and the two backends.
//!
//! A reaction runs to a single commit. Keep the control tree so a backend
//! need not re-evaluate a command to decide which branch to take. Pure
//! expressions borrow the checked syntax. Effect parameters, destinations
//! and entry timers are resolved here, before either backend runs.

pub(crate) mod guards;
mod validate;

use crate::ast::*;
use crate::checker::Diagnostic;
use std::collections::{BTreeMap, BTreeSet};

pub struct Module<'a> {
    pub program: &'a Program,
    pub machine: Option<Machine<'a>>,
    pub model_errors: Vec<Diagnostic>,
}

pub struct Machine<'a> {
    pub decl: &'a MachineDecl,
    pub initial: Decision<'a>,
    pub states: Vec<State<'a>>,
}

pub struct State<'a> {
    pub source: &'a StateBlock,
    pub reactions: Vec<Reaction<'a>>,
}

impl StateBlock {
    /// Every fresh entry arms the state's timer. Other events cannot
    /// discharge it. Only firing and staying (including ignore and defer)
    /// can leave a committed snapshot here with no active timer.
    pub fn needs_active_timer(&self) -> bool {
        fn stays(t: &Transition) -> bool {
            match t {
                Transition::Enter { .. } => false,
                Transition::Stay { .. } => true,
                Transition::If { then_block, else_block, .. } =>
                    stays(&then_block.tail) || stays(&else_block.tail),
                Transition::Match { arms, .. } => arms.iter().any(|a| stays(&a.block.tail)),
            }
        }
        self.timer.as_ref().is_some_and(|timer| {
            self.ons.iter().any(|on| {
                on.patterns.iter().any(|p| p.event_key == timer.event_name)
                    && !stays(&on.body.tail)
            })
        })
    }
}

pub struct Reaction<'a> {
    pub patterns: &'a [EventPattern],
    pub line: usize,
    pub body: Decision<'a>,
}

pub struct Decision<'a> {
    pub steps: Vec<Step<'a>>,
    pub exit: Exit<'a>,
}

pub struct Argument<'a> {
    pub param: &'a FieldDecl,
    pub refined: bool,
    pub value: &'a Expr,
}

pub enum Step<'a> {
    Let {
        refinement: Option<&'a str>,
        name: &'a str,
        value: &'a Expr,
    },
    Emit {
        key: String,
        args: Vec<Argument<'a>>,
        line: usize,
    },
    Reply {
        key: String,
        subject: &'a Expr,
        value: &'a Expr,
        line: usize,
    },
    Send {
        local: bool,
        key: String,
        bind: Option<&'a str>,
        readonly: bool,
        args: Vec<Argument<'a>>,
        line: usize,
    },
    Cancel {
        attempt: &'a Expr,
        line: usize,
    },
    Close {
        target: &'a Expr,
        line: usize,
        // Source order among closes on this line, starting at one. Shared
        // by the verifier and the private observed build.
        ordinal: usize,
    },
    Borrow {
        tag: &'a str,
        binding: Option<&'a str>,
        scrutinee: &'a Expr,
        yes: Vec<Step<'a>>,
        no: Vec<Step<'a>>,
        line: usize,
    },
}

pub struct Arm<'a> {
    pub tag: &'a str,
    pub binding: Option<&'a str>,
    pub body: Decision<'a>,
}

pub enum Exit<'a> {
    Commit {
        target: &'a StateVariantDecl,
        payload: &'a TransitionPayload,
        tags: BTreeMap<String, crate::projection::Tag>,
        /// Known Option<linear> constructors. Absent fields may retain a saved slot.
        obligations: BTreeMap<String, bool>,
        entered: bool,
        timer: Option<&'a TimerDecl>,
        line: usize,
    },
    Branch {
        cond: &'a Expr,
        yes: Box<Decision<'a>>,
        no: Box<Decision<'a>>,
    },
    Case {
        scrutinee: &'a Expr,
        arms: Vec<Arm<'a>>,
        line: usize,
    },
}

struct Lower<'a> {
    closes: BTreeMap<usize, usize>,
    states: BTreeMap<&'a str, &'a StateVariantDecl>,
    timers: BTreeMap<&'a str, &'a TimerDecl>,
    ops: BTreeMap<String, &'a ExternalOp>,
    refinements: BTreeSet<&'a str>,
}

type Result<T> = std::result::Result<T, Diagnostic>;

fn invalid(line: usize, message: String) -> Diagnostic {
    Diagnostic {
        line,
        code: "E0801",
        message,
        help: None,
    }
}

impl<'a> Module<'a> {
    /// The driver calls this only after all modules have passed the checker.
    pub fn lower(program: &'a Program) -> Result<Self> {
        let mut machine = program
            .machine
            .as_ref()
            .map(|m| Lower::machine(program, m))
            .transpose()?;
        if let Some(m) = &machine {
            crate::verify::check_release_keys(program, m)?;
        }
        let model_errors = machine
            .as_mut()
            .map(|m| crate::projection::annotate(program, m))
            .unwrap_or_default();
        validate::validate(program, machine.as_ref())?;
        Ok(Self {
            program,
            machine,
            model_errors,
        })
    }
}

impl<'a> Lower<'a> {
    fn machine(prog: &'a Program, decl: &'a MachineDecl) -> Result<Machine<'a>> {
        let current = prog
            .state_versions
            .iter()
            .find(|v| v.version == prog.version)
            .ok_or_else(|| invalid(decl.line, "missing current state schema".into()))?;
        let mut ops = BTreeMap::new();
        for ext in &prog.externals {
            for op in &ext.ops {
                let (ExternalOp::Emit { name, .. } | ExternalOp::Send { name, .. }) = op;
                ops.insert(format!("{}.{name}", ext.name), op);
            }
        }
        let mut lower = Self {
            closes: BTreeMap::new(),
            states: current.states.iter().map(|s| (s.tag.as_str(), s)).collect(),
            timers: decl
                .handlers
                .iter()
                .filter_map(|s| Some((s.state_tag.as_str(), s.timer.as_ref()?)))
                .collect(),
            ops,
            refinements: prog
                .imported_modules
                .iter()
                .chain(std::iter::once(prog))
                .flat_map(|p| &p.types)
                .filter_map(|t| match t {
                    TypeDecl::Alias {
                        name,
                        refinement: Some(_),
                        ..
                    } => Some(name.as_str()),
                    _ => None,
                })
                .collect(),
        };
        let mut states = Vec::new();
        for source in &decl.handlers {
            let mut reactions = Vec::new();
            for handler in &source.ons {
                reactions.push(Reaction {
                    patterns: &handler.patterns,
                    line: handler.line,
                    body: lower.block(&handler.body)?,
                });
            }
            states.push(State { source, reactions });
        }
        Ok(Machine {
            decl,
            initial: lower.block(&decl.init.body)?,
            states,
        })
    }

    fn steps(&mut self, stmts: &'a [Stmt]) -> Result<Vec<Step<'a>>> {
        stmts
            .iter()
            .map(|stmt| {
                Ok(match stmt {
                    Stmt::Let {
                        name,
                        value,
                        annotation,
                        ..
                    } => Step::Let {
                        name,
                        value,
                        refinement: annotation
                            .as_ref()
                            .map(|ty| ty.name.as_str())
                            .filter(|name| self.refinements.contains(name)),
                    },
                    Stmt::Close { target, line } => {
                        let ordinal = self.closes.entry(*line).or_default();
                        *ordinal += 1;
                        Step::Close {
                            target,
                            line: *line,
                            ordinal: *ordinal,
                        }
                    }
                    Stmt::Cancel { attempt_expr, line } => Step::Cancel {
                        attempt: attempt_expr,
                        line: *line,
                    },
                    Stmt::IfLet {
                        tag,
                        binding,
                        scrutinee,
                        then_stmts,
                        else_stmts,
                        line,
                    } => Step::Borrow {
                        tag,
                        binding: binding.as_deref(),
                        scrutinee,
                        yes: self.steps(then_stmts)?,
                        no: self.steps(else_stmts)?,
                        line: *line,
                    },
                    Stmt::Reply {
                        external,
                        op,
                        subject,
                        value,
                        line,
                    } => Step::Reply {
                        key: format!("{external}.{op}"),
                        subject,
                        value,
                        line: *line,
                    },
                    Stmt::Emit {
                        external,
                        op,
                        args,
                        line,
                    }
                    | Stmt::Send {
                        external,
                        op,
                        args,
                        line,
                        ..
                    } => {
                        let key = format!("{external}.{op}");
                        let err =
                            || invalid(*line, format!("cannot resolve external operation `{key}`"));
                        let declaration = self.ops.get(&key).copied().ok_or_else(err)?;
                        let (ExternalOp::Send { params, .. } | ExternalOp::Emit { params, .. }) =
                            declaration;
                        let mut positional = params.iter();
                        let mut resolved = Vec::new();
                        for (label, value) in args {
                            let param = match label {
                                Some(name) => params.iter().find(|p| &p.name == name),
                                None => positional.next(),
                            }
                            .ok_or_else(err)?;
                            resolved.push(Argument {
                                param,
                                value,
                                refined: self.refinements.contains(param.ty.name.as_str()),
                            });
                        }
                        match (stmt, declaration) {
                            (
                                Stmt::Send { bind, .. },
                                ExternalOp::Send {
                                    readonly, local, ..
                                },
                            ) => Step::Send {
                                local: *local,
                                key,
                                bind: bind.as_deref(),
                                readonly: *readonly,
                                args: resolved,
                                line: *line,
                            },
                            (Stmt::Emit { .. }, ExternalOp::Emit { .. }) => Step::Emit {
                                key,
                                args: resolved,
                                line: *line,
                            },
                            _ => return Err(err()),
                        }
                    }
                })
            })
            .collect()
    }

    fn block(&mut self, block: &'a Block) -> Result<Decision<'a>> {
        let steps = self.steps(&block.stmts)?;
        let exit = match &block.tail {
            Transition::Enter {
                state_tag,
                payload,
                line,
            }
            | Transition::Stay {
                state_tag,
                payload,
                line,
            } => {
                let entered = matches!(block.tail, Transition::Enter { .. });
                let target = self
                    .states
                    .get(state_tag.as_str())
                    .copied()
                    .ok_or_else(|| invalid(*line, format!("missing destination `{state_tag}`")))?;
                let timer = if entered {
                    self.timers.get(state_tag.as_str()).copied()
                } else {
                    None
                };
                Exit::Commit {
                    target,
                    payload,
                    tags: BTreeMap::new(),
                    obligations: BTreeMap::new(),
                    entered,
                    timer,
                    line: *line,
                }
            }
            Transition::If {
                cond,
                then_block,
                else_block,
                ..
            } => Exit::Branch {
                cond,
                yes: Box::new(self.block(then_block)?),
                no: Box::new(self.block(else_block)?),
            },
            Transition::Match {
                scrutinee,
                arms,
                line,
            } => Exit::Case {
                scrutinee,
                line: *line,
                arms: arms
                    .iter()
                    .map(|arm| {
                        Ok(Arm {
                            tag: &arm.tag,
                            binding: arm.binding.as_deref(),
                            body: self.block(&arm.block)?,
                        })
                    })
                    .collect::<Result<_>>()?,
            },
        };
        Ok(Decision { steps, exit })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{checker::Checker, parser::Parser};

    #[test]
    fn decisions_resolve_arguments_once_and_arm_only_entry_timers() {
        let source = r#"
        module Test
        version 1
        external Events { emit seen(id: String, ok: Bool) }
        event { Refresh }
        states v1 { Ready terminal Expired }
        machine Test(id: String) uses Events {
          init() => {
            emit Events.seen(ok: true, id)
            enter Ready
          }
          state Ready after 1s => Timeout {
            on Refresh => stay Ready
            on Timeout => enter Expired
          }
        }"#;
        let prog = Parser::parse_source(source).unwrap();
        let errors = Checker::check(&prog);
        assert!(errors.is_empty(), "{errors:?}");
        let module = Module::lower(&prog).unwrap();
        let machine = module.machine.as_ref().unwrap();
        assert!(matches!(
            &machine.initial.exit,
            Exit::Commit {
                entered: true,
                timer: Some(_),
                ..
            }
        ));
        assert!(matches!(
            &machine.states[0].reactions[0].body.exit,
            Exit::Commit {
                entered: false,
                timer: None,
                ..
            }
        ));
        let explain = crate::explain::explain(machine, None).unwrap();
        assert!(explain.contains("emit Events.seen(ok: Bool, id: String)"));
        assert!(explain.contains("enter Ready + timer Timeout (1000 ms)"));
        assert!(!explain.contains("stay Ready + timer"));
        assert!(crate::explain::explain(machine, Some("Missing")).is_err());
        let ts = crate::codegen_ts::emit_typescript(&module, "test.gamma", "@gamma/runtime");
        assert!(ts.contains("payload: { ok: true, id: g$id }"), "{ts}");
    }
}
