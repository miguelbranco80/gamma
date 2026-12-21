//! Structured iteration stays local to an ordinary, synchronous function.
use super::*;

pub(super) const LISTS: &str = r#"function $at(xs: readonly number[], i: number): number {
  if (!Number.isSafeInteger(i) || i < 0 || i >= xs.length) throw new RangeError("invalid list index");
  return xs[i]!;
}
function $sorted(xs: readonly number[]): boolean {
  for (let i = 1; i < xs.length; i++) if (xs[i - 1]! > xs[i]!) return false;
  return true;
}

"#;

fn steps(out: &mut String, body: &[LocalStep], depth: usize, sealed: &BTreeSet<String>) {
    let pad = " ".repeat(depth);
    for step in body {
        match step {
            LocalStep::Let(l) | LocalStep::Assign(l) => {
                let prefix = if matches!(step, LocalStep::Let(_)) {
                    "const "
                } else {
                    ""
                };
                let _ = writeln!(
                    out,
                    "{pad}{prefix}{} = {};",
                    local_ident(&l.name),
                    emit_expr(&l.value, sealed)
                );
            }
            LocalStep::If { condition, yes, no } => {
                let _ = writeln!(out, "{pad}if ({}) {{", emit_expr(condition, sealed));
                steps(out, yes, depth + 2, sealed);
                let _ = writeln!(out, "{pad}}} else {{");
                steps(out, no, depth + 2, sealed);
                let _ = writeln!(out, "{pad}}}");
            }
        }
    }
}

pub(super) fn emit(out: &mut String, iter: &Iteration, depth: usize, sealed: &BTreeSet<String>) {
    let start = out.len();
    let pad = " ".repeat(depth);
    for pre in &iter.requires {
        let _ = writeln!(
            out,
            "{pad}if (!({})) throw new RangeError(\"requires failed at line {}\");",
            emit_expr(pre, sealed),
            pre.line()
        );
    }
    for init in &iter.initial {
        let _ = writeln!(
            out,
            "{pad}let {} = {};",
            local_ident(&init.name),
            emit_expr(&init.value, sealed)
        );
    }
    let _ = writeln!(
        out,
        "{pad}while ({}) {{",
        emit_expr(&iter.condition, sealed)
    );
    steps(out, &iter.steps, depth + 2, sealed);
    let _ = writeln!(out, "{pad}}}");
    if !readback::Reader::new(&out[start..], sealed, None).iteration(iter) {
        crate::compiler_error(
            iter.condition.line(),
            "generated loop differs from its checked statements",
        );
    }
}
