import assert from "node:assert/strict";
import { test } from "node:test";
import { audit } from "./audit.mjs";

function fixture() {
  const order = { operation: "a", body: { id: "case-1", cents: 4200 } };
  return { orders: [order],
    statement: { complete: true, entries: [{ ...structuredClone(order), receipt: "r1" }] },
    outcomes: [{ operation: "a", status: "confirmed", receipt: "r1" }] };
}

test("a previously matching statement can be contradicted by a later commit", () => {
  const t = fixture();
  assert.equal(audit(t).status, "matched");
  t.outcomes.push({ ...t.outcomes[0] }); // same result observed twice
  assert.equal(audit(t).status, "matched");
  t.statement.entries.push({ ...t.orders[0], receipt: "r2" });
  assert.deepEqual(audit(t).problems, [["duplicate-commit", "a"]]);
});

test("positive evidence survives an incomplete statement, absence proves nothing", () => {
  const t = fixture();
  t.statement.complete = false;
  assert.equal(audit(t).status, "inconclusive");
  t.statement.entries[0].body.id = "other";
  assert.deepEqual(audit(t).problems, [["wrong-id", "a"]]);
  t.statement.entries = [];
  assert.equal(audit(t).status, "inconclusive");
  t.statement.complete = true;
  assert.deepEqual(audit(t).problems, [["missing-commit", "a"]]);
  t.outcomes = [];
  assert.equal(audit(t).status, "inconclusive");
});

test("a receipt belongs to one entry and a commit requires an instruction", () => {
  const t = fixture();
  t.statement.entries.push({ ...t.statement.entries[0], operation: "another" });
  assert.deepEqual(audit(t).problems, [
    ["reused-receipt", "r1"], ["unauthorized-commit", "another"], ["wrong-receipt", "a"],
  ]);
});

test("a comparison cannot pass with no orders, conflicting orders or malformed evidence", () => {
  const t = fixture();
  assert.throws(() => audit({ ...t, orders: [] }));
  assert.throws(() => audit({ ...t, orders: [...t.orders, ...t.orders] }));
  assert.throws(() => audit({ ...t, outcomes: [{ operation: "a", status: "unknown" }] }));
  assert.throws(() => audit({ ...t, statement: { entries: [] } }));
  t.orders[0].body.cents = 0;
  assert.throws(() => audit(t));
});
