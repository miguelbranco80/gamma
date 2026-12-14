// No contract appended. Can an integration check a generated client
// against an independent instruction and statement, including on restart?
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { isDeepStrictEqual } from "node:util";
import { checkedSend } from "../../runtime/src/index.ts";
import { audit } from "./audit.mjs";
import { compile } from "./programs.mjs";

const root = mkdtempSync(join(tmpdir(), "gamma-boundary-"));
after(() => rmSync(root, { recursive: true, force: true }));
const order = { operation: "A", body: { id: "case-1", cents: 4200 } };
const original = await import(compile(join(root, "original"), "payout"));
const changed = await import(compile(join(root, "changed"), "wrongId"));

function fixture({ source = original, fault = "", checkLookup = true } = {}) {
  // The recipient outlives both clients. This fixture represents a single
  // job and one trusted order. The separate process tests use two databases.
  const db = join(mkdtempSync(join(root, "case-")), "machine.sqlite");
  const entries = [], calls = [];
  function verified(receipt) {
    return audit({ orders: [order], statement: { complete: true, entries },
      outcomes: [{ operation: order.operation, status: "confirmed", receipt }] }).status === "matched";
  }
  const pay = checkedSend(async body => {
    calls.push("pay");
    if (fault === "rewrite") body.id = "other";
    for (let i = 0; i < (fault === "duplicate" ? 2 : 1); i++)
      entries.push({ operation: order.operation, body: { ...body }, receipt: "r" + i });
    return { tag: "Posted", value: "r0" };
  }, {
    authorize: (request, attempt) => attempt.instanceId === "job" && isDeepStrictEqual(request, order.body),
    verify: (_, reply) => reply.tag === "Posted" && verified(reply.value),
  });
  const lookup = async () => {
    calls.push("lookup");
    return entries.length ? { tag: "Found", value: entries[0].receipt } : { tag: "Missing" };
  };
  const checkedLookup = checkedSend(lookup, {
    authorize: ({ id }, attempt) => attempt.instanceId === "job" && id === order.body.id,
    verify: (_, reply) => reply.tag === "Missing" ? entries.length === 0 : reply.tag === "Found" && verified(reply.value),
  });
  return { entries, calls, open: () => source.createPayout({
    db, externals: { Bank: { pay, lookup: checkLookup ? checkedLookup : lookup } },
  }) };
}

async function drive(f, { start, failure, tag }) {
  const client = f.open();
  try {
    if (start) client.create("job", start);
    const run = client.runner.pumpUntilQuiescent("job", 3);
    if (failure) await assert.rejects(run, { name: "EvidenceError", phase: failure });
    else await run;
    assert.equal(client.get("job").state.tag, tag);
  } finally { await client.close(); }
}

test("a correct payment passes the external check", async () => {
  const f = fixture();
  await drive(f, { start: order.body, tag: "Paid" });
  assert.deepEqual(f.calls, ["pay"]);
  assert.equal(f.entries.length, 1);
});

test("wrong command ID never reaches pay, restart resolves the unanswered request by lookup", async () => {
  const f = fixture({ source: changed });
  await drive(f, { start: order.body, failure: "request", tag: "Paying" });
  assert.deepEqual(f.calls, []);
  await drive(f, { tag: "NeedsReview" });
  assert.deepEqual(f.calls, ["lookup"]);
  assert.deepEqual(f.entries, []);
});

test("a wrong ID supplied at creation also fails independent authorization on recovery", async () => {
  const f = fixture();
  await drive(f, { start: { ...order.body, id: "other" }, failure: "request", tag: "Paying" });
  await drive(f, { failure: "request", tag: "Checking" });
  assert.deepEqual(f.calls, []);
});

for (const fault of ["duplicate", "rewrite"]) {
  test("checking only the pay reply loses the " + fault + " failure on restart", async () => {
    for (const checkLookup of [false, true]) {
      const f = fixture({ fault, checkLookup });
      await drive(f, { start: order.body, failure: "reply", tag: "Paying" });
      assert.deepEqual(f.calls, ["pay"]);
      const committed = structuredClone(f.entries);
      assert.deepEqual(committed.map(e => e.body.id), fault === "duplicate" ? ["case-1", "case-1"] : ["other"]);
      await drive(f, checkLookup ? { failure: "reply", tag: "Checking" } : { tag: "Paid" });
      assert.deepEqual(f.calls, ["pay", "lookup"]);
      assert.deepEqual(f.entries, committed);
    }
  });
}
