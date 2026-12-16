import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { createRunner, SqliteGammaStore } from "../../runtime/src/index.ts";
import { hash } from "../../compiler/bin/model/load.mjs";
import { brief } from "../../compiler/bin/model/brief.mjs";
import { printRecurrence, replayLoop } from "../../compiler/bin/model/recurrence.mjs";
import { checkTimedIteration } from "../../compiler/bin/model/recurrence-timed-law.mjs";
import { program } from "../../compiler/bin/model/upgrade-store.mjs";
import { invoke } from "./bare.mjs";

const gamma = resolve(import.meta.dirname,"../../compiler/bin/gamma");
const supply = resolve(import.meta.dirname,"../auto-holdout/supply/app.gamma");
const binder = `module Binder
version 1
external Queue { send readonly lookup(job: Nat, timeout: Duration) -> Building(Nat) | Printed | TimedOut }
states v1 { Looking(Nat) Sleep(Nat) terminal Done }
machine Binder uses Queue {
  init() => { send Queue.lookup(2, timeout: 1s) enter Looking(2) }
  state Looking(n) {
    on Queue.lookup::Building(place) => { if place == 73 { enter Sleep(n) } else { enter Done } }
    on Queue.lookup::{Printed | TimedOut} => enter Done
  }
  state Sleep(n) after 7ms => Refresh {
    on Refresh => { send Queue.lookup(n, timeout: 1s) enter Looking(n) }
  }
}`;
const resend = "send Queue.lookup(n, timeout: 1s) enter Looking(n)";
const cutoff = n => binder.replace("timeout: Duration","timeout: Duration, safe_until: Instant")
  .replaceAll("timeout: 1s","timeout: 1s, safe_until: "+n).replaceAll("Printed | TimedOut","Printed | TimedOut | Expired");

function graph(file) {
  const r = invoke(dirname(file),gamma,["verify",file,"--automatic","--json"]);
  assert.equal(r.status,0,r.stderr+r.stdout);
  const report = JSON.parse(r.stdout);
  assert.ok(report.automatic.conditionalProgress.activeLoopWithBoth);
  return report;
}

function fixture(t,source=binder) {
  const dir = mkdtempSync(join(tmpdir(),"gamma-timed-cycle-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file = join(dir,"app.gamma");
  writeFileSync(file,source);
  const guide = graph(file);
  return { file,guide, run(text=source,report=guide) {
    writeFileSync(file,text);
    return replayLoop(gamma,file,report);
  }};
}

function reached(r,times,ids) {
  assert.equal(r.status,"replayed",r.reason);
  assert.equal(r.timed,true);
  assert.deepEqual(r.boundaries.map(b=>b.atMs),times);
  assert.deepEqual(r.boundaries.map(b=>b.attemptId ?? b.timerId),ids);
  assert.equal(new Set(r.boundaries.map(b=>b.digest)).size,1);
  assert.equal(r.iteration,undefined);
}

test("review reaches a real caller cancellation, a timeout and two fresh receipt alarms",() => {
  const result = invoke(dirname(supply),gamma,["review",supply,"--json"]);
  assert.equal(result.status,0,result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.status,"analyzed");
  const r = report.evidence.recurrence;
  reached(r,[10000,40000,70000],[4,5,6]);
  assert.equal(r.timedIteration.status,"proved",r.timedIteration.reason);
  assert.deepEqual(r.boundaries.map(b=>[b.version,b.next,b.settled]),[[5,5,3],[7,6,4],[9,7,5]]);
  assert.deepEqual(r.trace.map(t=>t.event),["Init","Pool.stock::Counted","Pool.space::Measured","Scan",
    "Pool.move::TimedOut","Pool.receipt::Pending","Recheck","Pool.receipt::Pending","Recheck"]);
  assert.deepEqual(r.timers.map(t=>[t.timer_id,t.name,t.due_at_ms,t.status]),
    [[1,"Lapsed",90000,"Cancelled"],[2,"Recheck",40000,"Fired"],[3,"Recheck",70000,"Fired"]]);
  assert.match(brief(report),/Twice in SQLite · Pool.receipt::Pending, Recheck over 30s per turn/);
  assert.match(brief(report),/can keep repeating if/);
  assert.match(brief(report),/minimum ≤ Pool.move.load.units ≤ start.order.maximum · multiple of 6/);
  assert.match(brief(report),/last handled Pool.stock::Counted.crates − 8\./);
  const move = r.trace[4].request;
  assert.deepEqual([move.atMs,move.timeoutMs,move.safeUntilMs],[0,10000,90000]);
  assert.deepEqual([6,8].map(i=>r.trace[i].input.timerId),[2,3]);
  assert.deepEqual([5,7].map(i=>r.trace[i].request.payload.transfer),Array(2).fill(r.trace[0].args.transfer));
  const text = [];
  printRecurrence(r,s=>text.push(s));
  assert.match(text.join(" "),/Pending then Recheck twice.*30000 ms.*infinite/);
});

test("a longer route includes a write, a read, a timer and another read",async t => {
  const source = readFileSync(join(import.meta.dirname,"observatory.gamma"),"utf8")
    .replace("on Camera.expose::Recorded => enter Finished",
      "on Camera.expose::Recorded => { send Mount.align(timeout: 1s) enter Aligning(t) }");
  const r = await fixture(t,source).run();
  reached(r,[0,3000,6000],[1,4,7]);
  assert.equal(r.timedIteration.status,"proved",r.timedIteration.reason);
  assert.equal(r.period,4);
  assert.deepEqual(r.trace.slice(2).map(t=>t.event),
    Array(2).fill(["Camera.expose::Recorded","Mount.align::Ready","Wake","Camera.inspect::Empty"]).flat());
  assert.equal(r.trace[2].request.readonly,false);
  assert.deepEqual(r.trace[2].request.payload,r.trace[6].request.payload);
});

test("a timer can be the first phase and remain active at the last boundary",async t => {
  const r = await fixture(t,binder.replace("{ send Queue.lookup(2, timeout: 1s) enter Looking(2) }","enter Sleep(2)")).run();
  reached(r,[0,7,14],[1,2,3]);
  assert.deepEqual(r.timers.map(t=>[t.status,t.due_at_ms]),[["Fired",7],["Fired",14],["Active",21]]);
  assert.equal(r.timedIteration.status,"proved",r.timedIteration.reason);
});

test("the actual answer needs its guarded value and an independently checkable cycle",async t => {
  const { run,file } = fixture(t);
  const r = await run(binder+"\ncontract { enforce job on Queue.lookup(sent) => sent == 2 }");
  reached(r,[0,7,14],[1,2,3]);
  assert.deepEqual(r.trace.filter(t=>t.reply).map(t=>t.reply.value),[73,73]);
  const p = await program(gamma,file);
  const { proof,edges } = r.timedIteration;
  const verify = (data,step=p.machine.step) => checkTimedIteration(gamma,{...p,machine:{...p.machine,step}},data);
  assert.deepEqual(verify(proof),edges);
  const changed = f => {
    const {digest,...data} = structuredClone(proof);
    f(data.word);
    return { ...data,digest:hash(JSON.stringify(data)) };
  };
  assert.throws(()=>verify({...proof,digest:"bad"}),/Changed/);
  assert.throws(()=>verify(changed(w=>w[0].reply.value=72)),/next phase/);
  assert.throws(()=>verify(changed(w=>w[1].timer.delayMs=6)),/next phase|Different relative/);
  assert.throws(()=>verify(changed(w=>w[0].command.payload.job=9)),/Contract job/);
  assert.throws(()=>verify(proof,(s,e,...args)=>{
    if (e.kind==="Refresh") void e.payload;
    return p.machine.step(s,e,...args);
  }),/delivery field/);
  assert.throws(()=>verify(proof,(s,e,...args)=>{
    const result = p.machine.step(s,e,...args);
    if (result.outboxCmds.length) result.outboxCmds[0].attemptId=2;
    return result;
  }),/next phase/);
});

test("later time, fresh ID or cutoff can break a third turn in a real pump",async t => {
  const { run,file } = fixture(t);
  for (const [source,why,calls,state,expired] of [
    [binder.replace(resend,"if now >= 21 { enter Done } else { "+resend+" }"),/clock/,3,{tag:"Done"},0],
    [binder.replace(resend,"let a = send Queue.lookup(n, timeout: 1s) if a < 4 { enter Looking(n) } else { enter Looking(9) }"),
      /attempt ID/,4,{tag:"Sleep",value:9},0],
    [cutoff(21),/cutoff/,3,{tag:"Done"},1],
  ]) {
    const r = await run(source);
    reached(r,[0,7,14],[1,2,3]);
    assert.equal(r.timedIteration.status,"open");
    assert.match(r.timedIteration.reason,why);
    let now=0, issued=0;
    const store = new SqliteGammaStore({dbPath:":memory:",bootId:"later",nowMs:()=>now});
    try {
      const driver = createRunner((await program(gamma,file)).machine,store,
        { async execSend() { issued++; return {tag:"Building",value:73}; } });
      driver.create("job",{});
      for (now of [0,7,14]) {
        await driver.pump("job");
        assert.deepEqual(driver.getState("job").state,{tag:"Sleep",value:2});
      }
      now=21;
      const stats = await driver.pump("job");
      assert.equal(stats.timersFired,1);
      assert.equal(stats.intentsExpired,expired);
      assert.equal(issued,calls);
      assert.deepEqual(driver.getState("job").state,state);
    } finally { store.close(); }
  }
});

test("a label cannot stand for changing work, an impossible guard, an expiry or a repeated loss",async t => {
  const {run,guide} = fixture(t);
  for (const source of [
    binder.replace(resend,resend.replace("lookup(n","lookup(4")),
    binder.replace("enter Sleep(n)","enter Sleep(n + 1)"),
    binder.replace("place == 73","place != place"),
    binder+"\ncontract { enforce no_retry on Queue.lookup::Building(job,place) => place < 73 }",
    cutoff(14), cutoff(0),
    binder.replace("state Looking(n) {","state Looking(n) after 4ms => End { on End => enter Done"),
  ]) assert.equal((await run(source)).status,"unreplayed",source);
  for (const event of ["Queue.lookup::TimedOut","Queue.lookup::Expired","Queue.lookup::UncertainCrash","Queue.lookup::Printed"]) {
    const wrong = structuredClone(guide);
    const p = wrong.automatic.conditionalProgress;
    p.lossEvents=[];
    p.adapterEvents.push(event);
    p.activeLoopWithBoth.trace[1].event=event;
    assert.equal((await run(binder,wrong)).status,"unreplayed");
  }
});

test("timer generations, settlement, lease and stored state all have to agree",async t => {
  const {run} = fixture(t);
  const owner = SqliteGammaStore.prototype, original = owner.persistTransitionInTx;
  for (const sql of [
    "UPDATE timers SET due_at_ms=due_at_ms+1 WHERE status='Active'",
    "UPDATE timers SET status='Cancelled' WHERE status='Fired'",
    "UPDATE sqlite_sequence SET seq=seq+1 WHERE name='timers'",
    "UPDATE outbox SET lease_until_ms=0 WHERE status='Settled'",
    "UPDATE outbox SET claim_gen=7 WHERE status='Settled'",
    "UPDATE envelopes SET next_attempt_id=next_attempt_id+1",
    "UPDATE envelopes SET state_json='{\"tag\":\"Looking\",\"value\":9}'",
  ]) {
    const mock = t.mock.method(owner,"persistTransitionInTx",function (...args) {
      const result = original.apply(this,args);
      this.db.exec(sql);
      return result;
    });
    try {
      const r = await run();
      assert.equal(r.status,"unverified",sql);
      assert.match(r.reason,/Timer history|retire|different|settle|lease|state/i);
    } finally { mock.mock.restore(); }
  }
});

test("the cancelled deadline passes during the loop and its record remains cancelled",async t => {
  const source = readFileSync(supply,"utf8").replaceAll("90s","17s");
  const {run} = fixture(t,source);
  const r = await run();
  reached(r,[10000,40000,70000],[4,5,6]);
  assert.equal(r.timers[0].due_at_ms,17000);
  assert.equal(r.timers[0].status,"Cancelled");
  assert.deepEqual(r.boundaries.map(b=>[b.request.attemptId,b.request.atMs]),[[4,10000],[5,40000],[6,70000]]);
  const owner = SqliteGammaStore.prototype, original = owner.persistTransitionInTx;
  t.mock.method(owner,"persistTransitionInTx",function (...args) {
    const result = original.apply(this,args);
    this.db.exec("UPDATE timers SET status='Fired' WHERE status='Cancelled'");
    return result;
  });
  const bad = await run();
  assert.equal(bad.status,"unverified");
  assert.match(bad.reason,/Timer history/);
});

test("the firing pump must hand the new generation to the adapter",async t => {
  const {run} = fixture(t);
  const owner = SqliteGammaStore.prototype, original = owner.claimPendingOutbox;
  t.mock.method(owner,"claimPendingOutbox",function (...args) {
    return original.apply(this,args).map(row=>({ ...row, attemptId:1 }));
  });
  const r = await run();
  assert.equal(r.status,"unverified");
  assert.match(r.reason,/Different SQLite request/);
});
