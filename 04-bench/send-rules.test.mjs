import assert from "node:assert/strict";
import { test } from "node:test";
import { createRunner, SqliteGammaStore } from "@gamma/runtime";
import { project } from "./verify-program.mjs";

const order = `module Order
version 1
type Row { id: String, cost: Int }
external API {
  send readonly assess(order_id: String, units: Int, timeout: Duration) -> Yes | TimedOut
}
event { Refresh Submit }
fn make(order_id: String, amount: Int) -> Row { Row { id: order_id, cost: amount } }
states v1 { Ready(Row) Waiting(Row) terminal Done }
machine Order(id: String, amount: Int) uses API {
  init() => enter Ready(make(id, amount))
  state Ready(saved) {
    on Refresh => stay Ready(saved)
    on Submit => {
      let n = saved.cost
      send API.assess(units: n, order_id: saved.id, timeout: 1s)
      enter Waiting(saved)
    }
  }
  state Waiting(saved) {
    ignore Refresh
    ignore Submit
    on API.assess::Yes => enter Done
    on API.assess::TimedOut => {
      send API.assess(saved.id, saved.cost, timeout: 1s)
      enter Waiting(saved)
    }
  }
}
contract {
  invariant active: always (in Waiting ==> pending(API.assess))
  enforce exact on API.assess(owner, price) => id == owner && price == amount
  enforce same_id on API.assess(owner, price) => owner == id
}
`;
const requireRule = ["--require", "Send_exact"];

async function outcome({ orderMachine }, refresh) {
  const calls = [];
  const store = new SqliteGammaStore({ dbPath: ":memory:", bootId: "test", nowMs: () => 19 });
  try {
    const worker = createRunner(orderMachine, store, {
      execEmit: assert.fail,
      async execSend({ kind, payload: input }) {
        assert.equal(kind, "API.assess");
        calls.push(input);
        return { tag: calls.length === 1 ? "TimedOut" : "Yes" };
      },
    });
    worker.create("o", { id: "job", amount: 100 });
    if (refresh) worker.dispatch("o", { kind: "Refresh" });
    worker.dispatch("o", { kind: "Submit" });
    await worker.pumpUntilQuiescent("o");
    assert.equal(worker.getState("o").state.tag, "Done");
    return calls;
  } finally { store.close(); }
}

test("request equality checks named arguments, a saved alias and both sends on a loop", async t => {
  const { verify, build } = project(t);
  const { report } = verify(order, null, "bounded", ...requireRule);
  assert.match(report.replay, /--require 'Send_exact'/);
  assert.equal(report.sendAgreements.length, 1);
  const [a] = report.sendAgreements;
  assert.deepEqual(a.equalities, [
    { field: "orderId", equals: ["arg", "id"] }, { field: "units", equals: ["arg", "amount"] },
  ]);
  assert.equal(a.target, "API.assess");
  assert.equal(a.name, "Send_exact");
  const sends = order.split("\n").flatMap((s, i) => s.includes("send API.assess") ? [i + 1] : []);
  assert.deepEqual(a.sites, sends);
  const client = await build();
  assert.deepEqual(await outcome(client, true), Array(2).fill({ orderId: "job", units: 100 }));
});

test("one wrong incoming path keeps the id but loses the amount", async t => {
  const { verify, build } = project(t);
  const changed = order.replace("stay Ready(saved)", "stay Ready(make(id, 1))");
  verify(changed, null, "bounded", "--require", "Send_same_id");
  const { report } = verify(changed, null, "unverified", ...requireRule);
  assert.equal(report.diagnostics[0].code, "E0825");
  assert.match(report.diagnostics[0].message, /API.assess.units.*unknown/);
  const client = await build();
  assert.equal((await outcome(client, false)).length, 2);
  await assert.rejects(outcome(client, true), /Contract exact failed/);
  const retry = order.replace("assess(saved.id, saved.cost,", "assess(saved.id, 1,");
  verify(retry, null, "bounded");
  const miss = verify(retry, null, "unverified", ...requireRule).report;
  assert.match(miss.diagnostics[0].source, /assess\(saved\.id, 1,/);
  assert.match(miss.diagnostics[0].message, /Expected arg\.amount, found 1/);
});

test("a missing or unsupported rule cannot turn a source check into ordinary TLC success", t => {
  const { verify } = project(t);
  for (const [changed, message] of [
    [order.replace("enforce exact", "enforce other"), "E0806"],
    [order.replace("price == amount", "price <= amount"), "E0825"],
    [order.replace("price == amount", "price == price"), "E0825"],
    [order.replace("price == amount", "price == amount + 0"), "E0825"],
    [order.replace("id == owner && price", "id == owner || price"), "E0825"],
    [order.replace("exact on API.assess(", "exact on API.assess::Yes("), "E0825"],
    [order.replace("let n = saved.cost", "let n = if id == \"rare\" { 1 } else { saved.cost }"), "E0825"],
    [order.replace("let n = saved.cost", "let n = saved.cost + 0"), "E0825"],
  ]) {
    const report = verify(changed, null, "unverified", ...requireRule).report;
    assert.equal(report.diagnostics[0].code, message);
    assert.deepEqual(report.sendAgreements, []);
  }
});

test("a known field does not establish a complete record, even with the same id", t => {
  const { verify } = project(t);
  const record = order.replace("order_id: String, units: Int", "item: Row")
    .replace("units: n, order_id: saved.id", "saved")
    .replace("assess(saved.id, saved.cost,", "assess(saved,")
    .replaceAll("assess(owner, price)", "assess(sent)")
    .replace("id == owner && price == amount", "sent == make(id, amount)")
    .replace("owner == id", "sent.id == id");
  const a = verify(record, null, "bounded", ...requireRule).report.sendAgreements[0];
  assert.deepEqual(a.equalities, [{
    field: "item", equals: ["record", { cost: ["arg", "amount"], id: ["arg", "id"] }],
  }]);
  const different = record.replace("stay Ready(saved)", "stay Ready(saved with { cost: 1 })");
  verify(different, null, "bounded", "--require", "Send_same_id");
  verify(different, null, "unverified", ...requireRule);
  // Supplying the same unknown expression in both places is insufficient.
  const unsupported = record.replace("cost: amount", "cost: choose(amount)")
    .replace("fn make", "fn choose(n: Int) -> Int { choose(n) }\nfn make");
  verify(unsupported, null, "unverified", ...requireRule);
});

test("one source equality can be the only verification request", t => {
  const { verify } = project(t);
  const simple = order.replace(/  invariant active:.*\n/, "");
  const { report } = verify(simple, null, "bounded", ...requireRule);
  assert.deepEqual(report.claims, []);
  assert.equal(report.sendAgreements.length, 1);
  assert.ok(report.inputCoverage.edges > 0);
  const unused = simple.replace("send readonly assess", "send readonly unused(order_id: String, units: Int, timeout: Duration) -> Yes | TimedOut\n  send readonly assess")
    .replace("exact on API.assess", "exact on API.unused");
  const stopped = verify(unused, null, "unverified", ...requireRule).report;
  assert.match(stopped.diagnostics[0].message, /No construction/);
});
