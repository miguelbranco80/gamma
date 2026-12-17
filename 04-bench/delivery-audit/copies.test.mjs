import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { createRunner, defineOutcome, SqliteGammaStore } from "@gamma/runtime";
import { install, writer } from "../exp8-outcomes/recipient.mjs";
import { adapters } from "../litter/adapters.mjs";
import { capture } from "./capture.mjs";
import { observeCopies } from "./copies.mjs";
import { read } from "./fixture.mjs";

const owners = new Map([["left", "A"], ["right", "B"]]);
const equal = { status: "equal", sends: 1, rows: 1, differences: 0 };
const different = { ...equal, status: "different", differences: 1 };
const missing = reason => ({ status: "inconclusive", reason });
const lost = new Error("reply lost");

function temp(t) {
  const dir = mkdtempSync(join(tmpdir(), "gamma-commits-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
async function build(dir, name, text) {
  const source = join(dir, name + ".gamma"), output = join(dir, name + ".ts");
  writeFileSync(source, text);
  execFileSync(join(import.meta.dirname, "../../compiler/bin/gamma"),
    ["build", source, output, "--runtime-import", import.meta.resolve("@gamma/runtime")]);
  return import(pathToFileURL(output));
}

// Keep a separate recording per instance across worker reopens.
function worker(dir, id, machine, execSend) {
  const nowMs = () => 1;
  const seen = capture(id, machine, { execSend, execEmit() {} }, nowMs);
  let boot = 0;
  return async function open(run) {
    const store = new SqliteGammaStore({ dbPath: join(dir, id), bootId: String(++boot), nowMs, onTrace: seen.onTrace });
    try {
      const runner = createRunner(seen.machine, store, seen.effects);
      await run(runner);
      return { history: seen.snapshot(store), value: runner.getState(id).state };
    } finally { store.close(); }
  };
}

test("two overlapping payments with identical requests and independently keyed commits", async t => {
  const dir = temp(t);
  const source = read("exp2-payout/intro/payout.gamma");
  const original = (await build(dir, "original", source)).payoutMachine;
  const retry = (await build(dir, "retry", source.replace("send Bank.lookup(id, timeout: 5s)\n      enter Checking",
    "send Bank.pay(id, cents, timeout: 5s)\n      enter Paying"))).payoutMachine;
  const body = { id: "same", cents: 4200 };
  const rule = defineOutcome(JSON.parse(read("exp2-payout/intro/payout.outcomes.json")));
  const sql = "SELECT operation, receipt, beneficiary, amount FROM debits";

  async function run({ machine = original, change, alter, bindings = owners } = {}) {
    const work = temp(t), path = join(work, "bank.sqlite");
    const db = new DatabaseSync(path);
    try {
      install(db, ["old", "A", "B", "other"].map(operation => ({ operation, body })));
      // Keep the business effects when the recipient loses its deduplication key.
      db.exec(`CREATE TABLE debits(operation TEXT, receipt TEXT, beneficiary TEXT, amount INTEGER) STRICT;
        CREATE TRIGGER debit AFTER INSERT ON entries BEGIN
          INSERT INTO debits VALUES (new.operation, 'receipt-' || new.serial, json_extract(new.body, '$.id'),
            json_extract(new.body, '$.cents')${change === "amount" ? " + (new.operation='A')" : ""});
        END`);
      const post = writer(db);
      post("old", body);
      if (change === "stale") post("A", body);
      // Both first attempts are numbered 1. Hold A until B commits.
      const { promise, resolve } = Promise.withResolvers();
      const workers = new Map();
      for (const [id, op] of owners) {
        let first = true;
        workers.set(id, worker(work, id, machine, async ({ kind, payload }) => {
          if (kind === "Bank.lookup") {
            const row = db.prepare("SELECT receipt FROM debits WHERE operation=?").get(change === "crossed" ? "B" : op);
            return row ? { tag: "Found", value: row.receipt } : { tag: "Missing" };
          }
          assert.equal(kind, "Bank.pay");
          if (op === "A" && first) await promise;
          if (change === "uncommitted" && op === "A") db.exec("BEGIN");
          const receipt = post(op, payload);
          if (op === "B") resolve();
          if (op === "A" && first) {
            first = false;
            if (change === "reuse") db.exec("DELETE FROM entries WHERE operation='A'");
            throw lost;
          }
          return { tag: "Posted", value: receipt };
        }));
      }
      let histories, results;
      const check = { path, sql, method: "Bank.pay", owners: bindings, field: "cents", column: "amount" };
      const verdict = await observeCopies(check, async () => {
        const [left, right] = await Promise.all([...workers].map(([id, open]) => open(async runner => {
          runner.create(id, body);
          if (id === "left") await assert.rejects(runner.pump(id), e => e === lost);
          else await runner.pump(id);
        })));
        assert.equal(left.value.tag, "Paying");
        if (change === "uncommitted") {
          assert.equal(db.prepare("SELECT count(*) AS n FROM debits").get().n, 3);
          return [left.history, right.history];
        }
        post("other", body);
        if (change === "removed") db.exec("DELETE FROM debits WHERE operation='old'");
        if (change === "rewritten") db.exec("UPDATE debits SET amount=0 WHERE operation='old'");
        if (change === "forgot") db.exec("DELETE FROM entries WHERE operation='A'");
        const recovered = await workers.get("left")(runner => runner.pump("left"));
        histories = [recovered.history, right.history];
        assert.equal(histories[0].commits[1].event, "Bank.pay::UncertainCrash");
        results = [recovered, right].map(({ history, value }) => ({ operation: owners.get(history.instance), value }));
        alter?.(histories);
        return histories.toReversed();
      });
      if (change === "uncommitted") return { verdict };
      const entries = db.prepare(sql).all().filter(r => ["A", "B"].includes(r.operation))
        .map(({ operation, receipt, beneficiary, amount }) => ({ operation, receipt, body: { id: beneficiary, cents: amount } }));
      const audit = rule.audit({ orders: ["A", "B"].map(operation => ({ operation, args: body })),
        statement: { complete: true, entries }, results });
      return { histories, verdict, audit };
    } finally { db.close(); }
  }

  const clean = await run(), wrong = await run({ change: "amount" });
  assert.deepEqual(clean.histories, wrong.histories);
  assert.deepEqual([...clean.verdict.values()], [equal, equal]);
  assert.deepEqual([...wrong.verdict.values()], [different, equal]);
  assert.equal(clean.audit.status, "matched");
  assert.deepEqual(wrong.audit.problems.map(p => p.reason), ["wrong-request"]);
  // A faithful field copy says nothing about the receipt returned to the caller.
  const crossed = await run({ change: "crossed" });
  assert.deepEqual([...crossed.verdict.values()], [equal, equal]);
  assert.deepEqual(crossed.audit.problems.map(p => p.reason), ["wrong-result"]);

  const repeated = await run({ machine: retry });
  assert.deepEqual([...repeated.verdict.values()], [{ ...equal, sends: 2 }, equal]);
  assert.equal(repeated.audit.status, "matched");
  const duplicate = await run({ machine: retry, change: "forgot" });
  assert.deepEqual([...duplicate.verdict.values()], [{ status: "multiple", sends: 2, rows: 2, differences: 0 }, equal]);
  assert.deepEqual(duplicate.audit.problems.map(p => p.reason), ["duplicate-commit"]);
  // Deleting the highest serial before the unrelated insert lets SQLite
  // reuse that receipt for another key. Check across the entire statement.
  const reused = await run({ machine: retry, change: "reuse" });
  assert.deepEqual([...reused.verdict.values()], [missing("ambiguous receipt"), equal]);

  for (const [change, reason] of [["stale", "operation already present"], ["uncommitted", "no visible commit"]]) {
    const { verdict } = await run({ change });
    assert.deepEqual([...verdict.values()], [missing(reason), equal]);
  }
  for (const change of ["removed", "rewritten"]) {
    const { verdict } = await run({ change });
    assert.deepEqual([...verdict.values()], Array(2).fill(missing("recipient history changed")));
  }
  const shared = await run({ bindings: new Map([["left", "A"], ["right", "A"]]) });
  assert.deepEqual([...shared.verdict.values()], Array(2).fill(missing("ambiguous ownership")));
  const mixed = await run({ machine: retry, alter([h]) {
    const { payload } = h.calls[1].claim;
    payload.id = "different";
    h.outbox[1].payload_json = JSON.stringify(payload);
  } });
  assert.deepEqual([...mixed.verdict.values()], [missing("missing or inconsistent delivery evidence"), equal]);
  for (const alter of [
    ([h]) => { h.calls[0].claim.instanceId = "right"; },
    ([h]) => { h.calls[0].claim.payload.cents++; },
    ([h]) => { h.outbox[0].claim_gen++; },
    ([h]) => { h.calls.shift(); },
  ]) assert.deepEqual([...(await run({ alter })).verdict.values()],
    [missing("missing or inconsistent delivery evidence"), equal]);
});

test("a shared phone needs a committed operation independent of message contents", async t => {
  const { cleanupMachine } = await build(temp(t), "cleanup", read("litter/cleanup.gamma"));
  async function run(change) {
    const dir = temp(t), path = join(dir, "phone.sqlite");
    const db = new DatabaseSync(path);
    try {
      // One dedicated recipient connection per operation. The test recipient
      // stamps the binding in the same transaction as the actual adapter save.
      db.exec(`CREATE TABLE messages(recipient TEXT, site TEXT, date TEXT, teams INTEGER);
        CREATE TABLE stamps(message INTEGER PRIMARY KEY, operation TEXT);
        CREATE TRIGGER stamp AFTER INSERT ON messages BEGIN
          INSERT INTO stamps VALUES (new.rowid, owner());
        END`);
      if (change === "edit") db.exec(`CREATE TRIGGER extra AFTER INSERT ON messages
        WHEN owner()='B' BEGIN UPDATE messages SET teams=teams+1 WHERE rowid=new.rowid; END`);
      const sql = `SELECT operation, 'text-' || messages.rowid AS receipt, teams AS crews
        FROM messages LEFT JOIN stamps ON stamps.message=messages.rowid`;
      return await observeCopies({ path, sql, owners, method: "Phone.text", field: "teams", column: "crews" }, () =>
        Promise.all([...owners].map(async ([id, operation]) => {
          const inbox = new DatabaseSync(path);
          try {
            inbox.function("owner", () => change === "unstamped" ? null : operation);
            const { Desk, Phone } = adapters({ count: 8, reply: id === "right" ? "Lost" : "Accepted" }, inbox, []);
            const open = worker(dir, id, cleanupMachine, ({ kind, payload }) =>
              kind === "Desk.count" ? Desk.count(payload) : Phone.text(payload));
            const { history } = await open(async runner => {
              runner.create(id, { site: "Hill", date: "2027-04-10", captain: "Jo" });
              await runner.pump(id);
              runner.dispatch(id, { kind: "Choose", payload: { narrow: false } });
              if (id === "right") await assert.rejects(runner.pump(id), /reply lost/);
              else await runner.pump(id);
            });
            return id === "right" ? (await open(runner => runner.pump(id))).history : history;
          } finally { inbox.close(); }
        })));
    } finally { db.close(); }
  }
  assert.deepEqual([...(await run()).values()], [equal, equal]);
  assert.deepEqual([...(await run("edit")).values()], [equal, different]);
  assert.deepEqual([...(await run("unstamped")).values()], Array(2).fill(missing("missing recipient evidence")));
});
