//! Reorder only reads inside a changed helper. Argument validation,
//! eager lets, and the complete result validator stay in place. They
//! may still fail, including on a typed argument no caller ever builds.
use super::{path, Env, Pass, Shape};
use crate::{ast::*, codegen_ts::to_camel};
use std::collections::{BTreeMap, BTreeSet};

#[cfg(test)]
mod tests;

impl<'a> Pass<'a, '_> {
    pub(super) fn helper_values(&mut self, f: &'a FnDecl, body: &mut Expr) {
        let env: Env = f
            .params
            .iter()
            .map(|p| (p.name.clone(), self.ty(&p.ty)))
            .collect();
        if env.len() == f.params.len() && !env.contains_key("now") {
            self.helper_value(&env, body);
        }
    }

    // The shape describes a value *after* evaluation succeeds. In
    // particular, a checked subtraction can overflow. Its result is
    // available to later reads only inside the scope of the binding.
    fn helper_value(&mut self, env: &Env<'a>, e: &mut Expr) -> Shape<'a> {
        match e {
            Expr::Block { lets, tail, .. } => {
                let mut nested = env.clone();
                for item in lets {
                    let value = self.helper_value(&nested, &mut item.value);
                    nested.insert(item.name.clone(), value);
                }
                self.helper_value(&nested, tail)
            }
            Expr::BinOp { op, lhs, rhs, .. }
                if matches!(op.as_str(), "+" | "-" | "*" | "/")
                    && self.read(env, lhs).scalar() == Some("Int")
                    && self.read(env, rhs).scalar() == Some("Int") =>
            {
                Shape::Scalar("Int")
            }
            Expr::If {
                cond,
                then_expr,
                else_expr,
                ..
            } => {
                self.extremum(env, cond, then_expr, else_expr);
                let left = self.helper_value(env, then_expr);
                let right = self.helper_value(env, else_expr);
                if left.scalar() == Some("Int") && right.scalar() == Some("Int") {
                    Shape::Scalar("Int")
                } else {
                    Shape::Unknown
                }
            }
            Expr::RecordLit {
                type_name, fields, ..
            } => {
                self.literal_order(env, type_name, fields);
                for (_, field) in fields {
                    self.helper_value(env, field);
                }
                Shape::Unknown
            }
            _ => self.read(env, e),
        }
    }

    // A tie is harmless only when the branches return the compared
    // integers themselves. Comparing ranks and returning records would
    // expose which record won. Keep all calls and computations in place.
    fn extremum(
        &mut self,
        env: &Env<'a>,
        cond: &mut Expr,
        yes: &mut Expr,
        no: &mut Expr,
    ) -> Option<()> {
        let Expr::BinOp { op, lhs, rhs, .. } = cond else {
            return None;
        };
        let less = match op.as_str() {
            "<" | "<=" => true,
            ">" | ">=" => false,
            _ => return None,
        };
        let key = |e: &Expr| {
            if self.read(env, e).scalar() != Some("Int") {
                return None;
            }
            match e {
                Expr::IntLit(n, _) => Some((true, n.to_string())),
                _ => Some((false, path(e)?)),
            }
        };
        let (x, y, a, b) = (key(lhs)?, key(rhs)?, key(yes)?, key(no)?);
        let direct = x == a && y == b;
        if x == y || !direct && !(x == b && y == a) {
            return None;
        }
        let canonical = if direct == less { "<" } else { ">" };
        if x > y || !direct || op != canonical {
            if x > y {
                std::mem::swap(lhs, rhs);
            }
            *op = canonical.into();
            *yes = *lhs.clone();
            *no = *rhs.clone();
            self.rules
                .insert("a minimum or maximum of evaluated integers");
        }
        Some(())
    }

    // Gamma records compare by key. The result validator checks fields
    // in declaration order, independent of the literal's insertion order.
    fn literal_order(
        &mut self,
        env: &Env<'a>,
        ty: &str,
        fields: &mut [(String, Expr)],
    ) -> Option<()> {
        let decl = self.p.types.iter().find_map(|t| match t {
            TypeDecl::Record {
                name,
                fields,
                is_sealed: false,
                is_linear: false,
                ..
            } if name == ty => Some(fields),
            _ => None,
        })?;
        let order: BTreeMap<_, _> = decl.iter().enumerate().map(|(i, f)| (&f.name, i)).collect();
        let mut keys = BTreeSet::new();
        if fields.len() != decl.len()
            || !fields.iter().all(|(k, v)| {
                order.contains_key(k)
                    && keys.insert(to_camel(k))
                    && self.read(env, v).scalar().is_some()
            })
        {
            return None;
        }
        if fields.iter().zip(decl).any(|((k, _), f)| k != &f.name) {
            fields.sort_by_key(|(k, _)| order[k]);
            self.rules
                .insert("record fields initialized by evaluated scalar reads");
        }
        Some(())
    }
}
