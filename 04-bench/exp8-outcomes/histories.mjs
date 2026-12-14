import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { audit } from "./audit.mjs";
import { compile } from "./programs.mjs";
import { install } from "./recipient.mjs";

const here = import.meta.dirname;
const a = { operation: "approval-A", body: { id: "case-1", cents: 4200 } };
const b = { operation: "approval-B", body: { id: "case-2", cents: 4200 } };
const pi = { operation: "approval-P", body: { id: "case-7", text: "after:ONE,TWO" } };
const save = (file, data) => writeFileSync(file, JSON.stringify(data, null, 2) + "\n");

function database(file, orders, keyed) {
  const db = new DatabaseSync(file);
  try {
    db.exec("CREATE TABLE calls(operation TEXT, method TEXT, body TEXT) STRICT");
    if (keyed) install(db, orders);
    else db.exec("CREATE TABLE entries(operation TEXT, body TEXT) STRICT");
  } finally { db.close(); }
}

function read(file) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const calls = db.prepare("SELECT * FROM calls ORDER BY rowid").all()
      .map(r => ({ ...r, body: JSON.parse(r.body) }));
    const entries = db.prepare("SELECT rowid AS seq, operation, body FROM entries ORDER BY rowid").all()
      .map(r => ({ operation: r.operation, body: JSON.parse(r.body), receipt: "receipt-" + r.seq }));
    return { calls, entries };
  } finally { db.close(); }
}

const root = process.argv[2] ? resolve(process.argv[2]) : mkdtempSync(join(tmpdir(), "gamma-outcomes-"));
if (process.argv[2]) mkdirSync(root);
const builds = join(root, "builds");
mkdirSync(builds);
const compiled = new Map();
const summary = {};
let pairStatement;

function trial(name, { subject = "guarded", orders = [a], fault = "", cut = "", repeat = false, keyed = false } = {},
               issue = null, writes = 1, commits = 1, reviews = 0) {
  const dir = join(root, name);
  mkdirSync(dir);
  const db = join(dir, "recipient.sqlite");
  const input = orders.map(o => ({ ...o, body: { ...o.body } }));
  save(join(dir, "orders.json"), input);
  database(db, input, keyed);
  if (fault === "duplicate") {
    // A real extra insertion at the recipient, with only one transport call.
    const recipient = new DatabaseSync(db);
    recipient.exec("PRAGMA recursive_triggers=OFF; CREATE TRIGGER twice AFTER INSERT ON entries " +
      "BEGIN INSERT INTO entries VALUES (new.operation, new.body); END");
    recipient.close();
  }
  if (!compiled.has(subject)) compiled.set(subject, compile(join(builds, subject), subject));
  const outcomes = [];
  function launch(order, index, crash) {
    const args = order === pi ? { id: order.body.id } : order.body;
    const p = spawnSync(process.execPath, [join(here, "worker.mjs"), compiled.get(subject), order.operation,
      "job-" + index, fault, crash, JSON.stringify(args), keyed ? "keyed" : "plain"], { cwd: dir, timeout: 10000, encoding: "utf8" });
    assert.ifError(p.error);
    assert.equal(p.signal ?? p.status, crash ? "SIGKILL" : 0, name + " " + p.stderr + p.stdout);
    if (crash) {
      const atCut = read(db);
      assert.equal(atCut.calls.length, 1);
      assert.equal(atCut.entries.length, crash === "after" ? 1 : 0);
      save(join(dir, "at-crash.json"), atCut);
    } else outcomes.push(JSON.parse(p.stdout));
  }
  if (cut) launch(orders[0], 0, cut);
  const jobs = repeat ? [orders[0], orders[0]] : name === "pair" ? orders.toReversed() : orders;
  jobs.forEach((order, i) => launch(order, i, ""));
  const { calls, entries } = read(db);
  const evidence = { orders: input, statement: { complete: true, entries }, outcomes };
  const verdict = audit(evidence);
  save(join(dir, "evidence.json"), evidence);
  save(join(dir, "calls.json"), calls);
  save(join(dir, "verdict.json"), verdict);
  const sent = calls.filter(c => c.method === "write").length;
  const problems = verdict.problems.map(([reason]) => reason);
  const expected = issue ? "violated" : reviews ? "inconclusive" : "matched";
  assert.equal(verdict.status, expected, name);
  assert.deepEqual(problems, issue ? Array(name === "swap" ? 2 : 1).fill(issue) : [], name);
  assert.equal(outcomes.filter(o => o.status === "review").length, reviews);
  assert.deepEqual([sent, entries.length], [writes, commits], name);
  if (name === "pair" || name === "swap") {
    // The good run performs B first. The bad run performs A first with
    // swapped destinations. Without attribution even row and receipt order agree.
    const unlinked = structuredClone(evidence);
    for (const row of unlinked.statement.entries) row.operation = null;
    if (name === "pair") pairStatement = unlinked.statement;
    else assert.deepEqual(unlinked.statement, pairStatement);
    const withoutReplies = { ...unlinked, outcomes: [] };
    assert.equal(audit(withoutReplies).status, "inconclusive");
    const result = audit(unlinked);
    if (name === "pair") assert.equal(result.status, "inconclusive");
    else assert.deepEqual(result.problems, [["receipt-conflict", a.operation], ["receipt-conflict", b.operation]]);
    save(join(dir, "unlinked.json"), unlinked);
    save(join(dir, "statement-only.json"), withoutReplies);
  }
  if (["swap", "adapter", "fee", "duplicate", "fiction"].includes(name))
    assert.deepEqual(calls.map(c => c.body), input.map(o => o.body));
  if (keyed && repeat) {
    assert.equal(outcomes.length, 2);
    assert.deepEqual(outcomes.map(o => o.receipt), ["receipt-1", "receipt-1"]);
  }
  summary[name] = { subject, fault, cut, keyed, sent, commits: entries.length, ...verdict };
  console.log(name.padEnd(17), "sent", sent, "committed", entries.length, verdict.status, problems.join(","));
}

try {
  trial("original", { subject: "payout" });
  trial("recovered", { cut: "after" });
  trial("unknown", { cut: "before" }, null, 1, 0, 1);
  trial("wrong-id", { subject: "wrongId" }, "wrong-id");
  trial("wrong-and-lost", { subject: "wrongId", cut: "after" }, "wrong-id", 1, 1, 1);
  trial("retry", { subject: "retry", cut: "after" }, "duplicate-commit", 2, 2);
  trial("posted", { subject: "repeatPosted" }, "duplicate-commit", 2, 2);
  trial("admission", { fault: "admit" }, "wrong-id");
  trial("adapter", { fault: "rewrite" }, "wrong-id");
  trial("fee", { fault: "fee" }, "wrong-amount");
  trial("duplicate", { fault: "duplicate" }, "duplicate-commit", 1, 2);
  trial("fiction", { fault: "fiction" }, "missing-commit", 1, 0);
  trial("two-jobs", { repeat: true }, "duplicate-commit", 2, 2);
  trial("pair", { orders: [a, b] }, null, 2, 2);
  trial("swap", { orders: [a, b], fault: "swap" }, "wrong-id", 2, 2);
  trial("sibling", { orders: [a, b], fault: "sibling" }, "wrong-receipt", 2, 2);
  trial("pi-original", { orders: [pi], subject: "proposal", cut: "after" });
  trial("pi-repeat", { orders: [pi], subject: "repeatFinish", cut: "after" }, "duplicate-commit", 2, 2);
  trial("pi-recipient", { orders: [pi], subject: "proposal", fault: "duplicate" }, "duplicate-commit", 1, 2);
  trial("pi-text", { orders: [pi], subject: "proposal", fault: "text" }, "wrong-text");
  trial("keyed-retry", { subject: "retry", cut: "after", keyed: true }, null, 2, 1);
  trial("keyed-pi", { orders: [pi], subject: "repeatFinish", cut: "after", keyed: true }, null, 2, 1);
  trial("keyed-jobs", { repeat: true, keyed: true }, null, 2, 1);
  save(join(root, "results.json"), summary);
} finally {
  if (!process.argv[2]) rmSync(root, { recursive: true, force: true });
}
