import assert from "node:assert/strict";
import { constants } from "node:buffer";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { ArithmeticError, ProtocolError, RefinementError } from "../../runtime/src/index.ts";
import { compile, hash } from "../../compiler/bin/model/load.mjs";
import { sourceFacts } from "../../compiler/bin/model/induction.mjs";
import { printInduction } from "../../compiler/bin/model/induction-text.mjs";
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

test("a predicate on a complete record cannot disappear behind a valid Boolean field",async t=>{
  const {report,bindings:{agreementViews:v}}=await setup(t,`module Agreement
version 1
type Row { active: Bool }
type Active = Row where self.active
states v1 { terminal Done(Bool) }
machine Agreement { init(on_call: Bool) => enter Done(on_call) }
view v1 -> Active { Done(flag) => Row { active: flag } }`);
  assert.equal(report.sites.length,1);
  assert.equal(report.sites[0].kind,"validator");
  assert.equal(report.sites[0].status,"unsupported");
  assert.throws(()=>v.v1({tag:"Done",value:false}),RefinementError);
  assert.deepEqual(v.v1({tag:"Done",value:true}),{active:true});
});
