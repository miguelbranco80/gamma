// A read can fail independently of an already committed transaction.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { ArithmeticError, SqliteGammaStore } from "../../runtime/src/index.ts";
import { compile } from "../../compiler/bin/model/load.mjs";
import { sourceFacts } from "../../compiler/bin/model/induction.mjs";
import { viewFailureLines,viewReplay } from "../../compiler/bin/model/view-replay.mjs";
import { invoke } from "./bare.mjs";

const gamma=resolve(import.meta.dirname,"../../compiler/bin/gamma");
const bill=`module Billing
version 1

type Count = Int where self >= 0 && self <= 1000

external Meter {
  send readonly check(quantity: Count, timeout: Duration)
    -> Known | TimedOut
}
task Bill(ticket: String, quantity: Count) -> Count key ticket uses Meter {
  let amount: Count = await Meter.check(quantity, timeout: 1s) as Checking {
    Known => resume quantity
    TimedOut => retry
  }
  return amount
}

view v1 -> Int {
  Checking => 0
  Returned(amount) => 100 / (amount * 3 - 1233)
}`;
const safe=bill.replace("1233","1234");
function fixture(t,source) {
  const dir=mkdtempSync(join(tmpdir(),"gamma-read-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,"app.gamma");
  writeFileSync(file,source);
  const facts=sourceFacts(gamma,file);
  assert.equal(facts.status,"proved",facts.error);
  return {file,dir,facts,read:(f=facts)=>viewReplay(gamma,file,f)};
}

test("one unreadable result among a thousand successful tickets and its neighboring control",async t=>{
  for (const source of [bill,safe]) {
    const {file,read}=fixture(t,source);
    const r=await read();
    assert.equal(r.open,1);
    const {bindings:{openBill}}=await compile(gamma,file);
    const service=openBill({db:":memory:",externals:{Meter:{check:async()=>({tag:"Known"})}}});
    const failed=[];
    try {
      for (let quantity=0;quantity<=1000;quantity++) {
        const customer=service.for("reader");
        const ticket=customer.submit("key-"+quantity,{quantity});
        assert.equal(ticket.status("v1"),0);
        assert.equal(await service.step(),1);
        const resumed=customer.resume("key-"+quantity);
        const denominator=quantity*3-(source===bill?1233:1234);
        if (!denominator) {
          assert.throws(()=>resumed.status("v1"),ArithmeticError);
          assert.throws(()=>ticket.status("v1"),/division by zero/);
          failed.push(quantity);
        } else {
          const expected=Math.trunc(100/denominator)||0;
          assert.equal(resumed.status("v1"),expected);
        }
      }
      assert.equal(await service.step(),0);
    } finally { await service.close(); }
    assert.deepEqual(failed,source===bill ? [411] : []);
    if (source===safe) {
      assert.equal(r.status,"no-replay",r.error);
      assert.equal(r.firstFailure,undefined);
      assert.equal(r.safety.checks[0].status,"proved");
      continue;
    }
    assert.equal(r.status,"failed",r.error);
    assert.equal(r.safety.checks[0].status,"open");
    const f=r.firstFailure;
    assert.equal(f.terminal,true);
    assert.equal(f.replayed,true);
    assert.deepEqual(f.state,{tag:"Returned",value:failed[0]});
    assert.equal(f.trace[0].init.quantity,411);
    assert.equal(f.trace[1].event.kind,"Meter.check::Known");
    assert.equal(f.trace[1].event.attemptId,1);
    assert.equal(f.trace[1].event.claimGen,1);
    assert.match(viewFailureLines(r).join(" "),/SQLite committed Returned.*v1.*division by zero/);
  }
});

test("review blocks a committed read failure, including when the programs are identical",t=>{
  const {dir}=fixture(t,bill);
  const x=invoke(dir,gamma,["review","app.gamma","--brief","--out","audit"]);
  assert.equal(x.status,1,x.stdout);
  assert.match(x.stdout,/^FAILED.*\n.*SQLite committed Returned.*view v1.*division by zero/);
  assert.match(x.stdout,/"quantity":411/);
  const {evidence}=JSON.parse(readFileSync(join(dir,"audit/report.json"),"utf8"));
  assert.equal(evidence.currentExecutions.status,"sampled");
  assert.equal(evidence.currentViews.status,"failed");
  assert.equal(evidence.currentExpressions?.firstFailure,undefined);
  const pair=invoke(dir,gamma,["review","app.gamma","app.gamma"]);
  assert.equal(pair.status,1,pair.stdout);
  assert.match(pair.stdout,/Candidate · SQLite committed Returned/);
  assert.match(pair.stdout,/Previous · SQLite committed Returned/);
});

test("guards, input filters and a rollback cannot supply a committed read failure",async t=>{
  const guarded=fixture(t,bill+'\ncontract { enforce admitted on Meter.check(q) => q != 411 }');
  const blocked=await guarded.read();
  assert.ok(blocked.explored.guarded>0);
  assert.equal(blocked.status,"no-replay");
  assert.equal(blocked.safety.checks[0].status,"proved");
  assert.equal(blocked.safety.checks[0].proof.requiresStartGuards,true);
  assert.equal(blocked.safety.startGuards.sites[0].operation,"Meter.check");
  const candidate=text=>bill.replace("resume quantity","resume "+text);
  const filtered=await fixture(t,candidate("if quantity == 411 { 0 } else { quantity }")).read();
  assert.equal(filtered.status,"no-replay");
  assert.equal(filtered.safety.checks[0].status,"proved");
  const rollback=await fixture(t,candidate("if quantity == 411 { 100 / (quantity - 411) } else { quantity }")).read();
  assert.equal(rollback.status,"no-replay");
  assert.ok(rollback.gaps.includes("decision failed"));
  const stale=await guarded.read({...guarded.facts,digest:"other"});
  assert.equal(stale.status,"unverified");
  assert.match(stale.error,/Program changed/);
});

test("a live instance can have a valid v1 and an invalid v2",async t=>{
  const {file,read}=fixture(t,`module ActiveView
version 1
type Positive = Int where self > 0
type Score = Int where self >= 0 && self <= 1000
states v1 { Running(Score) terminal Done }
machine ActiveView(x: Score) {
  init() => enter Running(x)
  state Running(n) after 10s => Finished { on Finished => enter Done }
}
view v1 -> Int { Running(x) => x Done => 0 }
view v2 -> Positive { Running(x) => if x == 411 { 0 } else { 1 } Done => 1 }`);
  const r=await read(), f=r.firstFailure;
  assert.equal(r.status,"failed",r.error);
  assert.equal(f.view,"v2");
  assert.equal(f.terminal,false);
  assert.equal(f.name,"RefinementError");
  const {bindings:{activeViewMachine:m,activeViewViews:v}}=await compile(gamma,file);
  const db=new SqliteGammaStore({dbPath:":memory:",bootId:"independent",nowMs:()=>0});
  try {
    db.createInstance(m,"id",{x:411});
    const {state}=db.getState("id");
    assert.equal(v.v1(state),411);
    assert.throws(()=>v.v2(state),/Positive/);
    assert.deepEqual(db.getState("id").state,state);
    assert.equal(db.db.prepare("SELECT count(*) n FROM timers").get().n,1);
  } finally { db.close(); }
});

test("respect the returned constructor and keep incoming migrations separate",async t=>{
  const direct=await fixture(t,`module Valuation
version 1
type ResultTag = Fixed | Quote(Nat)
states v1 { terminal Done(ResultTag) }
machine Valuation { init() => enter Done(Quote(0)) }
view v1 -> Int { Done(r) => match r { Fixed => 4 Quote(n) => 100 / n } }`).read();
  assert.equal(direct.status,"failed",direct.error);
  assert.equal(direct.firstFailure.target.from,"Done.Quote");
  assert.equal(direct.firstFailure.state.value.tag,"Quote");
  const migrating=fixture(t,`module Totals
version 2
states v1 { terminal Done(Nat) }
states v2 { terminal Done(Int) }
migrate v1 -> v2 { Done(n) => Done(100 / n) }
machine Totals { init() => enter Done(4) }
view v1 -> Int { Done(n) => 100 / n }
view v2 -> Positive { Done(n) => n }
type Positive = Int where self > 0`);
  assert.ok(migrating.facts.snapshotEvaluation.sites.some(x=>x.event.startsWith("migrate")));
  const result=await migrating.read();
  assert.ok(result.open>0);
  assert.equal(result.status,"no-replay");
  assert.equal(result.firstFailure,undefined);
  assert.ok(result.safety.checks.every(c=>c.status==="proved" && c.target.event.startsWith("view")));
});
