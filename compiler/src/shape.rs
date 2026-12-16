use crate::ast::*;
use std::collections::BTreeSet;
pub(crate) mod bounds;

// A stable structural description of the values crossing the local interface.
// Locations and comments deliberately do not participate in compatibility.
pub fn wire_type(prog: &Program, ty: &TypeRef) -> String {
    shape(prog, ty, false)
}

// The predeployment check is intentionally stricter than the persisted local
// port format. Keep its literal refinement predicate and ownership qualifiers.
pub fn release_type(prog: &Program, ty: &TypeRef) -> String {
    shape(prog, ty, true)
}

fn shape(prog: &Program, ty: &TypeRef, strict: bool) -> String {
    fn fields(p: &Program, fs: &[FieldDecl], seen: &mut BTreeSet<String>, strict: bool) -> String {
        let entries: Vec<_> = fs
            .iter()
            .map(|f| format!("{}:{}", f.name, describe(p, &f.ty, seen, strict)))
            .collect();
        format!("{{{}}}", entries.join(","))
    }
    fn describe(p: &Program, ty: &TypeRef, seen: &mut BTreeSet<String>, strict: bool) -> String {
        let name = &ty.name;
        if !ty.args.is_empty() {
            let args: Vec<_> = ty
                .args
                .iter()
                .map(|arg| describe(p, arg, seen, strict))
                .collect();
            return format!("{name}<{}>", args.join(","));
        }
        if !seen.insert(name.clone()) {
            return name.clone();
        }
        let types = p
            .types
            .iter()
            .chain(p.imported_modules.iter().flat_map(|m| &m.types));
        let mut result = name.clone();
        for t in types {
            if strict {
                match t {
                    TypeDecl::Record {
                        name: n,
                        is_linear,
                        is_sealed,
                        ..
                    }
                    | TypeDecl::Enum {
                        name: n,
                        is_linear,
                        is_sealed,
                        ..
                    } if n == name => {
                        if *is_linear {
                            result.push_str("@linear");
                        }
                        if *is_sealed {
                            result.push_str("@sealed");
                        }
                    }
                    TypeDecl::Alias {
                        name: n,
                        refinement: Some(expr),
                        ..
                    } if n == name => {
                        let guard = crate::codegen_ts::emit_expr(expr, &BTreeSet::new());
                        result.push_str(&format!("@where({guard:?})"));
                    }
                    _ => {}
                }
            }
            match t {
                TypeDecl::Alias { name: n, base, .. } if n == name => {
                    result.push_str(&format!("={}", describe(p, base, seen, strict)))
                }
                TypeDecl::Record {
                    name: n,
                    fields: fs,
                    ..
                } if n == name => result.push_str(&fields(p, fs, seen, strict)),
                TypeDecl::Enum {
                    name: n, variants, ..
                } if n == name => {
                    for v in variants {
                        let payload = match &v.payload {
                            VariantPayload::Unit => String::new(),
                            VariantPayload::Fields(fs) => fields(p, fs, seen, strict),
                            VariantPayload::Single(t) => {
                                format!("({})", describe(p, t, seen, strict))
                            }
                        };
                        result.push_str(&format!("|{}{payload}", v.tag));
                    }
                }
                _ => {}
            }
        }
        seen.remove(name);
        result
    }
    describe(prog, ty, &mut BTreeSet::new(), strict)
}
