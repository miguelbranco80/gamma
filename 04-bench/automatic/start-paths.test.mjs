import assert from "node:assert/strict";
import {readFileSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {test} from "node:test";
import {SqliteGammaStore} from "@gamma/runtime";
import {crosscheck} from "../../compiler/bin/model/crosscheck.mjs";
import {inductionPlan} from "../../compiler/bin/model/induction.mjs";
import {compile} from "../../compiler/bin/model/load.mjs";
import {startRules} from "../../compiler/bin/model/start-replay.mjs";
import {invoke} from "./bare.mjs";
import {fixture,gamma} from "./choice-cases.mjs";

function verify(dir,file) {
  const cli=invoke(dir,gamma,["verify",file,"--automatic","--out","tlc"]);
  assert.equal(cli.status,0,cli.stderr+cli.stdout);
  return join(dir,"tlc");
}

test("a reachable TimedOut need not be an initial TimedOut",async t=>{
  const scheduler=readFileSync(join(import.meta.dirname,"../exp1-scheduler/scheduler.gamma"),"utf8");
  const {dir,file}=fixture(t,scheduler);
  const cli=invoke(dir,gamma,["review",file,"--out","result"]);
  assert.equal(cli.status,0,cli.stderr+cli.stdout);
  const {evidence:e}=JSON.parse(readFileSync(join(dir,"result/report.json")));
  const {eventRules,startRules,currentExecutions:after}=e;
  const check=(graph,samples)=>crosscheck(gamma,file,graph,undefined,structuredClone(e.currentInduction),
    undefined,undefined,structuredClone(e.currentAnswers),undefined,samples);
  const before=await check(join(dir,"result/current"),eventRules);
  for (const r of [before,after]) assert.equal(r.status,"sampled",r.error);
  assert.deepEqual(before.terminalCoverage.reached,["Cancelled","Completed","TimedOut"]);
  assert.deepEqual(after.terminalCoverage,before.terminalCoverage);
  const a=before.explored,b=after.explored;
  assert.deepEqual(b.eventPaths,a.eventPaths);
  assert.deepEqual(b.replyPaths,a.replyPaths);
  assert.deepEqual(b.combinations,a.combinations);
  assert.deepEqual(b.startPaths,{available:2,completed:2,attempts:2,decisions:2,skipped:0,
    additionalEndings:[],additionalInitialStates:["TimedOut"],additionalInitialVertices:1});
  assert.equal(a.possibleInitialVertices,1);
  assert.equal(b.possibleInitialVertices,2);
  assert.equal(b.possibleVertices,a.possibleVertices);
  assert.equal(b.possibleEdges,a.possibleEdges);
  assert.match(cli.stdout,/This also matched TimedOut as an initial state/);

  const zero=await crosscheck(gamma,file,join(dir,"result/current"),{...after.bounds,depth:0,limit:1,elapsedMs:0},
    undefined,undefined,undefined,undefined,undefined,{startRules});
  assert.equal(zero.status,"sampled",zero.error);
  assert.equal(zero.explored.startPaths.completed,1);
  assert.equal(zero.explored.startPaths.skipped,1);
  assert.deepEqual(zero.explored.startPaths.additionalInitialStates,[]);
  assert.deepEqual(zero.terminalCoverage.reached,[]);

  // Change only the startup destination in a second genuine TLC graph.
  // Both later paths to TimedOut remain. Run the original generated code.
  const other=join(dir,"other.gamma");
  writeFileSync(other,scheduler.replace('enter TimedOut("window_out_of_range")',"enter Cancelled"));
  const wrong=verify(dir,other);
  const missed=await check(wrong,eventRules);
  assert.equal(missed.status,"sampled",missed.error);
  assert.deepEqual(missed.terminalCoverage,before.terminalCoverage);
  const detected=await check(wrong,{eventRules,startRules});
  assert.equal(detected.status,"disagreement",detected.error);
  const d=detected.disagreement;
  assert.ok(d.replayed && d.taken.start);
  assert.equal(d.taken.state,"TimedOut");
  assert.deepEqual(d.trace,[startRules.examples.find(x=>x.state.tag==="TimedOut").input]);
  const [{init,atMs}]=d.trace;
  assert.ok(atMs>0 && atMs>Number.MAX_SAFE_INTEGER-(init.safeWindowMs.value??3600000));
  for (const [entry,expected] of [[file,"TimedOut"],[other,"Cancelled"]]) {
    const {bindings}=await compile(gamma,entry);
    const db=new SqliteGammaStore({dbPath:":memory:",bootId:"scheduler",nowMs:()=>atMs});
    try {
      db.createInstance(bindings.taskSchedulerMachine,"task",init);
      assert.equal(db.getState("task").state.tag,expected);
      assert.equal(db.db.prepare("SELECT COUNT(*) n FROM outbox").get().n,0);
      assert.equal(db.db.prepare("SELECT COUNT(*) n FROM timers").get().n,0);
    } finally { db.close(); }
  }
});

async function sample(t,source) {
  const {dir,file}=fixture(t,source), archive=verify(dir,file);
  const evidence=await startRules(gamma,file,inductionPlan(gamma,file).digest);
  assert.equal(evidence.status,"proved",evidence.error);
  const {bounds}=await crosscheck(gamma,file,archive);
  const run=(extra,startRules=evidence)=>crosscheck(gamma,file,archive,{...bounds,depth:0,limit:1,...extra},
    undefined,undefined,undefined,undefined,undefined,{startRules});
  return {evidence,run};
}

test("distinct initial vertices may share a tag without adding an edge or a continuation",async t=>{
  const {run}=await sample(t,`module Bit
version 1
event { Go }
states v1 { Open(Bool) terminal Won terminal Lost }
machine Bit(flag: Bool) {
  init() => if flag { enter Open(true) } else { enter Open(false) }
  state Open(saved) { on Go => if saved { enter Won } else { enter Lost } }
}`);
  const r=await run({eventSteps:0,replySteps:0});
  assert.equal(r.status,"sampled",r.error);
  const e=r.explored;
  assert.equal(e.tried,3);
  assert.equal(e.possibleVertices,2);
  assert.equal(e.possibleInitialVertices,2);
  assert.equal(e.possibleEdges,0);
  assert.equal(e.startPaths.additionalInitialVertices,1);
  assert.deepEqual(e.startPaths.additionalInitialStates,[]);
  assert.deepEqual(r.terminalCoverage.reached,[]);
  const one=(await run({startSteps:1})).explored.startPaths;
  assert.equal(one.completed,1);
  assert.equal(one.skipped,1);
  const off=(await run({startSteps:0})).explored;
  assert.equal(off.possibleInitialVertices,1);
  assert.equal(off.startPaths.skipped,2);
  assert.equal(off.startPaths.attempts,0);
});

test("two different creates can match a single projected vertex, and stale evidence earns no match",async t=>{
  const {run,evidence}=await sample(t,`module Both
version 1
states v1 { terminal Done(Int) }
machine Both(n: Int) {
  init() => if n>0 { enter Done(1) } else { enter Done(2) }
}`);
  const r=await run();
  assert.equal(r.status,"sampled",r.error);
  assert.equal(r.explored.possibleInitialVertices,1);
  assert.equal(r.explored.startPaths.completed,2);
  assert.equal(r.explored.startPaths.additionalInitialVertices,0);
  const open=await run({},{...evidence,status:"open"});
  assert.equal(open.explored.startPaths,undefined);
  for (const alter of [x=>x.digest="stale",x=>x.examples.pop(),x=>x.examples[0].state.value=10,
    x=>x.examples[0].input.atMs++,x=>x.examples[0].requests.push({kind:"Unexpected"})]) {
    const changed=structuredClone(evidence);
    alter(changed);
    const refused=await run({},changed);
    assert.equal(refused.status,"unverified");
    assert.match(refused.error,/start evidence/);
  }
});
