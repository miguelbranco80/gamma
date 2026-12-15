import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { checkedSend } from "@gamma/runtime";
import { audit } from "./check.mjs";
import { read, schedule, pay } from "./fixture.mjs";
import { project } from "../verify-program.mjs";

// Keep this copy outside the runner, its database and the test adapters.
const order = Object.freeze({ req: "q", amount: 100 });
const smaller = Object.freeze({ ...order, amount: 1 });
const checks = ["Checks.run_budget", "Checks.run_compliance"];
const required = ["budget_order", "compliance_order", "budget_target", "compliance_target",
  "lookup_target", "authorized_payment"];

async function example(t) {
  const { dir, verify, build } = project(t);
  writeFileSync(join(dir, "approval.gamma"), read("exp2-payout/approval.gamma"));
  const { report } = verify(read("exp2-payout/payout.gamma"), read("exp2-payout/payout.policy"), "bounded",
    "--fixed-window", pay + "=6d", ...required.flatMap(r => ["--require", "Send_" + r]));
  return { dir, report, machine: (await build()).payoutFlowMachine };
}

function statuses(store) {
  return store.db.prepare("SELECT status,claim_gen FROM outbox ORDER BY attempt_id").all()
    .map(row => [row.status, row.claim_gen]);
}

function experiment({ machine, dir }, fault, mode) {
  const calls = [], postings = [];
  const observed = async ({ kind, payload }) => {
    calls.push({ kind, payload });
    if (kind === checks[0]) return { tag: "Pass" };
    if (kind === checks[1]) return payload.amount <= 50 ? { tag: "Pass" } : { tag: "Fail", value: "over limit" };
    if (kind.startsWith("Checks.cancel_")) return { tag: "Drained" };
    assert.equal(kind, pay);
    postings.push(payload.amount);
    return { tag: "Paid", value: "receipt" };
  };
  const wrapped = checkedSend(observed, {
    authorize(claim, attempt) {
      assert.equal(attempt.instanceId, "one");
      try { machine.protocol.command(claim, order); return true; }
      catch { return false; }
    },
    verify: () => true, // isolate outgoing checks. The controlled adapter supplies all replies.
  });
  const app = schedule(machine, mode === "transport"
    ? claim => wrapped(claim, { ...claim, signal: new AbortController().signal })
    : observed, join(dir, fault + "-" + mode + ".db"));
  const start = () => app.open((worker, store) => {
    worker.create("one", fault === "host" ? smaller : order);
    if (fault === "row" || fault === "both") {
      const change = store.db.prepare("UPDATE outbox SET payload_json=? WHERE kind=?");
      assert.equal(change.run(JSON.stringify(smaller), checks[1]).changes, 1);
      if (fault === "both") {
        assert.equal(change.run(JSON.stringify(smaller), checks[0]).changes, 1);
        store.db.prepare("UPDATE envelopes SET context_json=? WHERE id='one'").run(JSON.stringify(smaller));
      }
    }
  });
  async function finish() {
    await app.open(worker => worker.pumpUntilQuiescent("one"));
    return app.open(async (worker, store) => {
      if (worker.getState("one").state.tag === "WaitingApproval") {
        if (fault === "both") store.db.prepare("UPDATE envelopes SET context_json=? WHERE id='one'").run(JSON.stringify(order));
        assert(worker.dispatch("one", {kind:"Approve",payload:{who:"x", sig:"sig:q:x",epoch:1}}).accepted);
        await worker.pumpUntilQuiescent("one");
      }
    });
  }
  return { app, calls, postings, start, finish };
}

test("the caller, runner, database and services can agree on different orders", async t => {
  const setup = await example(t);
  const { report } = setup;
  const good = experiment(setup, "none", "plain");
  await good.start();
  const correct = await good.finish();
  assert.equal(correct.commits.at(-1).state, "Rejected");
  assert.deepEqual(good.postings, []);
  assert.equal(audit(report, correct).calls, 2);

  const host = experiment(setup, "host", "plain");
  await host.start();
  const wrong = await host.finish();
  assert.deepEqual(host.postings, [1]);
  assert.equal(audit(report, wrong).calls, 3);

  const row = experiment(setup, "row", "plain");
  await row.start();
  await assert.rejects(row.finish(), /Contract compliance_order/);
  assert.deepEqual(row.calls, []);
  await row.app.open((_, store) => assert.deepEqual(statuses(store), [["Pending",0], ["Pending",0]]));

  const both = experiment(setup, "both", "plain");
  await both.start();
  const drift = await both.finish();
  assert.deepEqual(both.calls.map(c => [c.kind, c.payload.amount]), [[checks[0],1], [checks[1],1], [pay,100]]);
  assert.deepEqual(both.postings, [100]);
  assert.throws(() => audit(report, drift), /adapter request differs from decision/);

  for (const fault of ["host", "both"]) {
    const guarded = experiment(setup, fault, "transport");
    await guarded.start();
    await assert.rejects(guarded.finish(), /Unverified external request/);
    assert.deepEqual(guarded.calls, []);
    await guarded.app.open((_, store) => assert.deepEqual(statuses(store), [["Dispatched",1], ["Dispatched",1]]));
  }
});
