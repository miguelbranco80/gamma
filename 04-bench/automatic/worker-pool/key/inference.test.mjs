import assert from "node:assert/strict";
import test from "node:test";
import {enforcedProgram} from "../../../../compiler/bin/model/compare-rules.mjs";
import {corrections,track} from "../../../../compiler/bin/model/correction-history.mjs";
import {proveCorrection} from "../../../../compiler/bin/model/correction-proof.mjs";
import {auditCorrection} from "../../../../compiler/bin/model/correction-observations.mjs";
import {comparisonRuns,correctionRuns} from "../../../../compiler/bin/model/correction-runs.mjs";
import {inductionPlan,inductRelations} from "../../../../compiler/bin/model/induction.mjs";
import {solve} from "../../../../compiler/bin/model/source-prefix.mjs";
import {fixture,gamma} from "../../choice-cases.mjs";
import {programs} from "../variants.mjs";

async function evidence(t,source) {
  const {file}=fixture(t,source),p=await enforcedProgram(gamma,file);
  const plan=inductionPlan(gamma,file,p.info.digest);
  const [topic]=corrections(plan,p),[choice]=topic.choices;
  const {claim,script,proof}=proveCorrection(plan,p,topic,choice);
  assert.deepEqual(solve(script,{bytes:8<<20}).split("\n"),proof.expected);
  const [queue]=claim.rows;
  const [relation]=queue.relations;
  return {file,plan,p,claim,topic,choice,queue,relation};
}

test("ignoring zero leaves a bound after arbitrary revisions. Ignoring one can break it",async t=>{
  for (const skip of [0,1,511]) {
    const source=programs.b4.replace("workers == 0","workers == "+skip);
    const {plan,topic,choice,relation}=await evidence(t,source);
    const m=track(plan,topic,choice);
    inductRelations(m);
    const facts=m.states.get("Counting").facts;
    assert.equal(facts.some(x=>x.a==="currentNumber" && x.op==="<=" && x.b==="saved"),skip===0);
    assert.equal(relation.atLeastLatest,skip===0);
    assert.equal(relation.atLeastReply,true);
    assert.equal(relation.oneOf,false);
  }
});

test("probe one above the command even when the correction was smaller",async t=>{
  for (const name of ["base","b2","b3"]) {
    const {plan,file,p,claim}=await evidence(t,programs[name]);
    const fresh=await enforcedProgram(gamma,file,p);
    const [first,...replies]=await correctionRuns(plan,fresh,claim,{paths:0,assignments:0,stores:0});
    const command=first.requests[1].payload.workers;
    assert.equal(command,4);
    const values=[];
    for (const {calls,commits} of replies) {
      assert.deepEqual(commits.slice(0,-1),first.commits);
      assert.equal(calls[1].payload.workers,command);
      const last=commits.at(-1),n=last.input.event.payload;
      assert.equal(last.input.event.kind,"Controller.resize::Accepted");
      assert.equal(last.views.v1,(name==="b2"?n>=command:n===command)?"Recorded":"Check");
      values.push(n);
    }
    assert.deepEqual(values.sort(),[1,2,3,4,5]);
  }
});

test("a quiet reply outside the neighboring values still needs an actual commit",async t=>{
  for (const blocked of [false,true]) {
    const code=programs.b1.replace("wanted == occupied","occupied == 511")+
      (blocked?"\ncontract { enforce allow on Controller.occupancy::Busy(p,n) => n != 511 }":"");
    const {plan,file,p,claim}=await evidence(t,code);
    const fresh=await enforcedProgram(gamma,file,p),stats={paths:0,assignments:0,stores:0};
    const [sent]=await correctionRuns(plan,fresh,claim,stats);
    const extras=await comparisonRuns(plan,fresh,claim,sent,stats);
    const quiet=extras.filter(t=>!t.requests.some(x=>x.kind==="Controller.resize"));
    assert.equal(quiet.length,blocked?0:1);
    if (blocked) continue;
    const [tied]=quiet;
    const last=tied.commits.at(-1);
    assert.equal(last.input.event.payload,511);
    assert.equal(last.views.v1,"Recorded");
    assert.deepEqual(last.decisions[0].queued,[]);
    assert.deepEqual(last.attempts,[{attemptId:1,status:"Settled"}]);
    assert.deepEqual(auditCorrection(claim,tied),tied.observed);
    for (const change of [
      c=>c.decisions[0].queued.push(2), c=>c.decisions[0].ignored=true,
      c=>c.attempts[0].status="Dispatched"
    ]) {
      const copy=structuredClone(tied);
      change(copy.commits.at(-1));
      assert.throws(()=>auditCorrection(claim,copy));
    }
  }
});
