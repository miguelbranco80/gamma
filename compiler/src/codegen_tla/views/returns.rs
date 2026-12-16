//! The inventory and the actual transition must agree on which terminal
//! results can be projected. Follow only explicit constructors and their
//! choices, including those inside a local function with a named enum result.
use super::super::{
    helpers,
    values::{Bindings, Value},
    Guard,
};
use crate::ast::{Expr, FnDecl, Program};
use crate::decision::Step;
use std::collections::BTreeMap;
use std::rc::Rc;

#[derive(Clone, Default)]
pub(super) struct Results(BTreeMap<String, FnDecl>);

// A decision local can carry an enum helper's result. Freeze the actual
// arguments in the caller before any shadowing, and share that frame
// through subsequent copies. Inventory needs only the callee.
#[derive(Clone)]
struct Captured {
    callee: String,
    frame: Option<Rc<Bindings>>,
}

#[derive(Clone, Default)]
pub(in crate::codegen_tla) struct Aliases(BTreeMap<String, Captured>);

impl Aliases {
    pub fn hide(&mut self, name: &str) {
        self.0.remove(name);
    }

    pub fn step(&mut self, views: &super::Views, step: &Step, vars: Option<&Bindings>) {
        match step {
            Step::Let { name, value, .. } => {
                let captured = match value {
                    Expr::Ident { name, .. } => self.0.get(name).cloned(),
                    Expr::Call {
                        module: None,
                        callee,
                        args,
                        ..
                    } => views.results.find(callee, args.len()).map(|f| Captured {
                        callee: callee.clone(),
                        frame: vars.map(|v| Rc::new(v.parameters(f, args))),
                    }),
                    _ => None,
                };
                self.hide(name);
                if let Some(call) = captured {
                    self.0.insert((*name).into(), call);
                }
            }
            Step::Send {
                bind: Some(name), ..
            } => self.hide(name),
            _ => {}
        }
    }
}

pub(super) struct Alternative<'a> {
    pub tag: &'a str,
    pub line: usize,
    pub guards: Vec<Guard>,
    pub path: Vec<usize>,
}

impl Results {
    fn find(&self, name: &str, arity: usize) -> Option<&FnDecl> {
        self.0.get(name).filter(|f| f.params.len() == arity)
    }

    pub fn new(p: &Program, enums: &BTreeMap<String, Vec<String>>) -> Self {
        Self(
            helpers::local(p)
                .filter(|f| f.ret_ty.args.is_empty() && enums.contains_key(&f.ret_ty.name))
                .map(|f| (f.name.clone(), f.clone()))
                .collect(),
        )
    }

    // With no bindings the automatic inventory checks every arm. A real
    // call can fold a known condition, keeping the same branch identity.
    pub fn alternatives<'a>(
        &'a self,
        expr: &'a Expr,
        vars: Option<&Bindings>,
        aliases: &Aliases,
        automatic: bool,
    ) -> Result<Vec<Alternative<'a>>, usize> {
        let mut choices = vec![];
        let mut remaining = vec![(expr, vars.cloned().map(Rc::new), vec![], vec![], 0)];
        // Charge all arms of a helper expansion together. A recursive or
        // oversized result fails as a whole. Plain inline paths are unchanged.
        let mut budget = 256usize;
        while let Some((value, mut scope, mut guards, mut path, depth)) = remaining.pop() {
            let line = value.line();
            if depth > 0 {
                budget = budget.checked_sub(1).ok_or(line)?;
            }
            match value {
                Expr::Variant { tag, .. } => choices.push(Alternative {
                    tag,
                    line,
                    guards,
                    path,
                }),
                // A helper body cannot read any of its caller's locals.
                Expr::Ident { name, .. } if depth == 0 => {
                    let bound = aliases.0.get(name).ok_or(line)?;
                    let f = self.0.get(&bound.callee).ok_or(line)?;
                    remaining.push((&f.body, bound.frame.clone(), guards, path, 1));
                }
                Expr::Call {
                    module: None,
                    callee,
                    args,
                    ..
                } if depth < 24 => {
                    let f = self.find(callee, args.len()).ok_or(line)?;
                    let frame = scope.map(|vars| Rc::new(vars.parameters(f, args)));
                    remaining.push((&f.body, frame, guards, path, depth + 1));
                }
                Expr::Block { lets, tail, .. } if depth > 0 => {
                    budget = budget.checked_sub(lets.len()).ok_or(line)?;
                    // A returned alias denotes its initializer in the scope
                    // BEFORE its binding, even if a later let reused a name.
                    let mut prefix = lets.as_slice();
                    let mut next = tail.as_ref();
                    while let Expr::Ident { name, .. } = next {
                        let i = prefix
                            .iter()
                            .rposition(|b| &b.name == name)
                            .ok_or(next.line())?;
                        next = &prefix[i].value;
                        prefix = &prefix[..i];
                    }
                    if let Some(vars) = &mut scope {
                        let vars = Rc::make_mut(vars);
                        for b in prefix {
                            vars.bind(&b.name, vars.eval(&b.value));
                        }
                    }
                    remaining.push((next, scope, guards, path, depth));
                }
                Expr::If {
                    cond,
                    then_expr,
                    else_expr,
                    ..
                } => {
                    let condition = scope.as_ref().map(|v| v.eval(cond));
                    if let Some(Value::Flag(b)) = condition {
                        path.push(usize::from(!b));
                        remaining.push((
                            if b { then_expr } else { else_expr },
                            scope,
                            guards,
                            path,
                            depth,
                        ));
                    } else {
                        let (yes, no) = if let (true, Some(Value::Bit(t))) = (automatic, condition)
                        {
                            (
                                Guard::Boolean(t.clone(), true, cond.line()),
                                Guard::Boolean(t, false, cond.line()),
                            )
                        } else {
                            (Guard::Open(cond.line()), Guard::Open(cond.line()))
                        };
                        let mut other = path.clone();
                        other.push(1);
                        path.push(0);
                        let mut alternate = guards.clone();
                        alternate.push(no);
                        guards.push(yes);
                        remaining.push((else_expr, scope.clone(), alternate, other, depth));
                        remaining.push((then_expr, scope, guards, path, depth));
                    }
                }
                _ => return Err(line),
            }
        }
        Ok(choices)
    }
}

#[cfg(test)]
mod tests {
    use super::{Bindings, Results, Value};
    use crate::{parser::Parser, projection::enums};

    // Include malformed declarations here to test the resolver independently
    // of the checker. No call may acquire a constructor by spelling alone.
    fn choices(code: &str, call: &str) -> Option<Vec<(String, Vec<usize>)>> {
        let p = Parser::parse_source(&format!(
            "module Example version 1\ntype Answer = Yes | No\n{code}\nfn run() -> Answer {{ {call} }}"
        )).unwrap();
        let mut vars = Bindings::initial(&p);
        vars.bind("caller", Value::Flag(true));
        let results = Results::new(&p, &enums(&p));
        let body = &p.functions.last()?.body;
        let rows = results
            .alternatives(body, Some(&vars), &Default::default(), true)
            .ok()?;
        Some(rows.into_iter().map(|r| (r.tag.into(), r.path)).collect())
    }

    #[test]
    fn the_caller_supplies_arguments_and_a_returned_alias_keeps_its_original_scope() {
        let code = "fn f(caller:Bool,x:Bool) -> Answer {
            let result = if x { Yes } else { No }
            let x = !x
            result
        }";
        assert_eq!(
            choices(code, "f(false,caller)").unwrap(),
            [("Yes".into(), vec![0])]
        );
        let hidden = "fn f() -> Answer { if caller { Yes } else { No } }";
        assert_eq!(
            choices(hidden, "f()").unwrap(),
            [("Yes".into(), vec![0]), ("No".into(), vec![1])]
        );
    }

    #[test]
    fn incomplete_result_trees_cannot_publish_partial_alternatives() {
        let valid = "fn f(b:Bool) -> Answer { if b { Yes } else { No } }";
        for (code, call) in [
            (valid, "Foreign.f(true)"),
            (valid, "f()"),
            ("fn f(b:Bool,b:Bool) -> Answer { Yes }", "f(false,true)"),
            (
                "fn yes_no() -> Answer { Yes } fn yesNo(x:Int) -> Int { x }",
                "yes_no()",
            ),
            (
                "fn f() -> Answer { if missing { Yes } else { f() } }",
                "f()",
            ),
        ] {
            assert!(choices(code, call).is_none(), "{call}");
        }
        let mut tree = "fn f0() -> Answer { Yes }".to_string();
        for i in 1..=10 {
            let prior = format!("f{}()", i - 1);
            tree.push_str(&format!(
                "\nfn f{i}() -> Answer {{ if hidden {{ {prior} }} else {{ {prior} }} }}"
            ));
        }
        assert_eq!(choices(&tree, "f3()").unwrap().len(), 8);
        assert!(choices(&tree, "f10()").is_none());
    }
}
