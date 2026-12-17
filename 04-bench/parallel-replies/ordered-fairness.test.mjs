// node --test 04-bench/parallel-replies/ordered-fairness.test.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { runTlc, tlcSummary } from "../../compiler/tlc.mjs";

const root = resolve(import.meta.dirname, "../..");
const gamma = join(root, "compiler/bin/gamma");
const jar = resolve(process.env.TLC_JAR ?? join(root, "tools/tla2tools.jar"));
const replies = ["Success", "TimedOut", "UncertainCrash"];
const done = ["Done", 0];
const send = n => "send A.issue(timeout: 1s) ".repeat(n);

// Each row holds the three reply decisions in declaration order. All
// attempts have identical bodies and deadlines, including replacements.
function program(width, table) {
  const states = Object.keys(table);
  const handlers = states.map(tag => {
    const body = table[tag].map((step, i) => {
      const event = "A.issue::" + replies[i];
      if (step === "ignore") return "    ignore " + event;
      const action = Array.isArray(step) ? send(step[1]) + "enter " + step[0]
        : (step === "retry" ? send(1) : "") + "stay " + tag;
      return "    on " + event + " => { " + action + " }";
    });
    return "  state " + tag + " {\n" + body.join("\n") + "\n  }";
  });
  return `module Repeated
version 1
external A { send issue(timeout: Duration) -> ${replies.join(" | ")} }
states v1 { ${states.join(" ")} terminal Done }
machine Repeated uses A {
  init() => { ${send(width)}enter ${states[0]} }
${handlers.join("\n")}
}
`;
}

// This oracle reads only the handwritten decisions. A reachable stay
// without a replacement can repeat until empty. So can an ignore.
// Otherwise every nonterminal edge issues a positive number of writes.
// Slot 1 can execute every edge, so every cycle has a fair realization.
function expected(width, table) {
  const first = Object.keys(table)[0], reached = new Set([first]);
  const peak = new Map([[first, width]]);
  for (const tag of reached) {
    for (const step of table[tag]) {
      if (step === "retry") continue;
      if (!Array.isArray(step)) return { deadlock: true };
      const [to, n] = step;
      if (to === "Done") continue;
      if (!n) return { deadlock: true };
      reached.add(to);
      peak.set(to, Math.max(n, peak.get(to) ?? 0));
    }
  }
  // A path with more active visits than reachable tags contains a cycle.
  function longest(tag, left) {
    if (tag === "Done") return 0;
    if (!left) return Infinity;
    return Math.max(...table[tag].map(step =>
      step === "retry" ? Infinity : step[1] + longest(step[0], left - 1)));
  }
  const total = width + longest(first, reached.size);
  const weights = { Init: width };
  for (const [tag, n] of peak) {
    for (const [i, step] of table[tag].entries()) {
      const issued = step === "retry" ? 1 : step[1];
      if (!issued) continue;
      for (let pos = 1; pos <= n; pos++)
        weights[`Step_${tag}_A_issue__${replies[i]}__Slot${pos}`] = issued;
    }
  }
  return { peak: Math.max(...peak.values()), weights, total };
}

function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), "ordered-fairness-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function verify(t, width, table) {
  const cwd = scratch(t), want = expected(width, table);
  writeFileSync(join(cwd, "app.gamma"), program(width, table));
  const run = spawnSync(gamma, ["verify", "app.gamma", "--automatic", "--json", "--out", "model"],
    { cwd, env: { ...process.env, TLC_JAR: jar }, encoding: "utf8", timeout: 90000 });
  assert.ifError(run.error);
  assert.equal(run.status, want.deadlock ? 1 : 0, run.stderr + run.stdout.slice(0, 600));
  const r = JSON.parse(run.stdout);
  if (want.deadlock) {
    assert.equal(r.status, "counterexample");
    assert.ok(r.diagnostics.some(d => d.code === "E0807" && d.message.includes("Deadlock")));
    assert.ok(r.trace.slice(1).every(s => Number.isInteger(s.batchPosition)));
    return;
  }
  assert.equal(r.status, "analyzed");
  const a = r.automatic, ends = Number.isFinite(want.total);
  assert.equal(a.orderedWrites.allFairRunsTerminate, ends);
  assert.equal(a.fairActiveLoop === null, ends);
  assert.equal(a.operations[0].sameAttemptForever, null);
  assert.equal(a.operations[0].maxPending, want.peak);
  assert.equal(a.requests[0].maxSends, ends ? want.total : null);
  assert.deepEqual(a.requests[0].issueCounts, want.weights);
  if (!ends) {
    const { trace, cycleStart } = a.fairActiveLoop;
    assert.ok(trace.slice(cycleStart + 1).some((step, i) => {
      const from = trace[cycleStart + i].state;
      const reply = replies.indexOf(step.event.split("::")[1]);
      return step.batchPosition === 1 || Array.isArray(table[from][reply]);
    }), "loop never settles or cancels its oldest attempt");
  }
  const read = ext => readFileSync(join(cwd, "model", "Repeated." + ext), "utf8");
  return { tla: read("tla"), cfg: read("cfg") };
}

// Run each property alone, with only a named change to the fairness
// clause. A parse failure or an incomplete check cannot count as a loop.
function probe(t, { tla, cfg }, property, holds, edit) {
  const cwd = scratch(t);
  const model = tla.replace(/Fairness ==\n(.+)\n\nSpec ==/, (_, group) => {
    const next = edit ? edit(group) : group;
    return "Fairness ==\n" + next + "\n\nSpec ==";
  }).replace(/====\s*$/, "Probe == " + property + "\n====\n");
  if (edit) assert.notEqual(model.split("Spec ==")[0], tla.split("Spec ==")[0], "fairness mutation missed");
  writeFileSync(join(cwd, "Repeated.tla"), model);
  writeFileSync(join(cwd, "Repeated.cfg"), cfg + "PROPERTY Probe\n");
  const run = runTlc(["-XX:+UseParallelGC", "-Xmx512m", "-cp", jar, "tlc2.TLC",
    "-workers", "1", "-fp", "0", "-seed", "1", "-cleanup", "Repeated"],
    { cwd, encoding: "utf8", timeout: 60000 });
  assert.ifError(run.error);
  const log = run.stdout + run.stderr, { states, success } = tlcSummary(log, run.status);
  assert.ok(states > 0 && /^Finished checking temporal properties/m.test(log), log.slice(-1200));
  if (holds) assert.ok(success, log.slice(-1200));
  else {
    assert.ok(run.status > 0 && !success);
    assert.match(log, /^Error: Temporal (?:property Probe was|properties were) violated\.$/m);
    assert.match(log, /^Back to state \d+/m);
  }
}

test("identical younger replacements cannot count as service for the oldest", t => {
  const m = verify(t, 2, { Pair: [done, "retry", "retry"] });
  const head = "Step_Pair_A_issue__TimedOut__Slot1";
  const younger = "Step_Pair_A_issue__TimedOut__Slot2";
  const service = `BatchTerminal \\/ ([]<> (batchAction \\in {"${head}", "Step_Pair_A_issue__UncertainCrash__Slot1"}) /\\ []<> (retryTurns = {}) /\\ []<> (retryTurns # {}))`;
  probe(t, m, service, true);
  probe(t, m, `BatchTerminal \\/ []<> (batchAction # "${head}")`, false);
  probe(t, m, `BatchTerminal \\/ []<> (batchAction # "${younger}")`, true);
  const weaker = group => group.replace("WF_vars(", "WF_vars(" + younger + " \\/ ");
  probe(t, m, service, false, weaker);
  probe(t, m, "BatchTerminal", false, weaker);
});

test("a fourth-slot reply can repeatedly cancel the head on same-state entry", t => {
  const m = verify(t, 4, { Waiting: [["Waiting", 4], done, done] });
  const last = "Step_Waiting_A_issue__Success__Slot4";
  const someOtherReply = `BatchTerminal \\/ []<> (batchAction # "${last}")`;
  probe(t, m, someOtherReply, false);
  const stronger = group => group.replace(" \\/ " + last, "");
  probe(t, m, someOtherReply, true, stronger);
  probe(t, m, "BatchTerminal", false, stronger);
});

test("a finite control graph can issue fifteen writes with four live slots", t => {
  verify(t, 4, {
    First: [["Next", 1], ["Second", 4], done],
    Second: [["Next", 3], done, ["Last", 4]],
    Next: [["Last", 4], ["Last", 2], ["Last", 3]],
    Last: [done, done, done],
    Unused: ["ignore", "drop", ["Unused", 4]],
  });
});

test("a cycle across two tags can reset the queue to different lengths", t => {
  verify(t, 2, { Small: [["Wide", 4], ["Wide", 1], done], Wide: [["Small", 2], done, ["Small", 1]] });
});

test("reachable zero-send stays, ignores and empty entries are deadlocks", t => {
  verify(t, 3, { Start: [done, "drop", "retry"] });
  verify(t, 4, { Start: [["Later", 3], done, done], Later: [done, "retry", "ignore"] });
  verify(t, 2, { Start: [["Later", 0], done, done], Later: [done, done, done] });
});
