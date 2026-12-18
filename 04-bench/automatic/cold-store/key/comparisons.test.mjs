import assert from "node:assert/strict";
import test from "node:test";
import {enforcedProgram} from "../../../../compiler/bin/model/compare-rules.mjs";
import {corrections} from "../../../../compiler/bin/model/correction-history.mjs";
import {auditCorrection} from "../../../../compiler/bin/model/correction-observations.mjs";
import {proveCorrection} from "../../../../compiler/bin/model/correction-proof.mjs";
import {comparisonRuns,correctionRuns} from "../../../../compiler/bin/model/correction-runs.mjs";
import {inductionPlan} from "../../../../compiler/bin/model/induction.mjs";
import {fixture,gamma} from "../../choice-cases.mjs";
import {variants} from "../variants.mjs";
import {broken,failures,names} from "./casebook.mjs";

async function examples(t,source) {
  const {file}=fixture(t,source),p=await enforcedProgram(gamma,file);
  const plan=inductionPlan(gamma,file,p.info.digest),[topic]=corrections(plan,p);
  const {claim}=proveCorrection(plan,p,topic,topic.choices[0]);
  const fresh=await enforcedProgram(gamma,file,p);
  const stats={paths:0,assignments:0,stores:0};
  const [first]=await correctionRuns(plan,fresh,claim,stats);
  const rest=await comparisonRuns(plan,fresh,claim,first,stats);
  return {claim,trials:[first,...rest],stats};
}

function record({calls,commits,requests}) {
  const [first,...steps]=commits,room=steps.pop();
  const {ticket,requested}=first.input.init;
  assert.deepEqual(calls.map(c=>[c.kind,c.payload.ticket]),[["Depot.space",ticket]]);
  const changes=steps.map(c=>{
    assert.equal(c.input.event.kind,"Revise");
    assert.deepEqual(c.attempts,[{attemptId:1,status:"Dispatched"}]);
    return c.input.event.payload.crates;
  });
  const {kind,attemptId,payload:free}=room.input.event;
  assert.deepEqual([kind,attemptId],["Depot.space::Room",1]);
  assert.deepEqual(room.decisions[0].queued,[2]);
  assert.deepEqual(requests.map(r=>[r.kind,r.status,r.payload.ticket]),
    [["Depot.space","Settled",ticket],["Haulier.collect","Pending",ticket]]);
  return {start:requested,changes,latest:changes.at(-1),free,sent:requests[1].payload.crates};
}

for (const name of names) test("compare actual queue entries · "+name,async t=>{
  const {claim,trials}=await examples(t,variants[name]);
  const data=trials.map(record);
  assert.deepEqual(new Set(data.flatMap(d=>broken(d.latest,d.free,d.sent))),new Set(failures[name]));
  assert.deepEqual(new Set(data.map(d=>Math.sign(d.latest-d.free))),new Set([-1,0,1]));
  for (const x of trials.slice(1,3)) {
    assert.deepEqual(x.commits.slice(0,-1),trials[0].commits.slice(0,-1));
    assert.deepEqual(x.calls,trials[0].calls);
  }
  if (name==="g") assert.ok(data.some(d=>d.changes.at(-2)>d.latest && d.sent>d.latest && d.sent!==d.free));
  if (name==="c") {
    const tie=trials.find(t=>record(t).free===record(t).latest);
    const {sent,latest}=record(tie);
    assert.equal(sent,latest-1);
    const changed=structuredClone(claim);
    changed.rows[0].relations[0].oneOf=true;
    assert.throws(()=>auditCorrection(changed,tie),/contradicts a correction comparison/);
  }
});

test("a rare exact fit needs new corrections and a new offer",async t=>{
  const source=variants.c.replace("wanted > 1","wanted == 71");
  const {trials,stats}=await examples(t,source);
  assert.ok(stats.assignments>1);
  assert.ok(trials.map(record).some(d=>d.latest===71 && d.free===71 && d.sent===70));
});

test("an enforced reply constraint can block the only failing fit",async t=>{
  const source=variants.c.replace("wanted > 1","wanted == 71")+
    "\ncontract { enforce admit on Depot.space::Room(t,n) => n != 71 }";
  const {trials}=await examples(t,source);
  assert.ok(trials.length>=3);
  for (const {latest,free,sent} of trials.map(record)) {
    assert.notEqual(free,71);
    assert.equal(sent,Math.min(latest,free));
  }
});
