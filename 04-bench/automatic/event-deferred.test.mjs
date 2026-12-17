// A lot may wait through two inspections. Neither alarm was armed by
// the desk that finally uses it. The release clock decides the outcome.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {join} from "node:path";
import {test} from "node:test";
import {SqliteGammaStore} from "@gamma/runtime";
import {enforcedProgram} from "../../compiler/bin/model/compare-rules.mjs";
import {checkedEvents,countEvents} from "../../compiler/bin/model/event-coverage.mjs";
import {checkedMultiple,eventMultiple} from "../../compiler/bin/model/event-multiple.mjs";
import {multipleLines} from "../../compiler/bin/model/event-multiple-text.mjs";
import {checkedRules,eventRules} from "../../compiler/bin/model/event-replay.mjs";
import {eventRuleLines} from "../../compiler/bin/model/event-rule-text.mjs";
import {inductionPlan} from "../../compiler/bin/model/induction.mjs";
import {fixture,gamma} from "./choice-cases.mjs";

const route="if now >= limit { enter Expired(now) } else { enter Accepted(now) }";
const lot=`module Release
version 1
event { Next }
states v1 {
  Aging(Instant) Holding(Instant) Reviewing(Instant)
  terminal Accepted(Instant) terminal Expired(Instant)
}
machine Release() {
  init() => enter Aging(now + 38ms)
  state Aging(limit) after 10ms => Check {
    defer Check
    on Next => enter Holding(limit)
  }
  state Holding(limit) after 20ms => Check {
    defer Check
    on Next => enter Reviewing(limit)
  }
  state Reviewing(limit) {
    on Next => enter Expired(now)
    on Check => ${route}
  }
}`;

async function inspect(t,source) {
  const {file,dir}=fixture(t,source);
  const plan=inductionPlan(gamma,file,undefined,{events:true}),{digest}=plan;
  const report=JSON.parse(JSON.stringify(await eventRules(gamma,file,digest,dir,{direct:true})));
  const rules=checkedRules(report,digest,{direct:true});
  const row=rules.find(r=>r.event==="Check");
  const p=await enforcedProgram(gamma,file);
  const coverage=countEvents(plan,p,{eventRules:report});
  return {file,dir,digest,report,rules,row,coverage};
}

test("the receiving clock decides each exit and a terminal first replay leaves the second ID in storage",async t=>{
  const {file,dir,digest,report,row,coverage}=await inspect(t,lot);
  assert.equal(coverage.totals.complete,4);
  assert.deepEqual(row.claim.deferredFrom,[{state:"Aging",delayMs:10},{state:"Holding",delayMs:20}]);
  assert.equal(row.claim.delayMs,undefined);
  assert.equal(row.claim.outside,true);
  assert.deepEqual(execFileSync("z3",[join(dir,row.proof.file)],{encoding:"utf8"}).trim().split("\n"),["sat","sat","unsat"]);
  assert.equal(row.examples.length,2);
  assert.equal(row.replays.length,2);
  const first={kind:"Check",timerId:1,payload:{at:10}},second={kind:"Check",timerId:2,payload:{at:30}};
  for (const e of row.replays) {
    assert.deepEqual(e.batch.before,[first,second]);
    assert.deepEqual(e.batch.inbox,[second]);
    assert.deepEqual(e.batch.alarms.map(a=>[a.id,a.status,a.due]),[[1,"Fired",10],[2,"Fired",30]]);
    const when=e.state.tag==="Expired"?38:31;
    assert.deepEqual(e.transfer,{state:"Aging",timerId:1,armedAtMs:0,dueAtMs:10,firedAtMs:10,replayedAtMs:when});
    assert.deepEqual(e.batch.order.map(s=>[s.phase,s.input.kind,s.atMs]),[["Step","Next",when],["Replay","Check",when]]);
    assert.deepEqual(e.prior,{tag:"Reviewing",value:38});
    assert.equal(e.state.value,when);
  }
  assert.deepEqual(row.replays.map(e=>e.state.tag).sort(),["Accepted","Expired"]);
  const summary=eventRuleLines(report,digest).join("\n");
  assert.match(summary,/Reviewing · deferred alarm Check/);
  assert.match(summary,/Due at \d+ ms, fired at \d+ ms and replayed at \d+ ms/);
  const cli=JSON.parse(execFileSync(gamma,["review",file,"--json"],{encoding:"utf8",maxBuffer:16<<20}));
  assert.equal(cli.status,"analyzed");
  const run=cli.evidence.currentExecutions;
  assert.equal(run.status,"sampled",run.error);
  assert.equal(run.explored.eventPaths.completed,4);
  assert.equal(checkedEvents(cli.evidence,digest).totals.complete,4);
  for (const edit of [
    x=>x.claim.delayMs=0,x=>x.claim.deferredFrom.pop(),x=>x.examples[0].transfer.armedAtMs++,
    x=>x.replays[0].transfer.replayedAtMs--,x=>x.replays[0].batch.inbox[0].timerId=1,
    x=>x.replays[0].batch.before.reverse(),
  ]) {
    const changed=structuredClone(cli.evidence);
    edit(changed.eventRules.rows[0]);
    assert.equal(checkedEvents(changed,digest),undefined);
    assert.deepEqual(checkedRules(changed.eventRules,digest),[]);
  }
});

test("saving the earlier deadline instead changes both the equation and a committed result",async t=>{
  const {row}=await inspect(t,lot.replace("enter Accepted(now)","enter Accepted(limit)"));
  const cell=row.claim.cells.find(c=>c.to==="Accepted");
  assert.deepEqual(cell.values,[{field:"saved",type:"Instant",value:{key:"saved"}}]);
  const e=row.replays.find(x=>x.state.tag==="Accepted");
  assert.equal(e.transfer.replayedAtMs,31);
  assert.equal(e.state.value,38);
});

test("an early cutoff or an ignored source cannot manufacture a committed replay",async t=>{
  for (const [source,reason] of [
    [lot.replace("38ms","10ms"),/Missing committed replay/],
    [lot.replaceAll("defer Check","ignore Check"),/No source defers/],
  ]) {
    const {report,row,coverage}=await inspect(t,source);
    assert.equal(report.status,"analyzed");
    assert.equal(row,undefined);
    const alarm=coverage.rows.find(r=>r.timer);
    assert.equal(alarm.status,"open");
    assert.match(alarm.reason,reason);
    assert.equal(coverage.totals.complete,3);
  }
});

const idle=lot.replace(route,"stay Reviewing(limit)");
test("replaying an older Check on entry preserves a new Check on stay and replaces it on re-entry",async t=>{
  const source=idle.replace("state Reviewing(limit) {","state Reviewing(limit) after 60ms => Check {");
  for (const again of [false,true]) {
    const {row}=await inspect(t,again?source.replace("stay Reviewing","enter Reviewing"):source);
    assert.equal(row.claim.delayMs,60);
    assert.equal(row.claim.outside,undefined);
    assert.equal(row.examples[0].inputs.at(-1).event.timerId,3);
    const [e]=row.replays,now=e.transfer.replayedAtMs;
    assert.ok(e.transfer.timerId<3);
    assert.deepEqual(e.timers,[{name:"Check",due:now+60}]);
    assert.deepEqual(e.batch.alarms.slice(2).map(x=>[x.id,x.due,x.status]),again?
      [[3,now+60,"Cancelled"],[4,now+60,"Active"]]:[[3,now+60,"Active"]]);
  }
});

test("a host cannot reverse two fired generations even when names, deadlines, state and visible effects agree",async t=>{
  const proto=SqliteGammaStore.prototype,take=proto.takeDeferredInTx;
  let changed=0;
  t.mock.method(proto,"takeDeferredInTx",function(id) {
    const xs=take.call(this,id);
    if (xs.length===2) {
      assert.deepEqual(xs.map(x=>[x.kind,x.timerId,x.payload.at]),[["Check",1,0],["Check",2,0]]);
      changed++;
      xs.reverse();
    }
    return xs;
  });
  const {report,rules}=await inspect(t,idle.replaceAll(/after \d+ms/g,"after 0ms"));
  assert.ok(changed);
  assert.equal(report.status,"disagreement");
  assert.match(report.error,/input order/);
  assert.deepEqual(rules,[]);
});

const reads=`module Archive
version 1
external Index { send readonly find(label: String, timeout: Duration) -> Found | TimedOut }
event { Open }
states v1 { Closed Opened Searching terminal Done }
machine Archive uses Index {
  init() => enter Closed
  state Closed after 3ms => Bell { defer Bell on Open => enter Opened }
  state Opened {
    on Open => enter Done
    on Bell => {
      send Index.find("first", timeout: 1s)
      send Index.find("second", timeout: 2s)
      enter Searching
    }
  }
  state Searching { ignore Open on Index.find::{Found | TimedOut} => enter Done }
}`;

test("a transferred alarm can queue two reads and a changed inbox deadline defeats both claims",async t=>{
  const {file,dir}=fixture(t,reads),{digest}=inductionPlan(gamma,file);
  const report=await eventMultiple(gamma,file,digest,dir), [row]=checkedMultiple(report,digest);
  const [e]=row.examples;
  assert.deepEqual(e.transfer,{state:"Closed",timerId:1,armedAtMs:0,dueAtMs:3,firedAtMs:3,replayedAtMs:4});
  assert.deepEqual(e.requests.map(q=>[q.payload.label,q.timeoutMs,q.status]),[["first",1000,"Pending"],["second",2000,"Pending"]]);
  assert.match(multipleLines(report,digest).join("\n"),/Opened · deferred alarm Bell/);
  assert.equal(row.claim.delayMs,undefined);
  const proto=SqliteGammaStore.prototype,enqueue=proto.enqueueDeferredInTx;
  let changed=0;
  t.mock.method(proto,"enqueueDeferredInTx",function(id,event) {
    enqueue.call(this,id,event);
    changed+=this.db.prepare("UPDATE deferred_inbox SET event_json=json_set(event_json,'$.payload.at',4)").run().changes;
  });
  const corrupt=await eventMultiple(gamma,file,digest);
  assert.ok(changed);
  assert.equal(corrupt.status,"disagreement");
  assert.match(corrupt.error,/deferred inputs/);
  assert.deepEqual(checkedMultiple(corrupt,digest),[]);
});

const tagged=`module SafetyCheck
version 1
event { Mark { serial: Int } Release }
states v1 { Locked Open(Int) terminal Warning(Int) terminal Clear }
machine SafetyCheck {
  init() => enter Locked
  state Locked after 10ms => Check {
    defer Mark, Check
    on Release => enter Open(0)
  }
  state Open(id) {
    on Release => enter Clear
    on Mark(data) => stay Open(data.serial)
    on Check => if id == 317 { enter Warning(id) } else { enter Clear }
  }
}`;

test("a specific caller ahead of the firing establishes the saved value at replay",async t=>{
  const {row,coverage,report,digest}=await inspect(t,tagged);
  assert.match(eventRuleLines(report,digest).join("\n"),
    /In one commit · Release → Open\(0\), then Mark → Open\(317\), then Check #1 → Warning\(317\)\./);
  assert.equal(coverage.totals.complete,4);
  assert.equal(row.examples.length,2);
  const warning=row.examples.find(e=>e.state.tag==="Warning");
  assert.deepEqual(warning.inputs.slice(1).map(x=>[x.event.kind,x.atMs]),[["Mark",0],["Check",10],["Release",11]]);
  assert.deepEqual(warning.batch.before,[{kind:"Mark",payload:{serial:317}},{kind:"Check",timerId:1,payload:{at:10}}]);
  assert.deepEqual(warning.batch.order.map(s=>[s.phase,s.input.kind,s.next.value,s.atMs]),[
    ["Step","Release",0,11],["Replay","Mark",317,11],["Replay","Check",317,11],
  ]);
  assert.equal(warning.decision,2);
  assert.deepEqual(warning.prior,{tag:"Open",value:317});
  assert.deepEqual(warning.state,{tag:"Warning",value:317});
  for (const e of row.replays??[]) assert.notDeepEqual(e.inputs,row.examples[e.example].inputs);

  // The same transition out of Open exists, but no queued Mark can
  // change the saved zero before the firing is handled.
  const ignored=await inspect(t,tagged.replace("defer Mark, Check","ignore Mark defer Check"));
  assert.equal(ignored.row,undefined);
  assert.equal(ignored.coverage.rows.find(x=>x.timer).status,"open");
});
