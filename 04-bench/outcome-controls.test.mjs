// Small exhaustive controls. Neither oracle walks the implementation's
// queue or expands the implementation's result templates.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { defineOutcome } from "../runtime/src/outcome.ts";
import { writeBound } from "../compiler/bin/model/outcome-static.mjs";

test("the payment audit agrees with a two-order ledger and receipt comparison", () => {
  const file = new URL("./exp2-payout/intro/payout.outcomes.json", import.meta.url);
  const rule = defineOutcome(JSON.parse(readFileSync(file, "utf8")));
  const orders = [{ operation: "A", args: { id: "α", cents: 983 } },
    { operation: "B", args: { id: "β", cents: 494 } }];
  const rows = [null];
  for (const operation of ["A", "B", "unknown", null]) {
    for (const body of [orders[0].args, orders[1].args, { id: "α", cents: 984 }]) {
      for (const receipt of ["a", "b"]) rows.push({ operation, body, receipt });
    }
  }
  const answers = [null, { tag: "NeedsReview" }, ...["a", "b", "c"].map(value => ({ tag: "Paid", value }))];

  function verdict(complete, entries, results) {
    // A receipt identifies one order, even in a partial statement.
    const paid = results.filter(r => r.value.tag === "Paid");
    const known = complete && entries.every(r => r.operation !== null);
    if (entries.some(r => r.operation === "unknown")) return "violated";
    if (entries.length === 2 && entries[0].receipt === entries[1].receipt) return "violated";
    if (paid.length === 2 && paid[0].value.value === paid[1].value.value) return "violated";
    for (const { operation, args } of orders) {
      const own = entries.filter(r => r.operation === operation);
      const receipt = paid.find(r => r.operation === operation)?.value.value;
      if (own.length > 1 || (known && receipt && !own.length)) return "violated";
      for (const row of entries) {
        if (row.operation !== operation && row.receipt !== receipt) continue;
        if (row.body.id !== args.id || row.body.cents !== args.cents) return "violated";
        if (receipt && receipt !== row.receipt) return "violated";
        if (row.operation !== null && row.operation !== operation) return "violated";
      }
    }
    return known && paid.length === 2 ? "matched" : "inconclusive";
  }

  const counts = { matched: 0, violated: 0, inconclusive: 0 };
  for (const complete of [true, false]) for (const first of rows) for (const second of rows) {
    const entries = [first, second].filter(Boolean);
    for (const a of answers) for (const b of answers) {
      const results = [a, b].flatMap((value, i) => value ? [{ operation: orders[i].operation, value }] : []);
      const history = { orders, statement: { complete, entries }, results };
      const expected = verdict(complete, entries, results);
      const actual = rule.audit(history).status;
      if (actual !== expected) assert.equal(actual, expected, JSON.stringify(history));
      counts[actual]++;
    }
  }
  assert.deepEqual(counts, { matched: 4, violated: 29688, inconclusive: 1558 });
});

test("the send bound agrees with transitive closure on all three-state graphs", () => {
  let count = 0, repeats = 0;
  const states = [0, 1, 2];
  // Each edge is absent, a read, or a write. Include self loops.
  for (let pattern = 0; pattern < 3 ** 9; pattern++) {
    const edges = [], writes = [];
    const reachable = states.map(i => states.map(j => i === j));
    let value = pattern;
    for (const from of states) for (const to of states) {
      const kind = value % 3;
      value = Math.floor(value / 3);
      if (!kind) continue;
      const edge = { from, to, sends: kind === 2 ? ["O.write"] : ["O.read"] };
      if (kind === 2) writes.push(edge);
      edges.push(edge);
      reachable[from][to] = true;
    }
    for (const k of states) for (const i of states) for (const j of states)
      reachable[i][j] ||= reachable[i][k] && reachable[k][j];

    for (const start of states) for (const sent of [true, false]) {
      const twice = writes.some(first => reachable[start][first.from] &&
        (sent || writes.some(second => reachable[first.to][second.from])));
      const routes = [{ from: null, to: start, sends: sent ? ["O.write"] : [] }, ...edges];
      for (const recipient of ["append", "idempotent"]) {
        const result = writeBound({ recipient, write: { op: "O.write" } }, routes);
        const expected = !twice ? "at-most-one" : recipient === "append" ? "unverified" : "requires-idempotence";
        if (result.status !== expected) assert.equal(result.status, expected, JSON.stringify(routes));
        count++;
        if (twice && recipient === "append") repeats++;
      }
    }
  }
  assert.equal(count, 236196);
  assert.equal(repeats, 103806);
});
