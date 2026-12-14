import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createRepair } from "./generated.ts";

function workshop(t) {
  const folder = mkdtempSync(join(import.meta.dirname, ".workshop-"));
  const db = join(folder, "test.sqlite");
  t.after(() => rmSync(folder, { recursive: true, force: true }));

  // Each call runs in its own process, reopening the same SQLite database.
  function invoke(args) {
    const result = spawnSync(process.execPath, ["cli.mjs", ...args], {
      cwd: import.meta.dirname,
      encoding: "utf8",
      env: { ...process.env, REPAIRS_DB: db },
      timeout: 10000,
    });
    assert.ifError(result.error);
    assert.equal(result.signal, null);
    return result;
  }

  function ok(...args) {
    const result = invoke(args);
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  }

  function reject(pattern, ...args) {
    const result = invoke(args);
    assert.ok(result.status === 1 || result.status === 2, args.join(" "));
    assert.equal(result.stdout, "");
    assert.match(result.stderr, pattern);
  }

  async function snapshot(id) {
    const client = createRepair({ db, externals: {} });
    try { return client.get(id); }
    finally { await client.close(); }
  }

  return { ok, reject, snapshot };
}

const details = ["Zoë", "Blue step-through", "Back wheel won’t turn"];

test("a repair can be quoted, approved and completed across restarts", t => {
  const { ok } = workshop(t);
  const opened = ok("open", "A", ...details);
  const { openedAt, changedAt } = opened;
  assert.ok(Number.isFinite(Date.parse(openedAt)));
  assert.equal(changedAt, openedAt);
  assert.deepEqual(opened, {
    id: "A", phase: "open", next: "estimate",
    customer: details[0], bike: details[1], problem: details[2],
    estimateCents: null, work: null, openedAt, changedAt,
  });
  const quote = ok("estimate", "A", "3945");
  assert.equal(quote.phase, "awaiting approval");
  assert.equal(quote.estimateCents, 3945);
  assert.equal(quote.next, "approve or decline");
  assert.deepEqual(ok("status", "A"), quote);
  const approved = ok("approve", "A");
  assert.equal(approved.phase, "approved");
  assert.equal(approved.next, "finish");
  assert.deepEqual(ok("active"), [approved]);
  const finished = ok("finish", "A", "Trued wheel and adjusted brake");
  assert.deepEqual(finished, {
    ...opened, phase: "finished", next: "closed", estimateCents: 3945,
    work: "Trued wheel and adjusted brake", changedAt: finished.changedAt,
  });
  assert.ok(Number.isFinite(Date.parse(finished.changedAt)));
  assert.deepEqual(ok("status", "A"), finished);
  assert.deepEqual(ok("active"), []);
});

test("decline retains the quote and removes only that order from active work", t => {
  const { ok } = workshop(t);
  const waiting = ok("open", "B", ...details);
  ok("open", "A", "Amir", "Cargo", "Loose seat");
  const quote = ok("estimate", "A", "1500");
  assert.deepEqual(ok("active"), [quote, waiting]);
  const declined = ok("decline", "A");
  assert.equal(declined.phase, "declined");
  assert.equal(declined.next, "closed");
  assert.equal(declined.estimateCents, 1500);
  assert.equal(declined.work, null);
  assert.deepEqual(ok("active"), [waiting]);
  assert.deepEqual(ok("status", "A"), declined);
  assert.deepEqual(ok("status", "B"), waiting);
});

test("every invalid transition leaves the whole snapshot and version untouched", async t => {
  const { ok, reject, snapshot } = workshop(t);
  async function unchanged(id, commands) {
    const before = await snapshot(id);
    for (const command of commands) {
      const fields = { estimate: ["1000"], finish: ["Unauthorized work"] };
      reject(/Cannot .* while/, command, id, ...(fields[command] ?? []));
      assert.deepEqual(await snapshot(id), before, command);
    }
  }

  ok("open", "A", ...details);
  await unchanged("A", ["approve", "decline", "finish"]);
  ok("estimate", "A", "2500");
  await unchanged("A", ["estimate", "finish"]);
  ok("approve", "A");
  await unchanged("A", ["estimate", "approve", "decline"]);
  ok("finish", "A", "Changed spoke");
  await unchanged("A", ["estimate", "approve", "decline", "finish"]);

  ok("open", "B", ...details);
  ok("estimate", "B", "3500");
  ok("decline", "B");
  await unchanged("B", ["estimate", "approve", "decline", "finish"]);
});

test("invalid fields, missing orders and duplicate IDs cannot create or change work", async t => {
  const { ok, reject, snapshot } = workshop(t);
  reject(/No repair order/, "status", "X");
  reject(/No repair order/, "estimate", "X", "100");
  reject(/Expected open/, "open", "X", " ", "bike", "problem");
  reject(/Unknown command/, "bogus");
  assert.deepEqual(ok("active"), []);
  ok("open", "X", ...details);
  const before = await snapshot("X");
  reject(/already exists/, "open", "X", "Someone else", "Bike", "Problem");
  for (const amount of ["0", "-5", "12.50", "1e3", "NaN", "9007199254740992"]) {
    reject(/positive whole number of cents/, "estimate", "X", amount);
  }
  assert.deepEqual(await snapshot("X"), before);
  ok("estimate", "X", "1");
  ok("approve", "X");
  reject(/Expected finish/, "finish", "X", "   ");
  assert.equal(ok("status", "X").phase, "approved");
});
