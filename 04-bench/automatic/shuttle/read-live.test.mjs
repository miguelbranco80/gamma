import assert from "node:assert/strict";
import test from "node:test";
import {enforcedProgram} from "../../../compiler/bin/model/compare-rules.mjs";
import {corrections} from "../../../compiler/bin/model/correction-history.mjs";
import {auditCorrection} from "../../../compiler/bin/model/correction-observations.mjs";
import {proveCorrection} from "../../../compiler/bin/model/correction-proof.mjs";
import {correctionRuns} from "../../../compiler/bin/model/correction-runs.mjs";
import {inductionPlan} from "../../../compiler/bin/model/induction.mjs";
import {RequestMismatch} from "../../../compiler/bin/model/replay-commands.mjs";
import {fixture,gamma} from "../choice-cases.mjs";
import {versions} from "./edits.mjs";

async function setup(t,source,filter=false) {
  const {file}=fixture(t,source),p=await enforcedProgram(gamma,file);
  const plan=inductionPlan(gamma,file,p.info.digest);
  const [topic]=corrections(plan,p);
  const {claim}=proveCorrection(plan,p,topic,topic.choices.find(c=>!!c.key===filter));
  const stats={paths:0,assignments:0,stores:0};
  const trials=await correctionRuns(plan,await enforcedProgram(gamma,file,p),claim,stats);
  return {claim,trials,stats};
}

for (const [name,source] of Object.entries(versions)) test("two corrections under a live claim · "+name,async t=>{
  const {claim,trials,stats}=await setup(t,source);
  assert.equal(stats.stores,name==="capacity"?6:5);
  const [prefix,...receipts]=trials;
  const expected=name==="capacity"?4:name==="original"?1:3;
  for (const trial of trials) {
    const o=auditCorrection(claim,trial);
    assert.deepEqual(o,trial.observed);
    assert.equal(o.start,1);
    assert.deepEqual(o.revisions,[2,3]);
    assert.deepEqual(o.offered,{"input.asked":name==="newEcho"?3:1,"input.seats":4});
    assert.equal(o.sent,expected);
    assert.equal(trial.requests[0].payload.passengers,1);
    assert.equal(trial.requests[1].payload.passengers,expected);
    assert.equal(trial.calls[0].atMs,0);
    assert.deepEqual(trial.commits.slice(0,4),prefix.commits);
    for (const c of trial.commits.slice(1,3)) assert.deepEqual(c.attempts,[{attemptId:1,status:"Dispatched"}]);
  }
  assert.equal(prefix.requests[1].status,"Pending");
  const observed=receipts.map(({calls,commits,observed})=>{
    const n=observed.answer.values["input.passengers"];
    const view=commits.at(-1).views.v1;
    assert.equal(calls[1].payload.passengers,expected);
    assert.equal(view.message,(name==="partial"?n<=3:n===3)?"Ready":"Call depot");
    return n;
  });
  assert.deepEqual(observed.sort(),name==="capacity"?[1,2,3,4,5]:[1,2,3,4]);
  if (name!=="base") return;
  for (const mutate of [
    t=>t.commits[2].attempts[0].status="Pending",
    t=>t.commits[1].decisions[0].ignored=true,
    t=>t.commits[3].input.event.payload.seats=2,
    t=>t.commits.at(-1).input.event.payload.passengers=1,
    t=>t.commits.at(-1).input.event.attemptId=1,
    t=>t.calls[1].payload.passengers=2,
    t=>t.requests[0].claimGen=2,
    t=>t.calls[1].payload.passengers=t.requests[1].payload.passengers=4
  ]) {
    const copy=JSON.parse(JSON.stringify(receipts[0]));
    mutate(copy);
    assert.throws(()=>auditCorrection(claim,copy),RequestMismatch);
  }
});

test("sampling cannot amend a refused action or invent an available correction",async t=>{
  const guarded=versions.base+'\ncontract { enforce stop on Depot.book(t,b,n) => n == 47 }\n';
  assert.equal((await setup(t,guarded)).trials,undefined);
  const singleton=versions.base.replace("self <= 48","self <= 1");
  assert.equal((await setup(t,singleton)).trials,undefined);
});

test("a scoped update still has to match the same trip during replay",async t=>{
  const s=versions.base.replace("Correct { passengers","Correct { tour: String, passengers")
    .replace("stay Finding(c.passengers)","{ if c.tour == trip { stay Finding(c.passengers) } else { stay Finding(party) } }");
  const {claim,trials}=await setup(t,s,true);
  const row=structuredClone(trials[0]);
  assert.equal(row.observed.sent,3);
  row.commits[1].input.event.payload.tour+="x";
  assert.throws(()=>auditCorrection(claim,row),/matching correction/);
});
