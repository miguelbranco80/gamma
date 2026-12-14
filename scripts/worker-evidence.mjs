// Independent expectations for the worker experiment. Check the archived
// claims, graphs, replay and exact theorem even when both scripts exited 0.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { tlcSummary } from "../compiler/tlc.mjs";
import { declarations } from "../04-bench/exp7-pi/driver/model/observations.mjs";
import { forecasts, graph } from "../04-bench/exp7-pi/driver/model/graph.mjs";

const text = file => readFileSync(file, "utf8");
const hash = file => createHash("sha256").update(readFileSync(file)).digest("hex");
const model = "04-bench/exp7-pi/driver/model";
const examples = {
  Deadline: [92, 12, 12, ["Waiting"], ["late"]],
  Proposal: [232, 25, 27, ["Delaying", "Recording", "Looking"], []],
  Payout: [126, 12, 14, ["Paying", "Checking"], ["early", "receipt", "address"]],
  Parallel: [556, 62, 132, ["Waiting"], []],
};
const checks = [
  ["Deadline", "no-claim", "Live_settles", "bounded"],
  ["Deadline", "no-claim", "Covered", "invariant"],
  ["Proposal", "no-alarm", "Live_settles", "temporal"],
  ["Payout", "silent", "Settles", "temporal"],
  ["Payout", "fallback", "Settles", "bounded"],
  ["Payout", "no-restart", "Settles", "temporal"],
  ["Payout", "forever", "Settles", "temporal"],
  ["Payout", "early", "NoEarlyRecovery", "invariant"],
  ["Parallel", "batch", "Covered", "invariant"],
];

function claims(dir, rows, name, mode, invariants, properties, result) {
  const file = mode === "normal" ? mode : mode + "-" + (properties[0] ?? invariants.at(-1));
  const config = ["SPECIFICATION ManagedSpec", "CHECK_DEADLOCK FALSE", "CONSTANT Mode = " + JSON.stringify(mode),
    ...invariants.map(key => "INVARIANT " + key), ...properties.map(key => "PROPERTY " + key)];
  assert.equal(text(join(dir, name, file + ".cfg")).trim(), config.join("\n"));
  const matches = rows.filter(r => r.name === name && r.mode === mode && r.result === result);
  assert.equal(matches.length, 1, name + " " + file);
  const [row] = matches;
  assert.deepEqual(row.invariants, invariants);
  assert.deepEqual(row.properties, properties);
  assert.ok(Number.isSafeInteger(row.states) && row.states > 0);
  return row;
}

// Review the expected cooperation separately from the search. A failing
// stronger contract or a passing weaker one must cover every inferred row.
function cooperation(dir, row) {
  const group = ["Drive", "Notify", "Restart", "TimerDue", "Stabilize", "LeaseDue", "Reply"];
  const clock = ["Drive", "Notify", "Restart", "TimerDue", "Stabilize"];
  const calls = ["Drive", "Notify", "Restart", "Stabilize", "LeaseDue", "Reply"];
  const required = row.name === "Deadline" ? [clock, calls] : row.name === "Proposal" ? [group] : [calls];
  const file = key => join(dir, row.name, "cooperation", key);
  const report = JSON.parse(text(file("report.json")));
  assert.deepEqual([report.property, report.groups, report.minimal, row.minimal], ["Settles", group, required, required]);
  for (const module of ["Managed", row.name]) {
    assert.equal(hash(file(module + ".tla")), hash(join(dir, row.name, module + ".tla")));
  }
  const names = mask => group.filter((_, i) => mask & (1 << i));
  const contains = (set, sub) => sub.every(s => set.includes(s));
  const trials = new Map();
  for (const t of report.trials) {
    assert.ok(Number.isInteger(t.mask) && t.mask >= 0 && t.mask < 128 && !trials.has(t.mask));
    trials.set(t.mask, t);
    assert.deepEqual(t.keep, names(t.mask));
    const id = "Fair" + t.mask;
    const spec = text(file(id + ".tla"));
    assert.deepEqual([...spec.matchAll(/WF_allVars\((\w+)/g)].map(m => m[1]), t.keep);
    assert.equal(text(file(id + ".cfg")), 'SPECIFICATION Trial\nCHECK_DEADLOCK FALSE\nCONSTANT Mode = "normal"\nPROPERTY Settles\n');
    assert.ok(spec.includes("Start /\\ [][Run]_allVars"));
    const log = text(file(id + ".log"));
    const pass = required.some(set => contains(t.keep, set));
    assert.equal(t.result, pass ? "bounded" : "temporal");
    assert.equal(t.states, row.states);
    assert.equal(tlcSummary(log, 0).states, row.states);
    if (pass) assert.ok(tlcSummary(log, 0).success);
    else {
      assert.match(log, /Temporal (properties were|property Settles was) violated/);
      assert.match(log, /Stuttering|Back to state/i);
    }
  }
  assert.ok(trials.has(127) && group.every((_, i) => trials.has(127 ^ (1 << i))));
  let passing = 0;
  const maximal = [];
  for (let mask = 0; mask < 128; mask++) {
    const keep = names(mask);
    const pass = required.some(set => contains(keep, set));
    if (pass) passing++;
    else if (group.every(g => keep.includes(g) || required.some(set => contains([...keep, g], set)))) maximal.push(keep);
    assert.ok(report.trials.some(t => pass ? t.result === "bounded" && contains(keep, t.keep)
      : t.result === "temporal" && contains(t.keep, keep)), "missing trial for " + row.name + " " + keep);
  }
  assert.deepEqual([report.passing, report.failing], [passing, 128 - passing]);
  assert.deepEqual(report.maximal, maximal.sort((a, b) => a.length - b.length));
  return trials.size;
}

export function workerEvidence(dir) {
  const template = join(model, "Managed.tla.in");
  assert.equal(hash(template), "176b136bf083b6137f5f26aaa49685f7899d064f5baff8467e9da0e7c7a4c1ff");
  const rows = JSON.parse(text(join(dir, "results.json")));
  assert.equal(rows.length, checks.length + Object.keys(examples).length);
  let snapshots = 0, deliveries = 0, fairnessRuns = 0;
  for (const [name, [size, count, events, phases, edits]] of Object.entries(examples)) {
    const file = part => join(dir, name, part);
    const worker = text(file("Managed.tla"));
    const [head, tail] = text(template).replace("@APP@", name).split("@INTERFACE@");
    assert.ok(worker.startsWith(head) && worker.endsWith(tail));
    assert.equal(worker.match(/^ProgressFrom == .*$/m)?.[0], "ProgressFrom == {" + phases.map(s => JSON.stringify(s)).join(", ") + "}");
    const row = claims(dir, rows, name, "normal",
      ["Consistent", "NoEarlyRecovery", "Covered", ...(name === "Proposal" ? ["Inv_has_receipt"] : [])],
      ["Clears", "Settles", ...(["Deadline", "Proposal"].includes(name) ? ["Live_settles"] : [])], "bounded");
    assert.deepEqual([row.states, row.snapshots, row.deliveries, row.controls], [size, count, events, edits]);
    fairnessRuns += cooperation(dir, row);
    const { predictions, observed, controls } = JSON.parse(text(file("comparison.json")));
    assert.deepEqual(predictions, forecasts(graph(file("graph.dot"), size)), name + " graph projections");
    assert.deepEqual(observed, predictions.map(({ expected, ...rest }) => ({ ...rest, actual: expected })), name + " SQLite replay");
    const n = observed.reduce((acc, r) => acc + Object.keys(r.deliveries).length, 0);
    assert.deepEqual([observed.length, n, Object.keys(controls)], [count, events, edits]);
    snapshots += observed.length;
    deliveries += n;
    if (name === "Deadline") assert.deepEqual([controls.late.expected.label, controls.late.observed.label], ["Fire", "Claim"]);
    if (name === "Payout") {
      assert.deepEqual(controls.early.expected.events, []);
      assert.deepEqual(controls.early.observed.events, ["Bank.pay::UncertainCrash"]);
      assert.deepEqual([controls.receipt.expected.state, controls.receipt.observed.state], ["Paid", "NeedsReview"]);
      assert.deepEqual(controls.address, { snapshots: count, deliveries: events,
        expected: { id: "case-1", cents: 4200 }, observed: { id: "other", cents: 4200 } });
    }
  }
  for (const [name, mode, claim, result] of checks) {
    const inv = result === "invariant";
    claims(dir, rows, name, mode, inv ? ["Consistent", claim] : ["Consistent"], inv ? [] : [claim], result);
  }
  return { workerModels: Object.keys(examples).length, snapshots, deliveries, controls: checks.length, fairnessRuns };
}

const exceptions = {
  timer: [".fire", "(.due 30)"], lease: [".recover", "(.due 30)"], live: [".blocked", ".recover"],
  pending: [".send", ".blocked"], order: [".recover", ".fire"],
};

export function scheduleEvidence(dir) {
  const report = JSON.parse(text(join(dir, "report.json")));
  assert.equal(report.ruleHash, "78f5f1abfbf0a1eb607ce65275998f6fb98a48ef95443b165259b2cab7778e71");
  assert.equal(report.ruleHash, hash(join(model, "Schedule.lean.in")));
  assert.equal(report.sourceHash, hash("runtime/src/sqlite-store.ts"));
  function audit(folder, row, theorem) {
    const file = join(folder, "Schedule.lean");
    assert.equal(row.theorem, theorem);
    assert.equal(row.proofHash, hash(file));
    assert.ok(row.axioms.length && row.axioms.every(a => ["propext", "Classical.choice", "Quot.sound"].includes(a)));
    assert.equal(text(join(folder, "lean.log")).trim(), "'" + theorem + "' depends on axioms: [" + row.axioms.join(", ") + "]");
    return text(file);
  }
  const source = audit(dir, report, "schedule_sound");
  assert.ok(source.includes("theorem schedule_sound (rs : List Row) (t : Int) : sound rs t (choose t rs) := by"));
  assert.deepEqual(Object.keys(report.controls).sort(), Object.keys(exceptions).sort());
  for (const [name, answers] of Object.entries(exceptions)) {
    const row = report.controls[name];
    assert.deepEqual([row.baseline, row.observed], answers);
    assert.ok(audit(join(dir, name), row, "witness").includes("theorem witness : ¬sound ["));
  }
  const folder = join(dir, "observed");
  const table = join(folder, "observations.json");
  const statement = join(model, "Observations.lean.in");
  const observations = JSON.parse(text(table));
  const changed = observations.filter(s => s.original !== s.truncated);
  assert.equal(hash(statement), "cb31a7d19d4663fd037e099873c3f545d52b3ebd3cbeb550a04917d24e80865f");
  assert.equal(hash(table), "4def2176c48438c8ed70bd1de6c12ee90a8c443a24160346984c02d03110ab30");
  assert.equal(report.observed.inputHash, hash(table));
  assert.deepEqual([report.observed.count, report.observed.mismatches], [observations.length, changed.length]);
  const actual = audit(folder, report.observed, "sqlite_evidence");
  const evidence = text(statement).replace("-- @SAMPLES@", declarations(observations));
  assert.equal(actual, source.replace("#print axioms schedule_sound", evidence), "SQLite observations or theorem changed");
  assert.ok(actual.includes("theorem sqlite_evidence : certificates observed := certify observed"));
  return { schedule: report.theorem, witnesses: Object.keys(exceptions).length,
    samples: observations.length, truncated: changed.length };
}
