import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { same } from "./model/load.mjs";
import { Unsupported } from "./model/recovery.mjs";
import { experiment } from "./model/recovery-search.mjs";

const [compiler, file, ...args] = process.argv.slice(2);
const report = {
  schema: 1, file, status: "invalid",
  limits: [
    "Generated arguments, caller events and replies. No live service. Existing protocol checks stay on.",
    "One caller and recovery owner. SIGKILL tests process failure. Power loss is outside this test.",
    "Bounded samples merge similar frames. At most two values per reply tag, one sibling varied at a time.",
    "No new caller input after reboot. Caller redelivery uses the original event ID.",
    "The clock starts at zero and can jump to a timer. No network timing, concurrent owners or proof of progress.",
  ],
};
let out;
try {
  const { values } = parseArgs({ args, options: { json: { type: "boolean" }, out: { type: "string" }, peer: { type: "string" } } });
  if (values.out !== undefined) { mkdirSync(values.out); out = values.out; }
  await experiment(compiler, file, report, values.peer);
  report.status = "sampled";
} catch (error) {
  report.message = error.message;
  if (error instanceof Unsupported) report.status = "unsupported";
  else if (report.program) report.status = "failed";
  process.exitCode = 1;
}

function showOutcome(outcome) {
  const entries = Object.values(outcome.views);
  if (entries.length) return JSON.stringify(entries.length === 1 ? entries[0] : outcome.views);
  return withValue(outcome.state.tag, outcome.state.value);
}
const withValue = (name, value) => value === undefined ? name : name + "(" + JSON.stringify(value) + ")";

// Nested dispatch records the caller before its enclosing Writer step.
// Show that one commit in cause-first order without printing the same
// receipt twice. Raw committed trace order remains in report.json.
function events(trace) {
  const result = [];
  for (const step of trace) {
    if (!step.event) continue;
    if (step.event === report.local?.reply) continue;
    const label = step.phase === "Init" && step.machine ? step.machine + " started" : withValue(step.event, step.answer);
    result.push({ label, line: step.line, machine: step.machine });
    if (step.localReply) result.push({ label: step.localReply });
  }
  return result;
}

const moments = {
  created: "after creation", "before-input-commit": "during input commit", "input-committed": "after input commit",
  "read-in-flight": "during a read", "before-write": "before a recipient commit",
  "after-write": "after a recipient commit", "pump-committed": "after delivery",
  "before-assignment": "during Writer assignment", assigned: "after Writer assignment",
  "before-local-commit": "during the local reply", "local-committed": "after the local reply",
};

function describe() {
  const { cases, crashes, redeliveries, programRepeats } = report;
  console.log(" ", crashes, "process kills. Durable rows matched after every restart.",
    redeliveries, "duplicate or stale deliveries ignored.");
  const cuts = name => cases.filter(c => c.cut === name);
  if (report.local) {
    const { task, writer, operation, selection } = report.local;
    console.log("  Local call", operation, "·", task.program, "v" + task.version, "→", writer.program, "v" + writer.version);
    console.log("   ", task.file, "+", writer.file, "·", selection);
    for (const row of cuts("assigned")) {
      console.log("   ", row.state, "→", row.saved.local.at(-1).writer.state.tag,
        "· rollback and retry reproduced the same assignment");
    }
    for (const row of cuts("before-local-commit")) {
      console.log("   ", row.kind, "· lost the Writer change before commit, caller remained in", row.saved.state.tag);
    }
    for (const row of cuts("local-committed")) {
      console.log("   ", row.kind, "· Writer and caller committed together →", showOutcome(row.saved), "· duplicate ignored");
    }
  }
  for (const c of cuts("created")) {
    console.log("  After creation", JSON.stringify(c.args), "→", c.saved.state.tag,
      "· pending", c.saved.work.map(w => w.kind).join(", ") || "none",
      ...c.saved.timers.map(t => "· " + t.name + " due at " + t.dueAtMs + " ms"));
  }
  for (const c of cuts("input-committed")) {
    const before = cuts("before-input-commit").find(other => other.state === c.state && other.kind === c.kind);
    console.log(" ", c.state, "·", c.kind, "→", c.saved.state.tag,
      before ? "· accepted once after rollback, ignored after commit" : "· ignored after commit");
  }
  const settled = cuts("pump-committed").flatMap(c => c.recovery.checks.map(v => v.event.kind));
  if (settled.length) console.log("  Already committed, ignored on replay ·", [...new Set(settled)].join(", "));
  for (const c of cuts("read-in-flight")) {
    const gen = c.recovery.checks[0]?.activeGeneration;
    console.log(" ", c.state, "·", c.kind, "·", gen
      ? "read retried at generation " + gen + ", stale reply ignored" : "stale reply ignored");
  }
  for (const c of cuts("after-write")) {
    const before = cuts("before-write").find(other => other.state === c.state && other.kind === c.kind);
    const { ordinary, idempotent } = c.recovery.transportCopy;
    console.log(" ", c.state, "·", c.kind, JSON.stringify(c.interrupted.payload));
    if (before?.machineDigest === c.machineDigest)
      console.log("    Same Gamma rows before and after the recipient recorded the write.");
    const shown = new Set(), ends = c.recovery.outcomes.filter(o => ["terminal", "waiting"].includes(o.reason));
    for (const outcome of ends.length ? ends : c.recovery.outcomes.slice(0, 1)) {
      const answer = showOutcome(outcome);
      if (shown.has(answer) || shown.size >= 3) continue;
      shown.add(answer);
      console.log("   ", ...events(outcome.trace).map(s => s.label + " →"), answer,
        ...(ends.length ? [] : ["(sample stopped here)"]));
    }
    console.log("    One extra transport copy →", ordinary, "ordinary records,", idempotent, "with exact deduplication.");
  }
  if (!programRepeats.length && cuts("after-write").length) console.log("  No repeated write by the program after restart in these samples.");
  for (const { operation, caseIndex, outcomeIndex, stepIndex } of programRepeats) {
    const row = cases[caseIndex], outcome = row.recovery.outcomes[outcomeIndex];
    const step = outcome.trace[stepIndex];
    const counts = outcome.writes.find(w => w.kind === operation && same(w.payload, step.payload));
    const path = events(outcome.trace.slice(0, stepIndex));
    console.log("  Program repeated", operation, JSON.stringify(step.payload));
    console.log("    Crash", moments[row.cut], "at", row.kind, "→",
      ...path.map(s => s.label + (s.line ? " (" + (s.machine ? s.machine + " " : "") + "line " + s.line + ")" : "") + " →"),
      "send", operation, "again");
    console.log("   ", counts.ordinary, "ordinary records,", counts.idempotent, "with exact deduplication.");
  }
}
if (report.local) {
  report.limits.push(
    "One caller per Writer batch. No concurrent caller, second batch member or independent Writer inputs.",
    "Sample verifier accepts the unmodified response to a single Writer request containing the queued subject.",
    "This checks the local handoff only. It cannot establish that a service has authority or recorded the claimed outcome.",
  );
}
if (report.cases?.some(c => c.interrupted)) {
  if (report.cases.some(c => c.interrupted?.kind.split(".").length === 3))
    report.limits.push("Named lanes select reply handlers. Recipient counts combine all lanes of each method.");
  report.limits.push(
    "Ordinary recipients record every write. Exact deduplication stores one row per operation and payload.",
    "Replies are hypothetical and independent of the records. A repeated write may be intentional.",
  );
}
const data = JSON.stringify(report, null, 2);
if (out) writeFileSync(join(out, "report.json"), data + "\n", { flag: "wx" });
if (args.includes("--json")) console.log(data);
else {
  console.log(report.status.toUpperCase(), "recovery for", report.program ?? file);
  if (report.message) console.log(" ", report.message);
  if (report.status === "sampled") describe();
  for (const gap of report.gaps ?? []) console.log("  Gap ·", gap);
  for (const limit of report.limits) console.log(" ", limit);
}
