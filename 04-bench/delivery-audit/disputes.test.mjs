import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { tsBaselinePayoutFlow } from "../exp2-payout/ts-baseline/payout-flow.ts";
import { project } from "../verify-program.mjs";
import { began, pay, read, schedule } from "./fixture.mjs";

async function run(machine, views, dir, fault) {
  // The service applies exactly one debit for the first order. A later
  // request fails its own credential check, before any lookup by key.
  const ledger = [], calls = [];
  const book = payload => {
    assert.deepEqual([payload.key, payload.amount], ["payout:q", 109]);
    ledger.push({ key: payload.key, amount: payload.amount, receipt: "one" });
  };
  const app = schedule(machine, async ({ kind, payload }) => {
    if (kind === "Checks.run_budget" || kind === "Checks.run_compliance") return { tag: "Pass" };
    if (kind === "Bank.bank_lookup") {
      assert.equal(payload.key, "payout:q");
      if (fault === "late") {
        assert.equal(ledger.length, 0);
        return { tag: "NotFound" };
      }
      return { tag: "TimedOut" };
    }
    assert.equal(kind, pay);
    calls.push(payload);
    if (calls.length === 1 && fault !== "direct") {
      if (fault !== "late") book(payload);
      return { tag: "TimedOut" };
    }
    return { tag: "Fatal", value: "credential expired" };
  }, join(dir, fault + ".db"));

  const pump = worker => worker.pumpUntilQuiescent("one");
  const first = await app.open(async (worker, store) => {
    worker.create("one", { req: "q", amount: 109 });
    await pump(worker);
    assert.equal(worker.getState("one").state.tag, "WaitingApproval");
    worker.dispatch("one", { kind: "Approve", payload: { who: "x", sig: "sig:q:x", epoch: 1 } });
    if (fault === "crash") {
      const claimed = store.claimPendingOutbox("one", app.nowMs());
      assert.equal(claimed.length, 1);
      assert.equal(claimed[0].kind, pay);
      calls.push(claimed[0].payload);
      book(claimed[0].payload);
    } else await pump(worker);
  });
  let history = fault === "crash" ? await app.open(pump) : first;
  if (fault !== "direct") {
    assert.equal(history.commits.at(-1).state, "RetryWait");
    if (fault === "late") book(calls[0]); // after an accurate negative lookup
    app.at(began + 5_000);
    history = await app.open(pump);
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[1], calls[0]);
  }
  let state;
  await app.open(worker => { state = worker.getState("one").state; });
  return { state, result: views.v1(state), ledger, events: history.commits.map(c => c.event) };
}

test("a definitive error on a retry cannot erase a possible earlier posting", async t => {
  const { verify, build, dir } = project(t);
  writeFileSync(join(dir, "approval.gamma"), read("exp2-payout/approval.gamma"));
  const app = read("exp2-payout/payout.gamma"), owner = read("exp2-payout/payout.policy");
  const reject = app.replace("if p.attempts >= 2", "if p.attempts > 5");
  const { report } = verify(app, owner, "bounded", "--fixed-window", pay + "=6d");
  const good = await build();
  // With every fatal error leading to rejection, the old in-program
  // invariants and progress rules still hold.
  verify(reject, null, "bounded");
  const { report: failure } = verify(reject, owner, "counterexample");
  const wrong = await build();
  assert.equal(failure.claims.find(c => c.status === "violated").name, "Inv_prior_result_open");
  assert.equal(failure.trace.at(-1).views.v1, "Rejected");
  assert.equal(failure.trace.at(-1).sent[pay], 2);
  for (const [name, machine, views] of [
    ["compiled", good.payoutFlowMachine, good.payoutFlowViews],
    ["baseline", tsBaselinePayoutFlow, good.payoutFlowViews],
    ["reject", wrong.payoutFlowMachine, wrong.payoutFlowViews],
  ]) {
    mkdirSync(join(dir, name));
    for (const fault of ["direct", "timed", "late", "crash"]) {
      const { ledger, state, result, events } = await run(machine, views, join(dir, name), fault);
      const disputed = fault !== "direct" && name !== "reject";
      assert.equal(ledger.length, fault === "direct" ? 0 : 1);
      if (fault !== "direct") {
        assert.deepEqual(events.slice(-4), [
          pay + (fault === "crash" ? "::UncertainCrash" : "::TimedOut"),
          "Bank.bank_lookup::" + (fault === "late" ? "NotFound" : "TimedOut"),
          "RetryNow", pay + "::Fatal",
        ]);
      }
      assert.deepEqual(state, disputed ? { tag: "NeedsReconciliation", value: "payout:q" } :
        { tag: "Rejected", value: "credential expired" });
      assert.equal(result, disputed ? "NeedsReconciliation" : "Rejected");
      if (name === "compiled") {
        const w = disputed ? "Reach_retry_disputed" : "Reach_first_failure";
        const model = report.witnesses.find(item => item.name === w).trace.at(-1);
        assert.equal(model.views.v1, result);
      }
    }
  }

  const changed = app.replace('NeedsReconciliation => "NeedsReconciliation"', 'NeedsReconciliation => "Rejected"');
  const lie = verify(changed, owner, "counterexample").report;
  assert.equal(lie.trace.at(-1).state, "NeedsReconciliation");
  assert.equal(lie.trace.at(-1).views.v1, "Rejected");
  const fabricated = app.replace('Rejected => "Rejected"', 'Rejected => "Paid"');
  assert.equal(verify(fabricated, owner, "counterexample").report.claims
    .find(c => c.status === "violated").name, "Inv_paid_with_evidence");
  const omitted = app.replace('Paid => "Paid"', 'Paid => "NeedsReconciliation"');
  assert.equal(verify(omitted, owner, "counterexample").report.claims
    .find(c => c.status === "violated").name, "Inv_honor_receipt");
  const noRefusal = app.replace("if p.attempts >= 2", "if p.attempts >= 1");
  const lost = verify(noRefusal, owner, "unverified").report;
  assert.equal(lost.witnesses.find(w => w.name === "Reach_first_failure").status, "unreachable");
});
