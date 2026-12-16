import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { createRunner, SqliteGammaStore } from "../../runtime/src/index.ts";
import { compile } from "../../compiler/bin/model/load.mjs";
import { exchanges } from "../../compiler/bin/model/exchanges.mjs";
import { exchangeMessages } from "../../compiler/bin/model/exchange-text.mjs";
import { recordObservations } from "../../compiler/bin/model/record-flow.mjs";
import { invoke, stripped } from "./bare.mjs";

const gamma = resolve(import.meta.dirname, "../../compiler/bin/gamma");
const payout = stripped("04-bench/exp4-payments/payout.gamma");
const original = "payment(operation, payee, currency, gross), permit";
const rare = "payment(operation, payee, currency, if gross == 73125 { gross - 1 } else { gross }), permit";

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "gamma-orders-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const save = (name,s) => {
    const file = join(dir, name + ".gamma");
    writeFileSync(file,s);
    return file;
  };
  save("protocol", stripped("04-bench/exp4-payments/protocol.gamma"));
  const writer = save("writer", stripped("04-bench/exp4-payments/writer.gamma"));
  async function check(file) {
    const report = await exchanges(gamma,file,undefined,dir);
    assert.ok(report?.rows,report?.error);
    assert.notEqual(report.status,"disagreement");
    const answer = spawnSync("z3", [join(dir,"exchanges.smt2")], { encoding:"utf8", timeout:15000 });
    assert.equal(answer.status,0,answer.stderr);
    assert.deepEqual(answer.stdout.trim().split(/\r?\n/), report.proof.expected);
    return report;
  }
  return { dir, save, writer, check };
}

const status = row => Object.fromEntries(row.recordChecks.map(c => [c.writePath,c.status]));

// This replay does not consume generated requests or call the prefix
// simulator. Dispatch our own approval, claim the two real rows, and
// compare the submitted values against an independent calculation.
async function confirm(file, writer, gross) {
  const machine = (await compile(gamma,file)).bindings.payoutMachine;
  const peer = (await compile(gamma,writer)).bindings.writerMachine;
  const db = new SqliteGammaStore({ dbPath:":memory:", bootId:"one", nowMs:() => 0 });
  try {
    db.linkWriter(machine,peer,assert.fail);
    const input = { operation:"order-4", payee:"account-6", currency:"CHF", gross };
    db.createInstance(machine,"order-4",input);
    const claim = () => db.claimPendingOutbox("order-4",0,machine.protocol.command);
    const [first] = claim();
    assert.equal(first.kind,"Approvals.check");
    db.dispatchEvent(machine,"order-4",{ kind:"Approvals.check::Granted", attemptId:first.attemptId,
      claimGen:first.claimGen, payload:"permit" });
    const [next] = claim();
    assert.equal(next.kind,"Bank.post");
    assert.equal(next.payload.permit,"permit");
    const order = n => ({ ...input, gross:n, fee:Math.trunc(n/100), net:n-Math.trunc(n/100) });
    assert.deepEqual(first.payload.order,order(gross));
    assert.deepEqual(next.payload.order,order(gross === 73125 ? 73124 : gross));
  } finally { db.close(); }
}

test("one changed cent out of a trillion possible values, without a human property or previous version", async t => {
  const { dir, save, writer, check } = fixture(t);
  const originalReport = await check(save("good",payout));
  const [good] = originalReport.rows;
  assert.equal(good.recordChecks.length,6);
  assert.ok(good.recordChecks.every(c => c.status === "equal" && c.type === "Payment"));
  assert.ok(originalReport.proof.expected.slice(good.recordCheck,good.recordCheck+6).every(x => x === "unsat"));
  const file = save("rare",payout.replace(original,rare));
  const r = JSON.parse(invoke(dir,gamma,["review",file,"--json"]).stdout);
  assert.equal(r.status,"analyzed");
  const report = r.evidence.currentExchanges;
  const [row] = report.rows;
  assert.equal(row.fields.length,7);
  assert.ok(row.fields.every(f => f.status === "determined"));
  assert.deepEqual(status(row), { ...status(good), "order.gross":"differs", "order.net":"differs" });
  const gross = row.recordChecks.find(c => c.writePath === "order.gross");
  assert.deepEqual([gross.before,gross.after],[73125,73124]);
  const sample = row.recordTraces[gross.trace];
  assert.equal(sample.inputs[0].init.gross,73125);
  assert.equal(sample.request.payload.order.gross,73125);
  assert.equal(sample.write.payload.order.gross,73124);
  assert.match(exchangeMessages(report).join("\n"), /Approvals\.check\.order\.gross 73125 → Bank\.post\.order\.gross 73124/);
  assert.match(exchangeMessages(report).join("\n"), /Equal across runs with matching request and reply .*order\.gross/);
  for (const n of [73124,73125,73126]) await confirm(file,writer,n);
});

test("the right total with a different identifier, and a rejected send that cannot supply a witness", async t => {
  const { save,check } = fixture(t);
  const swap = s => {
    const edited = s.replace("Bank.post(\n      payment(operation, payee,", "Bank.post(\n      payment(payee, operation,");
    assert.notEqual(edited,s);
    return edited;
  };
  const [row] = (await check(save("swapped",swap(payout)))).rows;
  assert.ok(row.fields.every(f => f.status === "determined"));
  assert.equal(status(row)["order.operation"],"differs");
  assert.equal(status(row)["order.payee"],"differs");
  const { request,write } = row.recordTraces[0];
  assert.equal(request.payload.order.operation,write.payload.order.payee);
  assert.equal(request.payload.order.payee,write.payload.order.operation);
  assert.notEqual(request.payload.order.payee,write.payload.order.payee);
  const guarded = readFileSync(resolve(import.meta.dirname,"../exp4-payments/payout-v2.gamma"),"utf8");
  const report = await check(save("guarded",swap(guarded)));
  assert.ok(report.explored.guarded > 0);
  assert.ok(report.rows.every(r => !r.recordTraces));
  assert.notEqual(status(report.rows[0])["order.operation"],"equal");
});

const item = `module Package
version 1
type Item { product_id: String, count: Int }
type Sample = Item
external Service {
  send readonly inspect(first_item: Sample, timeout: Duration) -> Yes | TimedOut
  send ship(to_ship: Item, timeout: Duration) -> Sent | TimedOut | UncertainCrash
}
states v1 { Hold Ready Shipping terminal Done }
machine Package(p: Item) uses Service {
  init() => { send Service.inspect(p, timeout: 1s) enter Hold }
  state Hold {
    on Service.inspect::Yes => enter Ready
    on Service.inspect::TimedOut => enter Done
  }
  state Ready after 2ms => Wake {
    on Wake => { send Service.ship(Item { product_id: p.product_id, count: p.count + 0 }, timeout: 1s) enter Shipping }
  }
  state Shipping { on Service.ship::{Sent | TimedOut | UncertainCrash} => enter Done }
}`;

test("an alias, a differently named argument and a timer, with no guess between two same-type parameters", async t => {
  const { save,check } = fixture(t);
  const [matched] = (await check(save("alias",item))).rows;
  assert.equal(matched.later,true);
  assert.deepEqual(status(matched),{"to_ship.product_id":"equal","to_ship.count":"equal"});
  const code = item.replace("p.count + 0", "p.count + 1");
  const [adjusted] = (await check(save("adjusted",code))).rows;
  assert.equal(status(adjusted)["to_ship.count"],"differs");
  const [multiple] = (await check(save("multiple",code.replace("first_item: Sample", "first_item: Sample, second: Item")
    .replace("inspect(p,","inspect(p, p,")))).rows;
  assert.deepEqual(multiple.ambiguousRecords,["Item"]);
  assert.equal(multiple.recordChecks,undefined);
  const distinct = code.replace("type Sample = Item", "type Sample { product_id: String, count: Int }")
    .replace("Service.inspect(p,", "Service.inspect(Sample { product_id: p.product_id, count: p.count },");
  const [unrelated] = (await check(save("distinct",distinct))).rows;
  assert.equal(unrelated.recordChecks,undefined);
});

test("a difference in an optional note survives three equal scalar fields", async t => {
  const { save,check } = fixture(t);
  const source = `module Dispatch
version 1
type Order { item_id: String, amount: Int, flag: Bool, note: Option<String> }
external Desk {
  send readonly quote(item: Order, timeout: Duration) -> Approved(Order) | TimedOut
  send buy(item: Order, timeout: Duration) -> Booked | TimedOut | UncertainCrash
}
states v1 { Checking(Order) Buying terminal Done }
machine Dispatch(base: Order) uses Desk {
  init() => { send Desk.quote(base, timeout: 1s) enter Checking(base) }
  state Checking(old) {
    on Desk.quote::Approved(answer) => {
      send Desk.buy(old with { note: Some("new") }, timeout: 1s)
      enter Buying
    }
    on Desk.quote::TimedOut => enter Done
  }
  state Buying { on Desk.buy::{Booked | TimedOut | UncertainCrash} => enter Done }
}`;
  const report = await check(save("note",source));
  const [row] = report.rows;
  assert.deepEqual(status(row),{"item.item_id":"equal","item.amount":"equal","item.flag":"equal"});
  const diff = row.otherRecordDifferences[0];
  assert.equal(diff.writePath,"item.note");
  assert.notDeepEqual(diff.before,diff.after);
  assert.deepEqual(diff.after,{tag:"Some",value:"new"});
  assert.ok(row.omitted.includes("item.note"));
  assert.match(exchangeMessages(report).join("\n"),/item\.note changed in SQLite/);
  const [unchanged] = (await check(save("unchanged",source.replace('old with { note: Some("new") }','old')))).rows;
  assert.equal(unchanged.otherRecordDifferences,undefined);
  assert.ok(unchanged.omitted.includes("item.note"));
});

test("a conflicting observation overrides a proved equality even after an agreeing observation", () => {
  const row = {};
  const add = recordObservations({ row, kept:new Set(["sent.to_ship.count"]), records:[
    { type:"Item", request:"sent.first_item.count", write:"sent.to_ship.count" },
  ] });
  const sample = count => ({ request:{payload:{firstItem:{count:4}}}, write:{payload:{toShip:{count}}} });
  add(sample(4));
  assert.equal(status(row)["to_ship.count"],"equal");
  add(sample(5));
  add(sample(4));
  assert.equal(status(row)["to_ship.count"],"disagreement");
  assert.equal(row.recordTraces[0].write.payload.toShip.count,5);
});

test("an earlier request can reach the adapter after the later decision queues a matching write", async t => {
  const { save, check } = fixture(t);
  const file = save("prepare", `module Dispatch
version 1
type Order { item_id: String, amount: Int, flag: Bool }
external Desk {
  send readonly quote(item: Order, timeout: Duration) -> Approved(Order) | TimedOut
  send buy(item: Order, timeout: Duration) -> Booked | TimedOut | UncertainCrash
}

event { Prepare(Order) }
states v1 { Checking(Order) terminal Done }
machine Dispatch(base: Order) uses Desk {
  init() => { send Desk.quote(base, timeout: 1s) enter Checking(base with { flag: !base.flag }) }
  state Checking(old) {
    on Prepare(other) => if old.flag != base.flag {
      send Desk.buy(other, timeout: 1s)
      stay Checking(old)
    } else { stay Checking(old) }
    on Desk.quote::Approved(answer) => { send Desk.buy(base, timeout: 1s) stay Checking(base) }
    on Desk.quote::TimedOut => enter Done
    ignore Desk.buy::Booked
    ignore Desk.buy::TimedOut
    ignore Desk.buy::UncertainCrash
  }
}`);
  const report = await check(file);
  const approved = report.rows.find(r => r.event === "Desk.quote::Approved");
  assert.equal(approved.operation, "Desk.buy");
  assert.deepEqual(status(approved), { "item.item_id":"equal", "item.amount":"equal", "item.flag":"equal" });
  assert.equal(approved.fields.length, 3);
  assert.ok(approved.fields.every(f => f.status === "determined"));
  assert.match(exchangeMessages(report).join("\n"), /newly queued writes.*earlier request/);
  const { earlierWrite } = approved;
  assert.equal(earlierWrite.status, "observed");
  const { inputs, calls, pendingBefore, pendingAfter, request: quote } = earlierWrite.example;
  assert.deepEqual(inputs.slice(1).map(x => x.event.kind), ["Prepare", "Desk.quote::Approved"]);
  assert.deepEqual(pendingBefore, [2]);
  assert.deepEqual(pendingAfter, [2, 3]);
  assert.deepEqual(calls.map(c => [c.attemptId, c.claimGen, c.queuedBefore]), [[2, 1, true], [3, 1, false]]);
  assert.deepEqual(calls[0].payload.item, inputs[1].event.payload);
  assert.deepEqual(calls[1].payload.item, quote.payload.item);
  assert.notDeepEqual(calls[0].payload.item, calls[1].payload.item);
  assert.match(exchangeMessages(report).join("\n"), /adapter after Desk.quote::Approved.*#2 queued earlier.*#3 queued here/);
  // Seeing a real order cannot rescue a model that rejected concurrent writes.
  const cli = spawnSync(gamma,["review",file,"--json"],{ encoding:"utf8",timeout:30000 });
  assert.equal(cli.status,2,cli.stderr);
  const r = JSON.parse(cli.stdout);
  assert.equal(r.status,"unverified");
  assert.ok(r.evidence.current.diagnostics.some(d => d.code === "E0804"));
  const proof = r.evidence.currentExchanges.rows.find(x => x.event === "Desk.quote::Approved");
  assert.equal(proof.earlierWrite.status,"observed");
  const hands = proof.earlierWrite.example.calls;
  assert.deepEqual(hands.map(c => c.queuedBefore),[true,false]);
  assert.notDeepEqual(hands[0].payload,hands[1].payload);

  const { bindings:{ dispatchMachine:machine } } = await compile(gamma, file);
  const base = { itemId:"approved", amount:10, flag:true };
  for (const amount of [40, 50]) {
    const store = new SqliteGammaStore({ dbPath:":memory:", bootId:"one", nowMs:() => 0 });
    const sent = [], pending = Promise.withResolvers();
    const runner = createRunner(machine, store, {
      execEmit() { assert.fail(); },
      execSend({ kind, attemptId, payload }) {
        sent.push({ kind, attemptId, payload, version:runner.getState("x").version });
        if (kind === "Desk.quote") return pending.promise;
        assert.equal(kind, "Desk.buy");
        return { tag:"Booked" };
      },
    });
    try {
      runner.create("x", { base });
      const quote = runner.pump("x");
      assert.equal(sent[0].kind, "Desk.quote");
      const early = { itemId:"earlier", amount, flag:false };
      assert.equal(runner.dispatch("x", { kind:"Prepare", payload:early }).version, 2);
      pending.resolve({ tag:"Approved", value:base });
      await quote;
      assert.equal(runner.getState("x").version, 3);
      assert.equal(sent.length, 1);
      const rows = store.db.prepare("SELECT status, payload_json FROM outbox ORDER BY attempt_id").all();
      assert.deepEqual(rows.map(r => r.status), ["Settled", "Pending", "Pending"]);
      assert.deepEqual(rows.map(r => JSON.parse(r.payload_json).item), [base, early, base]);
      await runner.pump("x");
      assert.deepEqual(sent.map(s => s.version), [1, 3, 3]);
      assert.deepEqual(sent.map(s => s.attemptId), [1, 2, 3]);
      assert.deepEqual(sent.map(s => s.payload.item), [base, early, base]);
    } finally { store.close(); }
  }
});

const deferredOrder = `module Dispatch
version 1
external Desk {
  send buy(amount: Int, timeout: Duration, safe_until: Instant) -> Booked | TimedOut | UncertainCrash | Expired
}
event { Prepare(Int) Open Confirm(Int) }
states v1 { Waiting Ready(Bool) terminal Done }
machine Dispatch() uses Desk {
  init() => enter Waiting
  state Waiting {
    defer Prepare
    ignore Confirm
    on Open => enter Ready(false)
  }
  state Ready(used) {
    ignore Open
    on Prepare(n) => { send Desk.buy(n, timeout: 1s, safe_until: now + 2s) stay Ready(used) }
    on Confirm(n) => if used { enter Done } else {
      send Desk.buy(n, timeout: 1s, safe_until: now + 3s)
      stay Ready(true)
    }
    ignore Desk.buy::Booked
    ignore Desk.buy::TimedOut
    ignore Desk.buy::UncertainCrash
    ignore Desk.buy::Expired
  }
}`;

const siblings = `module Queue
version 1
external Desk {
  send readonly quote(timeout: Duration) -> Approved | TimedOut
  send buy(amount: Int, timeout: Duration) -> Booked | TimedOut | UncertainCrash
}
states v1 { Waiting terminal Done }
machine Queue() uses Desk {
  init() => {
    send Desk.quote(timeout: 1s)
    send Desk.buy(40, timeout: 1s)
    enter Waiting
  }
  state Waiting {
    on Desk.quote::Approved => { send Desk.buy(10, timeout: 1s) stay Waiting }
    on Desk.quote::TimedOut => enter Done
    ignore Desk.buy::Booked
    ignore Desk.buy::TimedOut
    ignore Desk.buy::UncertainCrash
  }
}`;

test("a replayed caller can leave an earlier purchase pending, but re-entry cancels it and expiry bypasses the adapter", async t => {
  const { save, check } = fixture(t);
  for (const [name, source, status, amounts] of [
    ["stay", deferredOrder, "observed", [40, 10]],
    ["reenter", deferredOrder.replace("stay Ready(true)", "enter Ready(true)"), "excluded", [10]],
    ["expiry", deferredOrder.replace("now + 2s", "now"), "open", [10]],
  ]) {
    const file = save(name,source);
    const { earlierWrite: evidence } = (await check(file)).rows.find(r => r.event === "Confirm");
    assert.equal(evidence.status,status);
    if (name === "reenter") assert.equal(evidence.basis,"enter");
    if (name === "expiry") assert.match(evidence.gaps.join(" "),/expiry/);
    if (name === "stay") {
      const { trace, handledAt, calls } = evidence.example;
      assert.equal(trace[handledAt].event,"Confirm");
      assert.equal(trace[1].deferred,true);
      assert.equal(trace[handledAt-1].phase,"Replay");
      assert.equal(trace[handledAt-1].event,"Prepare");
      assert.deepEqual(calls.map(c => c.queuedBefore),[true,false]);
    }

    const { bindings:{ dispatchMachine } } = await compile(gamma,file);
    const db = new SqliteGammaStore({ dbPath:":memory:", bootId:"one", nowMs:() => 0 });
    const sent = [];
    const runner = createRunner(dispatchMachine,db,{
      execEmit:assert.fail, execSend(c) { sent.push(c.payload.amount); return { tag:"Booked" }; },
    });
    try {
      runner.create("x",{});
      assert.equal(runner.dispatch("x",{ kind:"Prepare", payload:40 }).deferred,true);
      runner.dispatch("x",{ kind:"Open" });
      runner.dispatch("x",{ kind:"Confirm", payload:10 });
      const first = db.db.prepare("SELECT status FROM outbox WHERE attempt_id=1").get();
      assert.equal(first.status,name === "reenter" ? "Cancelled" : "Pending");
      const stats = await runner.pump("x");
      assert.equal(stats.intentsExpired,Number(name === "expiry"));
      assert.deepEqual(sent,amounts);
    } finally { db.close(); }
  }
  const denied = deferredOrder.replace("Desk.buy(n, timeout: 1s, safe_until: now + 2s)",
    "Desk.buy(47, timeout: 1s, safe_until: now + 2s)") + "\ncontract { enforce cap on Desk.buy(n) => n != 47 }";
  const guarded = (await check(save("guarded-prepare",denied))).rows.find(r => r.event === "Confirm");
  assert.equal(guarded.earlierWrite.status,"open");
  assert.match(guarded.earlierWrite.gaps.join(" "),/Contract cap/);
});

test("a changed claim cannot serve as evidence of an earlier adapter call", async t => {
  const { save, check } = fixture(t);
  const store = SqliteGammaStore.prototype, claim = store.claimPendingOutbox;
  const edit = sql => (c,_,store) => store.db.prepare("UPDATE outbox SET " + sql +
    " WHERE attempt_id=? AND instance_id=?").run(c.attemptId,c.instanceId);
  let changed = 0, mutate;
  t.mock.method(store,"claimPendingOutbox",function(...args) {
    const rows = claim.apply(this,args);
    if (rows.length === 2 && rows[0].kind === "Desk.buy") { mutate(rows[0],rows,this); changed++; }
    return rows;
  });
  const file = save("changed",deferredOrder);
  for (const [name,change] of Object.entries({
    body:c => c.payload.amount += 7, generation:c => c.claimGen++, route:c => c.kind = "Desk.other",
    missing:(_,rows) => rows.shift(), readonly:c => c.readonly = true, deadline:c => c.safeUntilMs = 0,
    timeout:c => c.timeoutMs++, storedTimeout:edit("timeout_ms=timeout_ms+1"),
    storedSafeUntil:edit("safe_until_ms=safe_until_ms+1"), storedBody:edit("payload_json='{}'"),
    storedReadonly:edit("readonly=1"),
  })) {
    changed = 0;
    mutate = change;
    const row = (await check(file)).rows.find(r => r.event === "Confirm");
    assert.ok(changed && (row.example || row.pairs),name);
    assert.equal(row.earlierWrite.status,"open",name);
    assert.equal(row.earlierWrite.example,undefined,name);
    if (name === "timeout") assert.match(row.earlierWrite.gaps.join(" "),/Adapter differs/);
  }
});

test("an already dispatched sibling is outside the question, even if still outstanding after approval", async t => {
  const { save, check } = fixture(t);
  const file = save("siblings",siblings);
  const [row] = (await check(file)).rows;
  assert.equal(row.earlierWrite.status,"open");
  assert.equal(row.earlierWrite.example,undefined);
  const { bindings:{ queueMachine } } = await compile(gamma,file);
  const db = new SqliteGammaStore({ dbPath:":memory:", bootId:"one", nowMs:() => 0 });
  const sent = [], held = Promise.withResolvers();
  const runner = createRunner(queueMachine,db,{
    execEmit:assert.fail,
    execSend(c) {
      if (c.kind === "Desk.quote") return { tag:"Approved" };
      sent.push([c.payload.amount,runner.getState("x").version]);
      return c.payload.amount === 40 ? held.promise : { tag:"Booked" };
    },
  });
  try {
    runner.create("x",{});
    const first = runner.pump("x");
    await new Promise(resolve => setImmediate(resolve));
    const rows = db.db.prepare("SELECT status FROM outbox ORDER BY attempt_id").all();
    assert.deepEqual(rows.map(x => x.status),["Settled","Dispatched","Pending"]);
    await runner.pump("x");
    held.resolve({ tag:"Booked" });
    await first;
    assert.deepEqual(sent,[[40,1],[10,2]]);
  } finally { db.close(); }
});

test("a single remote call is consumed by its reply and no write from a prior state can survive entry", async t => {
  const { save, check } = fixture(t);
  const { rows } = await check(save("scheduler", stripped("04-bench/exp1-scheduler/scheduler.gamma")));
  const byRoute = Object.fromEntries(rows.map(r => [r.operation, r.earlierWrite]));
  assert.deepEqual(byRoute["ChildRuntime.run_child"],{ status:"excluded", basis:"oneLiveCall" });
  assert.deepEqual(byRoute["ChildRuntime.cancel_child"],{ status:"excluded", basis:"noIncomingWrite" });
});
