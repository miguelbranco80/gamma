import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openPayout as first } from "./generated/payout.ts";
import { openPayout as second } from "./generated/payout-v2.ts";
import { writerProgram } from "./generated/writer.ts";
import { compile } from "./compile.ts";
import { Recipients } from "./providers.ts";

test("release two can read each persisted checkpoint, preserve its command, and finish the same order", async t => {
  const dir = mkdtempSync(join(tmpdir(), "gamma-upgrade-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const order = { gross: 10001, payee: "Ann", currency: "CHF" };
  const id = '["A","same"]';
  for (const stop of ["Authorizing", "Posting", "Looking", "Recording", "Returned"]) {
    const db = join(dir, stop + ".sqlite");
    const bank = new Recipients(":memory:");
    bank.expect(id, order.payee, order.gross);
    const opts = { db, externals: bank.externals, writer: writerProgram, verify: bank.verify };
    const v1 = first(opts);
    const inspect = new DatabaseSync(db, { readOnly: true });
    const saved = () => {
      const row = inspect.prepare("SELECT state_json, schema_ver FROM envelopes WHERE id = ?").get(id)!;
      return { schema: row.schema_ver, ...JSON.parse(String(row.state_json)) };
    };
    const active = () => inspect.prepare(`SELECT kind, attempt_id, claim_gen, payload_json, status FROM outbox
      WHERE instance_id = ? AND status IN ('Pending', 'Dispatched') ORDER BY attempt_id`).all(id);
    try {
      const ticket = v1.for("A").submit("same", order);
      if (stop !== "Authorizing") await v1.step();
      if (stop === "Looking") {
        const post = bank.externals.Bank.post;
        bank.externals.Bank.post = async (args, ctx) => { await post(args, ctx); return { tag: "TimedOut" }; };
      }
      if (["Looking", "Recording", "Returned"].includes(stop)) await v1.step();
      if (stop === "Returned") {
        v1.flush();
        await v1.step();
        await v1.step();
      }
      assert.equal(saved().schema, 1);
      assert.equal(saved().tag, stop);
      const before = [ticket.status("v1"), ticket.status("v2")];
      const work = active();
      await v1.close();
      const v2 = second(opts);
      try {
        assert.equal(saved().schema, 2);
        assert.equal(saved().tag, stop);
        if (["Posting", "Looking", "Recording"].includes(stop)) {
          assert.equal(saved().value.authorization, "permit/" + id);
          assert.equal("permit" in saved().value, false);
        }
        assert.deepEqual(active(), work);
        const after = v2.for("A").submit("same", order);
        assert.deepEqual([after.status("v1"), after.status("v2")], before);
        for (let n = 0; n < 6 && after.status("v1").status !== "Paid"; n++) {
          v2.flush();
          await v2.step();
        }
        assert.deepEqual(after.status("v2"), {
          status: "Paid", receipt: { tag: "Some", value: "bank/" + id },
          entry: { tag: "Some", value: "entry/" + id },
        });
        assert.equal(bank.calls("post").length, 1);
        assert.equal(bank.calls("write").length, 1);
      } finally { await v2.close(); }
      assert.throws(() => first(opts), /older machine/);
      await second(opts).close();
    } finally {
      await v1.close();
      inspect.close();
      bank.close();
    }
  }
});

test("a well-typed migration can strand a command when its operation still exists elsewhere", async t => {
  const dir = mkdtempSync(join(tmpdir(), "gamma-stranded-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const broken = await compile(dir, "payout-v2", [
    "Posting(s) => Posting { authorization: s.permit }",
    "Posting(s) => Looking { authorization: s.permit }",
  ]);
  const bank = new Recipients(":memory:");
  t.after(() => bank.close());
  bank.expect('["A","same"]', "Ann", 10001);
  const opts = { db: join(dir, "store.sqlite"), externals: bank.externals, writer: writerProgram, verify: bank.verify };
  const v1 = first(opts);
  v1.for("A").submit("same", { payee: "Ann", currency: "CHF", gross: 10001 });
  await v1.step();
  await v1.close();
  assert.throws(() => broken.openPayout(opts), /strand Bank.post in Payout.Looking/);
  assert.equal(bank.calls("post").length, 0);
  const good = second(opts);
  try {
    await good.step();
    assert.equal(good.for("A").resume("same").status("v2").status, "Posted");
    assert.equal(bank.calls("post").length, 1);
  } finally { await good.close(); }
});

test("one hundred negative lookups through an upgrade do not settle a missing post", async t => {
  const dir = mkdtempSync(join(tmpdir(), "gamma-unknown-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const id = '["A","same"]', order = { gross: 10001, payee: "Ann", currency: "CHF" };
  const prefixes: unknown[] = [];
  for (const mode of ["lost", "late", "redelivery", "forgotten"]) {
    const db = join(dir, mode + ".sqlite");
    const bank = new Recipients(join(dir, mode + ".bank"));
    try {
      bank.expect(id, order.payee, order.gross);
      // Retain the recipient's business effects independently of its lookup keys.
      bank.db.exec(`CREATE TABLE debits(operation TEXT);
        CREATE TRIGGER debit AFTER INSERT ON bank
          BEGIN INSERT INTO debits VALUES (NEW.operation); END;`);
      const debits = () => bank.db.prepare("SELECT operation FROM debits").all().map(r => r.operation);
      const post = bank.externals.Bank.post;
      let deliver!: () => Promise<unknown>, sends = 0;
      bank.externals.Bank.post = async (args, ctx) => {
        assert.equal(++sends, 1);
        deliver = () => post(args, ctx);
        return { tag: "TimedOut" };
      };
      const opts = { db, externals: bank.externals, writer: writerProgram, verify: bank.verify };
      const v1 = first(opts);
      const views: unknown[] = [];
      try {
        const ticket = v1.for("A").submit("same", order);
        await v1.step();
        await v1.step();
        for (let n = 0; n < 50; n++) {
          await v1.step();
          views.push([ticket.status("v1"), ticket.status("v2")]);
        }
      } finally { await v1.close(); }
      const v2 = second(opts);
      try {
        const ticket = v2.for("A").resume("same");
        for (let n = 0; n < 50; n++) {
          await v2.step();
          views.push([ticket.status("v1"), ticket.status("v2")]);
        }
        assert.equal(ticket.cancel(), false);
        assert.equal(sends, 1);
        assert.equal(bank.calls("lookup").length, 100);
        assert.equal(bank.calls("post").length, 0);
        assert.deepEqual(debits(), []);
        prefixes.push({ views, queries: bank.calls("lookup") });
        if (mode !== "lost") await deliver();
        for (let n = 0; n < 4; n++) {
          v2.flush();
          await v2.step();
        }
        const outcome = ticket.status("v2");
        assert.equal(outcome.status, mode === "lost" ? "Pending" : "Paid");
        assert.equal(sends, 1);
        assert.equal(bank.calls("write").length, Number(mode !== "lost"));
        if (mode === "redelivery" || mode === "forgotten") {
          // The transport redelivers the exact original after the caller saw Paid.
          // Only this control discards the recipient's old operation record.
          if (mode === "forgotten") bank.db.prepare("DELETE FROM bank WHERE operation=?").run(id);
          await deliver();
          assert.equal(bank.calls("post").length, 2);
          assert.deepEqual(ticket.status("v2"), outcome);
        }
        assert.deepEqual(debits(), mode === "lost" ? [] : mode === "forgotten" ? [id, id] : [id]);
      } finally { await v2.close(); }
    } finally { bank.close(); }
  }
  for (const prefix of prefixes.slice(1)) assert.deepEqual(prefix, prefixes[0]);
});
