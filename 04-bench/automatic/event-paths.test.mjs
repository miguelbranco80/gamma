import assert from "node:assert/strict";
import {readFileSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {test} from "node:test";
import {createRunner,SqliteGammaStore} from "@gamma/runtime";
import {crosscheck} from "../../compiler/bin/model/crosscheck.mjs";
import {eventRules} from "../../compiler/bin/model/event-replay.mjs";
import {inductionPlan} from "../../compiler/bin/model/induction.mjs";
import {compile} from "../../compiler/bin/model/load.mjs";
import {invoke} from "./bare.mjs";
import {fixture,gamma} from "./choice-cases.mjs";

const read=name=>readFileSync(join(import.meta.dirname,"..",name),"utf8");
async function generated(file) {
  const {bindings}=await compile(gamma,file);
  return Object.values(bindings).find(m=>m?.step && m?.protocol);
}
function verify(dir,file,name="tlc") {
  const x=invoke(dir,gamma,["verify",file,"--automatic","--out",name]);
  assert.equal(x.status,0,x.stderr+x.stdout);
  return join(dir,name);
}
const compare=(file,archive,events,bounds,induction)=>
  crosscheck(gamma,file,archive,bounds,induction,undefined,undefined,undefined,undefined,events);

test("reuse a real stock report to reach Short, and detect a graph missing that exit",async t=>{
  const stock=read("auto-holdout/measure/app.gamma");
  const {dir,file}=fixture(t,stock);
  const cli=invoke(dir,gamma,["review",file,"--out","report"]);
  const {evidence:e}=JSON.parse(readFileSync(join(dir,"report/report.json")));
  const graph=join(dir,"report/current");
  const old=await compare(file,graph,undefined,undefined,e.currentInduction);
  const now=e.currentExecutions;
  assert.equal(old.status,"sampled",old.error);
  assert.deepEqual(old.terminalCoverage,{reached:["Expired","Ready"],modeledOnly:["Short"]});
  assert.equal(now.status,"sampled",now.error);
  assert.deepEqual(now.explored.eventPaths,{available:5,completed:5,attempts:10,skipped:0,decisions:10,additionalEndings:["Short"]});
  // Startup also replays one committed initial decision without an event.
  const start=now.explored.startPaths;
  assert.deepEqual([start.available,start.completed,start.attempts,start.decisions],[1,1,1,1]);
  assert.equal(now.explored.tried,old.explored.tried+start.attempts+10);
  assert.equal(now.explored.decisions,old.explored.decisions+start.decisions+10);
  assert.deepEqual(now.explored.combinations,old.explored.combinations);
  assert.equal(now.explored.possibleEdges,old.explored.possibleEdges+1);
  assert.equal(now.publicCoverage.matched,old.publicCoverage.matched+1);
  assert.deepEqual(now.terminalCoverage,{reached:["Expired","Ready","Short"],modeledOnly:[]});
  assert.match(cli.stdout,/Replayed 5 of 5 SQLite event histories against the graph\. This also reached Short\./);
  assert.doesNotMatch(cli.stdout,/Model includes Short/);

  // Compile another real graph with a wrong destination. Keep executing
  // the original generated code on both runs.
  const other=join(dir,"other.gamma");
  writeFileSync(other,stock.replace("enter Short","enter Expired"));
  const broken=verify(dir,other);
  assert.equal((await compare(file,broken)).status,"sampled");
  const miss=await compare(file,broken,e.eventRules);
  assert.equal(miss.status,"disagreement",miss.error);
  assert.equal(miss.disagreement.replayed,true);
  assert.equal(miss.disagreement.taken.state,"Short");
  const [{init},{event,atMs}]=miss.disagreement.trace;
  const {job,press,pages,copies,duplex}=init;
  assert.equal(event.kind,"Stock");
  assert.equal(event.payload.job,job);
  assert.equal(event.payload.press,press);
  assert.equal(event.payload.available.tag,"Some");
  assert.ok(event.payload.available.value<Math.ceil((duplex ? Math.ceil(pages/2) : pages)*copies/500));
  assert.ok(atMs<90000);
  let clock=0;
  const db=new SqliteGammaStore({dbPath:":memory:",bootId:"stock",nowMs:()=>clock});
  try {
    const runner=createRunner(await generated(file),db,{execSend:assert.fail});
    runner.create("print",init);
    clock=atMs;
    runner.dispatch("print",event);
    assert.equal(runner.getState("print").state.tag,"Short");
  } finally { db.close(); }

  for (const alter of [
    x=>x.digest="stale",
    x=>x.rows[0].examples[0].state.tag="Short",
    x=>x.rows[0].replays=[x.rows[0].examples[0]],
  ]) {
    const stale=structuredClone(e.eventRules);
    alter(stale);
    const rejected=await compare(file,graph,stale);
    assert.equal(rejected.status,"unverified");
    assert.match(rejected.error,/another build|evidence/);
  }
});

async function sample(t,source) {
  const {dir,file}=fixture(t,source);
  const archive=verify(dir,file);
  const events=await eventRules(gamma,file,inductionPlan(gamma,file).digest);
  assert.equal(events.status,"analyzed",events.error);
  const initial=await compare(file,archive);
  const run=async changes=>{
    const out=await compare(file,archive,events,{...initial.bounds,limit:1,...changes});
    assert.equal(out.status,"sampled",out.error??JSON.stringify(out.disagreement));
    assert.equal(out.explored.tried,1+out.explored.eventPaths.attempts);
    return out.explored.eventPaths;
  };
  return {run,events,file};
}

test("translate durable alarm IDs and retain independent step, depth and elapsed time limits",async t=>{
  const {events,run}=await sample(t,`
module Tape
version 1
states v1 { New Warm terminal Amber terminal Blue }
machine Tape(flag: Bool) {
  init() => enter New
  state New after 1s => Wake { on Wake => enter Warm }
  state Warm after 1s => Ping {
    on Ping => if flag { enter Amber } else { enter Blue }
  }
}`);
  const [row]=events.rows;
  assert.equal(row.status,"proved",row.reason);
  assert.equal(row.event,"Ping");
  assert.deepEqual(await run({eventSteps:6}),{
    available:2,completed:2,attempts:6,decisions:6,skipped:0,additionalEndings:["Amber","Blue"],
  });
  for (const x of row.examples)
    assert.deepEqual(x.inputs.slice(1).map(e=>e.event.timerId),[1,2]);
  const one=await run({eventSteps:3});
  assert.equal(one.completed,1);
  assert.equal(one.skipped,1);
  assert.equal(one.attempts,3);
  for (const change of [{eventSteps:0},{depth:1},{elapsedMs:1500}])
    assert.deepEqual(await run(change),{
      available:2,completed:0,attempts:0,decisions:0,skipped:2,additionalEndings:[],
    });
});

test("an actual expiry committed by the timer pump contributes one further input",async t=>{
  const [,from,to]=JSON.parse(read("wildlife/edits.json")).r28308b21;
  const {events,run,file}=await sample(t,read("wildlife/crossing.gamma").replace(from,to));
  const paths=events.rows.flatMap(r=>r.examples);
  const [x,other]=paths.filter(p=>p.afterPump);
  assert.equal(other,undefined);
  assert.equal(x.state.tag,"Queued");
  assert.equal(x.afterPump.state.tag,"Missed");
  const replayed=await run();
  assert.equal(replayed.completed,paths.length);
  assert.equal(replayed.attempts,paths.reduce((n,p)=>n+p.inputs.length,0)+1);
  assert.equal(replayed.decisions,replayed.attempts);
  assert.ok(replayed.additionalEndings.includes("Missed"));
  let clock=0;
  const trace=[],calls=[];
  const db=new SqliteGammaStore({dbPath:":memory:",bootId:"camera",nowMs:()=>clock,onTrace:x=>trace.push(x)});
  try {
    const runner=createRunner(await generated(file),db,{execSend(c){calls.push(c);return {tag:"Full"};}});
    const [init,beam,alarm]=x.inputs;
    runner.create("demo",init.init);
    clock=beam.atMs;
    runner.dispatch("demo",beam.event);
    clock=alarm.atMs;
    assert.equal((await runner.pump("demo")).timersFired,1);
    assert.equal(runner.getState("demo").state.tag,"Missed");
    assert.deepEqual(trace.slice(-2).map(s=>[s.eventKind,s.stateTag,s.nowMs]),
      [["Gap","Queued",clock],["Camera.take::Expired","Missed",clock]]);
    assert.deepEqual(calls,[]);
    const row=db.db.prepare("SELECT status,claim_gen FROM outbox").get();
    assert.equal(row.status,"Settled");
    assert.equal(row.claim_gen,1);
  } finally { db.close(); }
});
