import assert from "node:assert/strict";
import { copyFileSync,readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { acceptance,wireInclusion } from "../../compiler/bin/core/acceptance.mjs";
import { load } from "../../compiler/bin/core/load.mjs";
import { z3 } from "../../compiler/bin/core/proof.mjs";
import { executable } from "../../compiler/bin/core/replay.mjs";
import { hash } from "../../compiler/bin/model/load.mjs";
import { fixture,gamma } from "./choice-cases.mjs";

const app = join(import.meta.dirname,"../exp4-payments");
const actor = name=>join(app,name+".gamma");
const old = actor("payout"), next = actor("payout-v2"), writer = actor("writer");
const graph = file=>load(gamma,file).graph;

function edit(t,file,from,to) {
  const code = readFileSync(file,"utf8");
  assert.equal(code.split(from).length,2);
  const tmp = fixture(t,code.replace(from,to));
  copyFileSync(join(app,"protocol.gamma"),join(tmp.dir,"protocol.gamma"));
  return tmp.file;
}

test("a typed reply that the new task rejects can be excluded for this exact worker",async t=>{
  const before = graph(old), after = graph(next), service = graph(writer);
  const operation = "Ledger.record";
  const {dir} = fixture(t,"");
  const result = acceptance(before,after,service,dir);
  assert.equal(result.linked.program,service.plan.digest);
  assert.equal(result.checks.length,5);
  assert.ok(result.checks.every(q=>q.wire === "possible" && q.status === "proved"));
  assert.deepEqual(result.checks.map(q=>q.basis),[...Array(4).fill("previous decisions"),"linked worker"]);
  assert.equal(result.checks.at(-1).requires,operation);
  assert.deepEqual(result.removed,[]);
  for (const [base,proofs] of [[dir,[result.wire.proof,...Object.values(result.sent.proofs)]],
    [join(dir,"peer"),Object.values(result.linked.proofs)]]) for (const proof of proofs) {
    const body = readFileSync(join(base,proof.file),"utf8");
    assert.equal(hash(body),proof.digest);
    assert.deepEqual(z3(body).split(/\s+/),proof.expected);
  }

  // An arbitrary, correctly shaped answer really can fail the new
  // validator. No execution by this particular worker is implied.
  const a = await executable(gamma,old,before.plan), b = await executable(gamma,next,after.plan);
  const context = {operation:"a",payee:"Ann",gross:101,currency:"CHF"};
  const subject = {payment:{...context,fee:1,net:100},posting:"bank-a"};
  const reply = {tag:"Recorded",value:{operation:"a",posting:"bank-b",entry:"other"}};
  a.machine.protocol.exchange(operation,subject,context,reply);
  assert.throws(()=>b.machine.protocol.exchange(operation,subject,context,reply),/own_receipt/);
  assert.equal(acceptance(before,after).checks.at(-1).status,"open");

  const wrong = graph(edit(t,writer," && item.posting == receipt.posting",""));
  const partial = acceptance(before,after,wrong);
  assert.deepEqual(partial.checks.filter(q=>q.status === "open").map(q=>q.id),["Ledger.record/Recorded"]);
});

test("new guard premises cannot be used as facts about previous sends",t=>{
  const before = graph(old), after = graph(next), service = graph(writer);
  const wrong = graph(edit(t,old,"payment: payment(operation","payment: payment(payee"));
  const partial = acceptance(wrong,after,service);
  const lost = r=>r.checks.filter(q=>q.status === "open").map(q=>q.id);
  assert.deepEqual(lost(partial),["Ledger.record","Ledger.record/Recorded"]);
  // The conditional answer implication remains true. Its prerequisite failed.
  assert.equal(partial.linked.rows.find(q=>q.label === "own_receipt").status,"proved");
  assert.match(partial.checks.at(-1).reason,/request admission/);
  const fee = graph(edit(t,next,"gross / 100","gross / 50"));
  assert.equal(lost(acceptance(before,fee,service)).length,5);
  assert.ok(wireInclusion(after.plan,after.plan).rows.every(q=>q.status === "proved"));
  assert.equal(acceptance(after,before).removed.length,5);
});

test("queue rules apply at the old issue even when the worker source changes",t=>{
  const after = graph(writer);
  const initial = readFileSync(writer,"utf8").split("\ncontract {")[0];
  function earlier(source) {
    const {file,dir} = fixture(t,source);
    copyFileSync(join(app,"protocol.gamma"),join(dir,"protocol.gamma"));
    return graph(file);
  }
  const original = acceptance(earlier(initial),after);
  assert.deepEqual(original.checks.map(q=>[q.id,q.basis]),[
    ["Storage.write","previous decisions"],["Storage.watch","previous decisions"]]);
  const changed = earlier(initial.replace("Storage.watch(batch, next,","Storage.watch(batch, s.head,"));
  const result = acceptance(changed,after);
  assert.deepEqual(result.checks.filter(q=>q.status === "open").map(q=>q.id),["Storage.watch"]);
});

test("a remote answer needs wire inclusion even when the new delivery guard admits only good values",t=>{
  const source = `module Letter
version 1
external Service { send readonly read(key: String, timeout: Duration) -> Value(String) | TimedOut }
states v1 { Waiting terminal Done }
machine Letter() uses Service {
  init() => { send Service.read("first", timeout: 1s) enter Waiting }
  state Waiting {
    on Service.read::Value(v) => enter Done
    on Service.read::TimedOut => enter Done
  }
}
contract { enforce allowed on Service.read::Value(sent, answer) => answer == "ok" }`;
  const check = value=>graph(fixture(t,source.replace('answer == "ok"',value)).file);
  const old = check('answer == "ok"');
  const wider = check('answer == "later" || answer == "ok"');
  const different = check('answer == "other"');
  assert.equal(acceptance(old,wider).checks[0].basis,"wire");
  for (const [a,b] of [[wider,old],[old,different]]) {
    const result = acceptance(a,b);
    assert.equal(result.checks[0].status,"open");
    assert.equal(result.wire.rows[0].status,"possible");
    assert.equal(result.sent.rows.length,0);
  }
});
