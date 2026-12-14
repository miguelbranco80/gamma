// Independent expectations for the worker experiment. Check the archived
// claims, graphs, replay and exact theorem even when both scripts exited 0.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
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

export function workerEvidence(dir) {
  const template = join(model, "Managed.tla.in");
  assert.equal(hash(template), "176b136bf083b6137f5f26aaa49685f7899d064f5baff8467e9da0e7c7a4c1ff");
  const rows = JSON.parse(text(join(dir, "results.json")));
  assert.equal(rows.length, checks.length + Object.keys(examples).length);
  let snapshots = 0, deliveries = 0;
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
  return { workerModels: Object.keys(examples).length, snapshots, deliveries, controls: checks.length };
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
  return { schedule: report.theorem, witnesses: Object.keys(exceptions).length };
}
