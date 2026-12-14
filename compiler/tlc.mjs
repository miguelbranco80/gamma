import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// TLC 2.19 uses fixed temporary files for standard modules. Isolate their
// extraction and deletion even when several test processes run at once.
export function runTlc(args, options) {
  const scratch = mkdtempSync(join(tmpdir(), "gamma-tlc-"));
  try { return spawnSync("java", ["-Djava.io.tmpdir=" + scratch, ...args], options); }
  finally { rmSync(scratch, { recursive: true, force: true }); }
}

// A progress line may show an empty queue before temporal checking is
// complete. Failed runs still need their state counts for counterexamples.
export function tlcSummary(log, status) {
  const lines = log.split(/\r?\n/);
  const index = lines.findLastIndex(l => l.includes(" distinct states found"));
  const last = lines[index] ?? "";
  const states = Number(/([\d,]+) distinct states found/.exec(last)?.[1].replaceAll(",", "") ?? 0);
  const done = lines.lastIndexOf("Model checking completed. No error has been found.");
  const success = status === 0 && done >= 0 && done < index && !log.includes("Error:") &&
    Number.isSafeInteger(states) && states > 0 &&
    /^[\d,]+ states generated, [\d,]+ distinct states found, 0 states left on queue\.$/.test(last);
  return { states, success };
}
