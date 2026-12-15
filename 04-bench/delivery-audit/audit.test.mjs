import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createRunner, SqliteGammaStore } from "@gamma/runtime";
import { capture } from "./capture.mjs";
import { audit } from "./check.mjs";
import { project } from "../verify-program.mjs";

const day = 86_400_000, began = 1_231_037;
const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const pay = "Bank.bank_payout";

async function program(t) {
  const { verify, build, dir } = project(t);
  writeFileSync(join(dir, "approval.gamma"), read("exp2-payout/approval.gamma"));
  const { report } = verify(read("exp2-payout/payout.gamma"), read("exp2-payout/payout.policy"),
    "bounded", "--fixed-window", pay + "=6d");
  return { report, machine: (await build()).payoutFlowMachine, dir };
}

// Open a fresh connection and boot identity on either side of each pause.
// The observer survives. All production state must come from SQLite.
function schedule(machine, execSend, path) {
  let now = began, boot = 0;
  const nowMs = () => now;
  const observed = capture("one", machine, { execSend, execEmit() {} }, nowMs);
  return {
    at(time) { assert(time >= now); now = time; },
    nowMs,
    async open(fn) {
      const store = new SqliteGammaStore({ dbPath: path, bootId: String(++boot), nowMs, onTrace: observed.onTrace });
      const worker = createRunner(observed.machine, store, observed.effects);
      try {
        await fn(worker, store);
        return observed.snapshot(store);
      } finally { store.close(); }
    },
  };
}

async function retry({ dir, machine }, fault) {
  let debits = 0, rememberedUntil = 0;
  const app = schedule(machine, async ({ kind, payload }) => {
    if (kind === "Checks.run_budget" || kind === "Checks.run_compliance") return { tag: "Pass" };
    if (kind === "Bank.bank_lookup") return { tag: "TimedOut" };
    assert.equal(kind, pay);
    assert.deepEqual([payload.key, payload.amount], ["payout:q", 109]);
    if (app.nowMs() >= rememberedUntil) {
      debits++;
      rememberedUntil = app.nowMs() + 7 * day;
    }
    return debits === 1 ? { tag: "TimedOut" } : { tag: "Paid", value: "receipt" };
  }, join(dir, fault + ".db"));

  const initial = await app.open(async worker => {
    worker.create("one", { req: "q", amount: 109 });
    worker.dispatch("one", { kind: "Approve", payload: { who: "x", sig: "sig:q:x", epoch: 1 } });
    app.at(began + 47);
    await worker.pumpUntilQuiescent("one");
    assert.equal(worker.getState("one").state.tag, "RetryWait");
  });

  app.at(began + 47 + 5 * day);
  const queued = await app.open((worker, store) => {
    const [timer] = store.findDueTimers("one", app.nowMs());
    assert(worker.dispatch("one", { kind: "RetryNow", timerId: timer.timerId, payload: { at: timer.dueAtMs } }).accepted);
    if (fault === "stored") {
      const changed = store.db.prepare("UPDATE outbox SET safe_until_ms=safe_until_ms+? WHERE status='Pending'").run(2 * day);
      assert.equal(changed.changes, 1);
    }
  });

  app.at(began + 47 + 7 * day + 1);
  const final = await app.open(worker => worker.pumpUntilQuiescent("one"));
  return { initial, queued, final, debits };
}

test("a date can drift after verification and still produce a well-typed payment", async t => {
  const app = await program(t);
  const { report, machine } = app;
  const original = await retry(app, "original");
  assert.equal(original.debits, 1);
  assert.equal(audit(report, original.initial).timers, 3);
  assert.deepEqual(audit(report, original.queued).observedWindows, [pay]);
  const result = audit(report, original.final);
  assert.equal(result.expired, 1);
  assert.equal(result.commands, 5);
  assert.equal(result.calls, 4);
  assert.equal(original.final.commits.at(-1).state, "NeedsReconciliation");

  const stored = await retry(app, "stored");
  assert.equal(stored.debits, 2);
  assert.equal(stored.final.commits.at(-1).state, "Paid");
  assert.throws(() => audit(report, stored.queued), /saved command differs/);
  assert.throws(() => audit(report, stored.final), /adapter request differs/);

  // Alter only the executable. Now the decision, stored row and claim
  // agree with one another and disagree with the reviewed source rule.
  const wrong = { ...machine, step(...args) {
    const result = machine.step(...args);
    if (args[1].kind === "RetryNow") result.outboxCmds[0].safeUntilMs += 2 * day;
    return result;
  } };
  const compiled = await retry({ ...app, machine: wrong }, "compiled");
  assert.equal(compiled.debits, 2);
  assert.throws(() => audit(report, compiled.queued), /decision changed the first deadline/);
  assert.throws(() => audit(report, compiled.final), /decision changed the first deadline/);

  for (const [change, diagnostic] of [
    [r => r.decisions.shift(), /missing committed/],
    [r => r.commits.pop(), /missing committed/],
    [r => { r.commits[2].active = ["Other"]; }, /pending operations differ/],
    [r => { r.outbox[1].timeout_ms++; }, /saved command differs/],
    [r => { r.outbox[1].payload_json = "broken"; }, /invalid saved payload/],
    [r => { r.outbox[1].attempt_id = r.outbox[0].attempt_id; }, /unexpected saved attempt/],
    [r => { r.outbox[0].claim_gen++; }, /inconsistent delivery/],
    [r => { r.outbox.at(-1).status = "Pending"; }, /inconsistent delivery/],
    [r => { r.outbox.at(-1).safe_until_ms--; }, /saved command differs/],
    [r => { r.outbox[0].payload_json = '{"req":"q","amount":1}'; }, /saved command differs/],
    [r => { r.calls[2].claim.payload.key = "other"; }, /adapter request differs/],
    [r => { r.calls[2].claim.instanceId = "other"; }, /unexpected adapter call/],
    [r => { r.calls[2].at = r.calls[2].claim.safeUntilMs; }, /outside window/],
    [r => { r.calls[1].reply.tag = "Fail"; }, /answer differs/],
    [r => { r.calls[1].claim.payload.amount = 1; }, /adapter request differs/],
    [r => { r.calls[0].claim.attemptId = r.calls[1].claim.attemptId; }, /adapter request differs/],
    [r => r.calls.pop(), /answer differs/],
    [r => { r.timers[0].status = "Fired"; }, /timer status differs/],
    [r => { r.timers[1].due_at_ms--; }, /stored timer differs/],
    [r => { r.decisions.at(-1).now = r.commits.at(-1).now = began + 47 + 6 * day - 1; }, /invalid expiry/],
  ]) {
    const altered = structuredClone(original.final);
    change(altered);
    assert.throws(() => audit(report, altered), diagnostic);
  }
});

test("all three payout timers survive a restart and the approval can expire without a payment", async t => {
  const { machine, report, dir } = await program(t);
  for (const offset of [-1, 0, 1]) {
    const app = schedule(machine, async () => ({ tag: "Pass" }), join(dir, "approve" + offset + ".db"));
    const first = await app.open(async worker => {
      worker.create("one", { req: "q", amount: 109 });
      app.at(began + 700);
      await worker.pumpUntilQuiescent("one");
    });
    assert.equal(first.timers[0].due_at_ms, began + 30_000);
    assert.equal(first.timers[1].due_at_ms, began + 700 + day);
    app.at(began + 700 + day + offset);
    const again = await app.open(worker => worker.pumpUntilQuiescent("one"));
    assert.equal(again.commits.at(-1).state, offset < 0 ? "WaitingApproval" : "Rejected");
    assert.deepEqual(audit(report, again).observedWindows, []);

    const checking = schedule(machine, async ({ kind }) => ({
      tag: kind.startsWith("Checks.cancel_") ? "Drained" : "Pass",
    }), join(dir, "checking" + offset + ".db"));
    await checking.open(worker => worker.create("one", { req: "q", amount: 109 }));
    checking.at(began + 30_000 + offset);
    const result = await checking.open(worker => worker.pumpUntilQuiescent("one"));
    assert.equal(result.commits.at(-1).state, offset < 0 ? "WaitingApproval" : "Rejected");
    assert.equal(audit(report, result).commands, offset < 0 ? 2 : 4);
    assert.deepEqual(result.calls.map(c => c.claim.kind).sort(), offset < 0 ?
      ["Checks.run_budget", "Checks.run_compliance"] : ["Checks.cancel_budget", "Checks.cancel_compliance"]);

    let payments = 0;
    const pending = schedule(machine, async ({ kind }) => {
      if (kind.startsWith("Checks.")) return { tag: "Pass" };
      if (kind === pay && ++payments === 2) return { tag: "Paid", value: "receipt" };
      return { tag: "TimedOut" };
    }, join(dir, "retry" + offset + ".db"));
    await pending.open(async worker => {
      worker.create("one", { req: "q", amount: 109 });
      await worker.pumpUntilQuiescent("one");
      pending.at(began + 2_125);
      worker.dispatch("one", { kind: "Approve", payload: { who: "x", sig: "sig:q:x", epoch: 1 } });
      await worker.pumpUntilQuiescent("one");
    });
    pending.at(began + 2_125 + 5_000 + offset);
    const retry = await pending.open(worker => worker.pumpUntilQuiescent("one"));
    assert.equal(retry.commits.at(-1).state, offset < 0 ? "RetryWait" : "Paid");
    assert.equal(payments, offset < 0 ? 1 : 2);
    assert.deepEqual(audit(report, retry).observedWindows, [pay]);
  }
});

test("Pi review data, a timer and a lost write result survive the same checks", async t => {
  const { verify, build, dir } = project(t);
  const { report } = verify(read("exp7-pi/proposal.gamma"), read("exp7-pi/proposal.policy"), "bounded");
  const { proposalMachine: machine } = await build();
  for (const fault of ["normal", "row", "compiled"]) {
    const wrong = { ...machine, step(...args) {
      const result = machine.step(...args);
      if (fault === "compiled" && args[1].kind === "Approve") result.timers[0].delayMs--;
      return result;
    } };
    const app = schedule(wrong, async ({ kind, payload }) => {
      assert.equal(payload.id, "review");
      if (kind === "Tools.begin") return { tag: "Saved" };
      if (kind === "Tools.review") return { tag: "Checked", value: { first: "x", second: "y" } };
      assert.equal(payload.text, "after:x,y");
      if (kind === "Tools.finish") return { tag: "TimedOut" };
      assert.equal(kind, "Tools.receipt");
      return { tag: "Found" };
    }, join(dir, "pi-" + fault + ".db"));
    await app.open(async (worker, store) => {
      worker.create("one", { id: "review" });
      await worker.pumpUntilQuiescent("one");
      app.at(began + 31);
      worker.dispatch("one", { kind: "Approve" });
      if (fault === "row") {
        const update = store.db.prepare("UPDATE timers SET due_at_ms=due_at_ms-1 WHERE name='Elapsed'").run();
        assert.equal(update.changes, 1);
      }
    });
    app.at(began + 31 + 29);
    const early = await app.open(worker => worker.pumpUntilQuiescent("one"));
    if (fault !== "normal") {
      assert.equal(early.commits.at(-1).state, "Done");
      assert.throws(() => audit(report, early), fault === "row" ? /stored timer differs/ : /timer differs from declaration/);
      continue;
    }
    assert.equal(early.commits.at(-1).state, "Delaying");
    assert.equal(audit(report, early).calls, 2);
    app.at(began + 31 + 30);
    const final = await app.open(worker => worker.pumpUntilQuiescent("one"));
    assert.equal(final.commits.at(-1).state, "Done");
    assert.equal(audit(report, final).calls, 4);
    const changed = structuredClone(final);
    changed.calls[1].reply.value.first = "wrong";
    assert.throws(() => audit(report, changed), /answer differs/);
  }
});
