// A service rolls back to just after admission. The old owner is closed,
// but a command it once handed to the transport can still arrive.
import assert from "node:assert/strict";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openPayout } from "./exp4-payments/generated/payout-v2.ts";
import { writerProgram } from "./exp4-payments/generated/writer.ts";
import { Recipients } from "./exp4-payments/providers.ts";
import { openPublish } from "./exp5-publish/generated/publish.ts";
import { indexerProgram } from "./exp5-publish/generated/indexer.ts";
import { Archive, EMPTY } from "./exp5-publish/archive.ts";
import { adapters } from "./exp5-publish/adapters.ts";

const scope = "A", id = "one", key = JSON.stringify([scope, id]);

function payment(root) {
  const bank = new Recipients(join(root, "bank.db"));
  const args = { payee: "Ann", gross: 100, currency: "CHF" };
  bank.expect(key, args.payee, args.gross);
  return {
    args, view: "v2", done: "Paid", absent: "NotFound", present: "Found", accepted: "Posted",
    transport: bank.externals.Bank, command: "post",
    subject: args => args.order.operation,
    lookup: ({ order }, ctx) => bank.externals.Bank.lookup({ order }, ctx),
    open: db => openPayout({ db, writer: writerProgram, externals: bank.externals, verify: bank.verify }),
    effects: () => bank.db.prepare("SELECT count(*) AS n FROM bank WHERE operation=?").get(key).n,
    close: () => bank.close(),
  };
}

function publication(root) {
  const archive = Archive.init(root);
  const host = adapters(archive);
  const args = { channel: "notes", base: EMPTY, blob: archive.stage(Buffer.from("edition")) };
  return {
    args, view: "v1", done: "Published", absent: "Absent", present: "Known", accepted: "Stored",
    transport: host.externals.Repository, command: "apply",
    subject: args => args.edit.operation,
    lookup: ({ edit }, ctx) => host.externals.Repository.find({ edit }, ctx),
    open: db => openPublish({ db, writer: indexerProgram, ...host }),
    effects: () => Number(archive.find({ ...args, operation: key })?.accepted === true),
    close: () => {},
  };
}

// A deliberately small host control. Both paths have to consult the same
// first-writer-wins record. No transaction spans this file and the recipient.
function choose(path, ticket, action) {
  const db = new DatabaseSync(path);
  try {
    db.prepare("INSERT INTO choices VALUES (?,?) ON CONFLICT(ticket) DO NOTHING").run(ticket, action);
    return db.prepare("SELECT action FROM choices WHERE ticket=?").get(ticket).action === action;
  } finally { db.close(); }
}

function snapshot(file, earlier) {
  const db = new DatabaseSync(file);
  try { db.prepare("VACUUM INTO ?").run(earlier); }
  finally { db.close(); }
}

for (const app of [payment, publication]) {
  for (const mode of ["lookup only", "cancel first", "execute first", "forget cancellation"]) {
    test(app.name + " after restoring an owner with a command still in transit, " + mode, async t => {
      const root = mkdtempSync(join(tmpdir(), "gamma-in-transit-"));
      t.after(() => rmSync(root, { recursive: true, force: true }));
      const p = app(root);
      t.after(p.close);
      const ticket = JSON.stringify([app.name, scope, id]);
      const live = join(root, "live.db"), earlier = join(root, "earlier.db");
      const choices = join(root, "choice.db"), empty = join(root, "empty.db");
      const db = new DatabaseSync(choices);
      try { db.exec("CREATE TABLE choices(ticket TEXT PRIMARY KEY, action TEXT NOT NULL) STRICT"); }
      finally { db.close(); }
      snapshot(choices, empty);

      const send = p.transport[p.command];
      let deliver, lookup;
      p.transport[p.command] = async (args, ctx) => {
        assert.equal(p.subject(args), key);
        assert.equal(deliver, undefined);
        deliver = () => send(args, ctx);
        lookup = () => p.lookup(args, ctx);
        return { tag: "TimedOut" };
      };
      const service = p.open(live);
      try {
        const task = service.for(scope).submit(id, p.args);
        snapshot(live, earlier);
        for (let i = 0; i < 5 && !deliver; i++) {
          service.flush();
          assert.ok(await service.step());
        }
        assert.ok(deliver);
        assert.equal(task.cancel(), false);
      } finally { await service.close(); }

      // No other Gamma instance is running. An authoritative negative
      // answer says only that the old command has not yet taken effect.
      const restored = p.open(earlier);
      try {
        const task = restored.for(scope).resume(id);
        if (mode === "execute first") assert.ok(choose(choices, ticket, "execute"));
        assert.equal((await lookup()).tag, p.absent);
        assert.equal(p.effects(), 0);
        const mayCancel = mode === "lookup only" || choose(choices, ticket, "cancel");
        assert.equal(mayCancel, mode !== "execute first");
        if (mayCancel) assert.ok(task.cancel());
        const journal = mode === "forget cancellation" ? empty : choices;
        const mayExecute = mode === "lookup only" || choose(journal, ticket, "execute");
        assert.equal(mayExecute, mode !== "cancel first");
        if (mayExecute) assert.equal((await deliver()).tag, p.accepted);
        assert.equal((await lookup()).tag, mayExecute ? p.present : p.absent);
        assert.equal(p.effects(), Number(mayExecute));
        assert.equal(task.status(p.view).status, mayCancel ? "Cancelled" : "Pending");
        assert.equal(mayCancel && mayExecute, mode === "lookup only" || mode === "forget cancellation");
      } finally { await restored.close(); }
      // If execution won, replay the stale caller's copy. It goes through
      // the same decision and reissues the command to an idempotent recipient.
      let retried = 0;
      p.transport[p.command] = async (args, ctx) => {
        assert.equal(p.subject(args), key);
        assert.ok(choose(choices, ticket, "execute"));
        retried++;
        return send(args, ctx);
      };
      const reopened = p.open(earlier);
      try {
        const task = reopened.for(scope).resume(id);
        const retry = mode === "execute first";
        assert.equal(task.status(p.view).status, retry ? "Pending" : "Cancelled");
        for (let i = 0; i < 8; i++) {
          reopened.flush();
          if (!await reopened.step()) break;
        }
        assert.equal(retried, Number(retry));
        assert.equal(task.status(p.view).status, retry ? p.done : "Cancelled");
        assert.equal(p.effects(), Number(mode !== "cancel first"));
      } finally { await reopened.close(); }
    });
  }
}
