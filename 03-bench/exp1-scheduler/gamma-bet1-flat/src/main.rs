mod ast;
mod checker;
mod codegen_ts;
mod parser;

use std::env;
use std::fs;
use std::path::Path;
use std::process;
use std::time::Instant;

fn main() {
    let args: Vec<String> = env::args().collect();
    if args.len() < 3 {
        eprintln!("usage:\n  gamma-bet1 check <file.gamma>\n  gamma-bet1 build <file.gamma> <out.ts>");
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
                eprintln!("usage: gamma-bet1 build <file.gamma> <out.ts>");
                process::exit(2);
            }
            let out_path = &args[3];
            if let Some(parent) = Path::new(out_path).parent() {
                let _ = fs::create_dir_all(parent);
            }
            let filename = Path::new(input_path)
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or(input_path);
            let ts = codegen_ts::emit_typescript(&prog, filename);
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
        other => {
            eprintln!("unknown subcommand '{}'", other);
            process::exit(2);
        }
    }
}
