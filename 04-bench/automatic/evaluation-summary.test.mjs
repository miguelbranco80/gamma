import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {join} from "node:path";
import test from "node:test";
import {evaluationSummary} from "../../compiler/bin/model/evaluation-summary.mjs";
import {expressionReplay} from "../../compiler/bin/model/expression-replay.mjs";
import {induct,inductionPlan,sourceFacts} from "../../compiler/bin/model/induction.mjs";
import {fixture,gamma,rerunProof} from "./choice-cases.mjs";

const reading=`module Read
version 1
external Sensor { send readonly read(timeout: Duration) -> Reading(Int) | TimedOut }
states v1 { Waiting terminal Done(Int) }
machine Read uses Sensor {
  init() => { send Sensor.read(timeout: 3s) enter Waiting }
  state Waiting {
    on Sensor.read::Reading(n) => enter Done(42 / n)
    on Sensor.read::TimedOut => enter Done(0)
  }
}`;
const rule="\ncontract { enforce positive on Sensor.read::Reading(n) => n > 0 }";

async function inspect(t,source) {
  const {dir,file}=fixture(t,source);
  const plan=inductionPlan(gamma,file,undefined,{guardOut:dir});
  const facts=induct(plan,dir,{evaluationsOnly:true});
  const run=await expressionReplay(gamma,file,facts,dir);
  return {dir,file,facts,run,summary:evaluationSummary(facts,run)};
}

test("only an admitted failing response can defeat the bounded result",async t=>{
  const {facts,run,summary}=await inspect(t,reading);
  assert.equal(summary.status,"failed");
  assert.match(summary.summary,/Waiting on Sensor.read::Reading.*division by zero/);
  assert.equal(summary.failure.trace.at(-1).event.payload,0);
  assert.equal(evaluationSummary(facts).status,"incomplete");
  assert.equal(evaluationSummary(facts,{...run,program:{...run.program,ignoredEnforcements:1}}).status,"unavailable");
  assert.equal(evaluationSummary(facts,{...run,firstFailure:{...run.firstFailure,replayed:false}}).status,"unavailable");
});

test("a guarded proof has to name the site, build and earlier admission",async t=>{
  const {facts,run,summary,dir,file}=await inspect(t,reading+rule);
  assert.equal(summary.status,"proved",summary.summary);
  assert.equal(summary.counts.afterAdmission,1);
  assert.equal(evaluationSummary(facts).counts.open,1);
  assert.deepEqual(sourceFacts(gamma,file).evaluation.sites,facts.evaluation.sites);
  rerunProof(facts,dir,["sat","unsat"]);
  rerunProof(facts.evaluation,dir,["unsat"]);
  const {proof}=facts.evaluation;
  assert.ok(readFileSync(join(dir,proof.file),"utf8").includes("Listed checks SHA256 "+proof.inventory));
  rerunProof(run.afterAdmission,dir,run.afterAdmission.proof.expected);
  const modify=change=>{
    const r=structuredClone(run);
    change(r.afterAdmission);
    assert.equal(evaluationSummary(facts,r).status,"incomplete");
  };
  modify(a=>a.digest="0".repeat(64));
  modify(a=>a.checks[0].target.index++);
  modify(a=>a.proof.expected[1]="sat");
  assert.equal(evaluationSummary({...facts,assignments:{...facts.assignments,unlisted:1}},run).status,"incomplete");
  const fake=structuredClone(facts);
  fake.evaluation.sites.find(s=>s.status==="open").status="proved";
  assert.equal(evaluationSummary(fake).status,"unavailable");
});

test("clock limits, omitted evidence and an empty inventory give no unconditional pass",async t=>{
  const {facts,summary}=await inspect(t,reading.replace("42 / n","n")
    .replace("state Waiting {","state Waiting after 20s => Stop { on Stop => enter Done(1)"));
  assert.equal(summary.status,"incomplete");
  assert.equal(summary.counts.conditional,1);
  assert.equal(summary.first.marginMs,20000);
  assert.equal(evaluationSummary({...facts,evaluation:{...facts.evaluation,sites:[]}}).status,"empty");
  assert.equal(evaluationSummary({...facts,proof:undefined}).status,"unavailable");
  assert.equal(evaluationSummary({status:"unverified",error:"no z3"}).status,"unavailable");
});
