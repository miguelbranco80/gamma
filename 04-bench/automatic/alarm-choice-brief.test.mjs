import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {readFileSync} from "node:fs";
import {join} from "node:path";
import {test} from "node:test";
import {createRunner,SqliteGammaStore} from "@gamma/runtime";
import {alarmChoiceBrief} from "../../compiler/bin/model/alarm-choice-brief.mjs";
import {brief} from "../../compiler/bin/model/brief.mjs";
import {compile} from "../../compiler/bin/model/load.mjs";
import {fixture,gamma} from "./choice-cases.mjs";

const dryer=`module Dryer
version 1

type Unit = Nat where self <= 600
type Load { seq: Nat, dry: Unit, rinse: Unit }
type Batch { load: Load, by: Instant }
type Job { id: String, mode: String, scale: Nat }
type Screen { job: Option<Job>, step: String }

event { Read { sample: Load } Abort }
external Hub {
  send run(job: Job, timeout: Duration) -> Done(Job) | Busy | TimedOut | UncertainCrash
  send readonly poll(id: String, timeout: Duration) -> Seen(Job) | Lost | TimedOut
}

states v1 {
  Filling(Batch) Sent(Job) Wait(Job)
  terminal Halt terminal Empty terminal Full terminal Ready(Job) terminal Review
}

machine Dryer(id: String, low: String, high: String) uses Hub {
  init() => enter Filling(Batch { load: Load { seq: 0, dry: 0, rinse: 0 }, by: now + 9s })
  state Filling(b) after 9s => Cycle {
    on Read(x) => {
      if now < b.by && x.sample.seq > b.load.seq {
        stay Filling(b with { load: x.sample })
      } else { stay Filling(b) }
    }
    on Abort => {
      if now < b.by { enter Halt } else { stay Filling(b) }
    }
    on Cycle => {
      let a = b.load.dry * 2
      let z = b.load.rinse * 3
      if a + z > 12 {
        let job = Job { id: id, mode: if a <= z { low } else { high }, scale: a + z }
        send Hub.run(job, timeout: 2s)
        enter Sent(job)
      } else { enter Empty }
    }
  }
  state Sent(j) {
    ignore Read
    ignore Abort
    on Hub.run::Done(d) => {
       if d == j { enter Ready(d) } else { enter Review }
    }
    on Hub.run::Busy => enter Full
    on Hub.run::{TimedOut | UncertainCrash} => {
      send Hub.poll(id, timeout: 2s)
      enter Wait(j)
    }
  }
  state Wait(j) {
    ignore Read
    ignore Abort
    on Hub.poll::Seen(d) => {
      if d == j { enter Ready(d) } else { enter Review }
    }
    on Hub.poll::Lost => enter Review
    on Hub.poll::TimedOut => {
      send Hub.poll(id, timeout: 2s)
      enter Wait(j)
    }
  }
}

view v1 -> Screen {
  Filling => Screen { job: None, step: "Filling" }
  Sent => Screen { job: None, step: "Sent" }
  Wait => Screen { job: None, step: "Wait" }
  Halt => Screen { job: None, step: "Halt" }
  Empty => Screen { job: None, step: "Empty" }
  Full => Screen { job: None, step: "Paused" }
  Ready(j) => Screen { job: Some(j), step: "Ready" }
  Review => Screen { job: None, step: "Review" }
}
`;

function inspect(t,source) {
  const {file,dir}=fixture(t,source);
  const out=join(dir,"evidence");
  const text=execFileSync(gamma,["review",file,"--brief","--out",out],{encoding:"utf8",timeout:120000}).trimEnd();
  const report=JSON.parse(readFileSync(join(out,"report.json")));
  assert.equal(report.status,"analyzed",text);
  const copy=structuredClone(report);
  assert.equal(text,brief(report,out));
  assert.deepEqual(report,copy);
  assert(text.split("\n").every(line=>line.length<=128));
  const d=report.evidence.currentInduction.digest;
  return {file,text,report,d,lines:alarmChoiceBrief(report,d)};
}

// Hand-picked loads, order and expected responses. The review supplies
// neither the input nor the answer. A late pump fires the original alarm.
async function cycle({dryerMachine,dryerViews},repeat,timeout,bad) {
  let now=100;
  const db=new SqliteGammaStore({dbPath:":memory:",bootId:"worker",nowMs:()=>now});
  const calls=[];
  const job=repeat ? {id:"id",mode:"high",scale:14} : {id:"id",mode:"low",scale:24};
  const receipt=bad ? {...job,scale:13} : job;
  try {
    const run=createRunner(dryerMachine,db,{execSend({kind,payload,timeoutMs}) {
      calls.push([kind,payload,timeoutMs,now]);
      if (timeout && calls.length<=2) {
        now+=timeoutMs;
        return {tag:"TimedOut"};
      }
      return {tag:kind==="Hub.run"?"Done":"Seen",value:receipt};
    }});
    run.create("b",{id:"id",low:"low",high:"high"});
    const send=(seq,dry,rinse)=>run.dispatch("b",{kind:"Read",payload:{sample:{seq,dry,rinse}}});
    now=500;
    send(1,6,4);
    now=800;
    send(1,7,0);
    now=9100;
    send(2,0,1);
    run.dispatch("b",{kind:"Abort"});
    assert.deepEqual(db.findDueTimers("b",now).map(t=>t.dueAtMs),[9100]);
    now=9200;
    await run.pumpUntilQuiescent("b");
    assert.deepEqual(calls,[["Hub.run",{job},2000,9200],
      ...timeout?[["Hub.poll",{id:"id"},2000,11200],["Hub.poll",{id:"id"},2000,13200]]:[]]);
    const final=dryerViews.v1(run.getState("b").state);
    assert.deepEqual(final,bad ? {step:"Review",job:{tag:"None"}} : {step:"Ready",job:{tag:"Some",value:job}});
  } finally {db.close();}
}

test("a report correction, weighted tie, timed write and repeated lookup fit together",async t=>{
  const {text,file,lines}=inspect(t,dryer);
  assert.equal(lines.length,8,text);
  assert.equal(text.split("\n").length,11,text);
  assert.match(text,/by = open \+ 9s.*Cycle.*restarts.*late/);
  assert.match(text,/now < by.*Abort → Halt.*input.sample/);
  assert.match(text,/Read → load if sample.seq > load.seq/);
  assert.match(text,/A = load.dry × 2. B = load.rinse × 3. A \+ B > 12 → Sent \+ queue. Else Empty/);
  assert.match(text,/Queue Hub.run\(job\).*start.id.*start.low if A ≤ B, else start.high.*scale = A \+ B/);
  assert.match(text,/TimedOut, UncertainCrash → Wait.*Hub.poll\(id = start.id\).*Repeat on timeout.*2s from dispatch/);
  assert.match(text,/Done, Seen → Ready.*all fields match saved job.*Busy → Full.*Mismatch, Lost → Review/);
  assert.match(text,/Full → "Paused". v1.job = Some\(saved\) only in Ready. Else None/);
  assert.match(text,/one SQLite owner.*≤1 write call across restarts.*Simulated services.*duplicates/);
  const {bindings}=await compile(gamma,file);
  for (const timeout of [true,false]) for (const bad of [true,false]) await cycle(bindings,false,timeout,bad);
});

test("a repeat permitted before the deadline changes the committed request",async t=>{
  const {text,file}=inspect(t,dryer.replace("seq > b.load.seq","seq >= b.load.seq"));
  assert.match(text,/Read → load if sample.seq ≥ load.seq/);
  await cycle((await compile(gamma,file)).bindings,true,true,false);
});

test("a mismatched receipt keeps its stronger SQLite warning",t=>{
  const changed=dryer.replace("on Hub.poll::Seen(d) => {\n      if d == j","on Hub.poll::Seen(d) => {\n      if d.id == j.id");
  assert.notEqual(changed,dryer);
  const {text,lines}=inspect(t,changed);
  assert.deepEqual(lines,[]);
  assert.match(text,/Same receipt/);
  assert.doesNotMatch(text,/all fields match saved job/);
});

test("a stale claim or incomplete reply cannot supply a path",t=>{
  const {report,d,lines}=inspect(t,dryer);
  assert(lines.length);
  assert.deepEqual(alarmChoiceBrief(report,"stale"),[]);
  for (const damage of [
    e=>e.currentExecutions.program.ignoredEnforcements=1,
    e=>e.fixedAlarm.example.reopened.pop(),
    e=>e.startRules.examples.pop(),
    e=>e.eventCoverage.rows.pop(),
    e=>e.eventRules.rows[0].claim.cells[0].values.pop(),
    e=>e.eventRules.rows.at(-1).examples.pop(),
    e=>e.callerActions.claim.rows.pop(),
    e=>e.workerCalls.writes[0].upperBound=0,
    e=>e.remoteRules.rows[0].examples.pop(),
    e=>e.readSafety.versions[0].arms.pop(),
    e=>e.orders.differences.push({}),
    e=>e.recovery={},
    e=>e.retryContrast={status:"sampled"}
  ]) {
    const changed=structuredClone(report);
    damage(changed.evidence);
    assert.deepEqual(alarmChoiceBrief(changed,d),[],String(damage));
  }
});
