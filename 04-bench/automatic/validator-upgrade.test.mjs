import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { compile } from "../../compiler/bin/model/load.mjs";
import { upgrade } from "../../compiler/bin/model/upgrade.mjs";
import { SqliteGammaStore, createRunner } from "../../runtime/src/index.ts";

const gamma = resolve(import.meta.dirname, "../../compiler/bin/gamma");
const release = `module Hold
version 1
fn accepted(n: Int) -> Bool { n / 3 < 24374 || n / 3 > 24374 }
type Score = Int where accepted(self)
event { Grade(Score) Resume }
external Svc { send readonly read(timeout: Duration) -> Found(Score) | TimedOut }
states v1 { Waiting Ready terminal Done }
machine Hold uses Svc {
  init() => { send Svc.read(timeout: 1s) enter Waiting }
  state Waiting after 20ms => Bell {
    defer Grade
    on Resume => enter Ready
    on Bell => enter Ready
    on Svc.read::Found(value) => enter Ready
    on Svc.read::TimedOut => enter Done
  }
  state Ready {
    ignore Resume
    on Grade(x) => enter Done
  }
}`;
const next = release.replace("version 1", "version 2").replace("machine Hold", `states v2 { Waiting Ready terminal Done }
migrate v1 -> v2 { Waiting => Waiting Ready => Ready Done => Done }
machine Hold`);
const revised = next.replaceAll("24374", "24375");

function files(t, body, imports = {}) {
  const dir = mkdtempSync(join(tmpdir(), "gamma-validator-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const [file, source] of Object.entries(imports)) writeFileSync(join(dir, file), source);
  const main = join(dir, "input.gamma");
  writeFileSync(main, body);
  return main;
}

function compat(a, b, status = "unverified") {
  const cmd = spawnSync(gamma, ["compat", a, b, "--json"], { encoding: "utf8", timeout: 20000 });
  assert.ifError(cmd.error);
  assert.equal(cmd.status, { compatible: 0, incompatible: 1, unverified: 2 }[status], cmd.stdout + cmd.stderr);
  const result = JSON.parse(cmd.stdout);
  assert.equal(result.status, status, cmd.stdout);
  if (status === "unverified") assert.ok(result.diagnostics.length && result.diagnostics.every(d => d.code === "E0417"));
  return result.diagnostics;
}

test("a changed refinement helper can reject both a saved caller and an in-flight answer", async t => {
  const old = files(t, release), good = files(t, next), bad = files(t, revised);
  compat(old, good, "compatible");
  const issues = compat(old, bad);
  assert.deepEqual(issues.map(d => d.message.split(" depends")[0]), [
    "validator for caller `Grade`", "validator for reply `Svc.read::Found`",
  ]);
  for (const d of issues) assert.match(d.message, /helper `accepted`/);
  compat(old, files(t, release.replaceAll("24374", "24375")));
  const reviewed = spawnSync(gamma, ["review",old,bad,"--json"], { encoding:"utf8", maxBuffer: 16 << 20, timeout:90000 });
  assert.ifError(reviewed.error);
  const report = JSON.parse(reviewed.stdout);
  assert.equal(reviewed.status, 1);
  assert.equal(report.status, "changed");
  const loss = report.evidence.validators.checks[0].lost.value;
  assert.ok([73125, 73126, 73127].includes(loss));
  assert.deepEqual(report.evidence.validatorHistories.witnesses.map(w => [w.phase, w.value]),
    [["deferred", loss], ["reply", loss]]);
  assert.equal(report.evidence.compatibility.status,"unverified");
  assert.notEqual(report.status,"preserved");
  assert.deepEqual(report.evidence.compatibility.diagnostics,issues);
  const blocked = await upgrade(gamma, [old, bad]);
  assert.equal(blocked.status, "unverified");
  assert.deepEqual(blocked.proven, []);
  assert.match(blocked.error, /unverified.*Grade/);

  // Independent input, two old databases. 73125 / 3 is exactly 24375.
  // The new machine has not yet seen either value when the process exits.
  const machines = await Promise.all([old, good, bad].map(async file => (await compile(gamma, file)).bindings.holdMachine));
  const db = (dbPath, bootId) => new SqliteGammaStore({ dbPath, bootId, nowMs: () => 0 });
  for (const queued of [false, true]) {
    const path = old + (queued ? ".fifo" : ".pending");
    const first = db(path, "old");
    first.createInstance(machines[0], "ticket", {});
    if (queued) assert.ok(first.dispatchEvent(machines[0], "ticket", { kind: "Grade", payload: 73125 }).deferred);
    first.close();

    for (const [i, machine] of machines.entries()) {
      copyFileSync(path, path + i);
      const store = db(path + i, "new");
      try {
        const run = createRunner(machine, store, { execSend: () => ({ tag: "Found", value: 73125 }) });
        const resume = async () => {
          store.upgrade(machine);
          if (queued) run.dispatch("ticket", { kind: "Resume" });
          else await run.pump("ticket");
        };
        if (i === 2) await assert.rejects(resume, /Refinement check failed for Score/);
        else await resume();
        const status = store.db.prepare("SELECT status FROM outbox").get().status;
        if (i === 2) {
          // A rejected upgrade rolls back. A rejected answer cannot settle the claim.
          assert.equal(status, queued ? "Pending" : "Dispatched");
          assert.equal(run.getState("ticket").state.tag, "Waiting");
          assert.equal(store.db.prepare("SELECT schema_ver FROM envelopes").get().schema_ver, queued ? 1 : 2);
        } else {
          assert.equal(status, queued ? "Cancelled" : "Settled");
          assert.equal(run.getState("ticket").state.tag, queued ? "Done" : "Ready");
        }
      } finally { store.close(); }
    }
  }
});

test("follow helpers through their own module and validate helper argument types too", t => {
  const caller = release.replace(/fn accepted.*\ntype Score.*/, 'use "./scores.gamma"\nfn accepted(n: Int) -> Bool { true }');
  function build(test, extra = "", checkArg = "n > 0") {
    return files(t, caller + extra, {
      "scores.gamma": `module Scores
version 1
use "./limits.gamma"
type Score = Int where accepted(self)
fn accepted(n: Int) -> Bool {
  let ok = if n > 0 { Limits.valid(n) } else { false }
  ok
}`,
      "limits.gamma": `module Limits
version 1
type Positive = Int where guard(self)
fn guard(n: Int) -> Bool { @ARG }
fn valid(n: Positive) -> Bool { @TEST }`.replace("@ARG", checkArg).replace("@TEST", test),
    });
  }
  const old = build("n != 3");
  compat(old, build("\n n != 3 // same code \n", "\nfn other(x: Int) -> Bool { x == 3 }"), "compatible");
  const changed = build("n != 4");
  assert.match(compat(old, changed)[0].message, /Scores.Limits.valid/);
  assert.match(compat(old, build("n != 3", "", "n > 1"))[0].message, /Scores.Limits.guard/);
});

test("distinguish a changed definition from structural incompatibility and unrelated code", t => {
  const old = files(t, release);
  const extra = "\nfn private_test(x: Int) -> Bool { x > 0 }\ntype Private = Int where private_test(self)";
  compat(files(t, release + extra), files(t, next + extra.replace("x > 0", "x > 10")), "compatible");
  compat(old, files(t, next.replace("n / 3 < 24374", "24374 > n / 3"))); // even an equivalent rewrite needs evidence
  const renamed = files(t, revised.replaceAll("Bell", "OtherAlarm"));
  assert.deepEqual(compat(old, renamed, "incompatible").map(d => d.code), ["E0414", "E0415"]);
  const dropped = files(t, revised.replace("defer Grade", "ignore Grade"));
  assert.deepEqual(compat(old, dropped, "incompatible").map(d => d.code), ["E0413"]);
});
