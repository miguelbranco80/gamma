//! Pure helpers are resolved in the file that defined them. The host sees
//! one object per direct import. Transitive objects get private qualified
//! names using a separator that cannot occur in a Gamma identifier.
use crate::ast::Program;

pub(crate) struct Library<'a> {
    pub name: String,
    pub program: &'a Program,
    pub public: bool,
    pub declare_types: bool,
}

pub(super) fn qualify(parent: Option<&str>, name: &str) -> String {
    match parent {
        Some(owner) => format!("{owner}${name}"),
        None => name.to_string(),
    }
}

pub(crate) fn libraries(root: &Program) -> Vec<Library<'_>> {
    fn visit<'a>(out: &mut Vec<Library<'a>>, program: &'a Program, parent: Option<&str>) {
        for library in &program.imported_modules {
            let name = qualify(parent, &library.module_name);
            visit(out, library, Some(&name));
            out.push(Library {
                name,
                program: library,
                public: parent.is_none(),
                declare_types: true,
            });
        }
    }
    let mut out = Vec::new();
    visit(&mut out, root, None);
    // The same file can be reached through both arms of a diamond.
    // Each path has a local function namespace and one shared type identity.
    let mut declared = std::collections::BTreeSet::new();
    for item in &mut out {
        if let Some(path) = &item.program.source_path {
            item.declare_types = declared.insert(path);
        }
    }
    out
}
