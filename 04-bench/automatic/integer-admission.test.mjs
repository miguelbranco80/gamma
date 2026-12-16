// Exercise ordinary generated JavaScript and SQLite. No proof or model
// code decides which values should be admitted.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { ArithmeticError, ContractError, createRunner, ProtocolError, RefinementError, SqliteGammaStore } from "@gamma/runtime";
import { compile } from "../../compiler/bin/model/load.mjs";

const gamma = resolve(import.meta.dirname, "../../compiler/bin/gamma");
const limit = Number.MAX_SAFE_INTEGER;
const invalid = [1.5, NaN, Infinity, -Infinity, limit + 1, -limit - 1, "1", null];

function temporary(t) {
  const dir = mkdtempSync(join(tmpdir(), "gamma-integers-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const units = `module Units version 1
type Base = Nat
type Small = Base where self < 10
type Positive = Int where self > 0
type Limited = Positive where self < 20
type Batch {
  active: Bool,
  instant: Instant,
  sizes: List<Small>,
  attempts: Map<AttemptId, Result<Duration, String>>,
  sample: Option<Limited>
}
type Active = Batch where self.active`;

const source = `module Ledger version 1
use "./units.gamma"
type Item { size: Small }
type Offer = Offered(Item) | Empty
states v1 { terminal Done(Int) }
machine Ledger {
  init(n: Int) => enter Done(n)
}
view v1 -> Nat { Done(n) => n - 1 }
view v2 -> Small { Done(n) => n }
view v3 -> Limited { Done(n) => n }
view v4 -> Offer { Done(n) => Offered(Item { size: n }) }
view v5 -> Result<Duration, String> { Done(n) => Ok(n) }
view v6 -> Option<AttemptId> { Done(n) => Some(n) }
view v7 -> Instant { Done(n) => n }`;

test("exported assertions check every base and member, even in a library without functions", async t => {
  const dir = temporary(t);
  const file = join(dir, "units.gamma");
  writeFileSync(file, units);
  const { bindings: api } = await compile(gamma, file);
  for (const value of invalid) {
    assert.throws(() => api.assertSmall(value), ProtocolError);
    assert.throws(() => api.assertLimited(value), RefinementError);
  }
  assert.equal(api.assertSmall(-0), 0);
  assert.throws(() => api.assertSmall(-1), ProtocolError);
  assert.throws(() => api.assertSmall(10), RefinementError);
  assert.throws(() => api.assertLimited(0), { name: "RefinementError", typeName: "Positive" });
  assert.throws(() => api.assertLimited(20), { name: "RefinementError", typeName: "Limited" });
  const ok = { active: true, instant: -limit, sizes: [0, 9],
    attempts: [[limit, { tag: "Ok", value: 0 }]], sample: { tag: "Some", value: 19 } };
  assert.deepEqual(api.assertActive(ok), ok);
  for (const [change, error] of [
    [{ active: false }, RefinementError],
    [{ instant: Infinity }, ProtocolError],
    [{ sizes: [0, 1.5] }, ProtocolError],
    [{ sizes: [0, 10] }, RefinementError],
    [{ attempts: [[-1, { tag: "Ok", value: 1 }]] }, ProtocolError],
    [{ attempts: [[1, { tag: "Ok", value: -1 }]] }, ProtocolError],
    [{ sample: { tag: "Some", value: 0 } }, RefinementError],
  ]) assert.throws(() => api.assertActive({ ...ok, ...change }), error);
});

test("a valid commit cannot authorize an invalid computed public result after reopening", async t => {
  const dir = temporary(t);
  const file = join(dir, "ledger.gamma"), dbPath = join(dir, "ledger.sqlite");
  writeFileSync(join(dir, "units.gamma"), units);
  writeFileSync(file, source);
  const { bindings: { ledgerMachine: m, ledgerViews: views } } = await compile(gamma, file);
  const closeAndRead = [-limit, -1, 0, 1, 9, 10, 19, 20, limit];
  const writer = new SqliteGammaStore({ dbPath, bootId: "writer", nowMs: () => 0 });
  try {
    for (const n of invalid) assert.throws(() => writer.createInstance(m, "invalid", { n }), ProtocolError);
    assert.equal(writer.getState("invalid"), null);
    for (const n of closeAndRead) writer.createInstance(m, String(n), { n });
  } finally { writer.close(); }
  const reader = new SqliteGammaStore({ dbPath, bootId: "reader", nowMs: () => 1 });
  t.after(() => reader.close());
  for (const n of closeAndRead) {
    const { state } = reader.getState(String(n));
    assert.deepEqual(state, { tag: "Done", value: n });
    const check = (name, expected, error) => {
      if (error) assert.throws(() => views[name](state), error, name + " on " + n);
      else assert.deepEqual(views[name](state), expected);
    };
    const small = n < 0 ? ProtocolError : n >= 10 ? RefinementError : undefined;
    check("v1", n - 1, n === -limit ? ArithmeticError : n < 1 ? ProtocolError : undefined);
    check("v2", n, small);
    check("v3", n, n > 0 && n < 20 ? undefined : RefinementError);
    check("v4", { tag: "Offered", value: { size: n } }, small);
    check("v5", { tag: "Ok", value: n }, n < 0 ? ProtocolError : undefined);
    check("v6", { tag: "Some", value: n }, n < 0 ? ProtocolError : undefined);
    check("v7", n);
    assert.deepEqual(reader.getState(String(n)).state, state);
  }
});

test("reopened payout checks and the bank receive exactly the admitted amount", async t => {
  const dbPath = join(temporary(t), "orders.sqlite");
  const file = resolve(import.meta.dirname, "../exp2-payout/payout.gamma");
  const { bindings: { payoutFlowMachine: m, payoutFlowViews: views } } = await compile(gamma, file);
  const writer = new SqliteGammaStore({ dbPath, bootId: "first", nowMs: () => 0 });
  const amounts = [1, limit];
  try {
    for (const amount of [0, -1, ...invalid]) {
      assert.throws(() => writer.createInstance(m, "bad", { req: "bad", amount }), RefinementError);
      assert.equal(writer.getState("bad"), null);
    }
    assert.deepEqual(writer.db.prepare("SELECT * FROM outbox").all(), []);
    for (const amount of amounts) {
      const req = "order-" + amount;
      writer.createInstance(m, req, { req, amount });
      const approve = epoch => writer.dispatchEvent(m, req, { kind: "Approve",
        payload: { who: "A", sig: "sig:" + req + ":A", epoch } });
      assert.throws(() => approve(1.5), ProtocolError);
      assert.ok(approve(limit).deferred);
    }
    // Damage one sibling in each of two real pending groups. The second
    // edit is a legal Amount belonging to the wrong order.
    for (const [req, changed] of [["fraction", 1.5], ["mismatch", 8]]) {
      writer.createInstance(m, req, { req, amount: 7 });
      writer.db.prepare("UPDATE outbox SET payload_json=json_set(payload_json,'$.amount',?) WHERE instance_id=? AND attempt_id=2")
        .run(changed, req);
    }
  } finally { writer.close(); }
  const reader = new SqliteGammaStore({ dbPath, bootId: "second", nowMs: () => 1 });
  t.after(() => reader.close());
  const sent = [];
  const runner = createRunner(m, reader, {
    execEmit() {},
    async execSend(claim) {
      sent.push(claim);
      return claim.kind === "Bank.bank_payout" ? { tag: "Paid", value: "receipt" } : { tag: "Pass" };
    },
  });
  for (const [req, error] of [["fraction", RefinementError], ["mismatch", ContractError]]) {
    await assert.rejects(runner.pump(req), error);
    assert.equal(sent.length, 0);
    const rows = reader.db.prepare("SELECT status,claim_gen FROM outbox WHERE instance_id=?").all(req);
    assert.equal(rows.length, 2);
    assert.ok(rows.every(r => r.status === "Pending" && r.claim_gen === 0));
  }
  for (const amount of amounts) {
    const req = "order-" + amount;
    await runner.pumpUntilQuiescent(req);
    assert.equal(views.v1(reader.getState(req).state), "Paid");
    const calls = sent.filter(c => c.instanceId === req);
    assert.deepEqual(calls.map(c => c.kind).sort(), ["Bank.bank_payout", "Checks.run_budget", "Checks.run_compliance"]);
    assert.deepEqual(calls.map(c => c.payload.amount), [amount, amount, amount]);
    const bank = calls.find(c => c.kind === "Bank.bank_payout");
    assert.equal(bank.payload.token.epoch, limit);
    assert.equal(bank.safeUntilMs, 1 + 6 * 86_400_000);
  }
});

test("a reopened payout refuses malformed or already allocated counters before the first call", async t => {
  const file = resolve(import.meta.dirname, "../exp2-payout/payout.gamma");
  const { bindings: { payoutFlowMachine: m, payoutFlowViews: views } } = await compile(gamma, file);
  for (const [field, value, allowed] of [
    ["attempt_id", 1, true], ["next_attempt_id", 7, true],
    ["attempt_id", -1], ["attempt_id", 0], ["attempt_id", 1.5], ["attempt_id", 4],
    ["claim_gen", -2], ["claim_gen", 1.5], ["next_attempt_id", -2],
    ["next_attempt_id", 1.5], ["next_attempt_id", 1],
  ]) {
    const dbPath = join(temporary(t), "payout.sqlite");
    const writer = new SqliteGammaStore({ dbPath, bootId: "writer", nowMs: () => 0 });
    try {
      writer.createInstance(m, "a", { req: "a", amount: 7 });
      writer.dispatchEvent(m, "a", { kind: "Approve", payload: { who: "A", sig: "sig:a:A", epoch: 3 } });
      const edit = field === "next_attempt_id" ? "UPDATE envelopes SET next_attempt_id=?" :
        "UPDATE outbox SET " + field + "=? WHERE attempt_id=1";
      assert.equal(writer.db.prepare(edit).run(value).changes, 1);
    } finally { writer.close(); }

    const reader = new SqliteGammaStore({ dbPath, bootId: "reader", nowMs: () => 1 });
    try {
      const sent = [], runner = createRunner(m, reader, {
        execEmit() {},
        async execSend(c) {
          sent.push(c.attemptId);
          return c.kind === "Bank.bank_payout" ? { tag: "Paid", value: "receipt" } : { tag: "Pass" };
        },
      });
      if (allowed) {
        reader.upgrade(m);
        await runner.pumpUntilQuiescent("a");
        assert.equal(views.v1(reader.getState("a").state), "Paid");
        assert.deepEqual(sent, [1, 2, value === 7 ? 7 : 3]);
      } else {
        const rows = () => reader.db.prepare("SELECT * FROM outbox ORDER BY attempt_id").all();
        const pending = rows();
        assert.throws(() => reader.upgrade(m), ProtocolError);
        await assert.rejects(runner.pump("a"), ProtocolError);
        assert.deepEqual(sent, []);
        assert.deepEqual(rows(), pending);
      }
    } finally { reader.close(); }
  }
});
