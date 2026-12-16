import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { stripped, invoke } from "./bare.mjs";

const bin = resolve(import.meta.dirname, "../../compiler/bin/gamma");
const app = "04-bench/exp2-payout/";

function inspect(t, text) {
  const dir = mkdtempSync(join(tmpdir(), "gamma-count-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "main.gamma"), text);
  writeFileSync(join(dir, "approval.gamma"), stripped(app + "approval.gamma"));
  const v = invoke(dir, bin, ["verify", "main.gamma", "--automatic", "--json"]);
  assert.equal(v.status, 0, v.stdout + v.stderr);
  const r = JSON.parse(v.stdout);
  assert.equal(r.status, "analyzed");
  assert.equal(r.automatic.omittedContractItems, 0);
  for (const { issueActions, issueCounts, maxSends, remaining, witness, reissueAfterLoss } of r.automatic.requests) {
    const count = path => path.reduce((n, p) => n + (issueCounts[p.action] ?? 0), 0);
    assert.equal(witness.trace[0].action, "Init");
    if (maxSends === null) {
      assert.equal(remaining, null);
      assert.ok(Number.isInteger(witness.cycleStart));
      assert.equal(witness.trace.at(-1).state, witness.trace[witness.cycleStart].state);
      assert.ok(count(witness.trace.slice(witness.cycleStart + 1)) > 0);
    } else {
      assert.equal(remaining.length, r.distinctStates);
      assert.equal(witness.cycleStart, null);
      assert.equal(count(witness.trace), maxSends);
    }
    if (reissueAfterLoss) {
      assert.ok(count(reissueAfterLoss.trace) >= 2);
      assert.ok(issueActions.includes(reissueAfterLoss.trace.at(-1).action));
    }
  }
  return name => r.automatic.requests.find(x => x.operation === name);
}

test("derive the actual retry bound with no count assertion and detect a reset", t => {
  const text = stripped(app + "payout.gamma");
  const ordinary = inspect(t, text);
  const bank = ordinary("Bank.bank_payout");
  assert.equal(bank.maxSends, 5);
  assert.equal(ordinary("Bank.bank_lookup").maxSends, 5);
  assert.equal(ordinary("Checks.run_budget").maxSends, 1);
  assert.equal(ordinary("Checks.cancel_compliance").maxSends, null);
  assert.deepEqual(bank.reissueAfterLoss.trace.slice(-3).map(s => s.event),
    ["Bank.bank_payout::TimedOut", "Bank.bank_lookup::NotFound", "RetryNow"]);
  const six = inspect(t, text.replace("attempts >= 5", "attempts >= 6"));
  assert.equal(six("Bank.bank_payout").maxSends, 6);
  const reset = inspect(t, text.replace("p.attempts + 1", "1"));
  assert.equal(reset("Bank.bank_payout").maxSends, null);
  assert.equal(reset("Bank.bank_lookup").maxSends, null);
});

test("count initialization, same-operation replacement and lost replies separately", t => {
  const text = stripped(app + "intro/payout.gamma");
  const safe = inspect(t, text);
  assert.equal(safe("Bank.pay").maxSends, 1);
  assert.deepEqual(safe("Bank.pay").issueActions, ["Init"]);
  assert.equal(safe("Bank.pay").reissueAfterLoss, null);
  const retry = inspect(t, text.replace("send Bank.lookup(id, timeout: 5s)\n      enter Checking",
    "send Bank.pay(id, cents, timeout: 5s)\n      stay Paying"));
  assert.equal(retry("Bank.pay").maxSends, null);
  assert.equal(retry("Bank.pay").reissueAfterLoss.trace.length, 2);
  // A fresh request may issue again after a successful answer.
  // It must not be reported as a retry following a timeout.
  const next = inspect(t, text.replace("enter Paid(receipt)", "send Bank.pay(id, cents, timeout: 5s) enter Paying"));
  assert.equal(next("Bank.pay").maxSends, null);
  assert.equal(next("Bank.pay").reissueAfterLoss, null);
});
