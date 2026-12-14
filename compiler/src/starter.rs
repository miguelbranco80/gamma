//! A local project needs no registry packages. Keep a single copy of each
//! template, compiled into the CLI and exercised by the first-run tests.
use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::Path;

const FILES: &[(&str, &str)] = &[
    ("main.gamma", include_str!("../starter/main.gamma")),
    ("main.policy", include_str!("../starter/main.policy")),
    ("main.outcomes.json", include_str!("../starter/main.outcomes.json")),
    ("adapters.mjs", include_str!("../starter/adapters.mjs")),
    ("demo.mjs", include_str!("../starter/demo.mjs")),
    ("desk.test.mjs", include_str!("../starter/desk.test.mjs")),
    ("package.json", include_str!("../starter/package.json")),
    (".gitignore", include_str!("../starter/ignore.txt")),
    ("README.md", include_str!("../starter/README.md")),
];

const MACHINE: &[(&str, &str)] = &[
    ("main.gamma", include_str!("../starter/machine/main.gamma")),
    ("main.policy", include_str!("../starter/machine/main.policy")),
    ("demo.mjs", include_str!("../starter/machine/demo.mjs")),
    ("pickup.test.mjs", include_str!("../starter/machine/pickup.test.mjs")),
    ("package.json", include_str!("../starter/machine/package.json")),
    (".gitignore", include_str!("../starter/ignore.txt")),
    ("README.md", include_str!("../starter/machine/README.md")),
];

pub fn create(dir: &Path, machine: bool) -> io::Result<()> {
    fs::create_dir(dir).map_err(|err| match err.kind() {
        io::ErrorKind::AlreadyExists => {
            io::Error::new(err.kind(), "already exists. Choose a new directory.")
        }
        io::ErrorKind::NotFound => io::Error::new(err.kind(), "parent directory does not exist."),
        _ => err,
    })?;
    for (name, contents) in if machine { MACHINE } else { FILES } {
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(dir.join(name))?;
        file.write_all(contents.as_bytes())?;
    }
    Ok(())
}

// Relative imports let a generated binding use this checkout from a separate
// project. Resolve the real output directory before calculating the path.
pub fn local_runtime(output: &Path) -> Result<String, String> {
    let parent = output
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    let dir = fs::canonicalize(parent).map_err(|e| format!("{}: {e}", parent.display()))?;
    let runtime = Path::new(env!("CARGO_MANIFEST_DIR")).join("../runtime/src/index.ts");
    let runtime =
        fs::canonicalize(runtime).map_err(|e| format!("cannot find the checkout runtime: {e}"))?;
    let common = dir
        .ancestors()
        .find(|p| runtime.starts_with(p))
        .ok_or("use --runtime-import for a runtime on another volume")?;
    let depth = dir.strip_prefix(common).unwrap().components().count();
    let prefix = if depth == 0 {
        "./".into()
    } else {
        "../".repeat(depth)
    };
    let suffix = runtime
        .strip_prefix(common)
        .unwrap()
        .components()
        .map(|c| c.as_os_str().to_str().ok_or("runtime path must be UTF-8"))
        .collect::<Result<Vec<_>, _>>()?
        .join("/");
    Ok(prefix
        + &suffix
            .replace('%', "%25")
            .replace('#', "%23")
            .replace('?', "%3F"))
}
