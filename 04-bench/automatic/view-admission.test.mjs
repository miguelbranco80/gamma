// A public read happens after commit. Admission tests on the command
// and on a returned value can both restrict what a reader will see.
import assert from "node:assert/strict";
import { mkdtempSync,readFileSync,rmSync,writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join,resolve } from "node:path";
import { test } from "node:test";
import { ArithmeticError,ContractError,RefinementError,SqliteGammaStore } from "../../runtime/src/index.ts";
import { enforcedProgram } from "../../compiler/bin/model/compare-rules.mjs";
import { sourceFacts } from "../../compiler/bin/model/induction.mjs";
import { hash } from "../../compiler/bin/model/load.mjs";
import { viewReplay } from "../../compiler/bin/model/view-replay.mjs";
import { invoke } from "./bare.mjs";

const bin=resolve(import.meta.dirname,"../../compiler/bin/gamma");
const source=`module Invoice
version 1
type Count = Int where self >= 0 && self <= 1000
external Desk {
  send readonly check(quantity: Count, timeout: Duration) -> Quote(Count) | TimedOut
}
states v1 { Waiting terminal Done(Int) }
machine Invoice(units: Count) uses Desk {
  init() => { send Desk.check(units,timeout: 3s) enter Waiting }
  state Waiting {
    on Desk.check::Quote(rate) => enter Done(units - rate)
    on Desk.check::TimedOut => enter Done(1)
  }
}
view v1 -> Int {
  Waiting => 0
  Done(value) => 42 / value
}
contract {
  enforce rate_floor on Desk.check::Quote(q, offered) => offered != q
}`;
const rare=source.replace("offered != q","offered == 411");
const audit=source.replace("send readonly check(",
    "send readonly count(n: Count, timeout: Duration) -> Ok | TimedOut\n  send readonly check(")
  .replace("send Desk.check(units","send Desk.count(units,timeout: 5s) send Desk.check(units")
  .replace("on Desk.check::Quote","on Desk.count::Ok => stay Waiting\n    on Desk.count::TimedOut => stay Waiting\n    on Desk.check::Quote")
  .replace("enforce rate_floor","enforce minimum on Desk.count(v) => v > 410\n  enforce rate_floor")
  .replace("offered != q","offered < 411");

async function prepare(t,text) {
  const dir=mkdtempSync(join(tmpdir(),"gamma-view-rule-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,"main.gamma");
  writeFileSync(file,text);
  const facts=sourceFacts(bin,file);
  assert.equal(facts.status,"proved",facts.error);
  const view=await viewReplay(bin,file,facts,dir);
  assert.ok(!view.error,view.error);
  const [row]=view.safety.checks;
  if (row.status==="proved") {
    const f=join(dir,row.proof.file);
    assert.equal(hash(readFileSync(f)),row.proof.digest);
    const r=invoke(dir,"z3",[f]);
    assert.equal(r.status,0,r.stderr);
    assert.deepEqual(r.stdout.trim().split(/\s+/),["sat","unsat"]);
  }
  return {dir,file,view,row,...await enforcedProgram(bin,file)};
}

test("a different issuing decision or sibling reply changes the proof about the same stored value",async t=>{
  const direct=await prepare(t,source);
  assert.deepEqual(direct.row.proof.replyEvents,["Desk.check::Quote"]);
  assert.equal(direct.row.proof.requiresStartGuards,undefined);
  assert.equal(direct.view.firstFailure,undefined);
  assert.deepEqual(direct.view.safety.replyGuards.sites[0].requests[0].linked,["request.quantity"]);
  // A blocked model sample is still a reason for review, even with
  // the narrower proof about every successful write.
  const report=invoke(direct.dir,bin,["review",direct.file,"--brief"]);
  assert.equal(report.status,1,report.stdout);
  assert.match(report.stdout,/^REVIEW/);
  assert.match(report.stdout,/v1.Done .* safe on fresh writes with Desk.check::Quote checks enabled/);
  const changed=await prepare(t,source.replace("Desk.check(units,","Desk.check(412,"));
  assert.equal(changed.row.status,"open");
  assert.equal(changed.view.status,"failed");
  const sibling=await prepare(t,source.replace("Quote(Count) |","Quote(Count) | Override(Count) |")
    .replace("on Desk.check::TimedOut","on Desk.check::Override(n) => enter Done(units - n)\n    on Desk.check::TimedOut"));
  assert.equal(sibling.row.status,"open");
  assert.equal(sibling.view.firstFailure.trace.at(-1).event.kind,"Desk.check::Override");
});

test("an unrelated launch rule and an incoming reply rule can both be necessary",async t=>{
  const {dir,file,row}=await prepare(t,audit);
  assert.equal(row.proof.requiresStartGuards,true);
  assert.deepEqual(row.proof.replyEvents,["Desk.check::Quote"]);
  const cmd=invoke(dir,bin,["review",file]);
  assert.match(cmd.stdout,/fresh start with startup and reply guards enabled/);
  assert.match(cmd.stdout,/launch rules for Desk.count/);
  assert.match(cmd.stdout,/request and reply checks for Desk.check::Quote/);
  for (const weaker of [audit.replace("v > 410","v >= 410"),audit.replace("offered < 411","offered <= 411")]) {
    const other=await prepare(t,weaker);
    assert.equal(other.row.status,"open");
    assert.equal(other.view.status,"failed",JSON.stringify(other.view.gaps));
    assert.equal(other.view.firstFailure.state.value,0);
  }
});

test("after a refused proposal try an admitted one and read the committed answer",async t=>{
  const {dir,file,view,row}=await prepare(t,rare);
  assert.equal(row.status,"open");
  assert.equal(view.status,"failed");
  const {trace,state}=view.firstFailure;
  assert.equal(trace[0].init.units,411);
  assert.equal(trace[1].event.payload,411);
  assert.deepEqual(state,{tag:"Done",value:0});
  // Z3 may propose the exact value even on the unguarded pass.
  if (view.explored.guarded) assert.equal(view.withReplyGuards.replays,1);
  const r=invoke(dir,bin,["review",file,"--brief"]);
  assert.equal(r.status,1,r.stdout);
  assert.match(r.stdout,/^FAILED/);
  assert.match(r.stdout,/Reading view v1 failed .*division by zero/);
  assert.match(r.stdout,/Desk.check::Quote 411/);
  assert.doesNotMatch(r.stdout,/safe on fresh writes/);
});

test("a failed predicate argument leaves the claim available for the admitted reply",async t=>{
  const limited=source.replace("external Desk",
    "type Rate = Int where self == 411\nfn listed(rate: Rate) -> Bool { true }\nexternal Desk")
    .replace("offered != q","listed(offered)");
  const {machine:m,views,view,row}=await prepare(t,limited);
  const store=new SqliteGammaStore({dbPath:":memory:",bootId:"reader",nowMs:()=>0});
  t.after(()=>store.close());
  store.createInstance(m,"id",{units:411});
  const [{attemptId,claimGen}]=store.claimPendingOutbox("id",0,m.protocol.command);
  const reply=payload=>store.dispatchEvent(m,"id",{kind:"Desk.check::Quote",attemptId,claimGen,payload});
  assert.throws(()=>reply(410),RefinementError);
  assert.equal(store.getState("id").state.tag,"Waiting");
  assert.equal(store.db.prepare("SELECT status FROM outbox").get().status,"Dispatched");
  assert.ok(reply(411).accepted);
  assert.throws(()=>views.v1(store.getState("id").state),ArithmeticError);
  assert.equal(row.status,"open");
  assert.equal(view.status,"failed");
  assert.equal(view.firstFailure.trace[1].event.payload,411);
  if (!view.explored.replays) assert.equal(view.withReplyGuards?.replays,1);
});

test("independent stores cover the overlapping and separate sets of admissible inputs",async t=>{
  const values=[409,410,411,412,413];
  const results={admitted:0,rejected:0,crashed:0};
  for (const [rule,allowed] of [
    ["offered != q",(a,b)=>b!==a],["offered == 411",(_,b)=>b===411],
    ["offered > q",(a,b)=>b>a],["offered >= q",(a,b)=>b>=a],
    ["offered < q",(a,b)=>b<a],["offered <= q",(a,b)=>b<=a],
  ]) {
    const {machine:m,views,row}=await prepare(t,source.replace("offered != q",rule));
    const store=new SqliteGammaStore({dbPath:":memory:",bootId:"clock",nowMs:()=>0});
    let broken=false;
    try {
      for (const units of values) for (const rate of values) {
        const id=units+"-"+rate;
        store.createInstance(m,id,{units});
        const [claim]=store.claimPendingOutbox(id,0,m.protocol.command);
        const arrive=()=>store.dispatchEvent(m,id,{kind:"Desk.check::Quote",payload:rate,
          attemptId:claim.attemptId,claimGen:claim.claimGen});
        if (!allowed(units,rate)) {
          assert.throws(arrive,ContractError);
          assert.equal(store.getState(id).state.tag,"Waiting");
          results.rejected++;
          continue;
        }
        assert.equal(arrive().accepted,true);
        results.admitted++;
        assert.equal(store.db.isTransaction,false);
        const state={tag:"Done",value:units-rate};
        const read=()=>views.v1(store.getState(id).state);
        if (rate===units) {
          assert.throws(read,ArithmeticError);
          broken=true;
          results.crashed++;
        } else assert.equal(read(),Math.trunc(42/(units-rate)));
        assert.deepEqual(store.getState(id).state,state);
      }
    } finally {store.close();}
    assert.equal(row.status,broken?"open":"proved",rule);
  }
  assert.deepEqual(results,{admitted:75,rejected:75,crashed:11});
});
