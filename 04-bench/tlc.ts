// Keep the original model and every property enabled for the verdict.
// TLC 2.19 can print only "Temporal properties were violated". Diagnose
// that result by reproducing it one property at a time in the same model.
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { TraceStep } from "@gamma/runtime";
import { runTlc, tlcSummary } from "@gamma/cli/tlc.mjs";

export function modelCheck(jar: string, model: string, config: string) {
  const cwd = path.dirname(model);
  function run(cfg: string) {
    const child = runTlc([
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

// The transition reads its input frame, even when it discards that
// frame's absolute cutoff. A late timer may carry a much earlier due time.
export function pastCutoff(before: TraceStep, decision: TraceStep, field: string): boolean {
  const value = before.stateValue;
  if (value && typeof value === "object" && Object.hasOwn(value, field)) {
    const cutoff = (value as Record<string, unknown>)[field];
    const now = decision.nowMs;
    if (typeof cutoff !== "number" || !Number.isSafeInteger(cutoff) ||
        now === undefined || !Number.isSafeInteger(now)) {
      throw new Error("Missing deadline or observation time on " + decision.eventKind);
    }
    return now >= cutoff;
  }
  // Compatibility with synthetic traces that only supply a cutoff flag.
  return decision.pastSafeUntil || decision.eventKind.endsWith("::Expired");
}
