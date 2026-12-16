import assert from "node:assert/strict";
import { test } from "node:test";
import { committedExamples, examples } from "./witness-evidence.mjs";

const policy = { file:"orders.policy", paths:{Reach_again:["Remote.put::UncertainCrash","Retry"]} };
const digest = "ab".repeat(32);
const trace = [
  {phase:"Init",event:"init",state:"Open",atMs:0,input:{init:{order:"A"}}},
  {phase:"Step",event:"Remote.put::UncertainCrash",state:"Waiting",atMs:1,
    input:{event:{kind:"Remote.put::UncertainCrash",attemptId:1,claimGen:1}}},
  {phase:"Step",event:"Retry",state:"Open",atMs:301,input:{event:{kind:"Retry",timerId:3,payload:{at:301}}}},
];
const view = "pending";
const execution = {
  status:"replayed",digest,
  inputs:structuredClone(trace.map(t=>({atMs:t.atMs,...t.input}))),
  observed:{state:"Open",views:{v1:view},pending:["Remote.put"],sent:["Remote.put","Remote.put"],trace},
  proof:{holds:true,atoms:[{term:["pending","Remote.put"],observed:true,holds:true}]},
  rows:[{id:1,kind:"Remote.put",status:"Settled",generation:1},{id:2,kind:"Remote.put",status:"Pending",generation:0}],
  reboots:[{attemptId:1,kind:"Remote.put",atMs:1,boot:1}],
};
const witness = { name:"Reach_again",file:policy.file,status:"reached",exampleRequired:true,sourceCheck:{digest},
  trace:trace.map(({event,state})=>({event,state,views:{v1:view}})),execution };

test("archived example agrees with the actual deliveries, requests and projected endpoint",()=>{
  assert.deepEqual(examples(policy),["Example_again"]);
  const check = w=>committedExamples(policy,{witnesses:[w]});
  assert.ok(check(witness));
  assert.ok(!committedExamples(policy,{witnesses:[]}));
  for (const change of [
    w=>delete w.exampleRequired, w=>w.file="order.gamma", w=>w.name="Reach_another",
    w=>delete w.execution, w=>w.execution.status="unreplayed", w=>w.execution.proof.holds=false,
    w=>w.sourceCheck.digest="00".repeat(32), w=>w.execution.proof.atoms.pop(),
    w=>w.execution.inputs[2].event.timerId=1, w=>w.execution.reboots[0].attemptId=2,
    w=>w.execution.observed.trace[1].input.event.claimGen=2, w=>w.execution.reboots=[],
    w=>w.execution.rows[0].generation=2, w=>w.execution.rows.pop(),
    w=>w.execution.rows[1].id=1, w=>w.execution.rows[1].status="Cancelled",
    w=>w.execution.observed.views.v1="closed", w=>w.execution.observed.sent.pop(),
    w=>w.trace[1].state="Elsewhere", w=>w.execution.observed.trace.reverse(),
  ]) {
    const edited=structuredClone(witness);
    change(edited);
    assert.ok(!check(edited),String(change));
  }
  const other=structuredClone(witness);
  other.trace[1].state="Elsewhere";
  other.execution.status="other-execution";
  assert.ok(check(other));
  other.execution.inputs[2].event.timerId=1;
  assert.ok(!check(other));
});
