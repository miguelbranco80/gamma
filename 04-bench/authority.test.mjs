import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SqliteGammaStore } from "@gamma/runtime";
import { payoutFlowMachine as parallel } from "./exp2-payout/src/generated/payout-flow.ts";
import { openPayout } from "./exp4-payments/generated/payout-v2.ts";
import { writerProgram } from "./exp4-payments/generated/writer.ts";
import { Recipients } from "./exp4-payments/providers.ts";
import { openPublish } from "./exp5-publish/generated/publish.ts";
import { indexerProgram } from "./exp5-publish/generated/indexer.ts";
import { Archive, EMPTY } from "./exp5-publish/archive.ts";
import { adapters } from "./exp5-publish/adapters.ts";

const ticket = ["A", "1"];
const key = JSON.stringify(ticket);
const order = { payee: "Ann", gross: 100, currency: "CHF" };

function approvalFor(amount) {
  const db = new SqliteGammaStore({ dbPath: ":memory:", nowMs: () => 700, bootId: "check" });
  try {
    db.createInstance(parallel, "p", { req: "p", amount });
    const claims = db.claimPendingOutbox("p", 700);
    assert.deepEqual(claims.map(c => c.kind), ["Checks.run_budget", "Checks.run_compliance"]);
    const send = event => assert.ok(db.dispatchEvent(parallel, "p", event).accepted);
    for (const c of claims) {
      assert.equal(c.payload.amount, amount);
      send({ kind: c.kind + "::Pass", attemptId: c.attemptId, claimGen: c.claimGen });
    }
    send({ kind: "Approve", payload: { who: "a", sig: "sig:p:a", epoch: 1 } });
    const outbox = db.claimPendingOutbox("p", 700);
    assert.deepEqual(outbox.map(c => c.kind), ["Bank.bank_payout"]);
    return outbox[0].payload;
  } finally { db.close(); }
}

function payment(t) {
  const bank = new Recipients(":memory:");
  t.after(() => bank.close());
  bank.expect(key, order.payee, order.gross);
  const open = db => openPayout({ db, writer: writerProgram, externals: bank.externals, verify: bank.verify });
  return { open, args: order, view: "v2", done: "Paid", calls: () => bank.calls("post").length, bank };
}

function publisher(t) {
  const dir = mkdtempSync(join(tmpdir(), "gamma-ticket-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const archive = Archive.init(dir);
  const args = { channel: "notes", base: EMPTY, blob: archive.stage(Buffer.from("file")) };
  const open = db => openPublish({ db, writer: indexerProgram, ...adapters(archive) });
  const calls = () => Number(!!archive.find({ operation: key, ...args }));
  return { open, args, view: "v1", done: "Published", calls };
}

test("one approval can match two amounts unless the order is independently fixed", async t => {
  const a = approvalFor(100), b = approvalFor(200);
  assert.deepEqual(a.token, b.token);
  assert.equal(a.key, b.key);
  assert.deepEqual([a.amount, b.amount], [100, 200]);
  const { open, bank } = payment(t);
  const first = open(":memory:"), second = open(":memory:");
  try {
    first.for(ticket[0]).submit(ticket[1], order);
    second.for(ticket[0]).submit(ticket[1], { ...order, gross: 200 });
    await first.step();
    await assert.rejects(second.step(), /Unverified external request/);
    assert.equal(bank.calls("approve").length, 1);
    assert.equal(bank.calls("post").length, 0);
  } finally { await first.close(); await second.close(); }
});

for (const app of [payment, publisher]) {
  test(app.name + " can report cancellation and success for one ticket when its owner changes", async t => {
    const { open, args, view, done, calls } = app(t);
    const root = mkdtempSync(join(tmpdir(), "gamma-homes-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const paths = ["one", "two"].map(name => join(root, name + ".sqlite"));
    const a = open(paths[0]), b = open(paths[1]);
    try {
      const first = a.for(ticket[0]).submit(ticket[1], args);
      const copy = b.for(ticket[0]).submit(ticket[1], args);
      assert.ok(copy.cancel());
      assert.equal(calls(), 0);
      for (let i = 0; i < 8; i++) {
        a.flush();
        if (!await a.step()) break;
      }
      assert.equal(first.status(view).status, done);
      assert.equal(copy.status(view).status, "Cancelled");
      assert.equal(calls(), 1);
    } finally { await a.close(); await b.close(); }
    for (const [k, path] of paths.entries()) {
      const reopened = open(path);
      try {
        const status = reopened.for(ticket[0]).resume(ticket[1]).status(view);
        assert.equal(status.status, k === 0 ? done : "Cancelled");
      } finally { await reopened.close(); }
    }
  });
}
