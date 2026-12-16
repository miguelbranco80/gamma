import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { SqliteGammaStore } from "../../runtime/src/index.ts";
import { exchanges } from "../../compiler/bin/model/exchanges.mjs";
import { exchangeMessages } from "../../compiler/bin/model/exchange-text.mjs";
import { compile, hash } from "../../compiler/bin/model/load.mjs";
import { invoke, stripped } from "./bare.mjs";
import { quote, stays } from "./exchange-cases.mjs";

const gamma = resolve(import.meta.dirname,"../../compiler/bin/gamma");
const read = file => readFileSync(resolve(import.meta.dirname,"..",file),"utf8");
const field = (row,name) => row.fields.find(f => f.name === name);
const status = (r,name) => field(r,name)?.status;

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(),"gamma-functional-"));
  t.after(() => rmSync(dir,{ recursive:true, force:true }));
  function save(name,text) {
    const path = join(dir,name+".gamma");
    writeFileSync(path,text);
    return path;
  }
  async function check(file, options) {
    const report = await exchanges(gamma,file,undefined,dir,options);
    assert.ok(["analyzed","no-replay"].includes(report?.status),report?.error ?? JSON.stringify(report));
    if (report.proof) {
      const path = join(dir,"exchanges.smt2");
      assert.equal(hash(readFileSync(path)),report.proof.digest);
      const answer = spawnSync("z3",["-smt2",path],{ encoding:"utf8",timeout:10000 });
      assert.equal(answer.status,0,answer.stderr);
      assert.deepEqual(answer.stdout.trim().split(/\r?\n/),report.proof.expected);
    }
    return report;
  }
  return { save,check };
}

// Independent replay through the public store instead of scriptedRun or
// the in-memory transition interpreter. Inspect both actual persisted rows.
function confirm(machine, side, writer) {
  const db = new SqliteGammaStore({ dbPath:":memory:", bootId:"one", nowMs:() => 0 });
  try {
    if (writer) db.linkWriter(machine,writer,assert.fail);
    const id = "sample", claims = [];
    for (const { init,event,atMs } of side.inputs) {
      assert.equal(atMs,0);
      if (init) db.createInstance(machine,id,init);
      else {
        const res = db.dispatchEvent(machine,id,event);
        assert.ok(res.accepted && !res.duplicate);
      }
      claims.push(...db.claimPendingOutbox(id,0,machine.protocol.command));
    }
    for (const c of [side.request,side.write].filter(Boolean)) {
      const { atMs, ...expected } = c;
      assert.deepEqual(claims.find(x => x.attemptId === c.attemptId),expected);
      const row = db.db.prepare("SELECT payload_json, status FROM outbox WHERE instance_id=? AND attempt_id=?")
        .get(id,c.attemptId);
      assert.equal(row.status,c === side.request ? "Settled" : "Dispatched");
      assert.deepEqual(JSON.parse(row.payload_json),c.payload);
    }
  } finally { db.close(); }
}

test("an algebraic dependence and a coordinated counterexample with no copy of either starting field", async t => {
  const { save,check } = fixture(t);
  const good = await check(save("combined",quote.replace("price * 2","price * 2 + tax * 2")));
  assert.ok(good.rows[0].fields.every(f => f.status === "determined"));
  const file = save("separate",quote);
  const r = await check(file), [row] = r.rows, [pair] = row.pairs;
  assert.equal(status(row,"permit"),"determined");
  assert.equal(status(row,"cost"),"varies");
  assert.equal(field(row,"cost").determinedBy,"sameStart");
  assert.deepEqual(pair.alsoChanged,["start"]);
  const { before:a,after:b } = pair;
  assert.deepEqual(a.request,b.request);
  assert.deepEqual(a.answer,b.answer);
  assert.notEqual(a.inputs[0].init.price,b.inputs[0].init.price);
  assert.notEqual(a.inputs[0].init.tax,b.inputs[0].init.tax);
  assert.notEqual(a.write.payload.cost,b.write.payload.cost);
  const { quoteMachine } = (await compile(gamma,file)).bindings;
  for (const s of [a,b]) {
    assert.equal(s.request.payload.sum,s.inputs[0].init.price + s.inputs[0].init.tax);
    assert.equal(s.write.payload.cost,s.inputs[0].init.price * 2);
    confirm(quoteMachine,s);
  }
  assert.match(exchangeMessages(r).join("\n"),/Equal across runs with matching request and reply · permit[\s\S]*SQLite replay · cost/);
  assert.equal((await exchanges(gamma,file,good.program.digest)).status,"unverified");
});

test("distinct branches may write different constants, and no issuing path confers no guarantee", async t => {
  const { save,check } = fixture(t);
  const branch = quote.replace("tax: Positive","tax: Positive, first: Bool")
    .replace("{ send Desk.buy(price * 2, grant, timeout: 1s) enter Paying }",
      "if first { send Desk.buy(1, grant, timeout: 1s) enter Paying } else { send Desk.buy(2, grant, timeout: 1s) enter Paying }");
  const [row] = (await check(save("branches",branch))).rows;
  const { before:a,after:b } = row.pairs[0];
  assert.notEqual(a.inputs[0].init.first,b.inputs[0].init.first);
  assert.deepEqual(new Set([a.write.payload.cost,b.write.payload.cost]),new Set([1,2]));
  for (const [name,code] of [
    ["missing",quote.replace("send Desk.quote(price + tax, timeout: 1s) ","")],
    ["dead",branch.replace("if first","if price != price").replace("send Desk.buy(2, grant, timeout: 1s) enter Paying","enter Done")],
  ]) {
    const report = await check(save(name,code));
    assert.equal(report.status,"no-replay");
    assert.ok(report.rows[0].reason);
    assert.ok(report.rows[0].fields.every(f => f.status === "open"));
  }
});

test("preserved saved data, a changed stay, an additional outstanding request and entry cancellation", async t => {
  const { save,check } = fixture(t);
  const run = async (name,code) => (await check(save(name,code))).rows.find(x => x.request === "Desk.quote");
  const changed = code => stays.replace("stay Checking(old)",code);
  assert.equal(status(await run("preserve",stays),"cost"),"determined");
  const mutable = await run("change",changed("stay Checking(a.price)"));
  assert.equal(status(mutable,"cost"),"varies");
  assert.deepEqual(mutable.pairs[0].alsoChanged,["input schedule"]);
  const another = await run("another",changed("{ send Desk.quote(a.price, timeout: 1s) stay Checking(old) }"));
  assert.equal(another.issueSites,2);
  assert.equal(status(another,"cost"),"varies");
  const replacement = changed("{ send Desk.quote(a.price + 2, timeout: 1s) enter Checking(a.price) }");
  assert.equal(status(await run("replaced",replacement),"cost"),"determined");

  // The queued caller pre-dates entry. Its replay cancels the first
  // request. An ignored Submit leaves the replacement outstanding.
  const m = (await compile(gamma,save("replayed",replacement))).bindings.quoteMachine;
  const db = new SqliteGammaStore({dbPath:":memory:",bootId:"one",nowMs:() => 0});
  t.after(() => db.close());
  const step = e => db.dispatchEvent(m,"x",e);
  db.createInstance(m,"x",{id:"x"});
  assert.equal(step({kind:"Adjust",payload:{price:9}}).deferred,true);
  step({kind:"Submit",payload:{price:5}});
  step({kind:"Submit",payload:{price:30}});
  const [c] = db.claimPendingOutbox("x",0,m.protocol.command);
  assert.equal(c.attemptId,2);
  assert.equal(c.payload.sum,11);
  const answer = {kind:"Desk.quote::Approved",attemptId:1,claimGen:1,payload:"ok"};
  assert.equal(step(answer).accepted,false);
  assert.equal(step({...answer,attemptId:c.attemptId}).accepted,true);
  assert.equal(db.claimPendingOutbox("x",0,m.protocol.command)[0].payload.cost,18);
});

test("different occurrences of the same reply tag, with an intervening request and different answers", async t => {
  const { save,check } = fixture(t);
  const original = read("automatic/permits.gamma");
  for (const selected of ["first","second"]) {
    const code = original.replace("choose(first, second)",selected+".grant_id");
    const file = save(selected,code);
    const r = await check(file);
    const first = r.rows.find(x => x.receivedIn === "Checking"), second = r.rows.find(x => x.receivedIn === "Again");
    assert.equal(first.direct,false);
    assert.equal(status(first,"subject"),"determined");
    assert.equal(status(second,"subject"),"varies");
    assert.equal(status(first,"grant"),selected === "first" ? "determined" : "varies");
    assert.equal(status(second,"grant"),selected === "second" ? "determined" : "varies");
    const pair = second.pairs[field(second,"subject").pair];
    assert.deepEqual(pair.before.request,pair.after.request);
    assert.equal(pair.before.request.attemptId,2);
    assert.ok(pair.alsoChanged.includes("other requests"));
    const { dispatchMachine } = (await compile(gamma,file)).bindings;
    for (const side of [pair.before,pair.after]) confirm(dispatchMachine,side);
  }
});

test("the Payout order, a self-consistent wrong ID and an unquoted amount with and without guards", async t => {
  const { save,check } = fixture(t);
  save("protocol",read("exp4-payments/protocol.gamma"));
  const writer = save("writer",read("exp4-payments/writer.gamma"));
  const base = stripped("04-bench/exp4-payments/payout.gamma");
  const full = await check(save("correct",base));
  assert.equal(full.rows[0].fields.length,7);
  assert.ok(full.rows[0].fields.every(f => f.status === "determined"));
  assert.equal(full.program.local.writer.file,writer);
  const swapped = base.replace("payment(operation, payee, currency, gross), permit","payment(payee, operation, currency, gross), permit");
  const [wrong] = (await check(save("swapped",swapped))).rows;
  assert.ok(wrong.fields.every(f => f.status === "determined"));
  assert.notEqual(wrong.example.request.payload.order.operation,wrong.example.write.payload.order.operation);
  const fixed = s => s.replace("gross), timeout: 5s) as Authorizing","100), timeout: 5s) as Authorizing");
  const file = save("fixed",fixed(base));
  const [changed] = (await check(file)).rows;
  const [pair] = changed.pairs;
  assert.deepEqual(pair.changed,["order.fee","order.gross","order.net"]);
  assert.deepEqual(pair.before.request,pair.after.request);
  const task = (await compile(gamma,file)).bindings.payoutMachine;
  const peer = (await compile(gamma,writer)).bindings.writerMachine;
  for (const side of [pair.before,pair.after]) confirm(task,side,peer);
  const guarded = await check(save("guarded",fixed(read("exp4-payments/payout-v2.gamma"))));
  assert.ok(guarded.explored.guarded > 0);
  assert.equal(guarded.rows[0].pairs,undefined);
  assert.notEqual(status(guarded.rows[0],"order.net"),"determined");
});

test("same service key and unprojected variants have explicit limits",async t => {
  const { save,check } = fixture(t);
  const file = save("key",stripped("compiler/starter/main.gamma"));
  const [key] = (await check(file)).rows;
  assert.equal(field(key,"key").determinedBy,"sameKey");
  assert.equal(status(key,"parcel"),"determined");
  const opaque = quote.replace("permit: String, timeout","permit: String, note: Option<String>, timeout")
    .replace("grant, timeout","grant, None, timeout");
  const r = await check(save("opaque",opaque));
  assert.deepEqual(r.rows[0].omitted,["note"]);
  assert.match(r.rows[0].omissionReasons.note,/Option/);
  assert.doesNotMatch(JSON.stringify(r.rows),/#isSome|#Some/);
});

test("an opaque caller predicate can reuse a schedule, while both earlier checks also see the amount", async t => {
  const { save,check } = fixture(t);
  save("approval",read("exp2-payout/approval.gamma"));
  const file = save("flow",stripped("04-bench/exp2-payout/payout.gamma"));
  const report = JSON.parse(invoke(import.meta.dirname,gamma,["review",file,"--json"]).stdout);
  const samples = report.evidence.currentExecutions.authorityPairs.pairs;
  assert.ok(samples.length);
  const integrated = report.evidence.currentExchanges;
  assert.equal(report.status,"analyzed");
  assert.equal(integrated.status,"analyzed");
  assert.equal(status(integrated.rows.find(x => x.operation === "Bank.bank_payout" && x.event === "Approve"),"amount"),"varies");
  // Input schedules alone matter. Strip all prior conclusions and
  // observations, then demand the two corresponding guarded SQLite runs.
  const r = await check(file,{samples:samples.map(({ operation, writeAttemptId, before, after, events }) =>
    ({ operation, writeAttemptId, events, before:{init:before.init}, after:{init:after.init} }))});
  const rows = r.rows.filter(x => x.operation === "Bank.bank_payout");
  const caller = rows.find(x => x.event === "Approve");
  assert.equal(status(caller,"amount"),"varies");
  assert.ok(caller.pairs[0].alsoChanged.includes("other requests"));
  const checks = rows.filter(x => x.event.endsWith("::Pass"));
  assert.equal(checks.length,2);
  assert.ok(checks.every(x => status(x,"amount") === "determined"));
});

test("hidden Option and Result slots may suggest inputs, but only full exchanges can witness variation", async t => {
  const { save,check } = fixture(t);
  const variant = quote.replace("price: Positive","price: Option<Int>").replace("price + tax","tax")
    .replace("{ send Desk.buy(price * 2, grant, timeout: 1s) enter Paying }",
      "match price { Some(x) => { send Desk.buy(3, grant, timeout: 1s) enter Paying } " +
      "None => { send Desk.buy(2, grant, timeout: 1s) enter Paying } }");
  const result = variant.replace("Option<Int>","Result<Int, Bool>").replace("Some(x)","Ok(x)").replace("None =>","Err(flag) =>");
  for (const [name,code,a,b] of [["option",variant,"Some","None"],["result",result,"Ok","Err"]]) {
    const r = await check(save(name,code));
    const [row] = r.rows;
    const { before,after } = row.pairs[0];
    assert.equal(status(row,"cost"),"varies");
    assert.equal(status(row,"permit"),"determined");
    assert.deepEqual(before.request,after.request);
    assert.deepEqual(before.answer,after.answer);
    const prices = [before,after].map(s => s.inputs[0].init.price);
    assert.deepEqual(new Set(prices.map(p => p.tag)),new Set([a,b]));
    if (name === "option") assert.deepEqual(prices.find(p => p.tag === "None"),{tag:"None"});
    assert.doesNotMatch(JSON.stringify(r),/#is(Some|Ok)|#(Some|Ok|Err)/);
  }

  const reply = variant.replace("price: Option<Int>, ","").replace("Approved(String)","Approved(Option<Int>)")
    .replace("Approved(grant) => match price","Approved(price) => match price").replaceAll(", grant,",', "sample",');
  const request = quote.replace("sum: Positive, timeout","sum: Option<Positive>, timeout")
    .replace("quote(price + tax","quote(Some(price)");
  for (const [name,code] of [["reply",reply],["request",request]]) {
    const [row] = (await check(save(name,code))).rows;
    assert.ok(row.example);
    assert.equal(row.pairs,undefined);
  }
  const constant = await check(save("constant",request.replace("Some(price)","Some(1)")));
  assert.equal(status(constant.rows[0],"cost"),"varies");
  const [pair] = constant.rows[0].pairs;
  assert.deepEqual(pair.before.request.payload,{sum:{tag:"Some",value:1}});
  assert.deepEqual(pair.before.request,pair.after.request);
});
