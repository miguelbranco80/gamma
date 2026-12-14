// Run each variant against the *unchanged* graph from the original program.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createRunner, SqliteGammaStore } from "../../../../runtime/src/index.ts";
import { compare } from "./conform.mjs";
import { apps } from "./build.mjs";

async function mutate(dir, name, from, to) {
  const file = join(dir, name + ".gamma"), binding = join(dir, name + ".ts");
  const source = readFileSync(resolve(import.meta.dirname, apps.Payout.path), "utf8");
  assert.equal(source.split(from).length, 2);
  writeFileSync(file, source.replace(from, to));
  execFileSync(resolve(import.meta.dirname, "../../../../compiler/bin/gamma"), ["build", file, binding, "--local"]);
  return (await import(binding)).payoutMachine;
}

async function bank(machine) {
  const store = new SqliteGammaStore({ dbPath: ":memory:", bootId: "bank" });
  const sent = [];
  const runner = createRunner(machine, store, {
    execEmit() { assert.fail(); },
    async execSend(claim) {
      sent.push(claim.payload);
      return { tag: "Posted", value: "receipt" };
    },
  });
  try {
    runner.create("case-1", { id: "case-1", cents: 4200 });
    await runner.pump("case-1");
    assert.equal(runner.getState("case-1").state.tag, "Paid");
    assert.equal(sent.length, 1);
    return sent[0];
  } finally { store.close(); }
}

async function mismatch(promise, pattern) {
  try { await promise; }
  catch (e) {
    assert.ok(e instanceof assert.AssertionError);
    assert.match(e.message, pattern);
    return { expected: e.expected, observed: e.actual, where: e.message.split("\n")[0] };
  }
  assert.fail("the faulty implementation was accepted");
}

export async function controls(dir, machine, cases) {
  if (machine.name === "Deadline") {
    class Late extends SqliteGammaStore {
      findDueTimers(id, now) { return super.findDueTimers(id, now - 1); }
    }
    const late = await mismatch(compare(machine, cases, Late), /^sweep mismatch/);
    assert.equal(late.expected.label, "Fire");
    assert.notEqual(late.observed.label, "Fire");
    return { late };
  }
  if (machine.name !== "Payout") return {};

  class Early extends SqliteGammaStore {
    findAbandonedDispatched(id, now) {
      const row = this.db.prepare("SELECT * FROM outbox WHERE kind='Bank.pay' AND status='Dispatched' AND lease_until_ms <= ?").get(now);
      if (!row) return super.findAbandonedDispatched(id, now);
      return [{ instanceId: id, attemptId: row.attempt_id, claimGen: row.claim_gen, kind: row.kind, readonly: false }];
    }
  }
  const early = await mismatch(compare(machine, cases, Early), /^sweep mismatch/);
  assert.deepEqual(early.observed.events, ["Bank.pay::UncertainCrash"]);
  assert.equal(early.expected.label, "Park");
  assert.deepEqual(early.observed.sends, ["Bank.lookup"]);

  const wrong = await mutate(dir, "missing", "on Bank.lookup::Found(receipt) => {\n      enter Paid(receipt)\n    }",
    "on Bank.lookup::Found(receipt) => { enter NeedsReview }");
  const receipt = await mismatch(compare(wrong, cases), /^event mismatch Bank.lookup::Found/);
  assert.equal(receipt.expected.state, "Paid");
  assert.equal(receipt.observed.state, "NeedsReview");

  const other = await mutate(dir, "recipient", "send Bank.pay(id, cents", 'send Bank.pay("other", cents');
  const { snapshots, deliveries } = await compare(other, cases);
  const expected = await bank(machine), observed = await bank(other);
  assert.deepEqual(expected, { id: "case-1", cents: 4200 });
  assert.deepEqual(observed, { id: "other", cents: 4200 });
  return { early, receipt, address: { snapshots, deliveries, expected, observed } };
}
