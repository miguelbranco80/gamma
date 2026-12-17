// TLC chooses the short route into Busy. Exercise both real orders,
// including the one that keeps registered work, with ordinary SQLite.
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {readFileSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {test} from "node:test";
import {createRunner,SqliteGammaStore} from "@gamma/runtime";
import {enforcedProgram} from "../../compiler/bin/model/compare-rules.mjs";
import {deadlockReplay} from "../../compiler/bin/model/deadlock-replay.mjs";
import {eventMultiple} from "../../compiler/bin/model/event-multiple.mjs";
import {eventRules} from "../../compiler/bin/model/event-replay.mjs";
import {brief} from "../../compiler/bin/model/brief.mjs";
import {eventStops,checkedEventStops} from "../../compiler/bin/model/event-stops.mjs";
import {invoke} from "./bare.mjs";
import {fixture,gamma} from "./choice-cases.mjs";
import {parcel} from "./parcel-case.mjs";

const archive=r=>JSON.parse(JSON.stringify(r));

async function setup(t,source,model=false) {
  const {dir,file}=fixture(t,source);
  const p=await enforcedProgram(gamma,file), {digest}=p.info;
  const {machine}=await enforcedProgram(gamma,file,p);
  const e=archive({eventRules:await eventRules(gamma,file,digest,dir,{direct:true}),
    eventMultiple:await eventMultiple(gamma,file,digest,dir)});
  if (model) {
    const result=invoke(dir,gamma,["verify",file,"--automatic","--json"]);
    e.current=JSON.parse(result.stdout);
    assert.equal(result.status,1);
    assert.ok(e.current.diagnostics.some(d=>d.code==="E0807" && /Deadlock/.test(d.message)));
    e.deadlock=await deadlockReplay(gamma,file,e.current);
  }
  async function run(data=e) {
    data.eventStops=await eventStops(gamma,file,digest,data);
    return checkedEventStops(archive(data),digest);
  }
  return {file,digest,machine,e,run};
}

async function independent(machine,drops,timer,retained) {
  let now=17;
  const store=new SqliteGammaStore({dbPath:":memory:",bootId:"public",nowMs:()=>now});
  try {
    const calls=[];
    const runner=createRunner(machine,store,{execEmit:assert.fail,execSend(q){
      // The same pump fires the alarm and claims surviving work. A
      // reserved adapter can be running even when wake says Blocked.
      assert.equal(runner.getState("desk").state.tag,"Busy");
      assert.equal(runner.wake("desk").kind,"Blocked");
      assert.equal(store.db.prepare("SELECT status FROM outbox WHERE attempt_id=?").get(q.attemptId).status,"Dispatched");
      calls.push(q.payload);
      return {tag:"Done"};
    }});
    runner.create("desk",{batch:"b"});
    for (const kind of drops) runner.dispatch("desk",{kind});
    if (timer) {
      now+=3000;
      assert.equal((await runner.pump("desk")).timersFired,1);
    } else runner.dispatch("desk",{kind:"Dispatch"});
    assert.equal(store.db.prepare("SELECT status FROM timers").get().status,timer?"Fired":"Cancelled");
    const expected=retained??["DropLeft","DropRight"].filter(k=>!drops.includes(k)).map(k=>
      k==="DropLeft"?{label:"📦:b"}:{label:"b:雪"});
    assert.deepEqual(calls,timer?expected:[]);
    assert.equal(runner.getState("desk").state.tag,timer && expected.length?"Finished":"Busy");
    const rows=store.db.prepare("SELECT payload_json FROM outbox WHERE status='Pending' ORDER BY attempt_id").all();
    assert.deepEqual(rows.map(q=>JSON.parse(q.payload_json)),timer?[]:expected);
    assert.equal(runner.wake("desk").kind,rows.length?"RunnableNow":"Blocked");
  } finally { store.close(); }
}

test("the excluded model sequence stays excluded alongside two independently replayed stops",async t=>{
  const {e,machine,digest,run,file}=await setup(t,parcel,true);
  assert.deepEqual(e.current.trace.map(s=>s.state),["Ready","Busy"]);
  assert.equal(e.deadlock.status,"unreplayed");
  assert.equal(e.deadlock.pathCheck.status,"excluded");
  assert.equal(e.deadlock.pathCheck.basis,"work");
  const before=structuredClone(e.deadlock), rows=await run();
  assert.equal(e.eventStops.status,"confirmed",e.eventStops.error);
  assert.deepEqual(e.deadlock,before);
  assert.equal(rows.length,2);
  for (const r of rows) {
    const {origin,trace,final,alarms}=r;
    assert.equal(origin.from,"eventMultiple");
    assert.equal(origin.mask,0);
    assert.equal(trace.length,4);
    assert.deepEqual(trace.slice(1,3).map(s=>s.event).sort(),["DropLeft","DropRight"]);
    assert.equal(trace.at(-1).event,origin.event);
    assert.deepEqual(final,{state:"Busy",terminal:false,wake:"Blocked",pending:0,timers:0,deferred:[],
      callers:{handled:[],deferred:[],ignored:["DropLeft","DropRight","Change","Dispatch"]}});
    assert.deepEqual(alarms,[{id:1,owner:"sample",name:"LastCall",due:3000,
      status:origin.event==="LastCall"?"Fired":"Cancelled"}]);
  }
  assert.deepEqual(rows.map(r=>r.origin.event).sort(),["Dispatch","LastCall"]);
  for (const drops of [[],["DropLeft"],["DropRight"],["DropLeft","DropRight"],["DropRight","DropLeft"]])
    await independent(machine,drops,false);
  await independent(machine,["DropLeft","DropRight"],true);
  assert.deepEqual(checkedEventStops(e,"stale"),[]);
  assert.deepEqual(await run({...e,current:{...e.current,assumptions:["extra"]}}),[]);
  for (const mutate of [x=>x.eventMultiple.rows[0].examples.pop(),x=>x.eventStops.rows[0].trace.pop(),
    x=>x.eventStops.rows[0].final.pending++,x=>delete x.eventStops.rows[0].origin.proof]) {
    const bad=archive(e);
    mutate(bad);
    assert.deepEqual(checkedEventStops(bad,digest),[]);
  }
  const lost=archive(e);
  delete lost.eventMultiple;
  assert.deepEqual(await run(lost),[]);
  const unproved=archive(e);
  for (const row of unproved.eventMultiple.rows) delete row.proof;
  assert.deepEqual(await run(unproved),[]);
  writeFileSync(file,parcel.replace("left: None, right: s.right","left: s.left, right: s.right"));
  assert.deepEqual(await run(),[]);
  assert.equal(e.eventStops.status,"unverified");
});

test("retaining the left label keeps a request live on both routes",async t=>{
  const {run,e,machine}=await setup(t,parcel.replace("left: None, right: s.right","left: s.left, right: s.right"));
  assert.deepEqual(await run(),[]);
  assert.equal(e.eventStops.status,"open");
  for (const timer of [false,true])
    await independent(machine,["DropLeft","DropRight"],timer,[{label:"📦:b"}]);
});

test("another input can fail a request guard without invalidating the zero-send histories",async t=>{
  const {run,e}=await setup(t,parcel.replace("left: s.left, right: s.right","left: s.left, right: Some(n)"));
  assert.equal((await run()).length,2);
  assert.ok(e.eventMultiple.rows.every(r=>r.admission.status==="refused"));
});

test("an event in a linked task cannot establish a standalone stop",async()=>{
  const file=join(import.meta.dirname,"../exp4-payments/payout.gamma");
  const {digest}=(await enforcedProgram(gamma,file)).info;
  const e={eventRules:await eventRules(gamma,file,digest,undefined,{direct:true})};
  assert.ok(e.eventRules.writer);
  e.eventStops=await eventStops(gamma,file,digest,e);
  assert.equal(e.eventStops.status,"unverified");
  assert.match(e.eventStops.error,/Local peer/);
  assert.deepEqual(checkedEventStops(e,digest),[]);
});

for (const [kind,source,gap] of [
  ["surviving sibling",`module Hold version 1
external Desk { send readonly query(timeout: Duration) -> Done | TimedOut }
states v1 { Waiting terminal Finished }
machine Hold uses Desk {
  init() => { send Desk.query(timeout: 9s) enter Waiting }
  state Waiting after 1s => Bell {
    on Bell => stay Waiting
    on Desk.query::{Done | TimedOut} => enter Finished
  }
}`,"Outstanding request"],
  ["new alarm",parcel.replace("state Busy {","state Busy after 6s => Exit {\n    on Exit => enter Finished"),"Active timer"],
  ["usable caller",parcel.replace("ignore DropLeft, DropRight, Change, Dispatch","ignore DropLeft, DropRight, Change\n    on Dispatch => stay Busy"),"Handled or deferred caller"],
  ["deferred caller",parcel.replace("ignore DropLeft, DropRight, Change, Dispatch","ignore DropLeft, DropRight, Change\n    defer Dispatch"),"Handled or deferred caller"],
  ["unconsumed FIFO",`module Remaining version 1
event { Hold }
states v1 { Waiting }
machine Remaining {
  init() => enter Waiting
  state Waiting after 3ms => Bell { defer Hold on Bell => stay Waiting }
}`,"Deferred input"]
]) test("skip histories with "+kind,async t=>{
  const {run,e}=await setup(t,source);
  assert.deepEqual(await run(),[]);
  assert.equal(e.eventStops.status,"open",e.eventStops.error);
  assert.ok(e.eventStops.gaps.includes(gap));
  if (kind==="surviving sibling") {
    const [trial]=e.eventRules.direct[0].examples;
    assert.deepEqual(trial.timers,[]);
    assert.equal(trial.request,undefined);
  }
});

const buffered=`module Wake version 1
event { Open }
states v1 { Waiting Ready Stalled }
machine Wake {
  init() => enter Waiting
  state Waiting after 3ms => Bell { defer Bell on Open => enter Ready }
  state Ready { on Open => stay Ready on Bell => enter Stalled }
  state Stalled { ignore Open }
}`;

test("a buffered alarm must replay and a second generation must keep its durable identity",async t=>{
  const first=await setup(t,buffered);
  const [a]=await first.run();
  assert.equal(a.origin.from,"eventRules");
  assert.deepEqual(a.trace.map(s=>[s.event,s.phase,s.deferred]),
    [["init","Init",false],["Bell","Step",true],["Open","Step",false],["Bell","Replay",false]]);
  const second=await setup(t,`module Ring version 1
states v1 { First Second Parked }
machine Ring {
  init() => enter First
  state First after 3ms => Bell { on Bell => enter Second }
  state Second after 7ms => Finish { on Finish => enter Parked }
  state Parked { }
}`);
  const [b]=await second.run();
  assert.deepEqual(b.trace.slice(1).map(s=>[s.input.event.timerId,s.atMs]),[[1,3],[2,10]]);
});

const race=`module Race version 1
event { Park(Int) }
external Desk {
  send readonly first(n: Int, timeout: Duration) -> Done | TimedOut
  send readonly second(n: Int, timeout: Duration) -> Done | TimedOut
}
states v1 { Waiting Ready Parked terminal Finished }
machine Race uses Desk {
  init() => {
    send Desk.first(17,timeout: 3s)
    send Desk.second(34,timeout: 3s)
    enter Waiting
  }
  state Waiting {
    ignore Park
    on Desk.first::Done => enter Ready
    on Desk.first::TimedOut | Desk.second::{Done | TimedOut} => enter Finished
  }
  state Ready { on Park(n) => if n == 1773 { enter Parked } else { enter Finished } }
  state Parked { ignore Park }
}
contract { enforce first on Desk.first(n) => n == 17 }`;

test("the sibling's cancelled answer cannot change the stop",async t=>{
  const {run}=await setup(t,race);
  const [x]=await run();
  assert.equal(x.origin.from,"eventRules");
  assert.deepEqual(x.requests.map(q=>q.status),["Settled","Cancelled"]);
  assert.deepEqual(x.calls.map(q=>q.payload.n),[17,34]);
  assert.equal(x.trace.at(-1).input.event.payload,1773);
});

for (const mode of ["wakeup","dirty wake","validation","timer","late answer","replay"]) test("detect changed "+mode,async t=>{
  const {run,e}=await setup(t,mode==="late answer"?race:mode==="replay"?buffered:parcel);
  const proto=SqliteGammaStore.prototype;
  const method=mode.includes("wake")?"deriveWake":"dispatchEvent", original=proto[method];
  let hits=0;
  t.mock.method(proto,method,function(...args){
    if (mode==="wakeup") {hits++;return {kind:"RunnableNow"};}
    if (mode==="dirty wake") {
      hits+=this.db.prepare("UPDATE envelopes SET ver=ver+1").run().changes;
      return original.apply(this,args);
    }
    const [machine,,event]=args;
    if (mode==="replay" && event.kind==="Open") args[0]={...machine,step(s,input,...rest){
      if (input.kind==="Bell") {hits++;input={...input,timerId:77};}
      return machine.step(s,input,...rest);
    }};
    if (mode==="validation" && event.kind==="Dispatch") {
      hits++;
      args[0]={...machine,protocol:{...machine.protocol,decision(){}}};
    }
    const result=original.apply(this,args);
    if (mode==="timer" && event.kind==="Dispatch")
      hits+=this.db.prepare("UPDATE timers SET status='Fired' WHERE status='Cancelled'").run().changes;
    if (mode==="late answer" && event.kind==="Desk.second::TimedOut")
      hits+=this.db.prepare("UPDATE envelopes SET ver=ver+1").run().changes;
    return result;
  });
  assert.deepEqual(await run(),[]);
  assert.ok(hits);
  assert.equal(e.eventStops.status,"disagreement",e.eventStops.error);
  assert.equal(e.eventStops.rows,undefined);
});

test("review can fail on a separate SQLite history while preserving the excluded path",t=>{
  for (const keep of [false,true]) {
    const source=keep?parcel.replace("left: None, right: s.right","left: s.left, right: s.right"):parcel;
    const {dir,file}=fixture(t,source),out=join(dir,"review");
    const job=spawnSync(gamma,["review",file,"--out",out],{cwd:dir,encoding:"utf8",timeout:120000});
    assert.ifError(job.error);
    assert.equal(job.stderr,"");
    assert.equal(job.status,keep?2:1);
    const r=JSON.parse(readFileSync(join(out,"report.json"))),e=r.evidence;
    assert.equal(e.deadlock.status,"unreplayed");
    assert.equal(e.deadlock.pathCheck.basis,"work");
    assert.equal(e.deadlock.pathCheck.status,"excluded");
    assert.equal(r.status,keep?"unverified":"failed",job.stdout);
    const rows=checkedEventStops(e,e.currentInduction.digest);
    assert.equal(rows.length,keep?0:2);
    if (keep) {
      assert.doesNotMatch(job.stdout,/Separate SQLite histories/);
      assert.doesNotMatch(brief(r),/stopped in Busy/);
      continue;
    }
    assert.equal(r.blocked,undefined);
    assert.match(brief(r),/stopped in Busy before completion/);
    assert.match(brief(r),/Drop(Left|Right) → Drop(Left|Right) → (Dispatch|LastCall)/);
    assert.match(job.stdout,/Model deadlock unconfirmed in SQLite/);
    assert.equal(job.stdout.match(/Stopped in Busy before completion/g)?.length,2);
    assert.match(job.stdout,/LastCall #1 due at 3000 ms → Busy/);
    assert.match(job.stdout,/Dispatch → Busy/);
    const old=e.eventMultiple;
    delete e.eventMultiple;
    assert.doesNotMatch(brief(r),/stopped in Busy/);
    e.eventMultiple=old;
  }
});
