import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync,readFileSync,rmSync,writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join,resolve } from "node:path";
import { test } from "node:test";
import { RefinementError,SqliteGammaStore } from "../../runtime/src/index.ts";
import { compile,hash } from "../../compiler/bin/model/load.mjs";
import { sourceFacts,inductionPlan } from "../../compiler/bin/model/induction.mjs";
import { viewProofLines } from "../../compiler/bin/model/view-proof-text.mjs";
import { viewReplay } from "../../compiler/bin/model/view-replay.mjs";
import { viewSites,viewSafety } from "../../compiler/bin/model/view-safety.mjs";

const bin=resolve(import.meta.dirname,"../../compiler/bin/gamma");
const source=`module Archive
version 1
use "./units.gamma"
type ResultRow { quantity: ResultNumber }
states v1 { terminal Done(Int) }
machine Archive { init(n: Measurement) => enter Done(n) }
view v1 -> ResultRow { Done(n) => ResultRow { quantity: n } }`;
const unit=`module Units
version 1
type Lower = Int where self >= -3
type Upper = Lower where self <= 3
type Measurement = Upper
type Limited = Int where self >= -2
type Encoded = Limited where self <= 5
type ResultNumber = Encoded`;

const folder=t=>{
  const dir=mkdtempSync(join(tmpdir(),"gamma-alias-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  return dir;
};
function replay(dir,proof) {
  const file=join(dir,proof.file);
  assert.equal(hash(readFileSync(file)),proof.digest);
  assert.deepEqual(execFileSync("z3",[file],{encoding:"utf8"}).trim().split(/\s+/),["sat","unsat"]);
}

test("the inherited lower and upper limits independently restrict an imported type",async t=>{
  let blocked=0,commits=0,failed=0,certified=0;
  for (let low=-5;low<=-1;low++) for (let high=1;high<=5;high++) {
    const dir=folder(t),file=join(dir,"main.gamma");
    writeFileSync(file,source);
    writeFileSync(join(dir,"units.gamma"),unit.replace(">= -2",">= "+low).replace("<= 5","<= "+high));
    const facts=sourceFacts(bin,file);
    assert.equal(facts.snapshotEvaluation.counts.open,1);
    const view=await viewReplay(bin,file,facts,dir);
    const [check]=view.safety.checks;
    assert.equal(check.target.label,"view v1.Done.quantity");
    const {bindings:{archiveMachine:m,archiveViews:v}}=await compile(bin,file);
    const store=new SqliteGammaStore({dbPath:":memory:",bootId:"alias",nowMs:()=>0});
    let broken=false;
    try {
      for (let n=-5;n<=5;n++) {
        const create=()=>store.createInstance(m,String(n),{n});
        if (n< -3 || n>3) {
          assert.throws(create,RefinementError);
          blocked++;
          continue;
        }
        create();
        commits++;
        const read=()=>v.v1(store.getState(String(n)).state);
        if (n<low || n>high) {
          assert.throws(read,RefinementError);
          failed++;
          broken=true;
        } else assert.deepEqual(read(),{quantity:n});
        assert.deepEqual(store.getState(String(n)).state,{tag:"Done",value:n});
      }
    } finally {store.close();}
    if (broken) {
      assert.equal(check.status,"open");
      assert.equal(view.status,"failed",JSON.stringify({low,high,view}));
      const {state,trace}=view.firstFailure;
      assert.ok(state.value<low || state.value>high);
      assert.equal(state.value,trace[0].init.n);
    } else {
      assert.equal(check.status,"proved");
      replay(dir,check.proof);
      certified++;
    }
  }
  assert.deepEqual({blocked,commits,failed,certified},{blocked:100,commits:175,failed:30,certified:9});
});

test("a replay respects the negative end of the input interval",async t=>{
  const file=join(folder(t),"counter.gamma");
  writeFileSync(file,`module Counter
version 1
type Units = Int where self >= -5 && self <= 5
type Published { available: Nat, delay: Duration, chosen: AttemptId }
states v1 { terminal Done(Int) }
machine Counter { init(n: Units) => enter Done(n) }
view v1 -> Published { Done(n) => Published { available: n, delay: n, chosen: n } }`);
  const facts=sourceFacts(bin,file);
  const view=await viewReplay(bin,file,facts);
  assert.equal(view.status,"failed");
  const {trace,state}=view.firstFailure;
  assert.equal(trace[0].init.n,state.value);
  assert.ok(state.value>=-5 && state.value<0);
  assert.deepEqual(view.safety.checks.map(c=>c.status),["open","open","open"]);
});

test("a repair job was validated before it reached the customer",async t=>{
  const file=resolve(import.meta.dirname,"../exp6-first-use/repairs/main.gamma"),dir=folder(t);
  const facts=sourceFacts(bin,file),plan=inductionPlan(bin,file);
  const open=facts.snapshotEvaluation.sites.filter(s=>s.status==="open");
  assert.equal(open.length,25);
  const {checks}=viewSafety(plan,viewSites(plan,open),dir);
  assert.equal(checks.length,25);
  const view={open:25,status:"no-replay",safety:{checks},explored:{reads:0}};
  assert.deepEqual(viewProofLines(view),[
    "view v1 · proved 25 result checks across 5 states after fresh writes. Older snapshots need a separate check.",
  ]);
  const altered=structuredClone(view),edited=altered.safety.checks;
  edited[0].status="open";
  edited[1].proof.replyEvents=["Desk.post::Accepted"];
  edited[2].target.event="view v2";
  edited[2].target.label="view v2.Open.job.problem";
  edited[3].status="disagreement";
  const text=viewProofLines(altered,"Previous · ").join("\n");
  assert.match(text,/Previous · view v1 · proved 21 result checks/);
  assert.match(text,/reply checks for Desk.post::Accepted/);
  assert.match(text,/Previous · view v2.Open.job.problem/);
  assert.match(text,/remain open/);
  assert.match(text,/proof as invalid/);
  for (const row of checks) {
    assert.equal(row.status,"proved",JSON.stringify(row));
    replay(dir,row.proof);
  }
  // Removing only the commit check leaves the contents of a present
  // option unconstrained, even when the caller used a valid input.
  for (const h of plan.snapshots.handlers) h.committed="true";
  const wider=viewSafety(plan,viewSites(plan,open));
  assert.equal(wider.checks.filter(c=>c.status==="open").length,10);
  for (const row of wider.checks)
    assert.equal(row.status,row.target.label.endsWith(".Some")?"open":"proved");

  const {bindings:{repairMachine:m,repairViews:v}}=await compile(bin,file);
  const db=new SqliteGammaStore({dbPath:":memory:",bootId:"repair",nowMs:()=>0});
  try {
    db.createInstance(m,"x",{customer:"A",bike:"B",problem:"C"});
    assert.deepEqual(v.v1(db.getState("x").state).job.work,{tag:"None"});
    const send=(kind,payload)=>db.dispatchEvent(m,"x",{kind,payload});
    send("Estimate",{cents:1});
    send("Approve");
    send("Finish",{work:"trued wheel"});
    const saved=db.getState("x").state;
    assert.equal(saved.tag,"Finished");
    assert.deepEqual(v.v1(saved).job.work,{tag:"Some",value:"trued wheel"});
    for(const [key,value] of [["estimateCents",0],["work",""]]) {
      const raw={...saved,value:{...saved.value,[key]:{tag:"Some",value}}};
      assert.throws(()=>m.protocol.state(1,raw),RefinementError);
      assert.throws(()=>v.v1(raw),RefinementError);
    }
    assert.deepEqual(db.getState("x").state,saved);
  } finally {db.close();}
});

test("absent payloads need no value of a type with an empty domain",async t=>{
  const file=join(folder(t),"envelope.gamma");
  writeFileSync(file,`module Envelope
version 1
type Positive = Int where self > 0
type Empty = Positive where self < 0
type Row { pending: Option<Empty>, n: Int }
type Answer { n: Nat }
states v1 { terminal Ready(Row) }
machine Envelope { init(n: Int) => enter Ready(Row { pending: None, n: n }) }
view v1 -> Answer { Ready(r) => Answer { n: r.n } }`);
  const result=await viewReplay(bin,file,sourceFacts(bin,file));
  assert.equal(result.status,"failed",JSON.stringify(result));
  assert.equal(result.safety.checks[0].reason,"A possible write remains");
  const {value}=result.firstFailure.state;
  assert.deepEqual(value.pending,{tag:"None"});
  assert.ok(value.n<0);
});
