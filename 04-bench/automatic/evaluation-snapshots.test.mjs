import assert from "node:assert/strict";
import { constants } from "node:buffer";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { ArithmeticError, ContractError, ProtocolError, RefinementError, SqliteGammaStore } from "../../runtime/src/index.ts";
import { compile, hash } from "../../compiler/bin/model/load.mjs";
import { inductionPlan, sourceFacts } from "../../compiler/bin/model/induction.mjs";
import { printInduction } from "../../compiler/bin/model/induction-text.mjs";
import { viewReplay } from "../../compiler/bin/model/view-replay.mjs";
import { viewSafety, viewSites } from "../../compiler/bin/model/view-safety.mjs";
import { stripped } from "./bare.mjs";

const gamma = resolve(import.meta.dirname,"../../compiler/bin/gamma");
const solve = input => {
  const r = spawnSync("z3",["-in","-smt2"],{input,encoding:"utf8"});
  assert.equal(r.status,0,r.stderr+r.stdout);
  return r.stdout.trim();
};

async function setup(t,code) {
  const dir = mkdtempSync(join(tmpdir(),"gamma-snapshot-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file = join(dir,"main.gamma");
  writeFileSync(file,code);
  writeFileSync(join(dir,"approval.gamma"),stripped("04-bench/exp2-payout/approval.gamma"));
  const result = sourceFacts(gamma,file,dir);
  assert.equal(result.status,"proved",result.error);
  const report = result.snapshotEvaluation;
  assert.equal(report?.status,"analyzed",report?.error);
  let certificate;
  if (report.proof) {
    assert.equal(report.proof.requires,undefined);
    certificate = readFileSync(join(dir,report.proof.file),"utf8");
    assert.equal(hash(certificate),report.proof.digest);
    assert.equal(solve(certificate),"unsat");
  }
  const { bindings, digest } = await compile(gamma,file);
  assert.equal(result.digest,digest);
  return {bindings,report,result,certificate,file};
}

test("Library view and payout migration prefix bounds cover the actual generated functions",async t=>{
  const limit = constants.MAX_STRING_LENGTH;
  const books = await setup(t,stripped("04-bench/exp6-first-use/library/main.gamma"));
  const {lendingViews,lendingMachine} = books.bindings;
  for (const [tag,prefix] of [["Held","Held for "],["Issued","Issued to "]]) {
    const row = books.report.sites.find(s=>s.from===tag);
    assert.equal(row.status,"string-margin");
    assert.equal(row.text.maxInput,limit-prefix.length);
    const snap = {tag,value:{patron:"Kaʻi 🍎",error:""}};
    lendingMachine.protocol.state(1,snap);
    assert.equal(lendingViews.v1(snap).status,prefix+snap.value.patron);
    const n = row.text.maxInput;
    assert.equal(solve(books.certificate.replace("(* 1 "+n+")","(* 1 "+(n+1)+")")),"sat");
  }
  const payout = await setup(t,stripped("04-bench/exp2-payout/payout.gamma"));
  const {payoutFlowMachine:m} = payout.bindings;
  const rows = payout.report.sites.filter(s=>s.status==="string-margin");
  assert.deepEqual(rows.map(r=>r.from),["Paying","Reconciling","RetryWait","NeedsReconciliation"]);
  for (const {from:tag,text} of rows) {
    const req = "Euro/😀";
    assert.equal(text.maxInput,limit-7);
    const old = tag==="NeedsReconciliation" ? {tag} : {tag,value:{token:{req,approver:"A",epoch:19},attempts:2,safeUntil:2000}};
    m.protocol.state(1,old);
    const next = m.migrate(1,old,{req,amount:1});
    m.protocol.state(2,next);
    assert.equal(next.value.key ?? next.value,"payout:"+req);
  }
});

test("a safe fresh state cannot silence a view or migration failure on another valid input",async t=>{
  const code = `module Totals
version 2
states v1 { terminal Done(Nat) }
states v2 { terminal Done(Int) }
migrate v1 -> v2 { Done(n) => Done(100 / n) }
machine Totals { init() => enter Done(4) }
view v1 -> Int { Done(n) => 100 / n }
view v2 -> Positive { Done(n) => n }
type Positive = Int where self > 0`;
  const zero = {tag:"Done",value:0};
  const {bindings:{totalsMachine:m,totalsViews:v},report,result,file} = await setup(t,code);
  assert.equal(result.evaluation.counts.open,0);
  assert.equal(report.counts.open,3);
  assert.equal(report.proof,undefined);
  const review = spawnSync(gamma,["review",file,"--json"],{encoding:"utf8"});
  assert.equal(review.status,0,review.stderr);
  const {evidence} = JSON.parse(review.stdout);
  assert.equal(evidence.currentInduction.snapshotEvaluation.counts.open,3);
  assert.equal(evidence.currentExpressions,undefined);
  const lines = [];
  printInduction(result,line=>lines.push(line));
  assert.match(lines.join("\n"),/Views and migration on declared inputs.*3 unresolved/);
  m.protocol.state(1,zero);
  m.protocol.state(2,zero);
  assert.throws(()=>m.migrate(1,zero,{}),ArithmeticError);
  assert.throws(()=>v.v1(zero),ArithmeticError);
  assert.throws(()=>v.v2(zero),RefinementError);
  const repaired = await setup(t,code.replaceAll("100 / n","if n == 0 { 0 } else { 100 / n }")
    .replace("Positive { Done(n) => n }","Positive { Done(n) => if n > 0 { n } else { 1 } }"));
  assert.equal(repaired.report.counts.proved,3);
  assert.equal(repaired.result.proof.digest,result.proof.digest);
  assert.equal(repaired.bindings.totalsMachine.migrate(1,zero,{}).value,0);
});

test("a direct match checks all declared result payloads",async t=>{
  const code = `module Valuation
version 1
type ResultTag = Fixed | Quote(Nat)
states v1 { terminal Done(ResultTag) }
machine Valuation { init() => enter Done(Fixed) }
view v1 -> Int { Done(r) => match r { Fixed => 4 Quote(n) => 100 / n } }`;
  const {bindings:{valuationViews:v,valuationMachine:m},report} = await setup(t,code);
  assert.equal(report.counts.open,1);
  assert.match(report.sites[0].label,/Quote/);
  const state = {tag:"Done",value:{tag:"Quote",value:0}};
  m.protocol.state(1,state);
  assert.throws(()=>v.v1(state),ArithmeticError);
  const safe = await setup(t,code.replace("100 / n","if n == 0 { 0 } else { 100 / n }"));
  assert.equal(safe.report.counts.proved,1);

  // A nested enum still needs every declared choice even if this
  // machine's fresh start always constructs Fixed.
  const nested = code.replace("states v1","type Box { choice: ResultTag }\nstates v1")
    .replace("Done(ResultTag)","Done(Box)").replace("Done(Fixed)","Done(Box { choice:Fixed })")
    .replace("match r {","match r.choice {");
  const box = await setup(t,nested);
  assert.equal(box.report.counts.open,1);
  const quote = {tag:"Done",value:{choice:state.value}};
  box.bindings.valuationMachine.protocol.state(1,quote);
  assert.throws(()=>box.bindings.valuationViews.v1(quote),ArithmeticError);
  const repaired = await setup(t,nested.replace("100 / n","if n == 0 { 0 } else { 100 / n }"));
  assert.equal(repaired.report.counts.proved,1);
  assert.equal(repaired.bindings.valuationViews.v1(quote),0);

  const tags = Array.from({length:64},(_,i)=>"Tag"+i);
  const opaque = await setup(t,nested.replace("Fixed | Quote","Fixed | "+tags.join(" | ")+" | Quote")
    .replace("Fixed => 4", "Fixed => 4 "+tags.map(tag=>tag+" => 4").join(" ")));
  assert.equal(opaque.report.counts.unsupported,1);
  assert.equal(opaque.report.proof,undefined);
});

test("a simple copy out of an Int field still has to meet all three declared domains",async t=>{
  const code=`module Counter
version 1
type Published { available: Nat, delay: Duration, chosen: AttemptId }
states v1 { terminal Done(Int) }
machine Counter { init(n: Int) => enter Done(n) }
view v1 -> Published { Done(n) => Published { available: n, delay: n, chosen: n } }`;
  const app=await setup(t,code);
  const {counterViews:v}=app.bindings;
  const names=["available","delay","chosen"];
  assert.deepEqual(app.report.sites.map(s=>[s.label,s.kind,s.status]),
    names.map(name=>["view v1.Done."+name,"value","open"]));
  const inspect=file=>{
    const cmd=spawnSync(gamma,["review",file,"--json"],{encoding:"utf8"});
    return {exit:cmd.status,views:JSON.parse(cmd.stdout).evidence.currentViews};
  };
  const {exit,views}=inspect(app.file);
  assert.equal(exit,1);
  assert.equal(views.status,"failed");
  assert.equal(views.firstFailure.name,"ProtocolError");
  assert.ok(views.firstFailure.state.value<0);
  const fixed=await setup(t,code.replace("Done(n) }","Done(if n < 0 { 0 } else { n }) }"));
  // The same snapshot has the same obligations. Only fresh writes changed.
  assert.equal(fixed.report.counts.open,3);
  const good=inspect(fixed.file);
  assert.equal(good.exit,0);
  assert.deepEqual(good.views.safety.checks.map(c=>c.status),["proved","proved","proved"]);
  for (const value of [-Number.MAX_SAFE_INTEGER,-1,0,1,Number.MAX_SAFE_INTEGER]) {
    const read=()=>v.v1({tag:"Done",value});
    if (value<0) assert.throws(read,ProtocolError);
    else assert.deepEqual(read(),{available:value,delay:value,chosen:value});
  }
});

const agreement=`module Agreement
version 1
type Row { active: Bool }
type Active = Row where self.active
states v1 { terminal Done(Bool) }
machine Agreement { init(on_call: Bool) => enter Done(on_call) }
view v1 -> Active { Done(flag) => Row { active: flag } }`;

test("a predicate on a complete record cannot disappear behind a valid Boolean field",async t=>{
  const {report,result,file,bindings:{agreementViews:v}}=await setup(t,agreement);
  assert.equal(report.sites.length,1);
  assert.equal(report.sites[0].kind,"validator");
  assert.equal(report.sites[0].status,"open");
  const failure=await viewReplay(gamma,file,result);
  assert.equal(failure.status,"failed");
  assert.equal(failure.firstFailure.name,"RefinementError");
  assert.deepEqual(failure.firstFailure.trace.map(s=>s.init),[{onCall:false}]);
  assert.throws(()=>v.v1({tag:"Done",value:false}),RefinementError);
  assert.deepEqual(v.v1({tag:"Done",value:true}),{active:true});

  const fixed=await setup(t,agreement.replace("enter Done(on_call)","enter Done(true)"));
  assert.equal(fixed.report.sites[0].status,"open");
  const safe=await viewReplay(gamma,fixed.file,fixed.result);
  assert.equal(safe.safety.checks[0].status,"proved");

  // Predicate calls are outside the direct field fragment.
  const opaque=await setup(t,agreement.replace("where self.active",
    "where enabled(self.active)\nfn enabled(flag: Bool) -> Bool { flag }"));
  assert.equal(opaque.report.sites[0].status,"unsupported");
  assert.throws(()=>opaque.bindings.agreementViews.v1({tag:"Done",value:false}),RefinementError);
});

test("each inherited predicate sees the final record, even inside a helper or an option",async t=>{
  const {report,bindings:{bookingsMachine:m,bookingsViews:v}}=await setup(t,`module Bookings
version 1
type Row { on_call: Bool, low: Int, high: Int }
type Selected = Row where self.on_call
type Ordered = Selected where self.low <= self.high
type Published = Ordered
type Box { candidate: Option<Published> }
type Headcount { active: Bool, count: Nat }
type Staffed = Headcount where self.active
fn read(x: Published) -> Bool { true }
fn accept(x: Row) -> Published { x }
states v1 { terminal Done(Row) }
machine Bookings { init(r: Row) => enter Done(r) }
view v1 -> Published { Done(r) => r }
view v2 -> Published { Done(r) => r with { on_call: true } }
view v3 -> Box { Done(r) => Box { candidate: if r.on_call { Some(r) } else { None } } }
view v4 -> Published { Done(r) => r with { on_call: true, high: r.low } }
view v5 -> Bool { Done(r) => read(r) }
view v6 -> Published { Done(r) => accept(r) }
view v7 -> Option<Published> { Done(r) => if r.on_call && r.low <= r.high { Some(r) } else { None } }
view v8 -> Staffed { Done(r) => Headcount { active: true, count: r.low } }`);
  assert.deepEqual(report.sites.map(s=>s.status),["open","open","open","proved","open","open","proved","proved","open"]);
  assert.equal(report.sites.at(-1).label,"view v8.Done.count");
  const db=new SqliteGammaStore({dbPath:":memory:",bootId:"reader",nowMs:()=>0});
  t.after(()=>db.close());
  for (const onCall of [false,true]) for (const low of [-1,0,1]) for (const high of [-1,0,1]) {
    const r={onCall,low,high}, id=JSON.stringify(r);
    db.createInstance(m,id,{r});
    const state=db.getState(id).state;
    assert.equal(db.db.isTransaction,false);
    const check=(name,ok,expected)=>{
      if (ok) assert.deepEqual(v[name](state),expected);
      else assert.throws(()=>v[name](state),RefinementError);
    };
    const valid=onCall && low<=high, some={tag:"Some",value:r}, none={tag:"None"};
    check("v1",valid,r);
    check("v2",low<=high,{...r,onCall:true});
    check("v3",!onCall || low<=high,{candidate:onCall?some:none});
    check("v4",true,{...r,onCall:true,high:low});
    check("v5",valid,true);
    check("v6",valid,r);
    check("v7",true,valid?some:none);
    if (low<0) assert.throws(()=>v.v8(state),ProtocolError);
    else assert.deepEqual(v.v8(state),{active:true,count:low});
    assert.deepEqual(db.getState(id).state,{tag:"Done",value:r});
  }
});

test("only a guard on the saved flag protects a refined record after a reply",async t=>{
  const source=`module Agreement
version 1
type Row { active: Bool }
type Active = Row where self.active
external Meter { send readonly check(on_call: Bool, timeout: Duration) -> Known | TimedOut }
states v1 { Waiting terminal Done(Bool) }
machine Agreement(on_call: Bool, spare: Bool) uses Meter {
  init() => {
    send Meter.check(on_call, timeout: 1s)
    enter Waiting
  }
  state Waiting {
    on Meter.check::Known => enter Done(on_call)
    on Meter.check::TimedOut => enter Done(true)
  }
}
view v1 -> Active { Waiting => Row { active: true } Done(result) => Row { active: result } }
contract { enforce selected on Meter.check(v) => v }`;
  for (const target of ["on_call","spare","false"]) {
    const {file,result,bindings:{agreementMachine:m,agreementViews:v}}=await setup(t,
      source.replace("send Meter.check(on_call,", "send Meter.check("+target+","));
    const db=new SqliteGammaStore({dbPath:":memory:",bootId:"reader",nowMs:()=>0});
    t.after(()=>db.close());
    for (const onCall of [false,true]) for (const spare of [false,true]) {
      const id=JSON.stringify([onCall,spare]);
      const start=()=>db.createInstance(m,id,{onCall,spare});
      if (!(target==="on_call"?onCall:target==="spare" && spare)) {
        assert.throws(start,ContractError);
        assert.equal(db.getState(id),null);
        continue;
      }
      start();
      const [claim]=db.claimPendingOutbox(id,0,m.protocol.command);
      db.dispatchEvent(m,id,{kind:"Meter.check::Known",attemptId:claim.attemptId,claimGen:claim.claimGen});
      const read=()=>v.v1(db.getState(id).state);
      if (onCall) assert.deepEqual(read(),{active:true});
      else assert.throws(read,RefinementError);
    }
    const replay=await viewReplay(gamma,file,result,dirname(file));
    const [check]=replay.safety.checks;
    assert.equal(check.status,target==="on_call"?"proved":"open");
    if (target==="on_call") {
      assert.equal(check.proof.requiresStartGuards,true);
      const script=readFileSync(join(dirname(file),check.proof.file),"utf8");
      assert.equal(hash(script),check.proof.digest);
      assert.equal(solve(script),"sat\nunsat");
    } else if (target==="spare") {
      assert.equal(replay.status,"failed");
      assert.deepEqual(replay.firstFailure.trace[0].init,{onCall:false,spare:true});
    } else assert.equal(replay.firstFailure,undefined);
  }
});

test("only a committed record supplies its own whole-record predicates",async t=>{
  const {file,result,report,bindings:{processMachine:m,processViews:v}}=await setup(t,`module Process
version 1
type Row { active: Bool, count: Int }
type Active = Row where self.active
type Busy = Active where self.count > 0
states v1 { terminal Done(Busy) }
machine Process { init(flag: Bool, count: Int) => enter Done(Row { active:flag, count:count }) }
view v1 -> Busy { Done(r) => r }
view v2 -> Int { Done(r) => 30 / r.count }
view v3 -> Active { Done(r) => r with { active:!r.active } }`);
  assert.deepEqual(report.sites.map(s=>s.status),["open","open","open"]);
  const db=new SqliteGammaStore({dbPath:":memory:",bootId:"reader",nowMs:()=>0});
  t.after(()=>db.close());
  for (const flag of [false,true]) for (const count of [-1,0,1,2]) {
    const id=JSON.stringify([flag,count]);
    const create=()=>db.createInstance(m,id,{flag,count});
    if (!flag || count<1) {
      assert.throws(create,RefinementError);
      assert.equal(db.getState(id),null);
      continue;
    }
    create();
    const saved=db.getState(id).state;
    assert.deepEqual(v.v1(saved),{active:flag,count});
    assert.equal(v.v2(saved),30/count);
    assert.throws(()=>v.v3(saved),RefinementError);
  }
  const plan=inductionPlan(gamma,file);
  const statuses=()=>viewSafety(plan,viewSites(plan,report.sites)).checks.map(c=>c.status);
  assert.deepEqual(statuses(),["proved","proved","open"]);
  for (const h of plan.snapshots.handlers) h.committed="true";
  assert.deepEqual(statuses(),["open","open","open"]);
  const replay=await viewReplay(gamma,file,result);
  assert.equal(replay.firstFailure.view,"v3");
  assert.equal(replay.firstFailure.state.value.active,true);
  assert.ok(replay.firstFailure.state.value.count>0);
});
