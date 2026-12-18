import assert from "node:assert/strict";
import {readFileSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import test from "node:test";
import {callerAmounts,checkedCallerAmounts} from "../../compiler/bin/model/caller-amounts.mjs";
import {auditPair} from "../../compiler/bin/model/caller-amount-runs.mjs";
import {eventRules} from "../../compiler/bin/model/event-replay.mjs";
import {sourceFacts} from "../../compiler/bin/model/induction.mjs";
import {RequestMismatch} from "../../compiler/bin/model/replay-commands.mjs";
import {fixture,gamma,rerunProof} from "./choice-cases.mjs";

const census=readFileSync(new URL("../field-trial/packet/baseline.gamma",import.meta.url),"utf8");
async function inspect(t,source) {
  const {file,dir}=fixture(t,source);
  const f=sourceFacts(gamma,file,dir);
  const e={currentInduction:f,eventRules:await eventRules(gamma,file,f.digest,undefined,{direct:true})};
  const r=e.callerAmounts=await callerAmounts(gamma,file,e,dir);
  assert.equal(r?.status,"analyzed",r?.error);
  const archive=JSON.parse(JSON.stringify(e));
  const [q,extra]=checkedCallerAmounts(archive,dir);
  assert.ok(q && !extra);
  rerunProof(q,dir,q.proof.expected);
  return {q,archive,dir};
}

test("renaming fields preserves the pair and a new submission can replace the old one",async t=>{
  const source=census.replaceAll("birds","weight").replaceAll("observer","scale").replaceAll("species","grade");
  const {q,archive,dir}=await inspect(t,source);
  const [r,more]=q.rows.filter(r=>r.min || r.max);
  assert.ok(r && !more);
  assert.equal(r.which,"previous");
  assert.deepEqual(r.key,{input:"input.grade",start:"start.grade"});
  assert.deepEqual(r.different,["input.scale"]);
  const {before,after}=q.runs;
  assert.deepEqual([before,after].map(x=>auditPair(q,x)),[0,1]);
  for (const run of [before,after]) {
    const inputs=run.inputs.slice(1).map(i=>i.event.payload);
    assert.equal(inputs[0].weight,0);
    assert.equal(inputs.at(-1).weight,1);
    assert.notEqual(inputs[0].scale,inputs.at(-1).scale);
    if (run===after) assert.deepEqual(inputs[1],{...inputs[0],weight:1});
  }
  const wrong=structuredClone(after);
  wrong.request.payload.entry.weight=0;
  assert.throws(()=>auditPair(q,wrong),RequestMismatch);
  for (const change of [
    x=>x.currentExecutions={status:"sampled",program:{digest:x.currentInduction.digest,ignoredEnforcements:1}},
    x=>x.currentInduction.guards.checked--,
    x=>x.currentInduction.assignments.open++,
    x=>x.eventRules.rows=[],
    x=>x.callerAmounts.checks[0].rows.find(r=>r.min).which="first",
    x=>x.callerAmounts.checks[0].runs.after.inputs[2].event.payload.scale="someone",
    x=>x.callerAmounts.checks[0].proof.expected.pop()
  ]) {
    const bad=structuredClone(archive);
    change(bad);
    assert.deepEqual(checkedCallerAmounts(bad,dir),[]);
  }
  for (const name of ["source-guards.smt2","source-assignments.smt2",q.proof.file]) {
    const file=join(dir,name),bytes=readFileSync(file);
    writeFileSync(file,"(check-sat)");
    assert.deepEqual(checkedCallerAmounts(archive,dir),[]);
    writeFileSync(file,bytes);
  }
  assert.equal(checkedCallerAmounts(archive,dir).length,1);
});

test("changing one ignored-species branch can change which two counts matter",async t=>{
  const {q}=await inspect(t,census.replace("stay Waiting(first)","stay Waiting(first with { birds: c.birds })"));
  const selected=q.rows.filter(r=>r.min || r.max);
  assert.equal(selected.length,1);
  assert.equal(selected[0].key,null);
  assert.equal(selected[0].which,"previous");
  assert.deepEqual(selected[0].different,[]);
});
