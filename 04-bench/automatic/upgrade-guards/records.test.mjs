import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { guardEvidence } from "../../../compiler/bin/model/guard-evidence.mjs";
import { compareGuards } from "../../../compiler/bin/model/guard-review.mjs";
import { compile } from "../../../compiler/bin/model/load.mjs";
import { stripped } from "../bare.mjs";

const root = resolve(import.meta.dirname, "../../.."), gamma = join(root, "compiler/bin/gamma");
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "gamma-guard-record-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return (name, source) => {
    const file = join(dir, name + ".gamma");
    writeFileSync(file, source);
    return file;
  };
}
async function compare(a, b) {
  const e = { compatibility: { status: "compatible" } };
  await compareGuards(gamma, [a, b], e);
  return e;
}

test("a restored whole-payment comparison is safe until the fee changes on one amount", async t => {
  const file = fixture(t), dir = "04-bench/exp4-payments/";
  const path = dir + "payout-v2.gamma", current = join(root, path);
  const old = file("old", stripped(path));
  for (const name of ["protocol", "writer"]) file(name, stripped(dir + name + ".gamma"));
  const original = await compare(old, current);
  assert.deepEqual(original.guardAdmission.checks.map(c => c.status), ["loss", "loss", "loss"]);
  assert.deepEqual(original.guardProvenance.checks.map(c => c.operation), ["Approvals.check", "Bank.post", "Bank.lookup"]);
  for (const c of original.guardProvenance.checks) {
    assert.equal(c.status, "preserved");
    assert.equal(c.fields.length, 6);
    assert.deepEqual(c.answers, { previous: "sat", lost: "unsat" });
  }
  assert.deepEqual(original.guardHistories.witnesses, []);
  const changed = file("changed", readFileSync(current, "utf8").replace("gross / 100",
    "if gross == 73125 { gross / 100 + 1 } else { gross / 100 }"));
  const result = await compare(old, changed);
  assert.deepEqual(result.guardProvenance.checks.map(c => c.status), ["open", "open", "open"]);
  const approvals = result.guardHistories.witnesses.filter(w => w.operation === "Approvals.check");
  assert.deepEqual(approvals.map(w => w.command.status), ["Pending", "Dispatched"]);
  for (const w of approvals) {
    assert.equal(w.context.gross, 73125);
    assert.deepEqual(w.command.payload.order, { ...w.context, fee: 731, net: 72394 });
    assert(w.replayed && w.before.accepted && !w.after.accepted);
  }

  // Independent fee calculation. Exercise the generated protocol at rounding
  // boundaries and on each side of the sole changed amount.
  for (const build of [current, changed]) {
    const { bindings } = await compile(gamma, build);
    const { protocol } = bindings.payoutMachine;
    for (const gross of [1, 99, 100, 101, 73124, 73125, 73126, 1000000000000]) {
      const context = { operation: "payment-7", payee: "Ada", currency: "CHF", gross };
      const fee = Number(BigInt(gross) / 100n);
      const order = { ...context, fee, net: gross - fee };
      const check = item => protocol.exchange("Approvals.check", { order: item }, context);
      if (build === changed && gross === 73125) assert.throws(() => check(order), /approved_order/);
      else check(order);
      assert.throws(() => check({ ...order, currency: "EUR" }), /approved_order/);
    }
  }
});

const source = `module Parcel
version 1
type Quantity = Int where self > 0
type Item { item_id: String, units: Quantity }
type Packet { item: Item, open_now: Bool }
fn pack(key: String, n: Int) -> Packet {
  Packet { item: Item { item_id: key, units: n }, open_now: true }
}
external Post { send readonly check(parcel: Packet, timeout: Duration) -> Ready(Packet) | TimedOut }
states v1 { Waiting terminal Done }
machine Parcel(key: String, n: Quantity) uses Post {
  init() => { send Post.check(pack(key, n), timeout: 5s) enter Waiting }
  state Waiting {
    on Post.check::Ready(answer) => enter Done
    on Post.check::TimedOut => enter Done
  }
}
contract {
  enforce own on Post.check(sent) => sent == pack(key, n)
  enforce echo on Post.check::Ready(sent, received) => received == sent
}`;

test("nested records compare every field, including on a reply", async t => {
  const file = fixture(t);
  const a = file("old", source);
  const expanded = file("expanded", source
    .replace("sent == pack(key, n)", "sent.open_now && sent.item.item_id == key && sent.item.units == n")
    .replace("received == sent", "!(received.item != sent.item) && received.open_now == sent.open_now"));
  const equal = await guardEvidence(gamma, [a, expanded]);
  assert.equal(equal.status, "equal", JSON.stringify(equal));
  const other = file("new", source.replace("received == sent", 'received == sent && received.item.item_id != "rare"'));
  const e = await compare(a, other);
  assert.equal(e.guardAdmission.checks[0].status, "equal");
  const answer = e.guardAdmission.checks[1];
  assert.deepEqual(answer.lost.result.value, { item: { itemId: "rare", units: answer.lost.context.n }, openNow: true });
  assert.deepEqual(e.guardHistories.witnesses.map(w => w.command.status), ["Pending", "Dispatched"]);
  for (const w of e.guardHistories.witnesses) {
    assert.deepEqual(w.command.payload.parcel, w.event.payload);
    assert.equal(w.event.payload.item.itemId, "rare");
    assert.equal(w.after.status, "Dispatched");
  }
});

test("never drop eager work, inactive branches or unmodeled fields in a record equality", async t => {
  const file = fixture(t), a = file("old", source);
  const guard = rule => file("new", source.replace("sent == pack(key, n)", rule));
  const invalid = await guardEvidence(gamma, [a, guard("sent != pack(key, 0)")]);
  assert.equal(invalid.checks[0].lost.after.error, "RefinementError");
  assert.equal(invalid.checks[1].status, "unverified");
  assert.match(invalid.checks[1].reason, /No accepted baseline/);
  const unreachable = guard("sent == pack(key, n) || sent != pack(key, 0)");
  assert.equal((await guardEvidence(gamma, [a, unreachable])).status, "equal");
  const trap = file("trap", source.replace("  Packet {", "  let unused = n + 1\n  Packet {"));
  const eager = await guardEvidence(gamma, [a, trap]);
  assert.equal(eager.checks[0].lost.context.n, Number.MAX_SAFE_INTEGER);
  assert.equal(eager.checks[0].lost.after.error, "ArithmeticError");
  const opaque = file("opaque", source.replace("type Item", "type Size = Big | Small\ntype Item")
    .replace("open_now: Bool", "open_now: Size").replace("open_now: true", "open_now: Big"));
  const unsupported = await guardEvidence(gamma, [opaque, opaque]);
  assert.equal(unsupported.status, "unverified");
  assert.match(unsupported.checks[0].reason, /Unsupported scalar type Size/);
});
