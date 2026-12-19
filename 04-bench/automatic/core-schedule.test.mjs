import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "node:path";
import { structural,prepare,certify } from "../../compiler/bin/core/analysis.mjs";
import { finite } from "../../compiler/bin/core/finite.mjs";
import { schedule,describeState } from "../../compiler/bin/core/schedule.mjs";
import { response,validateCycle } from "../../compiler/bin/core/fair.mjs";
import { gamma } from "./choice-cases.mjs";

const dir = join(import.meta.dirname,"../exp4-payments");
const check = {id:"program/find_receipt"}, termination = {id:"termination"};

function follow(g,from,name,event) {
  const next = g.edges[from].find(e=>e.action === name && (!event || describeState(g,e.to).event === event));
  assert.ok(next,JSON.stringify({from:describeState(g,from),name,event}));
  return next.to;
}

test("a cut after claiming and before handoff yields uncertainty, then a fair polling loop",async()=>{
  const u = structural(gamma,join(dir,"writer.gamma"));
  prepare(u,structural(gamma,join(dir,"payout-v2.gamma")));
  certify(u);
  const {table} = await finite(u);
  const g = schedule(table);
  assert.equal(g.starts.size,2);
  const [write,watch] = ["Storage.write","Storage.watch"].map(op=>g.operations.indexOf(op)+1);
  const first = [...g.starts].find(i=>describeState(g,i).tickets === 2);
  const steps = [first], actions = [];
  function doStep(name,event) {
    const next = follow(g,steps.at(-1),name,event);
    actions.push(name);
    steps.push(next);
    return describeState(g,next);
  }
  doStep("Claim");
  const down = doStep("Crash");
  assert.equal(down.calls["Storage.write"],"abandoned");
  doStep("Reopen");
  const state = doStep(`Settle(${write})`,"Storage.write::UncertainCrash");
  assert.equal(state.state,"Watching");
  assert.equal(state.tickets,2);
  doStep("Claim");
  doStep("Crash");
  doStep("Reopen");
  const reset = doStep(`Reclaim(${watch})`);
  assert.equal(reset.calls["Storage.watch"],"pending");
  const loop = steps.length;
  doStep("Claim");
  doStep(`Handoff(${watch})`);
  doStep(`Settle(${watch})`,"Storage.watch::TimedOut");
  actions.push("Claim");
  assert.equal(response(g,check).counterexample,false);
  assert.equal(response(g,termination).counterexample,true);
  validateCycle(g,termination,steps,loop,actions);
  assert.throws(()=>validateCycle(g,check,steps,loop,actions),/unanswered/);
  assert.throws(()=>validateCycle(g,termination,[first],0,["Next"]),/Unfair/);
});

test("fairness concerns a continuously enabled class, not one chosen result",()=>{
  // A service can select pending or success forever. A blocked clock
  // that is enabled at only one point in the cycle gets no strong fairness.
  const g = {
    starts:new Set([0]), cells:[{terminal:false},{terminal:true}],
    states:[0,0,1].map(pc=>({pc,online:true})),
    edges:[
      [{action:"Claim",to:1},{action:"Tick",to:2}],
      [{action:"Settle(1)",to:0},{action:"Settle(1)",to:2}],
      []
    ]
  };
  for (const [i,edges] of g.edges.entries()) edges.push({action:"Next",to:i});
  assert.ok(response(g,termination).counterexample);
  validateCycle(g,termination,[0,1],0,["Claim","Settle(1)"]);
  g.edges[1].push({action:"Tick",to:2});
  assert.ok(!response(g,termination).counterexample);
  assert.throws(()=>validateCycle(g,termination,[0,1],0,["Claim","Settle(1)"]),/Unfair/);
});
