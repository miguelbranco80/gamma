// Require a specific verdict (and a real trace where applicable) for each
// control. Parse errors, missing tools and timeouts cannot kill a mutant.
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import assert from "node:assert/strict";
import { check } from "../compiler/bin/model/check.mjs";

const gamma = join(import.meta.dirname, "../compiler/bin/gamma");
const { values } = parseArgs({ options: { out: { type: "string" } } });
const out = values.out ? resolve(values.out) : mkdtempSync(join(tmpdir(), "gamma-pair-controls-"));
if (values.out) mkdirSync(out);
const scratch = mkdtempSync(join(tmpdir(), "gamma-pair-inputs-"));
const read = file => readFileSync(file, "utf8");
const results = [];

function replace(file, before, after) {
  const source = read(file);
  assert.equal(source.split(before).length, 2, "Edit did not apply exactly once: " + before);
  writeFileSync(file, source.replace(before, () => after));
}

function run(name, publisher, file, edit, status, finding, extra = []) {
  const source = join(import.meta.dirname, publisher ? "exp5-publish" : "exp4-payments");
  const task = publisher ? "publish.gamma" : "payout-v2.gamma";
  const worker = publisher ? "indexer.gamma" : "writer.gamma";
  const dir = join(scratch, name), dest = join(out, name);
  mkdirSync(dir);
  for (const path of [task, worker, "protocol.gamma", "pair.json", "promises.json", "examples.json", "recipient.tla.in", "public.tla.in"]) {
    copyFileSync(join(source, path), join(dir, path));
  }
  if (edit) replace(join(dir, file), ...edit);
  const invoke = (where, args) => spawnSync(gamma,
    ["compose", task, "--writer", worker, "--model", "pair.json", "--json", "--out", where, ...args],
    { cwd: dir, encoding: "utf8", timeout: 120000 });
  let shared;
  if (["batch-as-key", "stale-update"].includes(name)) {
    const control = invoke(dest + "-shared", []);
    assert.ifError(control.error);
    assert.equal(control.status, 0, name + " should be invisible with a single worker: " + control.stdout);
    shared = JSON.parse(control.stdout);
    assert.equal(shared.status, "bounded");
    assert.ok(shared.tlc.states > 0);
  }
  const proc = invoke(dest, extra);
  assert.ifError(proc.error);
  assert.equal(proc.status, 1, name + " unexpectedly passed");
  const result = JSON.parse(proc.stdout);
  assert.deepEqual(JSON.parse(read(join(dest, "report.json"))), result);
  assert.equal(result.status, status, name + ": " + result.message);
  assert.match(result.message, finding, name);
  if (status === "counterexample") {
    assert.ok(result.tlc.states > 0 && result.trace.length > 0);
    assert.equal(result.replayedPrefix, result.trace.length, result.replayError);
  }
  if (name === "no-watch-progress" || name === "no-watch-progress-split") {
    assert.ok(result.trace.some(row => row.event === "Storage.watch::TimedOut"));
    assert.match(result.tlc.loop, /^[1-9][0-9]*$/);
  }
  if (shared) {
    assert.equal(result.deployment, "independent");
    assert.equal(shared.deployment, "shared");
    assert.deepEqual(result.inputs, shared.inputs);
    assert.deepEqual(result.properties, shared.properties);
    assert.deepEqual(result.progress, shared.progress);
    assert.deepEqual(JSON.parse(read(join(dest, "transitions.json"))),
      JSON.parse(read(join(dest + "-shared", "transitions.json"))));
    if (name === "batch-as-key") {
      const writes = result.trace.filter(s => s.event.startsWith("Storage.write::"));
      assert.equal(writes.length, 2);
      assert.notEqual(writes[0].caller, writes[1].caller);
      assert.equal(writes[1].event, "Storage.write::Submitted");
      assert.ok(result.trace.some(s => s.caller === writes[1].caller && s.event === "Storage.watch::TimedOut"));
    } else {
      const winner = result.trace.findIndex(s => s.event === "Repository.find::Known/won");
      assert.ok(winner >= 0);
      assert.ok(result.trace.slice(0, winner).some(s => s.event === "Repository.current::Head/empty" &&
        s.caller !== result.trace[winner].caller));
      assert.ok(result.trace.slice(winner + 1).some(s => s.event.startsWith("Repository.apply::") &&
        s.caller !== result.trace[winner].caller));
    }
  }
  if (status === "sample-mismatch") assert.ok(result.trace.length > 0);
  if (status === "unverified") assert.ok(result.tlc.states > 0 && !result.tlc.violated);
  const entry = { name, file, edit, status, message: result.message, steps: result.trace?.length ?? 0,
    sharedStates: shared?.tlc.states, replayed: result.replayedPrefix };
  results.push(entry);
  console.log("PASS", name, status, entry.message, entry.steps);
}

let ok = false;
try {
  run("wrong-head", false, "writer.gamma", ["Storage.watch(batch, next,", "Storage.watch(batch, s.head,"],
    "sample-mismatch", /queued_item/);
  run("wrong-channel", true, "indexer.gamma",
    ["Repository.apply(s.head, revision,", 'Repository.apply(s.head with { channel: "other" }, revision,'],
    "sample-mismatch", /write_queued/);
  for (const independent of [false, true]) {
    run("duplicate-ticket" + (independent ? "-independent" : ""), true, "examples.json",
      ['"scope": "B"', '"scope": "A"'], "invalid", /distinct scoped request/, independent ? ["--independent"] : []);
  }
  run("missing-property", true, "pair.json", null, "invalid", /Missing required check/, ["--require", "Unstated"]);
  run("lost-write", false, "recipient.tla.in",
    ['[] request = "Storage.write" ->', '[] event = "Storage.write::TimedOut" -> {w}\n      [] request = "Storage.write" ->'], "counterexample", /^Completes$/);
  run("false-winner", true, "recipient.tla.in",
    [String.raw`Allowed(i \in w.recorded /\ w.head = i,w)`, String.raw`Allowed(i \in w.recorded,w)`],
    "counterexample", /^OneWinner$/);
  // Remove just one environmental promise from each control.
  run("no-approval-progress", false, "pair.json", ['    ["Approvals.check::Granted", "Approvals.check::Denied"],', ""],
    "counterexample", /^Completes$/);
  run("no-lookup-progress", false, "pair.json", ['    ["Bank.lookup::Found"],', ""],
    "counterexample", /^Completes$/);
  for (const independent of [false, true]) {
    run("no-watch-progress" + (independent ? "-split" : ""), false, "pair.json",
      [',\n    ["Storage.watch::Confirmed"]', ""], "counterexample", /^Completes$/, independent ? ["--independent"] : []);
  }
  run("no-inspect-progress", true, "pair.json", ['    ["Objects.inspect::Present", "Objects.inspect::Absent"],', ""],
    "counterexample", /^Completes$/);
  run("no-head-progress", true, "pair.json", ['    ["Repository.current::Head/empty", "Repository.current::Head/peer"],', ""],
    "counterexample", /^Completes$/);
  run("no-find-progress", true, "pair.json",
    [',\n    ["Repository.find::Known/won", "Repository.find::Known/conflict", "Repository.find::Absent"]', ""],
    "counterexample", /^Completes$/);
  run("no-commit-progress", true, "pair.json", ['    ["Repository.apply::Stored"],', ""],
    "counterexample", /^Completes$/);
  run("no-present-object", true, "recipient.tla.in",
    ["CASE event =", 'CASE event = "Objects.inspect::Present" -> {}\n      [] event ='],
    "unverified", /^Missing reachable prefix Batch12$/);

  run("stale-update", true, "recipient.tla.in", ["THEN {}\n           ELSE IF event", "THEN {Record(InitialWorld,i)}\n           ELSE IF event"],
    "counterexample", /^PublishedHasRevision$/, ["--independent"]);
  run("batch-as-key", false, "recipient.tla.in",
    ["{Write(w,ids,batch)}", String.raw`IF batch \in w.batches THEN (IF event = "Storage.write::Submitted" THEN {w} ELSE {}) ELSE {Write(w,ids,batch)}`],
    "counterexample", /^Completes$/, ["--independent"]);

  // Change the coordination model, holding both applications fixed.
  const fixture = join(out, "false-winner");
  const dir = join(out, "reverse-queue");
  mkdirSync(dir);
  const file = join(dir, "Pair.tla");
  copyFileSync(join(fixture, "Pair.tla"), file);
  replace(file, String.raw`Allowed(i \in w.recorded,w)`, String.raw`Allowed(i \in w.recorded /\ w.head = i,w)`);
  const edit = ["active' = [active EXCEPT ![k] = waiting[k]]",
    "active' = [active EXCEPT ![k] = IF Len(waiting[k]) = 2 THEN <<waiting[k][2],waiting[k][1]>> ELSE waiting[k]]"];
  replace(file, ...edit);
  const checkResult = check(dir, "Pair", read(join(fixture, "Pair.cfg")));
  assert.equal(checkResult.violated, "Ownership");
  assert.equal(checkResult.trace.at(-1).event, "Flush");
  results.push({ name: "reverse-queue", file: "Pair.tla", edit, status: "counterexample", message: "Ownership",
    steps: checkResult.trace.length });
  console.log("PASS reverse-queue Ownership", checkResult.trace.length);
  ok = true;
} finally {
  writeFileSync(join(out, "report.json"), JSON.stringify({ ok, results }, null, 2) + "\n");
  rmSync(scratch, { recursive: true, force: true });
  console.log("Results in", out);
}
