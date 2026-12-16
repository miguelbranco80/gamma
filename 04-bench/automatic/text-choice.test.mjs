import assert from "node:assert/strict";
import { mkdtempSync,readFileSync,rmSync,writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { compile,hash } from "../../compiler/bin/model/load.mjs";
import { textChoices,textChoiceShort,textChoiceFull } from "../../compiler/bin/model/text-choice.mjs";
import { createRunner,SqliteGammaStore } from "../../runtime/src/index.ts";
import { invoke } from "./bare.mjs";
import { gamma } from "./recovery-fixture.mjs";

const choice = "item.perishable || (a <= 17 && b <= 17)";
const code = `module Parcel
version 1
type Reading { perishable: Bool, turn: Bool, depth: Nat, span: Nat }
type Ticket { bin_label: String }
fn select(item: Reading) -> Ticket {
  let a = if item.turn { item.span } else { item.depth }
  let b = if item.turn { item.depth } else { item.span }
  Ticket { bin_label: if ${choice} { "front" } else { "back" } }
}
external Desk {
  send readonly measure(timeout: Duration) -> Size(Reading) | TimedOut
  send book(ticket: Ticket, timeout: Duration) -> Saved | TimedOut | UncertainCrash
}
states v1 { Measuring Booking terminal Done }
machine Parcel() uses Desk {
  init() => { send Desk.measure(timeout: 2s) enter Measuring }
  state Measuring {
    on Desk.measure::Size(item) => { send Desk.book(select(item), timeout: 3s) enter Booking }
    on Desk.measure::TimedOut => enter Done
  }
  state Booking {
    on Desk.book::{Saved | TimedOut | UncertainCrash} => enter Done
  }
}`;

async function inspect(t,source=code) {
  const dir = mkdtempSync(join(tmpdir(),"gamma-text-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file = join(dir,"app.gamma");
  writeFileSync(file,source);
  const {bindings,digest} = await compile(gamma,file);
  const result = await textChoices(gamma,file,digest,dir);
  return {dir,file,result,row:result.rows[0],machine:bindings.parcelMachine};
}

function proof({dir,row,result}) {
  assert.equal(result.status,"analyzed",result.error);
  assert.equal(row.status,"proved",row.reason);
  const path = join(dir,row.proof.file);
  assert.equal(row.proof.build,result.digest);
  assert.equal(hash(readFileSync(path)),row.proof.digest);
  assert.deepEqual(invoke(dir,"z3",[path]).stdout.trim().split(/\r?\n/),["sat","sat","unsat"]);
}

// Hand-supplied readings and a real recipient call. No symbolic assignments.
async function booked(machine,turn,perishable,depth,span) {
  const db = new SqliteGammaStore({dbPath:":memory:",bootId:"one",nowMs:()=>0});
  const calls = [];
  const runner = createRunner(machine,db,{execEmit:assert.fail,execSend(c) {
    if (c.kind==="Desk.measure") return {tag:"Size",value:{turn,perishable,depth,span}};
    assert.equal(c.kind,"Desk.book");
    calls.push(c.payload.ticket.binLabel);
    return {tag:"Saved"};
  }});
  try {
    runner.create("a",{});
    await runner.pumpUntilQuiescent("a");
    assert.equal(calls.length,1);
    return calls[0];
  } finally { db.close(); }
}

test("the same two original inputs govern the label even when their order can change",async t=>{
  const found = await inspect(t);
  proof(found);
  const {file,row,result,machine} = found;
  assert.equal(row.flag,"input.perishable");
  assert.deepEqual(row.keys,["input.depth","input.span"]);
  assert.equal(row.limit,17);
  assert.match(textChoiceShort(result).join(" "),/front.*perishable or both depth and span ≤ 17.*back/);
  assert.ok(textChoiceShort(result).every(line=>line.length<=126));
  assert.match(textChoiceFull(result)[0],/perishable is true or both depth and span are at most 17/);
  assert.match(textChoiceFull(result).join("\n"),/perishable=false.*depth 17 → 18.*front.*back/);
  assert.equal(row.examples.length,3);
  for (const {key,pair:[i,j]} of row.examples) {
    const left = row.histories[i], right = row.histories[j];
    const expected = structuredClone(left.trace);
    const name = key.slice(6);
    expected.at(-1).event.payload[name] = name==="perishable" ? true : 18;
    assert.deepEqual(right.trace,expected);
    assert.deepEqual(left.calls,right.calls);
    assert.equal(left.request.kind,"Desk.book");
    assert.equal(left.request.status,"Pending");
    assert.notEqual(left.request.payload.ticket.binLabel,right.request.payload.ticket.binLabel);
  }
  for (const turn of [false,true]) for (const perishable of [false,true]) {
    for (const [d,s] of [[17,17],[16,18],[18,16],[18,18]]) {
      assert.equal(await booked(machine,turn,perishable,d,s),perishable || d<=17 && s<=17 ? "front" : "back");
    }
  }
  assert.equal((await textChoices(gamma,file,"stale")).status,"unverified");
});

test("one flag or a strict scalar threshold also suffice",async t=>{
  for (const [cond,key,from,to] of [["!item.perishable","input.perishable",false,true],["item.span < 18","input.span",17,18]]) {
    const r = await inspect(t,code.replace(choice,cond));
    proof(r);
    const [x] = r.row.examples;
    assert.deepEqual([x.key,x.before,x.after,x.from,x.to],[key,from,to,"front","back"]);
  }
});

test("a single exceptional reading or a third possible text defeats the formula",async t=>{
  const rare = await inspect(t,code.replace(choice,choice+" || item.depth == 60013"));
  const third = await inspect(t,code.replace('"back"','if item.depth == 60013 { "side" } else { "back" }'));
  for (const [r,label] of [[rare,"front"],[third,"side"]]) {
    assert.equal(r.result.status,"analyzed");
    assert.equal(r.row.status,"open");
    assert.equal(r.row.proof,undefined);
    assert.deepEqual(textChoiceShort(r.result),[]);
    assert.equal(await booked(r.machine,false,false,60013,18),label);
    assert.equal(await booked(r.machine,false,false,60012,18),"back");
  }
});

test("correlated readings and an outgoing guard prevent independent examples",async t=>{
  for (const rule of ["on Desk.measure::Size(x) => x.depth == x.span",'on Desk.book(x) => x.bin_label == "front"']) {
    const {result,row} = await inspect(t,code+"\ncontract { enforce limit "+rule+" }");
    assert.equal(result.status,"analyzed",result.error);
    assert.equal(row.status,"open");
    assert.match(row.reason,/independent SQLite/);
    assert.match(result.gaps.join(" "),/Contract limit failed/);
    assert.deepEqual(textChoiceFull(result),[]);
  }
});

test("a changed queued label contradicts the generated request",async t=>{
  const proto = SqliteGammaStore.prototype;
  const original = proto.persistTransitionInTx;
  t.mock.method(proto,"persistTransitionInTx",function(...args) {
    const result = original.apply(this,args);
    this.db.exec("UPDATE outbox SET payload_json=json_set(payload_json,'$.ticket.binLabel','side') WHERE kind='Desk.book'");
    return result;
  });
  const {result,row} = await inspect(t);
  assert.equal(result.status,"disagreement");
  assert.match(result.error,/SQLite queue differs/);
  assert.equal(row.status,"open");
});
