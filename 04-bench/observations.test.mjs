import assert from "node:assert/strict";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync, copyFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { join } from "node:path";

const gamma = join(import.meta.dirname, "../compiler/bin/gamma");

function fixture(t, folder, name) {
  const dir = mkdtempSync(join(tmpdir(), "gamma observations "));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const app = join(import.meta.dirname, folder);
  for (const file of ["protocol.gamma", "promises.json", "examples.json"]) copyFileSync(join(app, file), join(dir, file));
  const source = readFileSync(join(app, name + ".gamma"), "utf8");
  const json = file => JSON.parse(readFileSync(join(dir, file), "utf8"));
  function run(edit, expected, options = []) {
    const code = edit(source);
    assert.notEqual(code, source, "control edit must apply");
    writeFileSync(join(dir, name + ".gamma"), code);
    const r = spawnSync(gamma, ["observe", name + ".gamma", "--json", "--contract", "promises.json", ...options],
      { cwd: dir, encoding: "utf8", timeout: 20000 });
    assert.ifError(r.error);
    assert.equal(r.status, expected === "sampled" ? 0 : 1, r.stdout + r.stderr);
    const result = JSON.parse(r.stdout);
    assert.equal(result.status, expected, r.stdout);
    return result;
  }
  return { dir, run, json };
}

test("both views survive private renaming but a false legacy answer gives the shortest public path", t => {
  const { run, json } = fixture(t, "exp4-payments", "payout-v2");
  const changed = run(s => s.replaceAll("Recording", "WritingEntry"), "sampled", ["--out", "proof"]);
  assert.deepEqual(json("proof/report.json"), changed);
  assert.equal(changed.clients.length, 2);
  assert.ok(changed.clients.every(c => c.observations.length === 12));
  const broken = run(s => s.replace('Legacy { status: "Paid"', 'Legacy { status: "Declined"'), "counterexample");
  assert.equal(broken.inputs.contract, changed.inputs.contract);
  assert.equal(broken.inputs.examples, changed.inputs.examples);
  assert.deepEqual(broken.trace.map(r => r.event), ["Submit", "Approvals.check::Granted", "Bank.post::Posted", "Ledger.record::Recorded"]);
  assert.equal(broken.expected.v1.status, "Paid");
  assert.equal(broken.actual.v1.status, "Declined");
  assert.equal(broken.actual.v2.status, "Paid");
  const deny = run(s => s.replace("Denied => return Declined", 'Denied => resume "not-approved"'), "counterexample");
  assert.equal(deny.trace.at(-1).event, "Approvals.check::Denied");
  const early = run(s => s.replace("return Paid(receipt)", "return Cancelled"), "counterexample");
  assert.equal(early.actual.v1.status, "Cancelled");
});

test("same publisher promises after refactoring, then two incorrect success reports", t => {
  const { run } = fixture(t, "exp5-publish", "publish");
  const refactor = run(s => s.replaceAll("Committing", "AwaitingIndex"), "sampled");
  const missing = run(s => s.replace("Absent => return Missing", "Absent => resume blob"), "counterexample");
  assert.equal(missing.trace.at(-1).event, "Objects.inspect::Absent");
  for (const edit of [
    s => s.replace("if decision.accepted", "if !decision.accepted"),
    s => s.replace("Some(rev)", 'Some("other")'),
  ]) {
    const result = run(edit, "counterexample");
    assert.equal(result.inputs.contract, refactor.inputs.contract);
    assert.equal(result.trace.at(-1).event, "Catalog.publish::Decided/won");
    assert.equal(result.expected.v1.status, "Published");
    assert.notDeepEqual(result.expected, result.actual);
  }
});

test("missing promise, missing example, wrong local payload or missing caller cannot turn green", t => {
  for (const [file, change] of [
    ["promises.json", p => delete p.after.Cancel],
    ["examples.json", p => delete p.commands["Objects.inspect"].replies.Absent],
    ["examples.json", p => { p.clients = []; }],
    ["examples.json", p => { p.clients[1] = p.clients[0]; }],
    ["examples.json", p => { p.values.won.accepted = "true"; }],
    ["promises.json", p => { p.views.Pending.v2 = {}; }],
  ]) {
    const { dir, json, run } = fixture(t, "exp5-publish", "publish");
    const data = json(file);
    change(data);
    writeFileSync(join(dir, file), JSON.stringify(data));
    const report = run(s => s + "\n", "invalid");
    assert.ok(report.message);
  }
});

test("a fee fault outside the two concrete examples still passes this finite check", async t => {
  const { run, dir } = fixture(t, "exp4-payments", "payout-v2");
  const report = run(s => s.replace("gross / 100 }", "gross / 100 + gross / 20001 }"), "sampled");
  assert.ok(report.limits.some(line => line.includes("Finite")));
  const result = spawnSync(gamma, ["build", "payout-v2.gamma", "sample.ts", "--runtime-import", import.meta.resolve("@gamma/runtime")],
    { cwd: dir, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  const { fee } = await import(new URL("sample.ts", pathToFileURL(dir + "/")).href);
  assert.equal(fee(20000), 200);
  assert.equal(fee(20001), 201);
  assert.equal(Math.trunc(20001 / 100), 200);
});
