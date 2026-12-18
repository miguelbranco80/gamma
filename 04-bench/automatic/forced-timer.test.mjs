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

test("stop at competing work or the remaining decision limit without reporting a failure",async t=>{
  const competing=readings.replace("state Running(s) {","state Running(s) after 5s => Enough { on Enough => enter Closed(0)");
  const both=await inspect(t,competing);
  assert.equal(both.result.firstFailure,undefined);
  assert.equal(both.result.deadlines.replays,0);
  const long=await inspect(t,ticks.replaceAll("40","500"));
  assert.equal(long.result.firstFailure,undefined);
  assert.ok(long.result.gaps.includes("deadline execution budget"));
  assert.equal(long.result.explored.decisions+long.result.deadlines.decisions,long.result.bounds.decisions);
});
