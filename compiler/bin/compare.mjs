import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { classes, compare, defaults } from "./model/compare.mjs";
import { requireThat } from "./model/load.mjs";

const [compiler, ...args] = process.argv.slice(2);
let report;
try {
  const string = { type: "string" };
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: {
    json: { type: "boolean" }, enforced: { type: "boolean" }, out: string, depth: string, limit: string, "elapsed-ms": string, replay: string, revisits: string,
    require: { ...string, multiple: true },
  } });
  requireThat(positionals.length === 2, "Expected gamma compare <before.gamma> <after.gamma>");
  const bounds = { ...defaults };
  for (const [flag, key, min, max] of [
    ["depth", "depth", 1, 24], ["limit", "limit", 1, 250000],
    ["elapsed-ms", "elapsedMs", 0, Number.MAX_SAFE_INTEGER], ["replay", "replay", 0, 12], ["revisits", "revisits", 0, 128],
  ]) {
    const value = values[flag];
    if (value === undefined) continue;
    requireThat(/^\d+$/.test(value) && +value >= min && +value <= max, "Expected --" + flag + " from " + min + " to " + max);
    bounds[key] = Number(value);
  }
  const required = (values.require ?? []).flatMap(r => r.split(","));
  requireThat(required.every(c => c === "all" || classes.includes(c)), "Expected --require all or " + classes.join(","));
  report = await compare(compiler, positionals, bounds, required, { enforced: values.enforced });
  if (values.out !== undefined) {
    mkdirSync(values.out);
    writeFileSync(join(values.out, "report.json"), JSON.stringify(report, null, 2) + "\n", { flag: "wx" });
  }
} catch (e) {
  report = { schema: 1, status: "unverified", error: e.message, proven: [], sampled: [], uncovered: { comparison: true } };
}

if (args.includes("--json")) console.log(JSON.stringify(report, null, 2));
else {
  const { status, error, explored, change, uncovered } = report;
  console.log(status.toUpperCase(), status === "sampled" ? "No difference found in these samples. Equivalence remains unproved." : error ?? "");
  if (change) {
    for (const input of change.trace) {
      console.log(" ", input.atMs + "ms", input.init ? "start " + JSON.stringify(input.init) : JSON.stringify(input.event));
    }
    console.log(" ", [change.operation, change.path].filter(Boolean).join(" "), JSON.stringify(change.before), "→", JSON.stringify(change.after));
    if (change.publicChange) console.log(" ", change.publicChange.path, JSON.stringify(change.publicChange.before), "→", JSON.stringify(change.publicChange.after));
  }
  if (explored) {
    console.log(" ", explored.steps, "paired decisions,", explored.starts, "starts, up to", explored.depth, "inputs after start");
    if (explored.combinations) console.log("  Tried", explored.combinations.tried, "steps combining caller values.");
    if (explored.revisits) {
      console.log(" ", explored.revisits, "revised traces,", explored.unavailable, "with a changed schedule");
    }
    if (report.guardCoverage) {
      console.log(" ", report.before.enforcements, "→", report.after.enforcements, "runtime rules,", explored.bothRejected,
        "sampled decisions rejected by both builds");
    }
    if (uncovered.bounds.length) console.log("  Bounds reached", uncovered.bounds.join(", "));
    const missing = [...new Set([...Object.values(uncovered.before).flat(), ...Object.values(uncovered.after).flat()])];
    if (!change && missing.length) console.log("  Unvisited", missing.slice(0, 6).join(", "), missing.length > 6 ? "…" : "");
    console.log(" ", report.scope);
  }
}
process.exitCode = { sampled: 0, changed: 1, unverified: 2 }[report.status];
