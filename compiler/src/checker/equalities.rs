//! Optional declaration metadata for source proofs. Decisions borrow
//! their expressions from a single live, immutable program. Use expression
//! identity inside that borrow only. No address is dereferenced, persisted
//! or used to order output. Text, line and variable names are not site IDs.
use super::{Checker, Ty};
use crate::{
    ast::{Expr, Program},
    codegen_ts::to_camel,
};
use std::{
    collections::{BTreeMap, BTreeSet},
    marker::PhantomData,
    ptr,
};

#[derive(PartialEq, Eq)]
pub(crate) enum Primitive {
    Number,
    Text,
    Boolean,
}

pub(crate) type Fields = BTreeMap<String, Primitive>;

#[derive(Default)]
pub(crate) struct Index<'a> {
    scope: PhantomData<&'a Program>,
    tests: BTreeMap<*const Expr, Option<Fields>>,
}

impl<'a> Index<'a> {
    pub(crate) fn checked(program: &'a Program) -> Result<Self, String> {
        let mut all = Self::default();
        if let Some(d) = Checker::scan(program, Some(&mut all)).first() {
            return Err(d.to_string());
        }
        Ok(all)
    }

    pub(crate) fn get(&self, expr: &Expr) -> Option<&Fields> {
        self.tests.get(&ptr::from_ref(expr))?.as_ref()
    }

    fn observe(&mut self, site: *const Expr, fields: Option<Fields>) {
        self.tests
            .entry(site)
            .and_modify(|prior| {
                if *prior != fields {
                    *prior = None;
                }
            })
            .or_insert(fields);
    }

    pub(super) fn merge(&mut self, other: Self) {
        for (site, fields) in other.tests {
            self.observe(site, fields);
        }
    }
}

impl Checker<'_> {
    pub(super) fn record_comparison(&mut self, expr: &Expr, left: &Ty, right: &Ty) {
        let schema = |ty: &Ty| {
            if !matches!(ty, Ty::Named(_) | Ty::InlineStruct(_)) {
                return None;
            }
            let mut out = Fields::new();
            let mut work = 128;
            self.members(ty, "", &mut out, &mut work, 0)?;
            Some(out)
        };
        let fields = schema(left).filter(|a| schema(right).as_ref() == Some(a));
        self.comparisons.as_mut().unwrap().observe(ptr::from_ref(expr), fields);
    }

    // Any unknown member invalidates the whole comparison. In particular
    // an unsupported sum or a truncated projection must never look empty.
    fn members(&self, ty: &Ty, path: &str, out: &mut Fields, work: &mut usize, depth: usize) -> Option<()> {
        if *work == 0 || depth > 4 || out.len() >= 64 {
            return None;
        }
        *work -= 1;
        let mut keys = BTreeSet::new();
        let mut visit = |name: &str, field: &Ty| {
            let wire = to_camel(name);
            if wire.is_empty() || !keys.insert(wire) {
                return None;
            }
            self.members(field, &format!("{path}.{name}"), out, work, depth + 1)
        };
        let kind = match ty {
            Ty::Int => Primitive::Number,
            Ty::Str => Primitive::Text,
            Ty::Bool => Primitive::Boolean,
            Ty::Named(name) => {
                let (linear, _, _, fields) = self.records.get(name)?;
                if *linear || fields.is_empty() {
                    return None;
                }
                for f in fields {
                    visit(&f.name, &self.resolve_type_ref(&f.ty))?;
                }
                return Some(());
            }
            Ty::InlineStruct(fields) if !fields.is_empty() => {
                for f in fields {
                    visit(&f.name, &f.resolved)?;
                }
                return Some(());
            }
            _ => return None,
        };
        out.insert(path.to_owned(), kind).is_none().then_some(())
    }
}
