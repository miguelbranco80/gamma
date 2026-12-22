mod ambiguity;
mod boundary;
mod ast;
mod checker;
mod compat;
mod codegen_lean;
mod codegen_tla;
mod codegen_ts;
mod decision;
mod explain;
mod json;
mod parser;
mod shape;
mod starter;
mod projection;
mod refine;
mod usage;
mod verify;

use std::collections::BTreeSet;
use std::env;
use std::fs;
use std::path::{Path, PathBuf};
use std::process;
use std::time::Instant;

use usage::print_usage;

fn load_program_recursive(path: &Path, visiting: &mut BTreeSet<PathBuf>) -> Result<ast::Program, String> {
    load_sources(path, visiting, &mut |_, _| {})
}

fn load_sources(
    path: &Path,
    visiting: &mut BTreeSet<PathBuf>,
    observe: &mut dyn FnMut(&str, &str),
) -> Result<ast::Program, String> {
    let canonical = fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    if !visiting.insert(canonical.clone()) {
        return Err(format!("cyclic `use` import involving {}", path.display()));
    }
    let src = fs::read_to_string(path).map_err(|e| format!("could not read {}: {}", path.display(), e))?;
    let mut prog = parser::Parser::parse_source(&src).map_err(|e| format!("parse error in {}: {}", path.display(), e))?;

    observe(&prog.module_name, &src);
    prog.source_path = Some(canonical.clone());
    let base_dir = path.parent().unwrap_or_else(|| Path::new("."));
    if let Some(mut spec) = prog.spec.take() {
        let file = base_dir.join(&spec.file);
        spec.file = file.display().to_string();
        spec.base = src.lines().count() + 1;
        spec.source = fs::read_to_string(&file)
            .map_err(|e| format!("could not read required spec {}: {e}", spec.file))?;
        parser::Parser::attach_spec(&mut prog, &spec.source, spec.base)
            .map_err(|e| format!("parse error in {}: {}", spec.file, spec.local_error(&e)))?;
        observe(&format!("{}.spec", prog.module_name), &spec.source);
        prog.spec = Some(spec);
    }
    let mut loaded_mods = Vec::new();
    for imp in &prog.imports {
        let imp_path = base_dir.join(&imp.path);
        let imp_prog = load_sources(&imp_path, visiting, observe)?;
        // Local calls are shared declarations. Remote transports stay private
        // to the machine that actually sends them.
        for port in imp_prog.externals.iter().filter(|ext| ext.is_local()) {
            if prog.externals.iter().any(|other| other.name == port.name) {
                return Err(format!("line {}: duplicate local interface {}", imp.line, port.name));
            }
            prog.externals.push(port.clone());
        }
        loaded_mods.push(imp_prog);
    }
    prog.imported_modules = loaded_mods;
    visiting.remove(&canonical);
    Ok(prog)
}

// The binary must never write an artifact or a verification plan after a
// translation failure. Source values may contain private data.
#[cold]
fn compiler_error(line: usize, reason: &'static str) -> ! {
    #[cfg(test)]
    panic!("internal compiler error at Gamma line {line}: {reason}");
    #[cfg(not(test))]
    {
        eprintln!("internal compiler error at Gamma line {line}: {reason}");
        process::exit(1)
    }
}

fn main() {
    let args: Vec<String> = env::args().collect();
    if args.len() == 2 && matches!(args[1].as_str(), "--help" | "-h" | "help") {
        print_usage();
        return;
    }
    if args.len() == 2 && (args[1] == "--version" || args[1] == "-V") {
        println!("gamma {}", env!("CARGO_PKG_VERSION"));
        return;
    }
    if args.len() < 3 {
        print_usage();
        process::exit(2);
    }

    let cmd = args[1].as_str();
    let input_path = &args[2];
    if args.len() == 3 && (cmd == "help" || matches!(input_path.as_str(), "--help" | "-h")) {
        usage::command(if cmd == "help" { input_path } else { cmd });
        return;
    }
    if cmd == "new" {
        let (dir, machine) = match &args[2..] {
            [dir] if !dir.starts_with('-') => (dir, false),
            [flag, dir] if flag == "--machine" && !dir.starts_with('-') => (dir, true),
            _ => {
                eprintln!("usage: gamma new [--machine] <new-directory>");
                process::exit(2);
            }
        };
        if let Err(err) = starter::create(Path::new(dir), machine) {
            eprintln!("gamma new: {dir}: {err}");
            process::exit(1);
        }
        println!("Created {dir}. Open main.gamma and run npm start or npm test inside the project.");
        return;
    }
    if matches!(cmd, "__projected-plan" | "__display-plan") && args.len() == 4 {
        match refine::projected_plan(input_path, &args[3], cmd == "__display-plan") {
            Ok(text) => println!("{text}"),
            Err(reason) => { eprintln!("{reason}"); process::exit(2); }
        }
        return;
    }
    if cmd == "__refine-plan" && args.len() == 4 {
        match refine::plan(input_path, &args[3]) {
            Ok(text) => println!("{text}"),
            Err(reason) => { eprintln!("{reason}"); process::exit(2); }
        }
        return;
    }
    if (matches!(cmd, "__guard-plan" | "__prior-reply-plan") && args.len() == 4)
        || (matches!(cmd, "__request-plan" | "__calculation-plan") && args.len() == 3)
    {
        let result = if cmd == "__calculation-plan" {
            compat::calculation_plan(input_path)
        } else if cmd == "__request-plan" {
            compat::request_plan(input_path)
        } else if cmd == "__prior-reply-plan" {
            compat::prior_reply_plan(input_path, &args[3])
        } else {
            compat::guard_plan(input_path, &args[3])
        };
        match result {
            Ok(text) => println!("{text}"),
            Err(reason) => { eprintln!("{reason}"); process::exit(2); }
        }
        return;
    }
    if cmd == "__validator-plan" && args.len() == 4 {
        match compat::validator_plan(input_path, &args[3]) {
            Ok(text) => println!("{text}"),
            Err(reason) => { eprintln!("{reason}"); process::exit(2); }
        }
        return;
    }
    if cmd == "compat" {
        process::exit(compat::run(input_path, &args[3..]));
    }
    let core = cmd == "verify" && args[3..].iter().any(|a| a == "--core");
    if core || matches!(cmd, "run" | "observe" | "compose" | "audit" | "compare" | "recover" | "refine" | "review" | "test" | "ci") {
        let script = if core { "core" } else { cmd };
        let runner = Path::new(env!("CARGO_MANIFEST_DIR")).join("bin").join(format!("{script}.mjs"));
        let mut node = process::Command::new("node");
        node.arg(runner).arg(env::current_exe().expect("compiler path")).args(&args[2..]);
        // Keep the CLI PID as the recovery owner so a signal reaches the worker.
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            let error = node.exec();
            eprintln!("cannot start the Gamma runner: {error}");
            process::exit(1);
        }
        #[cfg(not(unix))]
        process::exit(node.status().ok().and_then(|s| s.code()).unwrap_or(1));
    }
    if cmd == "verify" {
        process::exit(verify::run(input_path, &args[3..]));
    }
    if cmd == "__review-declared" {
        process::exit(verify::review_declared(input_path, &args[3..]));
    }
    let started = Instant::now();

    let mut visiting = BTreeSet::new();
    // Capture exactly what the parser read, including transitive imports.
    // Only the private core plan carries these texts to the digest step.
    let mut sources = Vec::new();
    let prog = match load_sources(Path::new(input_path), &mut visiting, &mut |name, source| {
        if cmd == "__core-plan" {
            sources.push((name.to_owned(), source.to_owned()));
        }
    }) {
        Ok(p) => p,
        Err(e) => {
            eprintln!("error: {}", e);
            process::exit(1);
        }
    };

    let diags = checker::Checker::check(&prog);
    if !diags.is_empty() {
        for d in &diags {
            if let Some(spec) = prog.spec.as_ref().filter(|s| d.line > s.base) {
                let mut local = d.clone();
                local.line -= spec.base;
                eprintln!("{}: {}", spec.file, local);
            } else {
                eprintln!("{}: {}", input_path, d);
            }
        }
        eprintln!(
            "Failed with {} error(s) in {:.2}ms.",
            diags.len(),
            started.elapsed().as_secs_f64() * 1000.0
        );
        process::exit(1);
    }

    let module = decision::Module::lower(&prog).unwrap_or_else(|d| {
        eprintln!("{}: {}", input_path, d);
        process::exit(1);
    });

    match cmd {
        "check" => {
            if prog.machine.is_some() {
                println!(
                    "OK {} (module {} v{}; 0 linear leaks, typed expressions, exhaustive events & migration) in {:.2}ms.",
                    input_path,
                    prog.module_name,
                    prog.version,
                    started.elapsed().as_secs_f64() * 1000.0
                );
            } else {
                println!(
                    "OK {} (library module {} v{}; {} fn(s), 0 errors) in {:.2}ms.",
                    input_path,
                    prog.module_name,
                    prog.version,
                    prog.functions.len(),
                    started.elapsed().as_secs_f64() * 1000.0
                );
            }
        }
        "lean" => {
            let projection = match &args[3..] {
                [function] => codegen_lean::emit(&module, function),
                [flag, target] if flag == "--enforce" => codegen_lean::emit_enforce(&module, target),
                [flag, argument] if flag == "--argument" => codegen_lean::emit_argument(&module, argument),
                _ => {
                    print_usage();
                    process::exit(2);
                }
            };
            match projection {
                Ok(text) => print!("{text}"),
                Err(d) => {
                    eprintln!("{input_path}: {d}");
                    process::exit(1);
                }
            }
        }
        "explain" => {
            let Some(machine) = &module.machine else {
                eprintln!("error: `gamma explain` requires a machine");
                process::exit(1);
            };
            if args.len() > 4 {
                print_usage();
                process::exit(2);
            }
            match explain::explain(machine, args.get(3).map(String::as_str)) {
                Ok(text) => print!("{text}"),
                Err(e) => {
                    eprintln!("{input_path}: {e}");
                    process::exit(1);
                }
            }
        }
        "__core-plan" => match verify::core_plan(&module, input_path, &args[3..], &sources) {
            Ok(text) => println!("{text}"),
            Err(reason) => {
                eprintln!("{input_path}: {reason}");
                process::exit(1);
            }
        },
        "__induction-plan" | "__launch-plan" | "__input-plan" => {
            let label = Path::new(input_path).file_name().and_then(|s| s.to_str()).unwrap_or(input_path);
            let plan = match cmd {
                "__launch-plan" => refine::launch_plan,
                "__input-plan" => refine::input_plan,
                _ => refine::induction_plan,
            };
            match plan(&module, label) {
                Ok(text) => println!("{text}"),
                Err(reason) => { eprintln!("{reason}"); process::exit(2); }
            }
        }
        // Private review helper. Generate both variants from one checked
        // module, even if an imported file changes on disk during a search.
        "__release-probe" => {
            let [plain, observed, runtime] = &args[3..] else { process::exit(2); };
            let filename = Path::new(input_path).file_name().and_then(|s| s.to_str()).unwrap_or(input_path);
            if let Err(e) = fs::write(plain, codegen_ts::emit_typescript(&module, filename, runtime))
                .and_then(|_| fs::write(observed, codegen_ts::emit_release_probe(&module, filename, runtime))) {
                eprintln!("could not prepare release observation: {e}");
                process::exit(1);
            }
        }
        "build" => {
            let [out_path, flags @ ..] = &args[3..] else {
                eprintln!("usage: gamma build <file.gamma> <out.ts> [--local | --runtime-import <specifier>]");
                process::exit(2);
            };
            let specifier = match flags {
                [] => Some("@gamma/runtime"),
                [flag] if flag == "--local" => None,
                [flag, value] if matches!(flag.as_str(), "--runtime-import" | "--runner-import") => Some(value.as_str()),
                _ => {
                    eprintln!("expected --local or --runtime-import <specifier>");
                    process::exit(2);
                }
            };
            if let Some(parent) = Path::new(out_path).parent() {
                let _ = fs::create_dir_all(parent);
            }
            let local;
            let runtime_import = if let Some(specifier) = specifier {
                specifier
            } else {
                local = starter::local_runtime(Path::new(out_path)).unwrap_or_else(|err| {
                    eprintln!("gamma build: {err}");
                    process::exit(1);
                });
                local.as_str()
            };
            let filename = Path::new(input_path)
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or(input_path);
            let ts = codegen_ts::emit_typescript(&module, filename, runtime_import);
            if let Err(e) = fs::write(out_path, ts) {
                eprintln!("error writing {}: {}", out_path, e);
                process::exit(1);
            }
            println!(
                "Built {} -> {} in {:.2}ms.",
                input_path,
                out_path,
                started.elapsed().as_secs_f64() * 1000.0
            );
        }
        "tla" => {
            if args.len() < 4 {
                eprintln!("usage: gamma tla <file.gamma> <out_dir>");
                process::exit(2);
            }
            if prog.machine.is_none() {
                eprintln!("error: `gamma tla` requires a `machine` block in {}", input_path);
                process::exit(1);
            }
            let out_dir = Path::new(&args[3]);
            let _ = fs::create_dir_all(out_dir);
            let filename = Path::new(input_path)
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or(input_path);
            let tla_out = codegen_tla::emit_tla(&module, filename).unwrap_or_else(|errors| {
                for error in errors {
                    eprintln!("{input_path}: {error}");
                }
                process::exit(1);
            });
            let tla_path = out_dir.join(format!("{}.tla", prog.module_name));
            let cfg_path = out_dir.join(format!("{}.cfg", prog.module_name));
            for (key, config) in &tla_out.witnesses {
                let path = out_dir.join(format!("{}.{key}.cfg", prog.module_name));
                if let Err(e) = fs::write(&path, config) {
                    eprintln!("error writing {}: {e}", path.display());
                    process::exit(1);
                }
                println!("Reachability check {} needs a separate run. Use gamma verify.", path.display());
            }
            if let Err(e) = fs::write(&tla_path, tla_out.tla) {
                eprintln!("error writing {}: {}", tla_path.display(), e);
                process::exit(1);
            }
            if let Err(e) = fs::write(&cfg_path, tla_out.cfg) {
                eprintln!("error writing {}: {}", cfg_path.display(), e);
                process::exit(1);
            }
            println!(
                "Generated TLA+ {} -> {}, {} in {:.2}ms.",
                input_path,
                tla_path.display(),
                cfg_path.display(),
                started.elapsed().as_secs_f64() * 1000.0
            );
        }
        other => {
            eprintln!("unknown subcommand '{}'", other);
            process::exit(2);
        }
    }
}

#[cfg(test)]
mod ownership_tests;

#[cfg(test)]
mod local_tests;
