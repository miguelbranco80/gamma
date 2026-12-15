// A response can be lost for both the original payment and its lookup.
// Restart before dispatching the second *or third* saved payment.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createRunner, SqliteGammaStore } from "@gamma/runtime";
import { project } from "./verify-program.mjs";

const read = file => readFileSync(new URL("./exp2-payout/" + file, import.meta.url), "utf8");
const src = read("payout.gamma"), policy = read("payout.policy");
const first = "let safe_until = now + 6d";
const retry = "safe_until: p.safe_until)";
const store = "enter Paying(p with { attempts: p.attempts + 1 })";
const refresh = "enter Paying(p with { attempts: p.attempts + 1, safe_until: now + 6d })";
const variants = {
  good: src,
  wide: src.replace(first, "let safe_until = now + 8d"),
  newRequest: src.replace(retry, "safe_until: now + 6d)"),
  newSaved: src.replace(store, refresh),
  both: src.replace(retry, "safe_until: now + 6d)").replace(store, refresh),
  intermediate: src.replace("enter Reconciling(p)", "enter Reconciling(p with { safe_until: now + 6d })"),
  alias: src.replace(first,"let offset = 144h let safe_until = now + offset")
    .replace("send Bank.bank_payout(p.token", "let d = p.safe_until send Bank.bank_payout(p.token")
    .replace(retry, "safe_until: d)"),
};

const day = 86_400_000, start = 1_000_123;
async function restarted(machine, dbPath, pauseAt, resumeAge = 7 * day + 1) {
  let now = start;
  const commits = [], delivered = [];
  const open = bootId => new SqliteGammaStore({ dbPath, bootId, nowMs: () => now });
  const run = store => createRunner(machine, store, {
    execEmit() {},
    async execSend({ kind, payload, safeUntilMs }) {
      if (kind === "Checks.run_budget" || kind === "Checks.run_compliance") return { tag: "Pass" };
      if (kind === "Bank.bank_lookup") return { tag: "TimedOut" };
      assert.equal(kind, "Bank.bank_payout");
      assert.equal(payload.key, "payout:order");
      assert.equal(payload.amount, 100);
      assert(now < safeUntilMs);
      delivered.push([now - start, safeUntilMs - start]);
      // Each accepted key is remembered for seven days after its first debit.
      if (!commits.length || now - commits.at(-1) >= 7 * day) commits.push(now);
      return now - start >= resumeAge ? { tag: "Paid", value: "receipt" } : { tag: "TimedOut" };
    },
  });
  const original = open("one");
  let queued;
  try {
    const worker = run(original);
    worker.create("p", { req: "order", amount: 100 });
    worker.dispatch("p", { kind: "Approve", payload: { who: "bob", sig: "sig:order:bob", epoch: 1 } });
    await worker.pumpUntilQuiescent("p");
    assert.equal(worker.getState("p").state.tag, "RetryWait");
    now += 5 * day;
    if (pauseAt === 3) {
      await worker.pumpUntilQuiescent("p");
      now += 5000;
    }
    const [timer] = original.findDueTimers("p", now);
    assert.equal(timer.name, "RetryNow");
    assert(worker.dispatch("p", { kind: timer.name, timerId: timer.timerId, payload: { at: timer.dueAtMs } }).accepted);
    const row = original.db.prepare("SELECT safe_until_ms FROM outbox WHERE kind = 'Bank.bank_payout' AND status = 'Pending'").get();
    queued = row.safe_until_ms - start;
    assert.equal(delivered.length, pauseAt - 1);
  } finally { original.close(); }

  now = start + resumeAge;
  const restored = open("two");
  try {
    const worker = run(restored);
    const stats = await worker.pumpUntilQuiescent("p");
    return { queued, delivered, commits: commits.length, expired: stats.intentsExpired, final: worker.getState("p").state.tag };
  } finally { restored.close(); }
}

test("the same payment key and the same request bound can still give two debits", async t => {
  const { verify, build, dir } = project(t);
  writeFileSync(join(dir, "approval.gamma"), read("approval.gamma"));
  assert.equal(new Set(Object.values(variants)).size, 7);
  for (const [name, app] of Object.entries(variants)) {
    const { report } = verify(app, policy, "bounded");
    assert.ok(report.claims.some(c => c.name === "Inv_payment_limit"));
    assert.ok(report.witnesses.some(w => w.name === "Reach_fifth_payment_request" && w.status === "reached"));
    const { payoutFlowMachine: machine } = await build();
    for (const n of [2, 3]) {
      const result = await restarted(machine, join(dir, name + n + ".db"), n);
      const lost = ["wide", "newRequest", "both"].includes(name) ||
        (n === 3 && ["newSaved", "intermediate"].includes(name));
      const why = name + " paused before dispatch " + n;
      assert.equal(result.queued > 7 * day, lost, why);
      assert.equal(result.delivered.length, lost ? n : n - 1, why);
      assert.equal(result.expired, lost ? 0 : 1, why);
      assert.equal(result.commits, lost ? 2 : 1, why);
      assert.equal(result.final, lost ? "Paid" : "NeedsReconciliation", why);
      if (!lost) {
        assert.equal(result.queued, 6 * day, why);
        assert(result.delivered.every(([, cutoff]) => cutoff === 6 * day), why);
      }
    }
    if (name === "good") {
      for (const delta of [-1, 0, 1]) {
        const r = await restarted(machine, join(dir, "boundary" + delta + ".db"), 2, 6 * day + delta);
        assert.equal(r.expired, Number(delta >= 0));
        assert.equal(r.commits, 1);
        assert.equal(r.delivered.length, delta < 0 ? 2 : 1);
        assert.equal(r.final, delta < 0 ? "Paid" : "NeedsReconciliation");
      }
    }
  }
});
