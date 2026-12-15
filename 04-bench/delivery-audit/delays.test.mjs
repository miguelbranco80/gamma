import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { audit } from "./check.mjs";
import { began, day, pay, program, schedule } from "./fixture.mjs";

// Model one atomic recipient transaction per copy. The order of commits
// can differ from the order of sends. No receipt is ever delivered back.
function settle(copies, check) {
  const keep = new Map(), answers = [];
  let previous = 0;
  for (const { call, commit } of copies) {
    const { at, claim: { payload, safeUntilMs } } = call;
    assert(Number.isSafeInteger(commit) && commit >= previous && commit >= at);
    previous = commit;
    const remembered = keep.get(payload.key);
    if (check === "commit" && commit >= safeUntilMs) {
      answers.push("late");
    } else if (remembered && commit < remembered.expires) {
      assert.deepEqual(payload, remembered.intent);
      answers.push("duplicate");
    } else {
      keep.set(payload.key, { expires: commit + 7 * day, intent: structuredClone(payload) });
      answers.push("posted");
    }
  }
  return answers;
}

test("the same audited run permits one or two postings depending on recipient time", async t => {
  const { report, machine, dir } = await program(t);
  const first = began + 47, cutoff = first + 6 * day, pruned = first + 7 * day;
  const app = schedule(machine, async ({ kind }) => {
    if (kind === "Checks.run_budget" || kind === "Checks.run_compliance") return { tag: "Pass" };
    assert([pay, "Bank.bank_lookup"].includes(kind));
    return { tag: "TimedOut" };
  }, join(dir, "delayed.db"));
  const pump = worker => worker.pumpUntilQuiescent("one");

  await app.open(async worker => {
    worker.create("one", { req: "q", amount: 109 });
    worker.dispatch("one", { kind: "Approve", payload: { who: "x", sig: "sig:q:x", epoch: 1 } });
    app.at(first);
    await pump(worker);
    assert.equal(worker.getState("one").state.tag, "RetryWait");
  });
  app.at(cutoff - 1);
  const retry = await app.open(pump);
  assert.equal(retry.commits.at(-1).state, "RetryWait");
  app.at(cutoff - 1 + 5_000);
  const history = await app.open(pump);
  assert.equal(history.commits.at(-1).state, "NeedsReconciliation");
  assert.deepEqual(audit(report, history).observedWindows, [pay]);
  const calls = history.calls.filter(c => c.claim.kind === pay);
  assert.deepEqual(calls.map(c => [c.at, c.claim.safeUntilMs, c.claim.payload.key, c.claim.payload.amount]),
    [[first, cutoff, "payout:q", 109], [cutoff - 1, cutoff, "payout:q", 109]]);
  assert.deepEqual(calls[0].claim.payload, calls[1].claim.payload);
  assert(calls.every(c => c.reply.tag === "TimedOut" && c.claim.timeoutMs === 10_000));

  const copy = (i, commit) => ({ call: calls[i], commit });
  for (const offset of [-1, 0, 1]) {
    const commits = [copy(0, first), copy(1, pruned + offset)];
    // One day in a queue is just inside the remembered interval.
    assert.equal(commits[1].commit - calls[1].at, day + 1 + offset);
    assert.deepEqual(settle(commits, "retention"), ["posted", offset < 0 ? "duplicate" : "posted"]);
    assert.deepEqual(settle(commits, "commit"), ["posted", "late"]);
  }
  // The second send can be the first one seen by the recipient.
  const reversed = [copy(1, cutoff - 1), copy(0, cutoff), copy(0, cutoff + 7 * day)];
  assert.deepEqual(settle(reversed, "retention"), ["posted", "duplicate", "posted"]);
  assert.deepEqual(settle(reversed, "commit"), ["posted", "late", "late"]);
  // Dropping every late copy guarantees no duplicate but can lose all progress.
  assert.deepEqual(settle([copy(1, cutoff), copy(0, pruned)], "commit"), ["late", "late"]);
});
