// Local and CI use the same gates. Pin the required contract outside the
// implementation. Verification must fail when a promised rule disappears.
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
process.chdir(root);
const dir = "gamma-reports";
mkdirSync(dir, { recursive: true });
const out = mkdtempSync(path.join(dir, "verify-"));
const gamma = "compiler/bin/gamma";
const programs = [
  {
    file: "04-bench/exp4-payments/payout.gamma",
    name: "Payout",
    required: ["Live_resolve_post"],
  },
  {
    file: "04-bench/exp4-payments/payout-v2.gamma",
    name: "PayoutV2",
    required: ["Live_resolve_post"],
  },
  {
    file: "04-bench/exp4-payments/writer.gamma",
    name: "Writer",
    required: ["Live_find_receipt"],
  },
  {
    file: "04-bench/exp1-scheduler/scheduler.gamma",
    name: "TaskScheduler",
    binding: "task-scheduler.ts",
    required: ["Inv_no_terminal_with_live_child", "Inv_completed_requires_approval",
      "Live_running_eventually_progresses", "Live_draining_eventually_finishes",
      "Live_approval_eventually_finishes"],
  },
  {
    file: "04-bench/exp2-payout/payout.gamma",
    name: "PayoutFlow",
    binding: "payout-flow.ts",
    required: ["Inv_no_terminal_with_live_check", "Inv_paid_requires_approval",
      "Live_checking_eventually_progresses", "Live_draining_eventually_finishes",
      "Live_approval_eventually_finishes", "Live_settling_eventually_finishes"],
  },
  {
    file: "04-bench/exp2-payout/tests/fixtures/transfer.gamma",
    name: "Transfer",
    required: ["Live_resolve_write"],
  },
  {
    file: "04-bench/exp2-payout/tests/fixtures/drain.gamma",
    name: "Drain",
    required: ["Inv_no_early_exit", "Inv_failure_is_not_cancellation", "Live_finish_drain"],
  },
];
const results = [];
function gate(name, cmd, ...args) {
  console.log("\n== " + name + " ==");
  const run = spawnSync(cmd, args, { stdio: "inherit" });
  if (run.error) console.error(run.error);
  results.push({ name, ok: run.status === 0 });
  return run.status === 0;
}

function annotate(file, line, message) {
  console.error(file + ":" + line + "  " + message);
  if (process.env.GITHUB_ACTIONS === "true") {
    const text = message.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");
    console.log("::error file=" + file + ",line=" + (line || 1) + "::" + text);
  }
}
function checkSnapshot(file, compiled) {
  const ok = readFileSync(file).equals(readFileSync(compiled));
  results.push({ name: file, ok });
  if (!ok) annotate(file, 1, "Generated file differs. Run the workspace build:gamma and tla:gamma scripts.");
}

function verify({ name, binding, file, required }) {
  const dest = path.join(out, name);
  const ok = gate("Bounded model " + name, gamma, "verify", file, "--out", dest,
    ...required.flatMap(key => ["--require", key]));
  if (!ok) {
    const report = JSON.parse(readFileSync(path.join(dest, "report.json"), "utf8"));
    for (const d of report.diagnostics) annotate(file, d.line, d.code + " " + d.message);
    return;
  }
  if (!binding) return;
  const current = path.join(path.dirname(file), "src/generated");
  const built = path.join(dest, binding);
  if (gate("Build " + binding, gamma, "build", file, built)) {
    checkSnapshot(path.join(current, binding), built);
  }
  for (const extension of [".cfg", ".tla"]) {
    checkSnapshot(path.join(current, "tla", name + extension), path.join(dest, name + extension));
  }
}

// The historical fixture and its only import are shared with the experiment.
// Pin their released bytes so a changed dependency cannot silently appear on
// both sides of a compatibility comparison in a shallow CI checkout.
function compatibility() {
  const base = "04-bench/exp4-payments/";
  const previous = base + "payout.gamma", candidate = base + "payout-v2.gamma";
  const release = "2d1479ea7eae37e36ae96ab4642d4f1085cbfbe9";
  const expected = {
    "payout.gamma": "8a11174f5fb42238b58600251d36645ef8c9e50b48452a7cef187f8286dafb03",
    "protocol.gamma": "211fb80060ed833ce4ab6ce087f92a50cef8e17b21fc8129e939d1856bda96cf",
  };
  const hashes = {};
  for (const [file, hash] of Object.entries(expected)) {
    const actual = createHash("sha256").update(readFileSync(base + file)).digest("hex");
    hashes[file] = actual;
    results.push({ name: "Released input " + file, ok: actual === hash });
    if (actual !== hash) annotate(base + file, 1, "Fixture differs from release " + release);
  }
  const run = spawnSync(gamma, ["compat", previous, candidate, "--json"], { encoding: "utf8" });
  if (run.error) throw run.error;
  const report = JSON.parse(run.stdout);
  const ok = run.status === 0 && report.status === "compatible" && report.diagnostics.length === 0;
  writeFileSync(path.join(out, "compatibility.json"), JSON.stringify({ release, expected, hashes, report }, null, 2) + "\n");
  results.push({ name: "Payout release compatibility", ok });
  for (const d of report.diagnostics) annotate(d.file, d.line, d.code + " " + d.message);
}

// Keep required witnesses outside the generator. A passing report for a
// subset of the controls cannot replace the complete composition check.
function composition() {
  const dest = path.join(out, "payments");
  const required = {
    "replay-A": "replayed", "replay-B": "replayed", "reverse-queue": "rejected-at-flush",
    reference: "bounded", "preserve-amount": "bounded", "forget-head": "Ownership",
    "wrong-net": "Arguments", "skip-posting": "Reply", "expose-posted": "Views",
    "wrong-wait": "UpgradePreserves", "absent-ack": "Admits", "no-verifier": "Reply",
    "no-progress-assumption": "Completes",
  };
  if (!gate("Combined payout and Writer", process.execPath, "04-bench/exp4-payments/verify-composition.ts",
      "--out", dest)) return;
  const report = JSON.parse(readFileSync(path.join(dest, "report.json"), "utf8"));
  for (const [control, claim] of Object.entries(required)) {
    const evidence = report.results.find(entry => entry.control === control);
    const ok = report.ok === true && evidence?.ok === true && evidence?.actual === claim && evidence.states > 0 &&
      (claim === "bounded" || (claim === "replayed" && evidence.commits === 12) ||
       (claim === "rejected-at-flush" && evidence.trace.length > 0 && evidence.commits === 12) ||
       (evidence.trace.length > 0 &&
        report.properties.includes((claim === "Completes" ? "PROPERTY " : "INVARIANT ") + claim)));
    results.push({ name: "Payments " + control + " (" + claim + ")", ok, states: evidence?.states });
    if (!ok) annotate("04-bench/exp4-payments/verify-composition.ts", 1,
      "Missing required evidence for " + control + " (" + claim + ")");
  }
}

try {
  if (gate("Compiler", "npm", "run", "build:compiler")) {
    compatibility();
    for (const program of programs) verify(program);
    composition();
    gate("TypeScript", "npm", "run", "check:ts");
    gate("Static and runtime tests", "npm", "test");
    gate("Process recovery", "npm", "run", "test:app");
    gate("Source diagnostics", process.execPath, "--test", "04-bench/verify-cli.test.mjs");
    gate("TLC mutations and trace replay", "npm", "run", "verify:tla");
  }
} catch (e) {
  results.push({ name: "Verification infrastructure", ok: false });
  console.error(e);
} finally {
  const ok = results.every(r => r.ok);
  writeFileSync(path.join(out, "summary.json"), JSON.stringify({ ok, results }, null, 2) + "\n");
  const summary = ["## Gamma verification", "", ...results.map(r => "- " + (r.ok ? "PASS" : "FAIL") + "  " + r.name + (r.states ? " (" + r.states + " states explored)" : ""))].join("\n") + "\n";
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
  console.log("\n" + summary + "\nEvidence in " + out);
  if (!ok) process.exitCode = 1;
}
