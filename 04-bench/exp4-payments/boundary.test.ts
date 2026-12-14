import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { InstanceNotFoundError, ProtocolError, RefinementError } from "@gamma/runtime";
import { fee, payment, openPayout } from "./generated/payout.ts";
import { writerProgram } from "./generated/writer.ts";
import { compile } from "./compile.ts";
import { Recipients } from "./providers.ts";

const order = { payee: "Ann", gross: 10001, currency: "CHF" };
const id = '["A","same"]';

function setup(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "gamma-boundary-"));
  const bank = new Recipients(":memory:");
  t.after(() => { bank.close(); rmSync(dir, { recursive: true, force: true }); });
  bank.expect(id, order.payee, order.gross);
  const db = join(dir, "service.sqlite");
  const opts = { db, externals: bank.externals, writer: writerProgram, verify: bank.verify };
  return { dir, bank, db, opts };
}

test("a JavaScript approval with a numeric permit cannot cross the cancellation boundary", async t => {
  const { bank, opts } = setup(t);
  // @ts-expect-error the same bad reply has to fail when the adapter is plain JavaScript
  bank.externals.Approvals.check = async () => ({ tag: "Granted", value: 123 });
  const service = openPayout(opts);
  try {
    const ticket = service.for("A").submit("same", order);
    await assert.rejects(service.step(), { name: "ProtocolError", path: "Approvals.check.Granted" });
    assert.equal(ticket.cancel(), true);
    assert.equal(ticket.status("v2").status, "Cancelled");
    assert.deepEqual(bank.calls("post"), []);
  } finally { await service.close(); }
});

test("a malformed success after a real post recovers by lookup, without a second post", async t => {
  const { bank, opts } = setup(t);
  const post = bank.externals.Bank.post;
  // @ts-expect-error corrupt only the reply after committing the external effect
  bank.externals.Bank.post = async (args, ctx) => {
    await post(args, ctx);
    return { tag: "Posted", value: 123 };
  };
  let service = openPayout(opts);
  try {
    const ticket = service.for("A").submit("same", order);
    await service.step();
    await assert.rejects(service.step(), { name: "ProtocolError", path: "Bank.post.Posted" });
    assert.equal(ticket.status("v2").status, "Pending");
    assert.equal(ticket.cancel(), false);
    await service.close();
    service = openPayout(opts);
    const after = service.for("A").resume("same");
    await service.step();
    assert.deepEqual(after.status("v2").receipt, { tag: "Some", value: "bank/" + id });
    assert.equal(service.flush(), true);
    await service.step();
    await service.step();
    assert.equal(after.status("v1").status, "Paid");
    assert.equal(bank.calls("post").length, 1);
    assert.equal(bank.calls("lookup").length, 1);
  } finally { await service.close(); }
});

test("an invalid nested Cents from a compiled function rolls back the whole request", async t => {
  const { dir, bank, opts } = setup(t);
  const mutant = await compile(dir, "payout", ["net: gross - charge", "net: gross - gross"]);
  const service = mutant.openPayout(opts);
  try {
    const client = service.for("A");
    assert.throws(() => client.submit("same", order), RefinementError);
    assert.throws(() => client.resume("same"), InstanceNotFoundError);
    assert.equal(await service.step(), 0);
    assert.deepEqual(bank.calls("approve"), []);
  } finally { await service.close(); }
});

test("startup validates pending commands and old frames before migration or transport", async t => {
  const { db, bank, opts } = setup(t);
  const service = openPayout(opts);
  try {
    service.for("A").submit("same", order);
    await service.step();
  } finally { await service.close(); }
  const { openPayout: upgrade } = await import("./generated/payout-v2.ts");
  const inspect = new DatabaseSync(db);
  try {
    inspect.exec("UPDATE outbox SET payload_json = json_set(payload_json, '$.order.net', 0) WHERE status = 'Pending'");
    assert.throws(() => upgrade(opts), RefinementError);
    inspect.exec("UPDATE outbox SET payload_json = json_set(payload_json, '$.order.net', 9901) WHERE status = 'Pending'");
    inspect.prepare("UPDATE envelopes SET state_json = json_set(state_json, '$.value.permit', 123) WHERE id = ?").run(id);
    assert.throws(() => upgrade(opts), ProtocolError);
    assert.equal(inspect.prepare("SELECT schema_ver FROM envelopes WHERE id = ?").get(id)?.schema_ver, 1);
    assert.deepEqual(bank.calls("post"), []);
  } finally { inspect.close(); }
});

test("a permit for another caller leaves cancellation open", async t => {
  const { bank, opts } = setup(t);
  bank.deliverPermit = () => 'permit/["B","same"]';
  const service = openPayout(opts);
  try {
    const ticket = service.for("A").submit("same", order);
    await assert.rejects(service.step(), { name: "EvidenceError", phase: "reply" });
    assert.equal(ticket.cancel(), true);
    assert.deepEqual(bank.calls("post"), []);
  } finally { await service.close(); }
});

test("a complete valid request for B cannot be sent on A’s claim", async t => {
  const { bank, opts, db } = setup(t);
  bank.expect('["B","same"]', "Bob", order.gross);
  const service = openPayout(opts);
  const inspect = new DatabaseSync(db);
  try {
    const a = service.for("A").submit("same", order);
    const b = service.for("B").submit("same", { ...order, payee: "Bob" });
    await service.step();
    inspect.prepare(`UPDATE outbox SET payload_json = (SELECT payload_json FROM outbox
      WHERE instance_id = ? AND status = 'Pending') WHERE instance_id = ? AND status = 'Pending'`)
      .run('["B","same"]', id);
    await assert.rejects(service.step(), { name: "EvidenceError", phase: "request" });
    assert.equal(bank.calls("post").length, 1);
    assert.equal(a.status("v2").status, "Pending");
    assert.equal(b.status("v2").status, "Posted");
  } finally { inspect.close(); await service.close(); }
});

test("a ticket must still own one live wait and its own request identity after migration", async t => {
  const { db, bank, opts } = setup(t);
  const first = openPayout(opts);
  first.for("A").submit("same", order);
  await first.close();
  const { openPayout: upgrade } = await import("./generated/payout-v2.ts");
  const inspect = new DatabaseSync(db);
  try {
    const original = inspect.prepare("SELECT context_json FROM envelopes WHERE id = ?").get(id)!.context_json!;
    inspect.prepare("UPDATE envelopes SET context_json = json_set(context_json, '$.operation', ?) WHERE id = ?")
      .run('["B","same"]', id);
    assert.throws(() => upgrade(opts), /Contract approved_order/);
    // If the command changes too, the exchange is self-consistent. Ticket
    // ownership must still catch the mismatch with the original instance ID.
    const retarget = inspect.prepare("UPDATE outbox SET payload_json = json_set(payload_json, '$.order.operation', ?)");
    retarget.run('["B","same"]');
    assert.throws(() => upgrade(opts), /request identity/);
    retarget.run(id);
    assert.equal(inspect.prepare("SELECT schema_ver FROM envelopes WHERE id = ?").get(id)?.schema_ver, 1);
    inspect.prepare("UPDATE envelopes SET context_json = ?, is_terminal = 1 WHERE id = ?").run(original, id);
    assert.throws(() => openPayout(opts), /terminal flag/);
    inspect.exec("UPDATE envelopes SET is_terminal = 0; UPDATE outbox SET status = 'Cancelled'");
    assert.throws(() => upgrade(opts), /outstanding requests/);
    assert.equal(inspect.prepare("SELECT schema_ver FROM envelopes WHERE id = ?").get(id)?.schema_ver, 1);
    assert.deepEqual(bank.calls("approve"), []);
    inspect.exec("UPDATE outbox SET status = 'Pending'");
    const healthy = upgrade(opts);
    try {
      assert.equal(healthy.for("A").resume("same").cancel(), true);
    } finally { await healthy.close(); }
  } finally { inspect.close(); }
});

test("losing the local waiting address blocks reopening the affected release", async t => {
  const { db, opts } = setup(t);
  const service = openPayout(opts);
  try {
    service.for("A").submit("same", order);
    await service.step();
    await service.step();
  } finally { await service.close(); }
  const inspect = new DatabaseSync(db);
  try {
    assert.equal(inspect.prepare("DELETE FROM local_calls WHERE caller = ?").run(id).changes, 1);
    assert.throws(() => openPayout(opts), /outstanding requests/);
  } finally { inspect.close(); }
});

test("the pure payment binding checks the domain of the proof even without opening a service", () => {
  for (const invalid of [0, -1, 1.5, 1e12 + 1, Infinity, NaN]) {
    assert.throws(() => fee(invalid), RefinementError);
    assert.throws(() => payment(id, "Ann", "CHF", invalid), RefinementError);
  }
  // @ts-expect-error a JavaScript caller can pass the wrong payee type
  assert.throws(() => payment(id, 123, "CHF", 10001), { name: "ProtocolError", path: "payment.payee" });
  assert.deepEqual(payment(id, "Ann", "CHF", 10001), { operation: id, ...order, fee: 100, net: 9901 });
});

test("the caller checks a returned subject even if the Writer and evidence hook both err", async t => {
  const { dir, db, opts } = setup(t);
  const { openPayout: open } = await import("./generated/payout-v2.ts");
  const edited = await compile(join(dir, "wrong-reply"), "writer", [
    "reply Ledger.record(s.head, receipt)",
    'reply Ledger.record(s.head, receipt with { operation: "B" })',
  ]);
  const service = open({ ...opts, writer: edited.writerProgram, verify: () => true });
  const inspect = new DatabaseSync(db, { readOnly: true });
  try {
    const ticket = service.for("A").submit("same", order);
    await service.step();
    await service.step();
    assert.equal(service.flush(), true);
    await service.step();
    await assert.rejects(service.step(), /Contract own_receipt failed on Ledger.record::Recorded/);
    assert.equal(ticket.status("v2").status, "Posted");
    assert.equal(inspect.prepare("SELECT answer_json FROM local_calls").get()?.answer_json, null);
  } finally { inspect.close(); await service.close(); }
});

test("a valid local row for a different operation cannot start a batch", async t => {
  const { db, opts } = setup(t);
  const { openPayout: open } = await import("./generated/payout-v2.ts");
  const service = open(opts);
  const inspect = new DatabaseSync(db);
  try {
    const ticket = service.for("A").submit("same", order);
    await service.step();
    await service.step();
    inspect.exec("UPDATE local_calls SET subject_json = json_set(subject_json, '$.payment.operation', 'B')");
    assert.throws(() => service.flush(), /Contract ledger_order/);
    assert.equal(ticket.status("v2").status, "Posted");
    assert.equal(inspect.prepare("SELECT batch FROM local_calls").get()?.batch, null);
  } finally { inspect.close(); await service.close(); }
});

for (const fault of ["lost tail", "reused head"]) {
  test("the worker cannot send another caller's batch after a " + fault, async t => {
    const { dir, db, bank, opts } = setup(t);
    bank.expect('["B","same"]', "Bob", order.gross);
    const { openPayout: open } = await import("./generated/payout-v2.ts");
    const { writerProgram: wrong } = await compile(join(dir, "worker"), "writer", fault === "lost tail"
      ? ["Storage.write(batch, head, tail,", "Storage.write(batch, head, None,"]
      : ["Storage.watch(batch, next,", "Storage.watch(batch, s.head,"]);
    const service = open({ ...opts, writer: wrong });
    const inspect = new DatabaseSync(db, { readOnly: true });
    try {
      const a = service.for("A").submit("same", order);
      const b = service.for("B").submit("same", { ...order, payee: "Bob" });
      await service.step();
      await service.step();
      if (fault === "lost tail") {
        assert.throws(() => service.flush(), /Contract queued_batch/);
        assert.equal(bank.calls("write").length, 0);
        assert.equal(inspect.prepare("SELECT 1 FROM local_calls WHERE batch IS NOT NULL").get(), undefined);
      } else {
        assert.ok(service.flush());
        await service.step();
        await assert.rejects(service.step(), /Contract queued_item/);
        assert.equal(bank.calls("watch").length, 1);
      }
      assert.equal(a.status("v2").status, "Posted");
      assert.equal(b.status("v2").status, "Posted");
      assert.equal(inspect.prepare("SELECT 1 FROM local_calls WHERE answer_json IS NOT NULL").get(), undefined);
    } finally { inspect.close(); await service.close(); }
    const healthy = open(opts);
    try {
      for (let i = 0; i < 5; i++) { healthy.flush(); await healthy.step(); }
      for (const scope of ["A", "B"]) assert.equal(healthy.for(scope).resume("same").status("v2").status, "Paid");
      assert.equal(bank.calls("write").length, 1);
    } finally { await healthy.close(); }
  });
}
