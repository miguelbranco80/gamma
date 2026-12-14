import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { gamma, startProcess } from "./process.ts";
import { Recipients } from "./providers.ts";

const request = {
  op: "submit", scope: "A", id: "same", args: { payee: "Ann", gross: 10001, currency: "CHF" },
};
const status = { op: "status", scope: "A", id: "same", view: "v2" };

test("Gamma owns recovery and shutdown and the control channel accepts only ticket commands", { timeout: 18000 }, async t => {
  const dir = mkdtempSync(join(tmpdir(), "gamma-process-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const db = join(dir, "service.sqlite");
  const one = await startProcess(db);
  try {
    assert.equal((await one.raw("not valid json")).error, "SyntaxError");
    assert.equal((await one.raw({ ...request, operation: "spoof" })).error, "TypeError");
    assert.equal((await one.raw(status)).error, "InstanceNotFoundError");
    assert.deepEqual(await one.call(request), { id: "same" });
    assert.equal((await one.raw({ op: "dispatch", kind: "Bank.post::Posted" })).error, "TypeError");
    assert.equal((await one.raw({ ...status, scope: "B" })).error, "InstanceNotFoundError");
    await assert.rejects(startProcess(db), /Another recovery owner/);
  } finally {
    await one.close();
  }
  const two = await startProcess(db, { manual: false });
  try {
    assert.equal((await two.raw({ op: "step" })).error, "TypeError");
    assert.equal((await two.raw({ op: "flush" })).error, "TypeError");
    let answer = await two.call(status);
    for (let n = 0; n < 400 && (answer as {status: string}).status !== "Paid"; n++) {
      await delay(10);
      answer = await two.call(status);
    }
    assert.deepEqual(answer, {
      status: "Paid", receipt: { tag: "Some", value: 'bank/["A","same"]' },
      entry: { tag: "Some", value: 'entry/["A","same"]' },
    });
    assert.deepEqual(await two.call(request), { id: "same" });
    assert.equal((await two.raw({ ...request, args: { ...request.args, gross: 10002 } })).error, "RequestConflictError");
  } finally { await two.close("SIGTERM"); }
  const remote = new Recipients(db + ".recipients.sqlite");
  try {
    assert.equal(remote.calls("post").length, 1);
    assert.equal(remote.calls("write").length, 1);
  } finally { remote.close(); }
});

test("an invalid entry point, missing Writer or absent adapter factory fails before readiness", () => {
  for (const [source, options, reason] of [
    ["writer.gamma", [], /key and a public view/],
    ["payout.gamma", [], /needs --writer/],
    ["payout.gamma", ["--writer", "payout.gamma"], /Expected a local Writer/],
    ["payout.gamma", ["--writer", "writer.gamma"], /must export createAdapters/],
  ] as const) {
    const result = spawnSync(gamma, ["run", source, "--db", ":memory:", "--adapters", "providers.ts", ...options],
      { input: "", cwd: import.meta.dirname, encoding: "utf8", timeout: 5000 });
    assert.equal(result.status, 1);
    assert.match(result.stderr, reason);
    assert.equal(result.stdout, "");
  }
});

test("a crossed posting on both delivery and lookup stays private across restarts", { timeout: 15000 }, async t => {
  const dir = mkdtempSync(join(tmpdir(), "gamma-cross-bank-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const db = join(dir, "service.sqlite");
  const fault = { adapters: "faults.ts", env: { GAMMA_TEST_FAULT: "cross-bank" } };
  const step = { op: "step" };
  for (const via of ["post", "lookup"]) {
    const worker = await startProcess(db, fault);
    try {
      if (via === "post") {
        await worker.call(request);
        await worker.call({ ...request, scope: "B", args: { ...request.args, payee: "Bob" } });
        await worker.call(step);
      }
      assert.equal((await worker.raw(step)).error, "EvidenceError");
      assert.deepEqual(await worker.call(status), { status: "Pending", receipt: { tag: "None" }, entry: { tag: "None" } });
      assert.deepEqual(await worker.call({ ...status, scope: "B" }), {
        status: "Posted", receipt: { tag: "Some", value: 'bank/["B","same"]' }, entry: { tag: "None" },
      });
    } finally { await worker.close(); }
  }
  const healthy = await startProcess(db, { task: "payout-v2.gamma" });
  try {
    await healthy.call(step);
    await healthy.call({ op: "flush" });
    for (let n = 0; n < 3; n++) await healthy.call(step);
    for (const scope of ["A", "B"]) {
      const key = JSON.stringify([scope, "same"]);
      assert.deepEqual(await healthy.call({ ...status, scope }), {
        status: "Paid", receipt: { tag: "Some", value: "bank/" + key }, entry: { tag: "Some", value: "entry/" + key },
      });
    }
  } finally { await healthy.close(); }
  const bank = new Recipients(db + ".recipients.sqlite");
  try {
    assert.equal(bank.calls("post").length, 2);
    assert.equal(bank.calls("lookup").length, 2);
    assert.equal(bank.calls("write").length, 1);
  } finally { bank.close(); }
});
