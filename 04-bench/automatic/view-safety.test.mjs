import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { ArithmeticError, SqliteGammaStore } from "../../runtime/src/index.ts";
import { compile,hash } from "../../compiler/bin/model/load.mjs";
import { inductionPlan, sourceFacts } from "../../compiler/bin/model/induction.mjs";
import { viewReplay } from "../../compiler/bin/model/view-replay.mjs";
import { viewSafety,viewSites } from "../../compiler/bin/model/view-safety.mjs";
import { invoke } from "./bare.mjs";

const gamma=resolve(import.meta.dirname,"../../compiler/bin/gamma");
const desk=`module Read
version 1
type Index = Int where self >= 0 && self <= 3
event { Revise(Index) Finish }
states v1 { Active(Int) terminal Done }
machine Read(initial: Index) {
  init() => enter Active(initial * 3)
  state Active(value) {
    on Revise(x) => stay Active(x * 3 + 1)
    on Finish => enter Done
  }
}
view v1 -> Int { Active(x) => 100 / (x - 2) Done => 0 }
`;

function fixture(t,target) {
  const dir=mkdtempSync(join(tmpdir(),"gamma-readable-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,"main.gamma");
  writeFileSync(file,desk.replace("x - 2","x - "+target));
  const proof=sourceFacts(gamma,file);
  assert.equal(proof.status,"proved",proof.error);
  assert.equal(proof.snapshotEvaluation.counts.open,1);
  return {file,dir,proof};
}

test("all four initial values and all sixteen revisions for each of twelve public calculations",async t=>{
  const totals={proved:0,failed:0};
  for (let target=0;target<12;target++) {
    const {file,dir,proof}=fixture(t,target);
    const {bindings:{readMachine:m,readViews:v}}=await compile(gamma,file);
    let starts=0,revisions=0;
    const db=new SqliteGammaStore({dbPath:":memory:",bootId:"other",nowMs:()=>0});
    function read(id,integer) {
      const {state}=db.getState(id);
      assert.equal(state.value,integer);
      if (integer===target) assert.throws(()=>v.v1(state),ArithmeticError);
      else assert.equal(v.v1(state),Math.trunc(100/(integer-target)));
      return Number(integer===target);
    }
    try {
      for (let i=0;i<4;i++) {
        db.createInstance(m,"init-"+i,{initial:i});
        starts+=read("init-"+i,3*i);
        for (let j=0;j<4;j++) {
          const id=i+"-"+j;
          db.createInstance(m,id,{initial:i});
          db.dispatchEvent(m,id,{kind:"Revise",payload:j});
          revisions+=read(id,3*j+1);
        }
      }
    } finally { db.close(); }
    const result=await viewReplay(gamma,file,proof,dir);
    const [check]=result.safety.checks;
    assert.equal(check.paths,2);
    if (starts+revisions) {
      totals.failed++;
      assert.equal(check.status,"open");
      assert.equal(result.status,"failed",target+" "+result.error);
      assert.equal(result.firstFailure.state.value,target);
      assert.equal(result.firstFailure.trace.length,starts?1:2);
    } else {
      totals.proved++;
      assert.equal(check.status,"proved",check.reason);
      assert.equal(result.firstFailure,undefined);
      const cert=join(dir,check.proof.file);
      assert.equal(hash(readFileSync(cert)),check.proof.digest);
      assert.equal(execFileSync("z3",[cert],{encoding:"utf8"}).trim(),"sat\nunsat");
    }
  }
  assert.deepEqual(totals,{proved:4,failed:8});
});

test("forgetting one incoming value cannot strengthen the claim",t=>{
  const {file,proof}=fixture(t,2);
  const plan=inductionPlan(gamma,file,proof.digest);
  const targets=proof.snapshotEvaluation.sites;
  const [site]=viewSites(plan,targets);
  assert.equal(viewSafety(plan,[site]).checks[0].status,"proved");
  const revision=site.routes.find(x=>x.h.event==="Revise");
  delete revision.r.updates.saved;
  assert.equal(viewSafety(plan,[site]).checks[0].status,"open");
  assert.throws(()=>viewSites(plan,[{...targets[0],line:-1}]),/Inconsistent/);
});

test("the CLI distinguishes all stored values from those written on fresh starts",t=>{
  const {dir}=fixture(t,2);
  const r=invoke(dir,gamma,["review","main.gamma","--out","report"]);
  assert.equal(r.status,0,r.stdout.slice(0,400));
  assert.match(r.stdout,/calculation is safe.*fresh start/);
  assert.match(r.stdout,/Safety unresolved for arbitrary stored values/);
});
