mod ast;
mod checker;
mod codegen_tla;
mod codegen_ts;
mod parser;

use std::env;
use std::fs;
use std::path::Path;
use std::process;
use std::time::Instant;

fn print_usage() {
    eprintln!(
        "gamma 0.1.0 — flat Bet 1 static checker, TypeScript compiler, and TLA+ exporter\n\n\
         usage:\n  \
           gamma check <file.gamma>\n  \
           gamma build <file.gamma> <out.ts> [--runtime-import <specifier>]\n  \
           gamma tla   <file.gamma> <out_dir>"
    );
}

fn main() {
    let args: Vec<String> = env::args().collect();
    if args.len() == 2 && (args[1] == "--help" || args[1] == "-h") {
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
    let started = Instant::now();

    let src = match fs::read_to_string(input_path) {
        Ok(s) => s,
        Err(e) => {
            eprintln!("error: could not read {}: {}", input_path, e);
            process::exit(1);
        }
    };

    let prog = match parser::Parser::parse_source(&src) {
        Ok(p) => p,
        Err(e) => {
            eprintln!("parse error in {}: {}", input_path, e);
            process::exit(1);
        }
    };

    let diags = checker::Checker::check(&prog);
    if !diags.is_empty() {
        for d in &diags {
            eprintln!("{}: {}", input_path, d);
        }
        eprintln!("Failed with {} error(s) in {:.2}ms.", diags.len(), started.elapsed().as_secs_f64() * 1000.0);
        process::exit(1);
    }

    match cmd {
        "check" => {
            println!(
                "OK {} (module {} v{}; 0 linear leaks, exhaustive events & migration) in {:.2}ms.",
                input_path,
                prog.module_name,
                prog.version,
                started.elapsed().as_secs_f64() * 1000.0
            );
        }
        "build" => {
            if args.len() < 4 {
                eprintln!("usage: gamma build <file.gamma> <out.ts> [--runtime-import <specifier>]");
                process::exit(2);
            }
            let out_path = &args[3];
            let runtime_import = if args.len() >= 6 && (args[4] == "--runtime-import" || args[4] == "--runner-import") {
                args[5].as_str()
            } else {
                "@gamma/runtime"
            };
            if let Some(parent) = Path::new(out_path).parent() {
                let _ = fs::create_dir_all(parent);
            }
            let filename = Path::new(input_path)
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or(input_path);
            let ts = codegen_ts::emit_typescript(&prog, filename, runtime_import);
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
            let out_dir = Path::new(&args[3]);
            let _ = fs::create_dir_all(out_dir);
            let filename = Path::new(input_path)
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or(input_path);
            let tla_out = codegen_tla::emit_tla(&prog, filename);
            let tla_path = out_dir.join(format!("{}.tla", prog.module_name));
            let cfg_path = out_dir.join(format!("{}.cfg", prog.module_name));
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
