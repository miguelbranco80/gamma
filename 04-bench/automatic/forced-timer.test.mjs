// A bounded model can reach Closed while a real due decision never commits.
// Check the same rollback across independent file-backed worker restarts.
import assert from "node:assert/strict";
import {join} from "node:path";
import test from "node:test";
import {createRunner,SqliteGammaStore} from "../../runtime/src/index.ts";
import {compile} from "../../compiler/bin/model/load.mjs";
import {sourceFacts} from "../../compiler/bin/model/induction.mjs";
import {expressionReplay} from "../../compiler/bin/model/expression-replay.mjs";
import {invoke} from "./bare.mjs";
import {fixture,gamma} from "./choice-cases.mjs";

const month=`module Reserve
version 1
type Units = Int where self >= 1 && self <= 500
type Release { units: Units }
external Ledger {
  send release(value: Release, timeout: Duration) -> Recorded | TimedOut | UncertainCrash
}
states v1 { Locked(Units) Sending terminal Closed }
machine Reserve(amount: Units) uses Ledger {
  init() => enter Locked(amount)
  state Locked(reserved) after 31d => End {
    on End => {
      let release = Release { units: amount - reserved }
      send Ledger.release(release, timeout: 10s)
      enter Sending
    }
  }
  state Sending {
    on Ledger.release::{Recorded | TimedOut | UncertainCrash} => enter Closed
  }
}
contract { liveness finishes: always (in Locked ~> in Closed) }`;

const ticks=`module Installments
version 1
type Budget = Int where self >= 1 && self <= 9600
states v1 {
  Waiting { elapsed: Int }
  terminal Closed(Int)
}
machine Installments(budget: Budget) {
  init() => enter Waiting { elapsed: 0 }
  state Waiting(s) after 1s => Tick {
    on Tick => {
      if s.elapsed >= 40 {
        let left = 40 - s.elapsed
        enter Closed(budget / left)
      } else {
        enter Waiting { elapsed: s.elapsed + 1 }
      }
    }
  }
}
contract { liveness finishes: always (in Waiting ~> in Closed) }`;

const readings=`module Survey
version 1
external Meter {
  send readonly sample(timeout: Duration) -> Reading | TimedOut
}
states v1 {
  Running { count: Int }
  terminal Closed(Int)
}
machine Survey uses Meter {
  init() => {
    send Meter.sample(timeout: 3s)
    enter Running { count: 0 }
  }
  state Running(s) {
    on Meter.sample::{Reading | TimedOut} => {
      if s.count >= 40 {
        enter Closed(240 / (40 - s.count))
      } else {
        send Meter.sample(timeout: 3s)
        enter Running { count: s.count + 1 }
      }
    }
  }
}
contract { liveness finishes: always (in Running ~> in Closed) }`;

async function inspect(t,source) {
  const {dir,file}=fixture(t,source);
  const facts=sourceFacts(gamma,file);
  assert.equal(facts.status,"proved",facts.error);
  const result=await expressionReplay(gamma,file,facts);
  return {dir,file,result};
}

test("a monthly timer tries to send a nested zero, then remains due across restart",async t=>{
  const {dir,file}=fixture(t,month);
  const review=invoke(dir,gamma,["review",file,"--json"]);
  const {status,evidence:e}=JSON.parse(review.stdout);
  assert.equal(review.status,1,review.stderr);
  assert.equal(status,"failed");
  const f=e.currentExpressions.firstFailure;
  const due=31*86400000;
  assert.equal(f.search,"deadlines");
  assert.equal(f.replayed,true);
  assert.deepEqual([f.step,f.atMs,f.name,f.target.label],[1,due,"RefinementError","Ledger.release.value.units"]);
  assert.ok(f.atMs>e.currentExpressions.bounds.elapsedMs);
  const {bindings:{reserveMachine}}=await compile(gamma,file);
  let now=0;
  for (const bootId of ["first","second"]) {
    const store=new SqliteGammaStore({dbPath:join(dir,"order.db"),bootId,nowMs:()=>now});
    try {
      const r=createRunner(reserveMachine,store,{execEmit:assert.fail,execSend:assert.fail});
      if (bootId==="first") r.create("ticket",{amount:11});
      const before=r.getState("ticket");
      assert.deepEqual(before.state,{tag:"Locked",value:11});
      now+=due;
      await assert.rejects(r.pump("ticket"),{name:"RefinementError"});
      assert.deepEqual(r.getState("ticket"),before);
      assert.deepEqual(r.wake("ticket"),{kind:"RunnableNow",reason:"due_timer:End"});
    } finally {store.close();}
  }
  const safe=await inspect(t,month.replace("amount - reserved","reserved"));
  assert.equal(safe.result?.firstFailure,undefined);
});

test("a counter reaches its failing branch after forty legal rearms without a contract",async t=>{
  const unannotated=ticks.split("contract")[0];
  const {result}=await inspect(t,unannotated);
  const f=result.firstFailure;
  assert.equal(result.status,"failed");
  assert.deepEqual([f.name,f.event,f.step,f.atMs],["ArithmeticError","Tick",41,41000]);
  assert.ok(f.replayed && f.trace[0].init.budget>0);
  assert.ok(f.trace.slice(1).every((s,i)=>s.event.payload.at===(i+1)*1000));
  assert.deepEqual(f.trace.slice(1).map(s=>s.event.timerId),Array.from({length:41},(_,i)=>i+1));
  const safe=await inspect(t,unannotated.replace("budget / left","budget / 40"));
  assert.equal(safe.result?.firstFailure,undefined);
});

test("a sole unanswered read reaches the forty-first claim, including the actual timeout",async t=>{
  const {result}=await inspect(t,readings);
  const f=result.firstFailure;
  assert.deepEqual([f.name,f.event,f.step,f.atMs],["ArithmeticError","Meter.sample::TimedOut",41,123000]);
  assert.ok(f.replayed);
  assert.ok(f.trace.slice(1).every((s,i)=>s.event.attemptId===i+1 && s.atMs===(i+1)*3000));
  const safe=await inspect(t,readings.replace("240 / (40 - s.count)","240 / s.count"));
  assert.equal(safe.result?.firstFailure,undefined);
});

test("each retry resets a later timer, but the original decision limit still applies",async t=>{
  const competing=readings.replace("state Running(s) {","state Running(s) after 5s => Enough { on Enough => enter Closed(0)");
  const both=await inspect(t,competing);
  assert.equal(both.result.deadlines.replays,0);
  const failure=both.result.firstFailure;
  assert.equal(failure.search,"competing");
  assert.equal(failure.step,41);
  assert.equal(failure.atMs,123000);
  assert.deepEqual(failure.calls.map(c=>c.atMs),Array.from({length:41},(_,i)=>i*3000));
  const early=await inspect(t,competing.replace("after 5s","after 2s"));
  assert.equal(early.result.firstFailure,undefined);
  const long=await inspect(t,ticks.replaceAll("40","500"));
  assert.equal(long.result.firstFailure,undefined);
  assert.ok(long.result.gaps.includes("deadline execution budget"));
  assert.equal(long.result.explored.decisions+long.result.deadlines.decisions,long.result.bounds.decisions);
});

const quote=`module Calendar
version 1
external Stock { send readonly quote(timeout: Duration) -> Read | TimedOut }
states v1 { Holding(Int) terminal Closed(Int) }
machine Calendar uses Stock {
  init() => {
    send Stock.quote(timeout: 3s)
    enter Holding(2)
  }
  state Holding(n) after 31d => Close {
    on Stock.quote::Read => enter Closed(3)
    on Stock.quote::TimedOut => stay Holding(n - 1)
    on Close => enter Closed(420 / n)
  }
}`;
const day31=31*86400000;

test("two timeouts run from their own handoffs and the monthly alarm remains due on failure",async t=>{
  const both=quote.replace("enter Holding(2)","send Stock.quote(timeout: 6s) enter Holding(2)");
  const {result,file}=await inspect(t,both);
  const f=result.firstFailure;
  assert.deepEqual([f.search,f.schedule,f.replayed],["competing","timeout",true]);
  assert.deepEqual(f.trace.map(x=>x.atMs),[0,3000,6000,day31]);
  assert.deepEqual(f.calls.map(c=>[c.attemptId,c.claimGen,c.atMs]),[[1,1,0],[2,1,0]]);
  const {bindings:{calendarMachine:m}}=await compile(gamma,file);
  let now=0;
  const db=new SqliteGammaStore({dbPath:":memory:",bootId:"two",nowMs:()=>now});
  try {
    db.createInstance(m,"order",{});
    const group=db.claimPendingOutbox("order",0,m.protocol.command);
    assert.deepEqual(group.map(c=>c.timeoutMs),[3000,6000]);
    for (const [i,{attemptId,claimGen}] of group.entries()) {
      now=(i+1)*3000;
      const input={kind:"Stock.quote::TimedOut",attemptId,claimGen};
      assert.equal(db.dispatchEvent(m,"order",input).accepted,true);
      assert.equal(db.dispatchEvent(m,"order",input).accepted,false);
      assert.equal(db.getState("order").state.value,1-i);
    }
    now=day31;
    const [timer]=db.findDueTimers("order",now),before=db.getState("order");
    assert.deepEqual(f.trace.at(-1).event,{kind:"Close",timerId:timer.timerId,payload:{at:now}});
    assert.throws(()=>db.dispatchEvent(m,"order",{kind:"Close",timerId:timer.timerId,payload:{at:now}}),
      {name:"ArithmeticError"});
    assert.deepEqual(db.getState("order"),before);
    assert.deepEqual(db.findDueTimers("order",now),[timer]);
  } finally {db.close();}
  const one=await inspect(t,quote);
  assert.equal(one.result.firstFailure,undefined);
});

test("a live answer can create a later fault, and a late pump can lose an early escape",async t=>{
  const fast=quote.replace("enter Closed(3)","stay Holding(0)").replace("stay Holding(n - 1)","enter Closed(2)");
  const reply=await inspect(t,fast);
  const f=reply.result.firstFailure;
  assert.equal(f.schedule,"answer");
  assert.deepEqual(f.trace[1],{atMs:0,event:{kind:"Stock.quote::Read",attemptId:1,claimGen:1}});
  assert.equal(f.trace.at(-1).atMs,day31);
  const delayed=quote.replace("enter Holding(2)","enter Holding(0)").replace("stay Holding(n - 1)","enter Closed(2)");
  const {file,result}=await inspect(t,delayed);
  assert.equal(result.firstFailure.schedule,"late");
  assert.equal(result.firstFailure.calls,undefined);
  const {bindings:{calendarMachine:m}}=await compile(gamma,file);
  for (const early of [true,false]) {
    let now=0;
    const db=new SqliteGammaStore({dbPath:":memory:",bootId:"pump",nowMs:()=>now});
    let calls=0;
    try {
      const r=createRunner(m,db,{execEmit:assert.fail,async execSend(){calls++;return {tag:"Read"};}});
      r.create("order",{});
      if (early) await r.pump("order");
      now=day31;
      if (early) {
        await r.pump("order");
        assert.deepEqual(r.getState("order").state,{tag:"Closed",value:3});
        assert.equal(calls,1);
      } else {
        await assert.rejects(r.pump("order"),{name:"ArithmeticError"});
        assert.equal(calls,0);
        assert.equal(db.findDueTimers("order",now).length,1);
      }
    } finally {db.close();}
  }
});
