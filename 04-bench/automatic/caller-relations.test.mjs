import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync,readFileSync,rmSync,writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join,resolve } from "node:path";
import { test } from "node:test";
import { SqliteGammaStore } from "../../runtime/src/index.ts";
import { callerExits,callerWaitText } from "../../compiler/bin/model/caller-exits.mjs";
import { relationTerm } from "../../compiler/bin/model/caller-relations.mjs";
import { enforcedProgram } from "../../compiler/bin/model/compare-rules.mjs";
import { program } from "../../compiler/bin/model/compare.mjs";
import { advance } from "../../compiler/bin/model/decision-model.mjs";
import { liveWork } from "../../compiler/bin/model/live-work.mjs";
import { hash } from "../../compiler/bin/model/load.mjs";
import { invoke,stripped } from "./bare.mjs";

const bin=resolve(import.meta.dirname,"../../compiler/bin/gamma");
function setup(t,source) {
  const dir=mkdtempSync(join(tmpdir(),"gamma-relations-")),file=join(dir,"app.gamma");
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  writeFileSync(file,source);
  return {dir,file};
}
function replay(root,{proof,callers,relation}) {
  const script=join(root,proof.file);
  assert.equal(proof.digest,hash(readFileSync(script)));
  const n=callers.length+(relation.plus?3:2);
  assert.deepEqual(proof.expected,[...Array(n).fill("sat"),"unsat"]);
  assert.deepEqual(execFileSync("z3",[script],{encoding:"utf8"}).trim().split(/\s+/),proof.expected);
}

const checkout=`module Checkout
version 1
type Cents = Int where self >= 0 && self <= 12
type Positive = Int where self >= 1 && self <= 8
type Split { cash: Cents, credit: Cents }
external Till {
  send charge(amount: Positive, timeout: Duration) -> Paid | TimedOut | UncertainCrash
}
event { ToCredit ToCash Submit }
states v1 { Review(Split) Paying terminal Done terminal Failed }
machine Checkout(due: Positive) uses Till {
  init(tendered: Positive) => enter Review(Split { cash: tendered, credit: 0 })
  state Review(s) {
    on ToCredit => {
      if s.cash > 0 && s.credit < 12 { stay Review(Split { cash: s.cash - 1, credit: s.credit + 1 }) }
      else { stay Review(s) }
    }
    on ToCash => {
      if s.credit > 0 && s.cash < 12 { stay Review(Split { cash: s.cash + 1, credit: s.credit - 1 }) }
      else { stay Review(s) }
    }
    on Submit => {
      if s.cash + s.credit >= due { send Till.charge(due, timeout: 5s) enter Paying }
      else { stay Review(s) }
    }
  }
  state Paying {
    ignore ToCredit
    ignore ToCash
    ignore Submit
    on Till.charge::Paid => enter Done
    on Till.charge::{TimedOut | UncertainCrash} => enter Failed
  }
}`;
test("any redistribution of an insufficient payment stays insufficient",t=>{
  const {dir}=setup(t,checkout);
  const result=invoke(dir,bin,["review","app.gamma","--brief","--out","inspect"]);
  assert.equal(result.status,0,result.stdout+result.stderr);
  const {evidence}=JSON.parse(readFileSync(join(dir,"inspect/report.json")));
  const wait=evidence.currentExecutions.liveWork.callerExits;
  assert.equal(wait.status,"sampled");
  const [row]=wait.rows;
  const {sample,relation}=row.closed;
  assert.deepEqual(relation,{a:"saved.cash",plus:"saved.credit",op:"<",b:"start.due"});
  assert.deepEqual(sample.before.context,{due:2});
  assert.deepEqual(sample.before.state.value,{cash:1,credit:0});
  assert.deepEqual(sample.after.state.value,{cash:0,credit:1});
  assert.deepEqual(row.exit.after.pending,["Till.charge"]);
  replay(join(dir,"inspect/current"),row.closed);
  const query=readFileSync(join(dir,"inspect/current",row.closed.proof.file),"utf8");
  assert.match(query,/per caller \(ToCredit, ToCash, Submit\)/);
  for (const text of [result.stdout,callerWaitText(row,true)]) {
    assert.match(text,/saved.cash \+ saved.credit < start.due/);
    assert.match(text,/ToCredit.*saved.cash 1 → 0.*saved.credit 0 → 1/);
    assert.match(text,/Submit entered Paying/);
  }
  const updates={"saved.cash":"x1","saved.credit":"x2","start.due":"x3"};
  assert.equal(relationTerm(relation,updates,{"start.due":"x4"}),"(< (+ x1 x2) x4)");
  assert.equal(relationTerm(relation,{"saved.cash":"x1"},updates),"false");
});

const permit=`module Permit
version 1
type Units = Int where self >= 0 && self <= 12
type Seed = Int where self >= 1 && self <= 8
type Request { offered: Units, required: Units }
event { Raise Confirm }
states v1 { Review(Request) terminal Approved }
machine Permit {
  init(first: Seed, limit: Seed) => enter Review(Request { offered: first, required: limit })
  state Review(r) {
    on Raise => {
      if r.offered < 12 && r.required < 12 {
        stay Review(Request { offered: r.offered + 1, required: r.required + 1 })
      } else { stay Review(r) }
    }
    on Confirm => {
      if r.offered >= r.required { enter Approved } else { stay Review(r) }
    }
  }
}`;
const start={init:{first:1,limit:7},atMs:0};
const raise={event:{kind:"Raise"},atMs:0};
async function visit(t,source,path) {
  const {dir,file}=setup(t,source),p=await program(bin,file);
  const work=liveWork(bin,p);
  assert.equal(work.status,"proved",work.error);
  const waits=callerExits(p,work);
  assert.ok(waits,JSON.stringify(work.gaps));
  let frame;
  for (const [i,input] of path.entries()) {
    const next=advance(p,frame,input).frame;
    assert.ok(next);
    waits.observe(frame,next,path.slice(0,i+1));
    frame=next;
  }
  const result=await waits.check(bin,file,dir);
  assert.equal(result.status,"sampled",result.error);
  const [row]=result.rows;
  if (row.closed) replay(dir,row.closed);
  return {file,row,result};
}

test("an offer can rise with its threshold or meet it only after several calls",async t=>{
  const a=await visit(t,permit,[start,raise]);
  assert.deepEqual(a.row.closed.relation,{a:"saved.offered",op:"<",b:"saved.required"});
  assert.deepEqual(a.row.closed.sample.after.state.value,{offered:2,required:8});
  const b=await visit(t,permit.replace("required: r.required + 1","required: r.required"),[start,raise]);
  assert.equal(b.row.closed,undefined);
  assert.deepEqual(b.result.skipped,[]);
  const {machine}=await enforcedProgram(bin,b.file,await enforcedProgram(bin,b.file));
  const db=new SqliteGammaStore({dbPath:":memory:",bootId:"raise",nowMs:()=>0});
  t.after(()=>db.close());
  db.createInstance(machine,"job",start.init);
  for (let n=1;n<7;n++) {
    assert.equal(db.dispatchEvent(machine,"job",{kind:"Confirm"}).state.tag,"Review");
    assert.equal(db.dispatchEvent(machine,"job",raise.event).state.value.offered,n+1);
  }
  assert.equal(db.dispatchEvent(machine,"job",{kind:"Confirm"}).state.tag,"Approved");
});

const transfer=`module Transfer
version 1
type Routing { expected_id: String, current_id: String }
event { Swap Confirm }
states v1 { Check(Routing) terminal Done }
machine Transfer {
  init(a: String, b: String) => enter Check(Routing { expected_id: a, current_id: b })
  state Check(r) {
    on Swap => stay Check(Routing { current_id: r.expected_id, expected_id: r.current_id })
    on Confirm => {
      if r.expected_id == r.current_id { enter Done }
      else { stay Check(r) }
    }
  }
}`;
test("the two names can trade places forever without becoming equal",async t=>{
  const path=[{init:{a:"sender",b:"receiver"},atMs:0},{event:{kind:"Swap"},atMs:0}];
  const a=await visit(t,transfer,path);
  assert.equal(a.row.closed.relation.op,"!=");
  const b=await visit(t,transfer.replace("expected_id: r.current_id","expected_id: r.expected_id"),path);
  assert.equal(b.row.closed,undefined);
});

const remote=permit.replace("machine Permit {",`external Desk {
  send readonly quote(n: Seed, timeout: Duration) -> Answer | TimedOut
}
machine Permit uses Desk {`).replace("=> enter Review(Request { offered: first, required: limit })",
  "=> { send Desk.quote(first, timeout: 10ms) enter Review(Request { offered: first, required: limit }) }")
  .replace("state Review(r) {","state Review(r) {\n    on Desk.quote::{Answer | TimedOut} => stay Review(r)");
test("only a replayed idle checkpoint after an admitted launch counts",async t=>{
  const active=await visit(t,remote,[start,raise]);
  assert.equal(active.row.closed,undefined);
  const expired={event:{kind:"Desk.quote::TimedOut",attemptId:1,claimGen:1},atMs:0};
  const path=[start,expired,raise];
  const after=await visit(t,remote,path);
  assert.deepEqual(after.row.closed.sample.trace.map(s=>s.atMs),[0,10,10]);
  const blocked=await visit(t,remote+"\ncontract { enforce amount on Desk.quote(n) => n > 1 }",path);
  assert.equal(blocked.row.closed,undefined);
  assert.ok(blocked.result.runs>0 && blocked.result.skipped.some(x=>x.includes("amount")),JSON.stringify(blocked.result));
  const retry=remote.replace("Raise Confirm","Raise Confirm Retry { code: Int }")
    .replace("on Raise =>",`on Retry(e) => {
      if e.code == 73125 { send Desk.quote(1, timeout: 10ms) stay Review(r) }
      else { stay Review(r) }
    }
    on Raise =>`);
  const other=await visit(t,retry,path);
  assert.equal(other.row.closed,undefined);
});

test("an unseen rearm, future deferral or local worker precludes the claim",async t=>{
  const alarm=permit.replace("Raise Confirm","Raise Confirm Reset").replace("state Review(r) {",
    "state Review(r) after 2ms => Ring {\n    on Ring => stay Review(r)\n    on Reset => stay Review(r)");
  const path=[start,{atMs:2,event:{kind:"Ring",timerId:1,payload:{at:2}}},{...raise,atMs:2}];
  assert.ok((await visit(t,alarm,path)).row.closed);
  assert.equal((await visit(t,alarm.replace("on Reset => stay","on Reset => enter"),path)).row.closed,undefined);
  const deferred=alarm.replace("on Reset => stay Review(r)","defer Reset");
  assert.equal((await visit(t,deferred,path)).row.closed,undefined);
  const writer=await program(bin,resolve(import.meta.dirname,"../exp4-payments/writer.gamma"));
  assert.ok(writer.machine.local);
  assert.equal(callerExits(writer,{status:"proved",digest:writer.info.digest}),undefined);
});

test("moving tax between invoice lines can keep a payment in review after a timeout",async t=>{
  const split=source=>source.replace("type Cents = Int where self > 0","type Cents = Int where self > 0 && self <= 12\ntype Part = Int where self >= 0 && self <= 12\ntype Parts { goods: Part, tax: Part }")
  .replace("event { Recheck }","event { Recheck { tax: Part } }")
  .replace("NeedsReview\n}","NeedsReview(Parts)\n}")
  .replace("machine Payout(id: String, cents: Cents)","machine Payout(id: String, cents: Cents, billed: Cents)")
  .replaceAll("enter NeedsReview","enter NeedsReview(Parts { goods: billed, tax: 0 })")
  .replace("state NeedsReview {","state NeedsReview(p) {")
  .replace(/on Recheck => \{([^}]+)\}/,`on Recheck(e) => {
      if p.goods + p.tax == cents { $1 } else {
        if e.tax <= p.goods + p.tax {
          stay NeedsReview(Parts { goods: p.goods + p.tax - e.tax, tax: e.tax })
        } else { stay NeedsReview(p) }
      }
    }`);
  const source=split(stripped("04-bench/exp2-payout/intro/review.gamma"));
  const path=[
    {atMs:0,init:{id:"invoice",billed:4,cents:7}},
    {atMs:0,event:{kind:"Bank.pay::TimedOut",attemptId:1,claimGen:1}},
    {atMs:0,event:{kind:"Bank.lookup::Missing",attemptId:2,claimGen:1}},
    {atMs:0,event:{kind:"Recheck",payload:{tax:1}}}
  ];
  const {row}=await visit(t,source,path);
  assert.deepEqual(row.closed.relation,{a:"saved.goods",plus:"saved.tax",op:"!=",b:"start.cents"});
  assert.deepEqual(row.closed.sample.trace.map(s=>s.atMs),[0,5000,5000,5000]);
  assert.deepEqual(row.closed.sample.calls.map(c=>c.kind),["Bank.pay","Bank.lookup"]);
  assert.deepEqual(row.closed.sample.after.state.value,{goods:3,tax:1});
  const repaired=source.replace("goods: p.goods + p.tax - e.tax","goods: cents - e.tax");
  const b=await visit(t,repaired,[...path,path.at(-1)]);
  assert.equal(b.row.closed,undefined);
  assert.deepEqual(b.row.exit.after.pending,["Bank.lookup"]);
});
