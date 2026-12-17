import { printRetiredWrites } from "./retired-writes.mjs";
import { printDelayed } from "./delayed-write.mjs";
import { same } from "./load.mjs";

function showOutcome(outcome) {
  const entries = Object.values(outcome.views);
  if (entries.length) return JSON.stringify(entries.length === 1 ? entries[0] : outcome.views);
  return withValue(outcome.state.tag, outcome.state.value);
}
const withValue = (name, value) => value === undefined ? name : name + "(" + JSON.stringify(value) + ")";

// Nested dispatch records the caller before its enclosing Writer step.
// Show that one commit in cause-first order without printing the same
// receipt twice. Raw committed trace order remains in report.json.
function events(report, trace) {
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

function printRepeated(report, limit = Infinity) {
  const clip = s => Number.isFinite(limit) && s.length > 120 ? s.slice(0, 119) + "…" : s;
  for (const { operation, caseIndex, outcomeIndex, stepIndex } of report.programRepeats.slice(0, limit)) {
    const row = report.cases[caseIndex], outcome = row.recovery.outcomes[outcomeIndex];
    const step = outcome.trace[stepIndex];
    const counts = outcome.writes.find(w => w.kind === operation && same(w.payload, step.payload));
    const path = events(report, outcome.trace.slice(0, stepIndex));
    console.log("  Program repeated", operation, clip(JSON.stringify(step.payload)));
    console.log("    Crash", moments[row.cut], "at", row.kind, "→",
      ...path.map(s => clip(s.label) + (s.line ? " (" + (s.machine ? s.machine + " " : "") + "line " + s.line + ")" : "") + " →"),
      "send", operation, "again");
    console.log("   ", counts.ordinary, "ordinary records,", counts.idempotent, "with exact deduplication.");
  }
  const more = report.programRepeats.length - limit;
  if (more > 0) console.log("   ", more, more === 1 ? "more method in --json" : "more methods in --json");
}

function printBodies(r) {
  if (r?.status !== "sampled") return;
  const seen = Object.entries(r.observations).filter(([,v]) => v.before + v.after > 0).map(([k]) => k);
  console.log("  Whole request bodies matched in", r.comparisons, "sample comparisons at", seen.join(", ") + ".");
}

function printDispatch(r) {
  if (r?.status !== "sampled") return;
  const routes = n => n + (n === 1 ? " route" : " routes");
  console.log("  Timeout and cutoff settings matched generated commands in SQLite on", routes(r.outbox.length),
    "and at simulated adapters on", routes(r.adapter.length) + ".");
}

function printExtra(report) {
  const pairs=report.cases.filter(c=>c.fromFifo!==undefined);
  if (pairs.length) {
    const trials=pairs.flatMap(c=>c.recovery.outcomes);
    const changed=trials.filter(o=>!o.fifo.sameAnswer).length;
    console.log("  Interrupted",pairs.length,pairs.length===1?"read":"reads","with two callers buffered.",
      "After retry,",trials.length,trials.length===1?"commit matched":"commits matched",
      "uninterrupted runs, including caller order, alarms and requests.");
    if (changed) {
      const c=pairs.find(c=>c.recovery.outcomes.some(o=>!o.fifo.sameAnswer));
      const [first,other]=c.recovery.outcomes;
      const inputs=c.prefix.filter(t=>t.input).map(t=>t.input.kind);
      const state=o=>o.state.tag+(o.buffered?" ("+o.buffered+" still buffered)":"");
      console.log("   ",changed,changed===1?"retry used":"retries used","a different answer. Stale replies were ignored.");
      console.log("   ",inputs.join(" → "),"during",c.kind,"· same answer →",state(first),
        "· different answer →",state(other));
    }
  }
  const shown = new Set();
  for (const {caseIndex,operation} of report.discovery?.callerPaths?.added ?? []) {
    if (shown.has(operation)) continue;
    shown.add(operation);
    const inputs = report.cases[caseIndex].prefix.filter(t=>t.input).map(({input})=>input.kind);
    console.log("  Extra caller inputs ·",inputs.join(" → "),"→ interrupted",operation+".");
  }
  const added = report.discovery?.replyPaths?.added;
  if (!added?.length) return;
  const sent = added.filter(x=>x.cut.endsWith("-write") || x.cut==="read-in-flight");
  console.log("  Earlier replies reached",added.length,added.length===1 ? "extra crash point." : "extra crash points.",
    "Interrupted", [...new Set(sent.map(x=>x.operation))].join(", ") + ".");
  const clip = s => s.length > 135 ? s.slice(0,134) + "…" : s;
  for (const {operation,atMs,safeUntilMs,results} of report.discovery.replyPaths.timed ?? []) {
    if (!results.length) continue;
    const first = report.cases[results[0].caseIndex];
    console.log(" ",first.kind,"handed off",operation,"at",atMs,"ms · cutoff",safeUntilMs,"ms.");
    for (const {caseIndex,changed,caller} of results) {
      const {saved,prefix} = report.cases[caseIndex];
      const call = prefix.find(t=>t.send===operation);
      const settled = saved.settled.some(s=>s.attemptId===call.attemptId && s.claimGen===call.claimGen);
      const what = caller ? caller+" before reply ·" : changed ? "Changed "+changed+" only ·" : "Simulated";
      console.log("   ",what,clip(withValue(call.reply.tag,call.reply.value)),"→",clip(showOutcome(saved)),
        ...(settled ? [] : ["(reply ignored)"]));
    }
  }
}

// A comparison within one cold image. Group by the actual state and
// view, keeping an empty string distinct from a second nonempty example.
function printReceipts(report) {
  const view = o => {
    if (Object.keys(o.views).length) return o.state.tag + " " + showOutcome(o);
    return o.reason === "terminal" ? showOutcome(o) : o.state.tag;
  };
  const clip = s => s.length > 135 ? s.slice(0,134) + "…" : s;
  let shown = 0;
  for (const c of report.cases) {
    const [first,...edits] = c.recovery.outcomes.filter(o=>o.receipt);
    if (!first) continue;
    if (shown++ >= 2) break;
    const r = first.receipt;
    const reply = o => o.trace.find(t=>t.send===r.read && t.attemptId===r.lookupAttempt).reply;
    const free = o => r.free + "=" + JSON.stringify(reply(o).value[r.free]);
    console.log("  After", r.loss, "we simulated", r.read + "::" + reply(first).tag,
      "on attempt", r.lookupAttempt, "generation", r.claimGen + ".");
    console.log("    Copied", r.argument, "into", r.slot, "with", free(first), "→", clip(view(first)));
    for (const [result,group] of [...Map.groupBy(edits,view)].slice(0,3)) {
      const labels = group.map(o=>o.receipt.changed[0]===r.free ? free(o) : o.receipt.changed.join("."));
      console.log("    Changed one field at a time ·", clip(labels.join(", ")), "→", clip(result));
    }
  }
  if (shown) console.log("  These hypothetical answers are independent of the simulated recipient log.");
}

export function describeRecovery(report) {
  const { cases, crashes, redeliveries, programRepeats } = report;
  console.log(" ", crashes, "process kills. Durable rows matched after every restart.",
    redeliveries, "duplicate or stale deliveries ignored.");
  printExtra(report);
  printDispatch(report.dispatchMetadata);
  printBodies(report.bodies);
  printRetiredWrites(report);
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
  if (settled.length) console.log(report.discovery?.replyPaths?.timed ? "  Ignored on replay ·" :
    "  Already committed, ignored on replay ·", [...new Set(settled)].join(", "));
  for (const c of cuts("read-in-flight")) {
    if (c.fromFifo!==undefined) continue;
    const gen = c.recovery.checks[0]?.activeGeneration;
    console.log(" ", c.state, "·", c.kind, "·", gen
      ? "read retried at generation " + gen + ", stale reply ignored" : "stale reply ignored");
  }
  for (const c of cuts("after-write")) {
    const before = cuts("before-write").find(other => other.state === c.state && other.kind === c.kind &&
      other.interrupted.attemptId === c.interrupted.attemptId && other.instanceId === c.instanceId);
    const { ordinary, idempotent } = c.recovery.transportCopy;
    console.log(" ", c.state, "·", c.kind, JSON.stringify(c.interrupted.payload));
    if (before?.machineDigest === c.machineDigest)
      console.log("    Same Gamma rows before and after the recipient recorded the write.");
    const shown = new Set(), ends = c.recovery.outcomes.filter(o => !o.receipt && ["terminal", "waiting"].includes(o.reason));
    for (const outcome of ends.length ? ends : c.recovery.outcomes.slice(0, 1)) {
      const answer = showOutcome(outcome);
      if (shown.has(answer) || shown.size >= 3) continue;
      shown.add(answer);
      console.log("   ", ...events(report, outcome.trace).map(s => s.label + " →"), answer,
        ...(ends.length ? [] : ["(sample stopped here)"]));
    }
    console.log("    One extra transport copy →", ordinary, "ordinary records,", idempotent, "with exact deduplication.");
  }
  if (!programRepeats.length && cuts("after-write").length) console.log("  No repeated write by the program after restart in these samples.");
  printRepeated(report);
  printDelayed(report, 3);
  printReceipts(report);
}

// Keep one short execution at the point of uncertainty. Repeating a
// program request and copying traffic in the adapter are separate tests.
export function recoverySummary(p, followedByRead = []) {
  if (p.status !== "sampled") {
    console.log("  Recovery", p.status + ".", p.message ?? "");
    return;
  }
  const clip = s => s.length > 135 ? s.slice(0, 134) + "…" : s;
  console.log("  Recovery sampled", p.crashes, "process kills,", p.redeliveries, "duplicate or stale deliveries ignored.");
  printExtra(p);
  printDispatch(p.dispatchMetadata);
  printBodies(p.bodies);
  printRetiredWrites(p);
  if (p.programRepeats.length) {
    const where = p.programRepeats.length > 2 ? " in --json" : "";
    console.log("  Repeated writes after restart on", p.programRepeats.map(r => r.operation).join(", ") +
      ". One example per method" + where + ".");
  } else console.log("  No repeated write by the program in these samples.");
  // Prioritize the write whose uncertain outcome prompts a read.
  const priority = r => followedByRead.includes(r.operation) ? 0 : 1;
  const programRepeats = p.programRepeats.toSorted((a,b) => priority(a) - priority(b));
  printRepeated({ ...p, programRepeats }, 2);
  printDelayed(p, 1);
  printReceipts(p);
  console.log("  One recovery owner. Replies and recipients are simulated.");
  const row = p.cases.find(c => c.cut === "after-write");
  if (row && !p.programRepeats.length) {
    const outcome = row.recovery.outcomes.find(o => o.reason === "terminal") ?? row.recovery.outcomes[0];
    console.log("  Killed after the recipient recorded", row.kind, clip(JSON.stringify(row.interrupted.payload)),
      "at", row.saved.nowMs, "ms.");
    if (outcome) {
      const steps = outcome.trace.flatMap(t => t.send ? [t.send + " " + JSON.stringify(t.payload)]
        : t.event ? [withValue(t.event, t.answer)] : []);
      const shown = steps.length > 5 ? [...steps.slice(0, 3), "…", ...steps.slice(-2)] : steps;
      console.log("    After restart", shown.map(clip).join(" → "), "→", clip(showOutcome(outcome)),
        outcome.reason === "terminal" ? "(finished)" : "(sample stopped here)");
    }
    const { ordinary, idempotent } = row.recovery.transportCopy;
    console.log("    Giving the recipient one extra copy produced", ordinary, "ordinary records,", idempotent, "with exact deduplication.");
  }
  for (const gap of p.gaps.slice(0, 2)) console.log("  Recovery gap ·", clip(gap));
  if (p.gaps.length > 2) console.log(" ", p.gaps.length - 2, "more recovery gaps in --json");
}
