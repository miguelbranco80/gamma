import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { SqliteGammaStore, type InboundEvent } from "@gamma/runtime";
import { payoutFlowMachine as machine } from "../src/generated/payout-flow.ts";

function fixture(t: TestContext) {
  let now = 1000;
  const store = new SqliteGammaStore({ dbPath: ":memory:", bootId: "a", nowMs: () => now });
  t.after(() => store.close());
  const before = store.createInstance(machine, "a", { req: "a", amount: 100 }).state;
  const claims = store.claimPendingOutbox("a", now);
  function reply(op: string) {
    const c = claims.find(c => c.kind === op)!;
    return { kind: op + "::Pass", attemptId: c.attemptId, claimGen: c.claimGen };
  }
  return {
    store, before, budget: reply("Checks.run_budget"), compliance: reply("Checks.run_compliance"),
    send: (event: InboundEvent) => store.dispatchEvent(machine, "a", event),
    advance: () => { now += 30_000; },
  };
}

test("the right attempt number and generation cannot settle the wrong check", t => {
  const { store, before, budget, compliance, send } = fixture(t);
  assert.equal(send({ ...budget, kind: compliance.kind }).accepted, false);
  assert.deepEqual(store.getState("a")?.state, before);
  assert.deepEqual(store.db.prepare("SELECT status FROM outbox").all().map(r => r.status), ["Dispatched", "Dispatched"]);
  assert.equal(send(budget).accepted, true);
  assert.equal(send(compliance).state.tag, "WaitingApproval");
  assert.equal(send(budget).accepted, false);
});

test("an input cannot pose as a reply, timer, or both", t => {
  const { budget, send, before, store, advance } = fixture(t);
  for (const event of [
    { kind: budget.kind }, { ...budget, kind: "Checks.run_budget::Unexpected" },
    { ...budget, kind: "Approve" }, { kind: "CheckTimedOut" }, { ...budget, timerId: 1 },
  ]) assert.throws(() => send(event), /Invalid|Only a reply/);
  advance();
  const timer = store.findDueTimers("a", store.nowMs())[0]!;
  assert.equal(send({ timerId: timer.timerId, kind: "ApprovalExpired" }).accepted, false);
  assert.deepEqual(store.getState("a")?.state, before);
  assert.equal(send({ timerId: timer.timerId, kind: timer.name }).state.tag, "Draining");
  assert.equal(send({ timerId: timer.timerId, kind: timer.name }).accepted, false);
});

test("an early timer or a worker running an older version cannot change the envelope", t => {
  const { store, send, before } = fixture(t);
  const timer = store.db.prepare("SELECT timer_id FROM timers WHERE status='Active'").get()!;
  assert.equal(send({ kind: "CheckTimedOut", timerId: Number(timer.timer_id) }).accepted, false);
  assert.throws(() => store.dispatchEvent({ ...machine, version: 1 }, "a", { kind: "Cancel" }), /newer state/);
  assert.deepEqual(store.getState("a")?.state, before);
  assert.equal(send({ kind: "Cancel" }).state.tag, "Draining");
});
