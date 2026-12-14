// Keep the original model and every property enabled for the verdict.
// TLC 2.19 can print only "Temporal properties were violated". Diagnose
// that result by reproducing it one property at a time in the same model.
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { tlcSummary } from "@gamma/cli/tlc.mjs";

export function modelCheck(jar: string, model: string, config: string) {
  const cwd = path.dirname(model);
  function run(cfg: string) {
    const child = spawnSync("java", [
      "-XX:+UseParallelGC", "-cp", path.resolve(jar), "tlc2.TLC",
      "-workers", "1", "-fp", "0", "-seed", "1", "-cleanup", "-config", cfg, model,
    ], { encoding: "utf8", cwd });
    if (child.error) throw child.error;
    const tlcOutput = child.stdout + child.stderr;
    if (child.status === 0 && !tlcSummary(tlcOutput, child.status).success) {
      throw new Error("Incomplete TLC run:\n" + tlcOutput.slice(-1000));
    }
    return { tlcStatus: child.status ?? 1, tlcOutput };
  }
  const all = run(config);
  if (all.tlcStatus !== 0 && all.tlcOutput.includes("Error: Temporal properties were violated.")) {
    const lines = readFileSync(config, "utf8").split("\n");
    const properties = lines.filter(l => l.startsWith("PROPERTY "));
    for (const focus of properties) {
      const cfg = path.join(cwd, "focus.cfg");
      writeFileSync(cfg, lines.filter(l => !properties.includes(l) || l === focus).join("\n"));
      const result = run(cfg);
      if (result.tlcStatus !== 0 && result.tlcOutput.includes("Error: Temporal properties were violated.")) {
        all.tlcOutput += "\nReproduced with " + focus + "\n" + result.tlcOutput;
      }
    }
  }
  return all;
}
