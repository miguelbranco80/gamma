import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync,readFileSync,rmSync,writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join,resolve } from "node:path";
import { test } from "node:test";
import { ArithmeticError,ContractError,SqliteGammaStore } from "../../runtime/src/index.ts";
import { compile,hash } from "../../compiler/bin/model/load.mjs";
import { expressionReplay } from "../../compiler/bin/model/expression-replay.mjs";
import { sourceFacts } from "../../compiler/bin/model/induction.mjs";
import { invoke } from "./bare.mjs";

const bin=resolve(import.meta.dirname,"../../compiler/bin/gamma");
const sensor=`module SensorReading
version 1
external Sensor { send readonly read(timeout: Duration) -> Reading(Int) | TimedOut }
states v1 { Waiting terminal Done(Int) }
machine SensorReading uses Sensor {
  init() => { send Sensor.read(timeout: 3s) enter Waiting }
  state Waiting {
    on Sensor.read::Reading(n) => enter Done(42 / n)
    on Sensor.read::TimedOut => enter Done(0)
  }
}
contract { enforce positive on Sensor.read::Reading(n) => n > 0 }`;
const desk=`module Search
version 1
type Q = Int where self >= 0 && self <= 1000
external Desk {
  send readonly check(count: Q, timeout: Duration) -> Ready | TimedOut
}
states v1 { Waiting terminal Done(Int) }
machine Search(quantity: Q) uses Desk {
  init() => {
    send Desk.check(quantity,timeout: 3s)
    enter Waiting
  }
  state Waiting {
    on Desk.check::Ready => enter Done(42 / (quantity * 3 - 1233))
    on Desk.check::TimedOut => enter Done(0)
  }
}
contract { enforce admit on Desk.check(count) => count != 411 }`;
const invoice=`module Invoice
version 1
type Count = Int where self >= 0 && self <= 1000
external Desk {
  send readonly check(quantity: Count, timeout: Duration) -> Quote(Count) | TimedOut
}
states v1 { Waiting terminal Done(Int) }
machine Invoice(units: Count) uses Desk {
  init() => { send Desk.check(units,timeout: 3s) enter Waiting }
  state Waiting {
    on Desk.check::Quote(rate) => enter Done(42 / (units - rate))
    on Desk.check::TimedOut => enter Done(0)
  }
}
contract {
  enforce minimum on Desk.check(q) => q > 410
  enforce rate_floor on Desk.check::Quote(q, offered) => offered > 410
}`;

async function analyze(t,source) {
  const dir=mkdtempSync(join(tmpdir(),"gamma-after-guards-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,"main.gamma");
  writeFileSync(file,source);
  const facts=sourceFacts(bin,file);
  assert.equal(facts.status,"proved",facts.error);
  const r=await expressionReplay(bin,file,facts,dir);
  assert.ok(r && !r.error,JSON.stringify(r??facts.evaluation));
  const proof=r.afterAdmission?.proof;
  if (proof) {
    const script=join(dir,proof.file);
    assert.equal(hash(readFileSync(script)),proof.digest);
    assert.deepEqual(execFileSync("z3",[script],{encoding:"utf8"}).trim().split(/\s+/),proof.expected);
  }
  return {dir,file,r,checks:r.afterAdmission?.checks};
}

test("the handler can rely on an incoming reply rule. A sibling and an outgoing send cannot",async t=>{
  const {r,checks}=await analyze(t,sensor);
  assert.equal(r.status,"sampled");
  assert.equal(r.explored.guarded>0,true);
  assert.equal(r.withGuards.satisfiable,0);
  assert.deepEqual(checks.map(c=>[c.status,c.afterReply,c.afterStart]),[["proved",true,false]]);
  assert.deepEqual(r.afterAdmission.proof.expected,["sat","unsat"]);
  const sibling=sensor.replace("Reading(Int)","Reading(Int) | Second(Int)")
    .replace("on Sensor.read::TimedOut","on Sensor.read::Second(n) => enter Done(42 / n)\n    on Sensor.read::TimedOut");
  const other=await analyze(t,sibling);
  assert.equal(other.r.status,"failed");
  assert.equal(other.r.firstFailure.event,"Sensor.read::Second");
  const before=desk.replace("send Desk.check(quantity","let cost = 42 / (quantity * 3 - 1233)\n    send Desk.check(quantity");
  const init=await analyze(t,before);
  assert.equal(init.r.status,"failed");
  assert.equal(init.r.firstFailure.from,null);
  assert.equal(init.r.firstFailure.trace[0].init.quantity,411);
  assert.equal(init.r.afterAdmission,undefined);
});

test("the earlier request rule protects a later calculation only for the same immutable value",async t=>{
  const {r,dir,checks}=await analyze(t,desk);
  assert.equal(r.status,"sampled");
  assert.deepEqual(checks.map(c=>[c.status,c.afterReply,c.afterStart]),[["proved",false,true]]);
  const cmd=invoke(dir,bin,["review","main.gamma","--out","review"]);
  assert.equal(cmd.status,0,cmd.stdout+cmd.stderr);
  assert.match(cmd.stdout,/calculation for Done .* safe after successful startup/);
  const info=JSON.parse(readFileSync(join(dir,"review/report.json"))).evidence.currentExpressions;
  assert.equal(info.afterAdmission.proof.digest,r.afterAdmission.proof.digest);
  const changed=desk.replace("send Desk.check(quantity","send Desk.check(17");
  const missed=await analyze(t,changed);
  assert.equal(missed.r.status,"failed");
  assert.equal(missed.r.firstFailure.trace[0].init.quantity,411);
});

test("a blocked first assignment can conceal an admitted failing one",async t=>{
  const {dir,r,checks}=await analyze(t,invoice);
  assert.equal(r.status,"failed");
  assert.ok(r.explored.guarded>0);
  assert.equal(r.explored.replays,0);
  assert.equal(r.withGuards.replays,1);
  assert.deepEqual(checks.map(c=>[c.status,c.afterReply,c.afterStart]),[["open",true,true]]);
  const [{init},{event}]=r.firstFailure.trace;
  assert.equal(event.payload,init.units);
  assert.ok(init.units>410 && init.units<=1000);
  const cmd=invoke(dir,bin,["review","main.gamma","--out","review"]);
  assert.equal(cmd.status,1,cmd.stdout+cmd.stderr);
  assert.match(cmd.stdout,/SQLite reproduced .*division by zero .*Waiting on Desk.check::Quote/);
  const fixed=await analyze(t,invoice.replace("offered > 410","offered > 410 && offered != units"));
  assert.equal(fixed.r.firstFailure,undefined);
  assert.equal(fixed.checks[0].status,"proved");
  const byRequest=invoice.replace("offered > 410","offered > 410 && offered != q");
  const related=await analyze(t,byRequest);
  assert.equal(related.r.firstFailure,undefined);
  assert.equal(related.checks[0].status,"proved");
  assert.deepEqual(related.r.afterAdmission.replies.sites[0].requests,
    [{from:null,event:null,line:9,linked:["request.quantity"]}]);
  const sent=invoke(related.dir,bin,["review","main.gamma"]);
  assert.match(sent.stdout,/accepting the reply\. Checked request at line 9\./);
  // The guard compares against the actual request. A single send of
  // another value admits the original crashing pair again.
  const changed=await analyze(t,byRequest.replace("send Desk.check(units","send Desk.check(412"));
  assert.equal(changed.r.status,"failed");
  assert.equal(changed.checks[0].status,"open");
  const [order,quote]=changed.r.firstFailure.trace;
  assert.equal(order.init.units,quote.event.payload);
  assert.notEqual(quote.event.payload,412);
});

test("the rules and calculations predict each result of 1,323 independent SQLite histories",async t=>{
  const values=Array.from({length:21},(_,i)=>i+400);
  const counts={starts:0,declined:0,failed:0,completed:0};
  for (const rule of ["offered > 410","offered > 410 && offered != units","offered > 410 && offered != q"]) {
    const source=invoice.replace("offered > 410",rule);
    const {file}=await analyze(t,source);
    const {bindings:{invoiceMachine:m}}=await compile(bin,file);
    const db=new SqliteGammaStore({dbPath:":memory:",bootId:"grid",nowMs:()=>0});
    try {
      for (const units of values) for (const rate of values) {
        const id=units+"-"+rate;
        const start=()=>db.createInstance(m,id,{units});
        if (units<=410) {
          assert.throws(start,ContractError);
          counts.starts++;
          continue;
        }
        start();
        const [row]=db.claimPendingOutbox(id,0,m.protocol.command);
        assert.equal(row.payload.quantity,units);
        const send=()=>db.dispatchEvent(m,id,{kind:"Desk.check::Quote",attemptId:row.attemptId,
          claimGen:row.claimGen,payload:rate});
        if (rate<=410 || (rate===units && rule.includes("!="))) {
          assert.throws(send,ContractError);
          counts.declined++;
        } else if (rate===units) {
          assert.throws(send,ArithmeticError);
          counts.failed++;
        } else {
          assert.deepEqual(send().state,{tag:"Done",value:Math.trunc(42/(units-rate))});
          counts.completed++;
          continue;
        }
        assert.equal(db.getState(id).state.tag,"Waiting");
      }
    } finally {db.close();}
  }
  assert.deepEqual(counts,{starts:693,declined:350,failed:10,completed:270});
});
