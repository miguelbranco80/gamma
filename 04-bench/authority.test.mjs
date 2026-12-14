import assert from "node:assert/strict";
import { test } from "node:test";
import { fork } from "node:child_process";
import { once } from "node:events";
import { DatabaseSync } from "node:sqlite";
import { TicketDirectory } from "./ticket-directory.mjs";
import { mkdtempSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SqliteGammaStore } from "@gamma/runtime";
import { payoutFlowMachine as parallel } from "./exp2-payout/src/generated/payout-flow.ts";
import { openPayout } from "./exp4-payments/generated/payout-v2.ts";
import { writerProgram } from "./exp4-payments/generated/writer.ts";
import { Recipients } from "./exp4-payments/providers.ts";
import { openPublish } from "./exp5-publish/generated/publish.ts";
import { indexerProgram } from "./exp5-publish/generated/indexer.ts";
import { Archive, EMPTY } from "./exp5-publish/archive.ts";
import { adapters } from "./exp5-publish/adapters.ts";

const ticket = ["A", "1"];
const key = JSON.stringify(ticket);
const order = { payee: "Ann", gross: 100, currency: "CHF" };

function approvalFor(amount) {
  const db = new SqliteGammaStore({ dbPath: ":memory:", nowMs: () => 700, bootId: "check" });
  try {
    db.createInstance(parallel, "p", { req: "p", amount });
    const claims = db.claimPendingOutbox("p", 700);
    assert.deepEqual(claims.map(c => c.kind), ["Checks.run_budget", "Checks.run_compliance"]);
    const send = event => assert.ok(db.dispatchEvent(parallel, "p", event).accepted);
    for (const c of claims) {
      assert.equal(c.payload.amount, amount);
      send({ kind: c.kind + "::Pass", attemptId: c.attemptId, claimGen: c.claimGen });
    }
    send({ kind: "Approve", payload: { who: "a", sig: "sig:p:a", epoch: 1 } });
    const outbox = db.claimPendingOutbox("p", 700);
    assert.deepEqual(outbox.map(c => c.kind), ["Bank.bank_payout"]);
    return outbox[0].payload;
  } finally { db.close(); }
}

function payment(t) {
  const bank = new Recipients(":memory:");
  t.after(() => bank.close());
  bank.expect(key, order.payee, order.gross);
  const open = db => openPayout({ db, writer: writerProgram, externals: bank.externals, verify: bank.verify });
  return { open, args: order, view: "v2", done: "Paid", calls: () => bank.calls("post").length, bank };
}

function publisher(t) {
  const dir = mkdtempSync(join(tmpdir(), "gamma-ticket-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const archive = Archive.init(dir);
  const args = { channel: "notes", base: EMPTY, blob: archive.stage(Buffer.from("file")) };
  const open = db => openPublish({ db, writer: indexerProgram, ...adapters(archive) });
  const calls = () => Number(!!archive.find({ operation: key, ...args }));
  return { open, args, view: "v1", done: "Published", calls };
}

test("one approval can match two amounts unless the order is independently fixed", async t => {
  const a = approvalFor(100), b = approvalFor(200);
  assert.deepEqual(a.token, b.token);
  assert.equal(a.key, b.key);
  assert.deepEqual([a.amount, b.amount], [100, 200]);
  const { open, bank } = payment(t);
  const first = open(":memory:"), second = open(":memory:");
  try {
    first.for(ticket[0]).submit(ticket[1], order);
    second.for(ticket[0]).submit(ticket[1], { ...order, gross: 200 });
    await first.step();
    await assert.rejects(second.step(), /Unverified external request/);
    assert.equal(bank.calls("approve").length, 1);
    assert.equal(bank.calls("post").length, 0);
  } finally { await first.close(); await second.close(); }
});

for (const app of [payment, publisher]) {
  test(app.name + " can report cancellation and success for one ticket when its owner changes", async t => {
    const { open, args, view, done, calls } = app(t);
    const root = mkdtempSync(join(tmpdir(), "gamma-homes-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const paths = ["one", "two"].map(name => join(root, name + ".sqlite"));
    const a = open(paths[0]), b = open(paths[1]);
    try {
      const first = a.for(ticket[0]).submit(ticket[1], args);
      const copy = b.for(ticket[0]).submit(ticket[1], args);
      assert.ok(copy.cancel());
      assert.equal(calls(), 0);
      for (let i = 0; i < 8; i++) {
        a.flush();
        if (!await a.step()) break;
      }
      assert.equal(first.status(view).status, done);
      assert.equal(copy.status(view).status, "Cancelled");
      assert.equal(calls(), 1);
    } finally { await a.close(); await b.close(); }
    for (const [k, path] of paths.entries()) {
      const reopened = open(path);
      try {
        const status = reopened.for(ticket[0]).resume(ticket[1]).status(view);
        assert.equal(status.status, k === 0 ? done : "Cancelled");
      } finally { await reopened.close(); }
    }
  });
}

async function contend(t, file, family, members) {
  const contenders = members.map(member => {
    const child = fork(join(import.meta.dirname, "reserve-ticket.mjs"),
      [file, family, ...ticket, member.owner], { timeout: 10_000, execArgv: [], stdio: ["ignore", "ignore", "inherit", "ipc"] });
    t.after(() => { if (child.exitCode === null && !child.signalCode) child.kill(); });
    const exit = once(child, "exit");
    const message = async () => {
      const [value] = await Promise.race([once(child, "message"), exit.then(() => { throw new Error("child exited early"); })]);
      return value;
    };
    return { child, exit, ready: message(), message };
  });
  const ready = await Promise.all(contenders.map(c => c.ready));
  assert.deepEqual(ready, ["ready", "ready"]);
  const outcomes = contenders.map(c => c.message());
  for (const c of contenders) c.child.send("reserve");
  const owners = await Promise.all(outcomes);
  for (const c of contenders) c.child.kill("SIGKILL");
  assert.equal(owners[0], owners[1]);
  assert.ok(members.some(m => m.owner === owners[0]));
  for (const c of contenders) assert.deepEqual(await c.exit, [null, "SIGKILL"]);
  return owners[0];
}

for (const app of [payment, publisher]) {
  for (const cancel of [true, false]) {
    test(app.name + " retries at the first durable owner through " + (cancel ? "cancellation" : "completion"), async t => {
      const { open, args, view, done, calls } = app(t);
      const root = mkdtempSync(join(tmpdir(), "gamma-admission-"));
      t.after(() => rmSync(root, { recursive: true, force: true }));
      const family = app.name;
      const file = join(root, "directory.db");
      let directory = TicketDirectory.create(file);
      const paths = ["left", "right"].map(k => join(root, k + ".db"));
      const attach = () => paths.map(p => directory.attach(p, family, open));
      let members = attach();
      const close = async () => {
        for (const member of members) await member.service.close();
        directory.close();
      };
      t.after(close);
      const owner = await contend(t, file, family, members);
      await close();
      directory = new TicketDirectory(file);
      members = attach();
      const first = members.find(m => m.owner === owner);
      const other = members.find(m => m.owner !== owner);
      const [scope, id] = ticket;
      const client = (...available) => directory.client(family, scope, available);

      // A committed route does not imply that a ticket is already durable.
      assert.throws(() => client(other).submit(id, args), /Ticket owner unavailable/);
      assert.throws(() => client(other).resume(id), /Ticket owner unavailable/);
      assert.throws(() => client(first).resume(id), /not found/i);
      const a = client(other, first).submit(id, args);
      const b = client(first, other).submit(id, args);
      assert.throws(() => other.service.for(scope).resume(id), /not found/i);
      const changed = app === payment ? { ...args, gross: 200 } : { ...args, channel: "other" };
      assert.throws(() => client(other, first).submit(id, changed), { name: "RequestConflictError" });
      if (cancel) assert.ok(b.cancel());
      for (let i = 0; i < 8; i++) {
        first.service.flush();
        if (!await first.service.step()) break;
      }
      if (!cancel) assert.equal(a.cancel(), false);
      assert.equal(a.status(view).status, cancel ? "Cancelled" : done);
      assert.deepEqual(b.status(view), a.status(view));
      assert.equal(calls(), cancel ? 0 : 1);

      await close();
      directory = new TicketDirectory(file);
      members = attach().reverse();
      const result = client(...members).resume(id).status(view);
      assert.equal(result.status, cancel ? "Cancelled" : done);
      assert.equal(client(...members).submit(id, args).cancel(), false);
      assert.equal(calls(), cancel ? 0 : 1);

      // Replacing the directory or the service family cannot adopt this store.
      const foreign = TicketDirectory.create(join(root, "unrelated.db"));
      try {
        assert.throws(() => foreign.attach(paths[0], family, open), /Different directory or service/);
        assert.throws(() => directory.attach(paths[0], "unrelated", open), /Different directory or service/);
      } finally { foreign.close(); }
    });
  }
}

for (const app of [payment, publisher]) {
  test(app.name + " loses its single answer when only the directory is rolled back", async t => {
    const { open, args, view, done, calls } = app(t);
    const root = mkdtempSync(join(tmpdir(), "gamma-old-directory-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const family = app.name;
    const snapshot = join(root, "older.db");
    const live = TicketDirectory.create(join(root, "live.db"));
    const first = live.attach(join(root, "a.db"), family, open);
    const second = live.attach(join(root, "b.db"), family, open);
    t.after(async () => { await first.service.close(); await second.service.close(); });
    live.db.prepare("VACUUM INTO ?").run(snapshot);
    const [scope, id] = ticket;
    const transfer = live.client(family, scope, [first, second]).submit(id, args);
    live.close();

    const old = new TicketDirectory(snapshot);
    try {
      assert.equal(old.id, first.directory);
      const copy = old.client(family, scope, [second, first]).submit(id, args);
      assert.ok(copy.cancel());
      for (let i = 0; i < 8; i++) {
        first.service.flush();
        if (!await first.service.step()) break;
      }
      assert.equal(transfer.status(view).status, done);
      assert.equal(copy.status(view).status, "Cancelled");
      assert.equal(calls(), 1);
    } finally { old.close(); }
  });
}

test("a database replacement at the same path is not the original ticket owner", async t => {
  const { open, args } = payment(t);
  const root = mkdtempSync(join(tmpdir(), "gamma-replaced-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, "owner.db");
  const directory = TicketDirectory.create(join(root, "directory.db"));
  const [scope, id] = ticket;
  const client = m => directory.client("payment", scope, [m]);
  try {
    const original = directory.attach(path, "payment", open);
    try { assert.ok(client(original).submit(id, args).cancel()); }
    finally { await original.service.close(); }
    const saved = join(root, "saved.db");
    renameSync(path, saved);
    const empty = directory.attach(path, "payment", open);
    try {
      assert.notEqual(empty.owner, original.owner);
      assert.throws(() => client(empty).submit(id, args), /Ticket owner unavailable/);
      assert.throws(() => empty.service.for(scope).resume(id), /not found/i);
    } finally { await empty.service.close(); }
    const moved = directory.attach(saved, "payment", open);
    try {
      assert.equal(moved.owner, original.owner);
      assert.equal(client(moved).resume(id).status("v2").status, "Cancelled");
    } finally { await moved.service.close(); }

    const unmanaged = join(root, "other.db");
    const independent = open(unmanaged);
    try { independent.for(scope).submit(id, args); }
    finally { await independent.close(); }
    assert.throws(() => directory.attach(unmanaged, "payment", open), /Unmanaged database/);
  } finally { directory.close(); }
});

for (const app of [payment, publisher]) {
  test(app.name + " can cancel an already completed ticket after rolling back only its owner", async t => {
    const { open, args, view, done, calls } = app(t);
    const root = mkdtempSync(join(tmpdir(), "gamma-old-owner-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const directory = TicketDirectory.create(join(root, "directory.db"));
    t.after(() => directory.close());
    const live = join(root, "member.db"), snapshot = join(root, "earlier.db");
    const [scope, id] = ticket;
    const client = member => directory.client(app.name, scope, [member]);
    const member = directory.attach(live, app.name, open);
    try {
      const task = client(member).submit(id, args);
      const db = new DatabaseSync(live);
      try { db.prepare("VACUUM INTO ?").run(snapshot); }
      finally { db.close(); }
      for (let i = 0; i < 8; i++) {
        member.service.flush();
        if (!await member.service.step()) break;
      }
      assert.equal(task.status(view).status, done);
      assert.equal(task.cancel(), false);
      assert.equal(calls(), 1);
    } finally { await member.service.close(); }

    // Same directory, same member identity, no second submission.
    const restored = directory.attach(snapshot, app.name, open);
    try {
      assert.equal(restored.owner, member.owner);
      const earlier = client(restored).resume(id);
      assert.ok(earlier.cancel());
      assert.equal(earlier.status(view).status, "Cancelled");
      assert.equal(calls(), 1);
    } finally { await restored.service.close(); }
  });
}
