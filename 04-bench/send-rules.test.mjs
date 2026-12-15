import assert from "node:assert/strict";
import { test } from "node:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { read } from "./delivery-audit/fixture.mjs";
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
  assert.deepEqual(report.runtimeChecks, report.runtimeOnly.map(r => ({
    ...r, sendCheck: r.name === "exact" ? "matched" : "not-requested",
  })));
  assert.deepEqual(report.runtimeOnly.map(r => Object.keys(r)), Array(2).fill(["name", "target", "line"]));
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
  assert.equal(report.runtimeChecks.find(r => r.name === "exact").sendCheck, "unverified");
  const batch = verify(changed, null, "unverified", "--require", "Send_same_id", ...requireRule).report;
  assert.deepEqual(batch.sendAgreements, []);
  assert.deepEqual(batch.runtimeChecks.map(r => r.sendCheck), ["unverified", "unverified"]);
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

test("all thirteen payout sends agree, changing any one loses its rule", t => {
  const { verify, dir } = project(t);
  const source = read("exp2-payout/payout.gamma");
  writeFileSync(join(dir, "approval.gamma"), read("exp2-payout/approval.gamma"));
  const rules = {
    budget_order: ["Checks.run_budget", 1, "req, amount", "req, 1"],
    compliance_order: ["Checks.run_compliance", 1, "req, amount", "req, 1"],
    budget_target: ["Checks.cancel_budget", 4, "bh.check_id", "req"],
    compliance_target: ["Checks.cancel_compliance", 4, "ch.check_id", "req"],
    authorized_payment: ["Bank.bank_payout", 2, ", amount,", ", 1,"],
    lookup_target: ["Bank.bank_lookup", 1, "p.key", "req"],
  };
  const args = Object.keys(rules).flatMap(name => ["--require", "Send_" + name]);
  const { report } = verify(source, null, "bounded", ...args);
  const lines = source.split("\n");
  assert.equal(report.sendAgreements.length, 6);
  for (const [name, [target, count, was, now]] of Object.entries(rules)) {
    const sites = lines.flatMap((text, i) => text.includes("send " + target + "(") ? [i + 1] : []);
    assert.equal(sites.length, count, target);
    assert.deepEqual(report.sendAgreements.find(a => a.name === "Send_" + name).sites, sites);
    for (const line of sites) {
      const changed = [...lines];
      changed[line - 1] = changed[line - 1].replace(was, now);
      assert.notEqual(changed[line - 1], lines[line - 1]);
      const miss = verify(changed.join("\n"), null, "unverified", ...args).report.diagnostics[0];
      assert.equal(miss.code, "E0825");
      assert.equal(miss.line, line);
      assert.ok(miss.message.includes("Send_" + name));
    }
  }
  for (const [from, to, rule] of [
    ['req + ":compliance"', 'req + ":budget"', "compliance_target"],
    ["run_budget(req,", 'run_budget("other",', "budget_order"],
    ["run_compliance(req,", 'run_compliance("other",', "compliance_order"],
    ["p.token, amount, p.key,", 'p.token, amount, p.key + ":again",', "authorized_payment"],
    ["Approval.verify(req,", 'Approval.verify("other",', "authorized_payment"],
  ]) {
    const changed = source.replace(from, to);
    assert.notEqual(changed, source);
    const miss = verify(changed, null, "unverified", ...args).report.diagnostics[0];
    assert.equal(miss.code, "E0825");
    assert.ok(miss.message.includes("Send_" + rule), miss.message);
  }
});

test("an imported token can preserve the original request or silently substitute a different one", async t => {
  const { verify, build, dir } = project(t);
  const source = read("exp2-payout/payout.gamma");
  const path = join(dir, "approval.gamma");
  const original = read("exp2-payout/approval.gamma");
  const wrong = original.replace("req: req, approver: who", 'req: "other", approver: who');
  assert.notEqual(wrong, original);
  writeFileSync(path, wrong);
  verify(source, null, "bounded");
  const bad = verify(source, null, "unverified", "--require", "Send_authorized_payment").report;
  assert.match(bad.diagnostics[0].message, /token.req.*"other"/);
  const client = await build();
  assert.equal(client.Approval.verify("r", "a", "sig:r:a", 1).value.req, "other");
  const store = new SqliteGammaStore({ dbPath: ":memory:", bootId: "test", nowMs: () => 19 });
  t.after(() => store.close());
  const worker = createRunner(client.payoutFlowMachine, store, {
    execEmit() {},
    async execSend({kind}) {
      assert.match(kind, /^Checks\.run_/);
      return { tag: "Pass" };
    },
  });
  worker.create("one", {req: "r", amount: 100});
  await worker.pumpUntilQuiescent("one");
  assert.throws(() => worker.dispatch("one", {
    kind: "Approve", payload: {who: "a", sig: "sig:r:a", epoch: 1},
  }), /Contract authorized_payment failed/);
  assert.equal(worker.getState("one").state.tag, "WaitingApproval");
});
