import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { RequestConflictError, RecoveryOwnerError, InstanceNotFoundError } from "@gamma/runtime";
import { openPayout } from "./generated/payout.ts";
import { writerProgram } from "./generated/writer.ts";
import { Recipients } from "./providers.ts";

const order = { payee: "Ann", gross: 10001, currency: "CHF" };
const A = '["A","same"]', B = '["B","same"]';

test("ticket identity, admission, cancellation and recovery belong to the compiled service", { timeout: 6000 }, async t => {
  const dir = mkdtempSync(join(tmpdir(), "gamma-service-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bank = new Recipients(join(dir, "bank.sqlite"));
  const faults: unknown[] = [];
  const seen: object[] = [];
  const open = () => openPayout({
    db: join(dir, "store.sqlite"), writer: writerProgram,
    externals: bank.externals, verify: bank.verify, pollMs: 5,
    onTrace(trace) {
      seen.push(trace);
      if (seen.length === 1) throw new Error("telemetry offline");
    },
    onError(error) { faults.push(error); },
  });
  let service = open();
  t.after(async () => { await service.close(); bank.close(); });
  assert.throws(open, RecoveryOwnerError);
  bank.expect(A, "Ann", order.gross);
  bank.expect(B, "Bob", order.gross);
  const alice = service.for("A"), bob = service.for("B");
  assert.throws(() => service.for(""), /nonempty/);
  assert.throws(() => alice.submit("", order), /nonempty/);
  for (const gross of [0, -1, 1.5, 1e12 + 1, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => alice.submit("bad", { ...order, gross }));
    assert.throws(() => alice.resume("bad"), InstanceNotFoundError);
  }
  // @ts-expect-error the binding supplies the operation and rejects a forged key at runtime
  assert.throws(() => alice.submit("spoof", { ...order, operation: B }), TypeError);
  // @ts-expect-error the runtime also checks the types of plain JavaScript callers
  assert.throws(() => alice.submit("bad", { ...order, currency: 12 }), TypeError);

  const abandoned = alice.submit("cancel-me", order);
  assert.equal(abandoned.cancel(), true);
  assert.equal(abandoned.cancel(), false);
  assert.equal(alice.submit("cancel-me", order).status("v1").status, "Cancelled");
  const a = alice.submit("same", order);
  assert.deepEqual(Object.keys(a).sort(), ["cancel", "id", "status"]);
  assert.throws(() => bob.resume("same"), InstanceNotFoundError);
  assert.throws(() => alice.submit("same", { ...order, payee: "Bob" }), RequestConflictError);
  const b = bob.submit("same", { ...order, payee: "Bob" });
  assert.equal(b.status("v2").entry.tag, "None");
  // @ts-expect-error undeclared views cannot be requested
  assert.throws(() => b.status("v3"), /Unknown view/);
  // @ts-expect-error the v1 shape has no ledger entry
  assert.equal(a.status("v1").entry, undefined);
  assert.equal(await service.step(), 2);
  assert.equal(a.cancel(), false);
  assert.equal(bank.calls("approve").length, 2);
  assert.equal(bank.calls("post").length, 0);
  await service.close();
  assert.throws(() => a.status("v2"), /closed/);
  service = open();
  const first = service.for("A").submit("same", { currency: "CHF", payee: "Ann", gross: 10001 });
  const second = service.for("B").resume("same");
  service.start();
  service.start();
  await assert.rejects(service.step(), /already running/);
  for (let n = 0; n < 400 && [first, second].some(x => x.status("v1").status !== "Paid"); n++) await delay(5);
  for (const [ticket, key] of [[first, A], [second, B]] as const) {
    const receipt = { tag: "Some", value: "bank/" + key };
    assert.deepEqual(ticket.status("v1"), { status: "Paid", receipt });
    assert.deepEqual(ticket.status("v2"), { status: "Paid", receipt, entry: { tag: "Some", value: "entry/" + key } });
  }
  assert.equal(bank.calls("post").length, 2);
  assert.equal(bank.calls("write").length, 1);
  assert.equal(faults.length, 1);
  assert.match(String(faults[0]), /telemetry offline/);
  assert.ok(seen.every(x => !("stateValue" in x)));
});

test("a missing operation or verifier fails before the service accepts requests", t => {
  const bank = new Recipients(":memory:");
  t.after(() => bank.close());
  const opts = { db: ":memory:", externals: bank.externals, writer: writerProgram, verify: bank.verify };
  for (const [external, method] of [["Storage", "watch"], ["Bank", "lookup"]] as const) {
    const invalid = { ...bank.externals, [external]: { ...bank.externals[external], [method]: undefined } };
    assert.throws(() => openPayout({ ...opts, externals: invalid }), new RegExp("Missing adapter " + external + "." + method));
  }
  // @ts-expect-error the verifier is also required at runtime
  assert.throws(() => openPayout({ ...opts, verify: undefined }), /evidence verifier/);
});
