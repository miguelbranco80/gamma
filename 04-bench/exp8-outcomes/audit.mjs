// Business rule over the external instruction, recipient statement and
// caller-visible result. No Gamma imports, transitions or call counts.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";

const key = x => typeof x === "string" && x.length > 0;
const payment = body => Object.hasOwn(body, "cents");

export function audit({ orders, statement, outcomes }) {
  assert.ok(Array.isArray(orders) && orders.length, "Missing instructions");
  assert.ok(Array.isArray(statement.entries) && Array.isArray(outcomes));
  assert.equal(typeof statement.complete, "boolean");
  const intended = new Map();
  for (const { operation, body } of orders) {
    assert.ok(key(operation) && !intended.has(operation), "Each authorization needs a unique operation");
    assert.ok(key(body.id) && Object.keys(body).length === 2);
    assert.ok(payment(body) ? Number.isSafeInteger(body.cents) && body.cents > 0 : typeof body.text === "string");
    intended.set(operation, body);
  }
  const problems = [], gaps = [];
  if (!statement.complete) gaps.push(["partial-statement"]);
  const rows = new Map(), receipts = new Map();
  for (const { operation, body, receipt } of statement.entries) {
    assert.ok(key(receipt) && typeof body === "object" && body !== null);
    if (receipts.has(receipt)) problems.push(["reused-receipt", receipt]);
    receipts.set(receipt, { operation, body });
    if (operation === null) { gaps.push(["unlinked-entry", receipt]); continue; }
    assert.ok(key(operation));
    if (!intended.has(operation)) { problems.push(["unauthorized-commit", operation]); continue; }
    if (!rows.has(operation)) rows.set(operation, []);
    rows.get(operation).push(receipt);
    const wanted = intended.get(operation);
    if (body.id !== wanted.id) problems.push(["wrong-id", operation]);
    else if (!isDeepStrictEqual(body, wanted)) problems.push([payment(wanted) ? "wrong-amount" : "wrong-text", operation]);
  }
  const complete = gaps.length === 0;
  const confirmed = new Set();
  for (const { operation, status, receipt } of outcomes) {
    assert.ok(intended.has(operation), "Unexpected result");
    if (status === "review") { gaps.push(["review", operation]); continue; }
    assert.equal(status, "confirmed");
    confirmed.add(operation);
    const recorded = rows.get(operation) ?? [];
    if (complete && !recorded.length) problems.push(["missing-commit", operation]);
    else if (payment(intended.get(operation))) {
      const row = receipts.get(receipt);
      if (!key(receipt) || (!row && statement.complete) || (row && row.operation !== null && row.operation !== operation))
        problems.push(["wrong-receipt", operation]);
      else if (row && row.operation === null && !isDeepStrictEqual(row.body, intended.get(operation)))
        problems.push(["receipt-conflict", operation]);
    }
  }
  for (const operation of intended.keys()) {
    if ((rows.get(operation)?.length ?? 0) > 1) problems.push(["duplicate-commit", operation]);
    if (!confirmed.has(operation) && !outcomes.some(r => r.operation === operation)) gaps.push(["no-result", operation]);
  }
  return { status: problems.length ? "violated" : gaps.length ? "inconclusive" : "matched", problems, gaps };
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  try {
    if (process.argv.length !== 3) throw Error("Usage: node audit.mjs evidence.json");
    const result = audit(JSON.parse(readFileSync(process.argv[2], "utf8")));
    console.log(JSON.stringify(result, null, 2));
    process.exitCode = { matched: 0, violated: 1, inconclusive: 2 }[result.status];
  } catch (err) {
    console.error("Invalid evidence.", err.message);
    process.exitCode = 3;
  }
}
