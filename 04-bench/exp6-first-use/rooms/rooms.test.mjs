import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { openReserve } from "./generated.ts";
import { createAdapters } from "./adapters.mjs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { promisify } from "node:util";

const execute = promisify(execFile);
const cli = join(import.meta.dirname, "cli.mjs");
const slot = "2030-05-02T09:00Z";

function fixture(t) {
  const cwd = mkdtempSync(join(import.meta.dirname, ".rooms-test-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const db = join(cwd, "tickets.sqlite");

  async function run(...args) {
    try {
      const { stdout } = await execute(process.execPath, [cli, ...args], { cwd, timeout: 8000 });
      return { code: 0, text: stdout.trim() };
    } catch (error) {
      if (typeof error.code !== "number") throw error;
      return { code: error.code, text: (error.stdout || error.stderr).trim() };
    }
  }

  function calendar(read, writable = false) {
    const sql = new DatabaseSync(db + ".calendar.sqlite", { readOnly: !writable });
    try { return read(sql); }
    finally { sql.close(); }
  }

  function rows() {
    return calendar(sql => sql.prepare("SELECT room, slot, customer FROM reservations ORDER BY slot, room")
      .all().map(row => ({ ...row })));
  }

  async function countInserts() {
    // Count every attempted INSERT, even ones suppressed by ON CONFLICT.
    assert.equal((await run("list")).code, 0);
    calendar(sql => sql.exec(`
      CREATE TABLE attempts(operation TEXT);
      CREATE TRIGGER count_attempts BEFORE INSERT ON reservations BEGIN
        INSERT INTO attempts VALUES (NEW.operation);
      END;
    `), true);
    return () => calendar(sql => sql.prepare("SELECT COUNT(*) AS n FROM attempts").get().n);
  }

  return { run, cwd, db, rows, calendar, countInserts };
}

test("simultaneous CLI requests produce one durable winner and one visible conflict", async t => {
  const { run, rows } = fixture(t);
  const customers = ["Ada", "Lin"];
  const replies = await Promise.all(customers.map(name => run("book", name, "cedar", slot, name)));
  assert.deepEqual(replies.map(reply => reply.code).sort(), [0, 2], JSON.stringify(replies));
  const winner = replies.findIndex(reply => reply.code === 0);
  const loser = 1 - winner;
  assert.equal(replies[winner].text, `${customers[winner]} Booked - cedar ${slot} for ${customers[winner]}`);
  assert.equal(replies[loser].text, `${customers[loser]} Conflict - cedar ${slot} is already taken`);
  assert.deepEqual(rows(), [{ room: "cedar", slot, customer: customers[winner] }]);
  assert.equal((await run("status", customers[loser])).text, replies[loser].text);
  assert.deepEqual(await run("resume", customers[winner]), replies[winner]);
});

test("duplicate retries reopen the same ticket and changed details are rejected", async t => {
  const { run, rows, countInserts } = fixture(t);
  const attempts = await countInserts();
  const customer = "Zoë O'Neil";
  const args = ["book", "retry", "elm", slot, customer];
  const first = await run(...args);
  assert.deepEqual(first, { code: 0, text: `retry Booked - elm ${slot} for ${customer}` });
  assert.deepEqual(await run(...args), first);
  const changed = await run("book", "retry", "elm", slot, "Another customer");
  assert.equal(changed.code, 2);
  assert.match(changed.text, /Request conflict/);
  assert.equal(attempts(), 1);
  assert.deepEqual(rows(), [{ room: "elm", slot, customer }]);
});

test("lost acknowledgement survives exit and recovery performs no second insert", async t => {
  const { run, rows, countInserts } = fixture(t);
  const attempts = await countInserts();
  const args = ["book", "lost", "maple", slot, "Ada"];
  const lost = await run(...args, "--lose-reply");
  assert.equal(lost.code, 3);
  assert.match(lost.text, /Recovering/);
  assert.deepEqual(rows(), [{ room: "maple", slot, customer: "Ada" }]);
  assert.match((await run("status", "lost")).text, /Recovering/);
  const recovered = await run("resume", "lost");
  assert.deepEqual(recovered, { code: 0, text: `lost Booked - maple ${slot} for Ada` });
  assert.deepEqual(await run(...args), recovered);
  assert.equal(attempts(), 1);
});

test("same time in different rooms and the next hour in the same room are independent", async t => {
  const { run } = fixture(t);
  const next = "2030-05-02T10:00Z";
  assert.equal((await run("book", "x", "elm", next, "Sam")).code, 0);
  assert.equal((await run("book", "y", "elm", slot, "Kai")).code, 0);
  assert.equal((await run("book", "z", "Cedar", slot, "Lee")).code, 0);
  assert.deepEqual(await run("list"), { code: 0, text: `${slot} cedar Lee\n${slot} elm Kai\n${next} elm Sam` });
});

test("invalid slots, unknown tickets and unsupported rooms never write a reservation", async t => {
  const { run, rows, countInserts } = fixture(t);
  const attempts = await countInserts();
  for (const invalid of ["2030-02-29T09:00Z", "2030-04-07T09:30Z", "2030-05-02T24:00Z"]) {
    const result = await run("book", "bad", "cedar", invalid, "Lucas");
    assert.equal(result.code, 1);
    assert.match(result.text, /one-hour UTC slot/);
  }
  assert.equal((await run("status", "bad")).code, 1);
  assert.deepEqual(await run("book", "unknown", "pine", slot, "Lucas"),
    { code: 2, text: "unknown Unknown room - pine" });
  assert.equal(attempts(), 0);
  assert.deepEqual(rows(), []);
});

for (const when of ["before", "after"]) {
  test(`abrupt exit ${when} the SQLite commit recovers by lookup only`, async t => {
    const { cwd, rows, run, countInserts } = fixture(t);
    const attempts = await countInserts();
    const child = join(import.meta.dirname, "fixtures", "crash.mjs");
    await assert.rejects(execute(process.execPath, [child, when, slot], { cwd, timeout: 8000 }), { code: 77 });
    const committed = when === "after";
    const expected = committed ? [{ room: "cedar", slot, customer: "Lee" }] : [];
    assert.deepEqual(rows(), expected);
    const recovered = await run("resume", "crash");
    assert.deepEqual(recovered, committed
      ? { code: 0, text: `crash Booked - cedar ${slot} for Lee` }
      : { code: 2, text: "crash Unconfirmed - No reservation recorded" });
    assert.equal(attempts(), committed ? 1 : 0);
    assert.deepEqual(rows(), expected);
  });
}

test("a successful public ticket can hide a changed booking in the calendar", async t => {
  const { cwd, db, run, calendar } = fixture(t);
  const id = "independent";
  const operation = JSON.stringify(["office", id]);
  const args = { operation, room: "maple", slot, customer: "Isa" };
  const { room, customer } = args;
  assert.equal((await run("book", id, room, slot, customer, "--lose-reply")).code, 3);
  assert.equal((await run("resume", id)).code, 0);

  const adapter = createAdapters({ db });
  const service = openReserve({ db, externals: adapter.externals });
  try {
    const ticket = service.for("office").resume(id);
    function audit(exit) {
      const entries = calendar(sql => sql.prepare("SELECT * FROM reservations").all())
        .map(({ operation, room, slot, customer }) => ({
          operation, body: { key: operation, room, slot, customer }, receipt: operation,
        }));
      const value = ticket.status("v1");
      assert.equal(value.status, "Booked");
      const file = join(cwd, "observed.json");
      const orders = [{ operation, args, values: { detail: "maple " + slot + " for Isa" } }];
      writeFileSync(file, JSON.stringify({ orders, statement: { complete: true, entries }, results: [{ operation, value }] }));
      const check = spawnSync("gamma", ["audit", "main.outcomes.json", file, "--json", "--require", "Outcome_Reservation"],
        { encoding: "utf8", cwd: import.meta.dirname, timeout: 10000 });
      assert.ifError(check.error);
      assert.equal(check.status, exit, check.stdout + check.stderr);
      return JSON.parse(check.stdout);
    }
    assert.equal(audit(0).status, "matched");
    calendar(sql => sql.exec("UPDATE reservations SET customer='Lin'"), true);
    assert.equal(audit(1).problems[0].reason, "wrong-request");
    calendar(sql => sql.exec("UPDATE reservations SET operation='unrelated'"), true);
    assert.equal(audit(1).problems[0].reason, "unauthorized-commit");
  } finally {
    await service.close();
    adapter.close();
  }
});
