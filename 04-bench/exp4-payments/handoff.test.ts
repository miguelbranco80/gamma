import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SqliteGammaStore } from "@gamma/runtime";
import { payoutMachine, createPayout, fee, payoutViews } from "./generated/payout.ts";
import { writerMachine, createWriter } from "./generated/writer.ts";
import { Recipients } from "./providers.ts";

test("two compiled callers, a lost response, partial confirmation, a poisoned receipt and recovery", async t => {
  const dir = mkdtempSync(join(tmpdir(), "gamma-shared-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const A = '["A","same"]', B = '["B","same"]';
  const open = (bootId: string) => {
    const db = new SqliteGammaStore({ dbPath: join(dir, "service.sqlite"), bootId });
    const remote = new Recipients(join(dir, "recipient.sqlite"));
    const queue = db.linkWriter(payoutMachine, writerMachine, remote.verify);
    const payout = createPayout({ db, externals: remote.externals });
    const writer = createWriter({ db, externals: remote.externals });
    return {
      db, remote, queue, payout, writer,
      async close() { await Promise.all([payout.close(), writer.close()]); db.close(); remote.close(); },
    };
  };
  assert.equal(fee(10001), 100);
  const one = open("a");
  let batch: string;
  try {
    for (const [operation, payee] of [[A, "Ann"], [B, "Bob"]] as const) {
      one.remote.expect(operation, payee, 10001);
      one.payout.create(operation, { operation, payee, gross: 10001, currency: "CHF" });
      await one.payout.runner.pump(operation);
    }
    one.remote.afterPost = p => { if (p.operation === A) throw new Error("lost response"); };
    await assert.rejects(one.payout.runner.pump(A), /lost response/);
    await one.payout.runner.pump(B);
    assert.equal(one.payout.get(B)?.state.tag, "Recording");
    assert.equal(one.payout.get(A)?.state.tag, "Posting");
    assert.equal(payoutViews.v2(one.payout.get(A)!.state).status, "Pending");
    assert.deepEqual(payoutViews.v1(one.payout.get(B)!.state), { status: "Pending", receipt: { tag: "None" } });
  } finally { await one.close(); }

  const two = open("b");
  try {
    await two.payout.runner.pump(A);
    assert.equal(two.payout.get(A)?.state.tag, "Recording");
    assert.deepEqual(two.db.db.prepare("SELECT caller FROM local_calls ORDER BY seq").all().map(x => x.caller), [B, A]);
    assert.throws(() => two.payout.runner.dispatch(A, { kind: "Ledger.record::Recorded" }), /bound Writer/);
    batch = two.queue.flush()!;
    await two.writer.runner.pump(batch);
    await two.writer.runner.pump(batch);
    assert.deepEqual(two.payout.get(B)?.state, { tag: "Returned", value: {
      tag: "Paid", value: { operation: B, posting: "bank/" + B, entry: "entry/" + B },
    } });
    assert.equal(two.payout.get(A)?.state.tag, "Recording");
  } finally { await two.close(); }

  const three = open("c");
  try {
    assert.equal(three.queue.flush(), null);
    const waiting = three.payout.get(A)!.state;
    assert.deepEqual(payoutViews.v1(waiting), { status: "Pending", receipt: { tag: "None" } });
    assert.deepEqual(payoutViews.v2(waiting), {
      status: "Posted", receipt: { tag: "Some", value: "bank/" + A }, entry: { tag: "None" },
    });
    three.remote.deliver = () => ({ operation: B, posting: "bank/" + B, entry: "entry/" + B });
    await three.writer.runner.pump(batch);
    assert.equal(three.payout.get(A)?.state.tag, "Recording");
    three.remote.deliver = r => ({ ...r, entry: "entry/" + B });
    await assert.rejects(three.writer.runner.pump(batch), /Unconfirmed local evidence/);
    assert.equal(three.payout.get(A)?.state.tag, "Recording");
    assert.equal(three.writer.get(batch)?.state.tag, "Watching");
  } finally { await three.close(); }

  const four = open("d");
  try {
    await four.writer.runner.pumpUntilQuiescent(batch);
    assert.deepEqual(four.payout.get(A)?.state, { tag: "Returned", value: {
      tag: "Paid", value: { operation: A, posting: "bank/" + A, entry: "entry/" + A },
    } });
    for (const id of [A, B]) {
      const complete = four.payout.get(id)!.state;
      const bank = { tag: "Some", value: "bank/" + id };
      assert.deepEqual(payoutViews.v1(complete), { status: "Paid", receipt: bank });
      assert.deepEqual(payoutViews.v2(complete), {
        status: "Paid", receipt: bank, entry: { tag: "Some", value: "entry/" + id },
      });
    }
    assert.equal(four.writer.get(batch)?.state.tag, "Complete");
    assert.deepEqual(four.db.listActiveInstanceIds(), []);
    assert.equal(four.remote.calls("post").length, 2);
    assert.equal(four.remote.calls("lookup").length, 1);
    assert.equal(four.remote.calls("write").length, 1);
    assert.equal(four.remote.calls("watch").length, 4);
    assert.equal(four.remote.db.prepare("SELECT * FROM bank").all().length, 2);
    assert.equal(four.remote.db.prepare("SELECT * FROM ledger").all().length, 2);
  } finally { await four.close(); }
});
