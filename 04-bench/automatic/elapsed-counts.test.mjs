// Compare the derived count with a separate file-backed SQLite driver.
// No declared invariant, owner limit or assumption about reply latency.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync,readFileSync,rmSync,writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join,resolve } from "node:path";
import { test } from "node:test";
import { timedCounts,issueSpacing } from "../../compiler/bin/model/elapsed-counts.mjs";
import { inductionPlan } from "../../compiler/bin/model/induction.mjs";
import { elapsedLines } from "../../compiler/bin/model/issue-text.mjs";
import { issueCutoffs } from "../../compiler/bin/model/issue-cutoff.mjs";
import { hash } from "../../compiler/bin/model/load.mjs";
import { program } from "../../compiler/bin/model/upgrade-store.mjs";
import { createRunner,SqliteGammaStore } from "../../runtime/src/index.ts";
import { stripped } from "./bare.mjs";

const gamma = resolve(import.meta.dirname,"../../compiler/bin/gamma");
const payout = "04-bench/exp2-payout/";
const shelf = `module Retry
version 1
external Shelf {
  send reserve(timeout: Duration,safe_until: Instant) -> Booked | TimedOut | UncertainCrash | Expired
}
states v1 { Calling(Instant) Waiting(Instant) terminal Done }
machine Retry uses Shelf {
  init() => {
    let end = now + 15ms
    send Shelf.reserve(timeout: 1ms,safe_until: end)
    enter Calling(end)
  }
  state Calling(end) {
    on Shelf.reserve::{Booked | Expired} => enter Done
    on Shelf.reserve::{TimedOut | UncertainCrash} => enter Waiting(end)
  }
  state Waiting(end) after 5ms => RetryNow {
    on RetryNow => if now >= end { enter Done } else {
      send Shelf.reserve(timeout: 1ms,safe_until: end)
      enter Calling(end)
    }
  }
}`;
const send = "send Shelf.reserve(timeout: 1ms,safe_until: end)";
const later = shelf.replace("now >= end","now > end");

async function fixture(t,source) {
  const dir = mkdtempSync(join(tmpdir(),"gamma-spacing-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file = join(dir,"main.gamma");
  writeFileSync(file,source);
  if (source.includes("approval.gamma")) writeFileSync(join(dir,"approval.gamma"),stripped(payout+"approval.gamma"));
  const p = await program(gamma,file);
  const plan = inductionPlan(gamma,file,p.info.digest);
  const report = await issueCutoffs(gamma,file,p.info.digest,dir);
  assert.equal(report.status,"analyzed",report.error);
  const window = report.windows.rows[0], row = report.elapsed?.rows[0];
  return {p,plan,report,window,row,dir,m:p.machine};
}

// Claim each write then reopen immediately. Recovery can report
// UncertainCrash without paying the advertised 1ms timeout. Reopen
// again after arming, and try the identical firing before and after due.
async function run({m,dir},name,{late=0,rewind=0,shorten=0}={}) {
  const dbPath = join(dir,name+".sqlite");
  let now=100,boot=0,expired=0;
  const open = ()=>new SqliteGammaStore({dbPath,bootId:String(++boot),nowMs:()=>now});
  let db=open();
  const restart = ()=>{ db.close(); db=open(); };
  const pump = ()=>createRunner(m,db,{execSend(){ assert.fail("Expected recovery or expiry"); }}).pump("s");
  const queued = [];
  try {
    db.createInstance(m,"s",{});
    while (db.getState("s").state.tag==="Calling") {
      assert.ok(queued.length<8);
      queued.push(now);
      if (now>=115) {
        expired+=(await pump()).intentsExpired;
        break;
      }
      const claims=db.claimPendingOutbox("s",now,m.protocol.command);
      assert.equal(claims.length,1);
      assert.equal(claims[0].safeUntilMs,115);
      restart();
      now-=rewind;
      assert.equal((await pump()).abandonedRecovered,1);
      assert.equal(db.getState("s").state.tag,"Waiting");
      if (shorten) db.db.prepare("UPDATE timers SET due_at_ms=due_at_ms-? WHERE status='Active'").run(shorten);
      restart();
      const [alarm]=db.findDueTimers("s",Number.MAX_SAFE_INTEGER);
      assert.equal(alarm.dueAtMs,now+5-shorten);
      const fire = ()=>db.dispatchEvent(m,"s",{kind:"RetryNow",timerId:alarm.timerId,payload:{at:alarm.dueAtMs}});
      now=alarm.dueAtMs-1;
      assert.equal(fire().accepted,false);
      now+=1+late;
      assert.equal(fire().accepted,true);
      assert.equal(fire().duplicate,true);
      if (rewind && queued.length===3) break;
    }
    if (rewind) queued.push(now);
    else assert.equal(db.getState("s").state.tag,"Done");
    const rows = db.db.prepare("SELECT safe_until_ms FROM outbox ORDER BY attempt_id").all();
    assert.deepEqual(rows.map(r=>r.safe_until_ms),queued.map(()=>115));
    return {queued,expired};
  } finally { db.close(); }
}

test("strict, inclusive and late clocks count queued writes, even on recovery",async t=>{
  const a=await fixture(t,shelf), b=await fixture(t,later);
  for (const [f,inclusive,maximum] of [[a,false,3],[b,true,4]]) {
    const {row:r,report,window,dir} = f;
    assert.equal(r.status,"proved");
    assert.match(elapsedLines(report)[1],inclusive?/at or before the cutoff/:/queue before the cutoff/);
    assert.deepEqual([r.offsetMs,r.spacingMs,r.inclusive,r.upperBound],[15,5,inclusive,maximum]);
    assert.deepEqual(r.timers.map(c=>[c.event,c.delayMs]),[["RetryNow",5]]);
    assert.equal(r.windowProof,window.proof.digest);
    assert.equal(report.elapsed.queueProof,report.proof.digest);
    for (const proof of [window.proof,report.proof]) {
      const input=readFileSync(join(dir,proof.file),"utf8");
      assert.equal(hash(input),proof.digest);
      assert.deepEqual(execFileSync("z3",["-in","-smt2"],{input,encoding:"utf8",timeout:5000}).trim().split(/\s+/),
        proof.expected);
    }
    const {queued,expired}=await run(f,"earliest");
    assert.deepEqual(queued,inclusive?[100,105,110,115]:[100,105,110]);
    assert.equal(expired,Number(inclusive));
    assert.equal(queued.length,r.upperBound);
    assert.deepEqual(await run(f,"late",{late:11}),{queued:[100],expired:0});
  }
  // Breaking either clock assumption invalidates the bound.
  assert.deepEqual((await run(a,"rollback",{rewind:5})).queued,[100,100,100,100]);
  assert.deepEqual((await run(a,"early",{shorten:1})).queued,[100,104,108,112]);
});

test("a stable handoff cutoff alone does not bound the count at queue time",async t=>{
  const f=await fixture(t,shelf.replace("now >= end","false"));
  assert.equal(f.window.status,"proved");
  assert.equal(f.row,undefined);
  assert.deepEqual(await run(f,"overdue",{late:11}),{queued:[100,116],expired:1});
});

test("elapsed spacing survives a reset of the separate payout counter",async t=>{
  for (const days of [6,8]) {
    const text=stripped(payout+"payout.gamma").replace("p.attempts + 1","1").replace("now + 6d","now + "+days+"d");
    const {row:r,report} = await fixture(t,text);
    assert.deepEqual([r.operation,r.offsetMs,r.inclusive,r.spacingMs,r.upperBound],
      ["Bank.bank_payout",days*86400000,false,5000,days===6?103680:138240]);
    const [line] = elapsedLines(report,undefined,true);
    assert.match(line,days===6?/At most 103,680 queued/:/At most 138,240 queued/);
    assert.match(line,/≥5s apart.*clocks never go back and timers never fire early/);
    assert.deepEqual(elapsedLines(report,{status:"proved",digest:report.program.digest,
      requests:[{operation:r.operation,upperBound:5}]}),[]);
    const [{trace,index}] = r.timers;
    const steps=report.traces[trace];
    assert.equal(steps[index].event.kind,"RetryNow");
    assert.equal(steps[index].event.payload.at-steps[index-1].atMs,5000);
  }
});

test("a short window can be proved before any example queues a second payment",async t=>{
  for (const [seconds,inclusive,bound] of [[15,false,3],[20,true,5]]) {
    const src = stripped(payout+"payout.gamma").replace("now + 6d","now + "+seconds+"s")
      .replace("p.attempts + 1","1").replace("on RetryNow =>\n      if now >= p.safe_until",
        "on RetryNow =>\n      if now "+(inclusive?">":">=")+" p.safe_until");
    const {report,row:r,plan,p}=await fixture(t,src);
    assert.deepEqual([r.spacingMs,r.offsetMs,r.inclusive,r.upperBound],[5000,seconds*1000,inclusive,bound]);
    // It is fine for a future search to reach that timer. Also test
    // without sampling, using just the instructions that arm it.
    const untimed={...report,traces:report.traces.filter(xs=>!xs.some(x=>x.event?.kind==="RetryNow"))};
    const spacing=issueSpacing(plan,p,untimed,"Bank.bank_payout");
    assert.equal(spacing.spacingMs,5000);
    assert.deepEqual(spacing.timers,[{state:"RetryWait",event:"RetryNow",delayMs:5000,basis:"entry"}]);
    assert.equal(issueSpacing({...plan,entryTimers:[]},p,untimed,"Bank.bank_payout"),undefined);
  }
});

test("add serial alarm delays but count stays and shortcuts conservatively",async t=>{
  const two=shelf.replace("Calling(Instant) Waiting","Calling(Instant) Cooling(Instant) Waiting")
    .replace("=> enter Waiting(end)","=> enter Cooling(end)")
    .replace("  state Waiting","  state Cooling(end) after 2ms => Cooled { on Cooled => enter Waiting(end) }\n  state Waiting");
  const f=await fixture(t,two);
  assert.deepEqual([f.row.spacingMs,f.row.entryLowerMs.Waiting],[7,2]);
  // Unobserved entries have their own evidence. Remove both forms
  // for one alarm and only the independent 2ms of cooling can count.
  const partial=structuredClone(f.report);
  partial.traces=partial.traces.map(xs=>xs.filter(x=>x.event?.kind!=="RetryNow"));
  const both=issueSpacing(f.plan,f.p,partial,"Shelf.reserve");
  assert.equal(both.spacingMs,7);
  assert.equal(both.timers.find(t=>t.event==="RetryNow").basis,"entry");
  const missing={...f.plan,entryTimers:f.plan.entryTimers.filter(t=>t.event!=="RetryNow")};
  const gap=issueSpacing(missing,f.p,partial,"Shelf.reserve");
  assert.equal(gap.spacingMs,2);
  assert.deepEqual(gap.timers.map(t=>t.event),["Cooled"]);

  const ping=shelf.replace("states v1","event { Ping }\nstates v1")
    .replace("state Calling(end) {","state Calling(end) {\n    ignore Ping")
    .replace("    on RetryNow","    on Ping => stay Waiting(end)\n    on RetryNow");
  assert.equal((await fixture(t,ping)).row.spacingMs,5);
  for (const test of ["now == 12345","now < now"]) {
    const bypass=ping.replace("on Ping => stay Waiting(end)",
      "on Ping => if "+test+" && now < end { "+send+" enter Calling(end) } else { stay Waiting(end) }");
    const r=await fixture(t,bypass);
    assert.equal(r.window.status,"proved");
    assert.equal(r.row,undefined);
    if (test==="now < now") assert.ok(r.report.traces.every(xs=>xs.at(-1).event?.kind!=="Ping"));
  }
});

test("an older deferred firing can bypass the new alarm on each retry",async t=>{
  const f=await fixture(t,shelf.replace("state Calling(end) {",
    "state Calling(end) after 1ms => RetryNow { defer RetryNow"));
  assert.equal(f.window.status,"proved");
  assert.equal(f.row,undefined);
  let now=100;
  const db=new SqliteGammaStore({dbPath:":memory:",bootId:"one",nowMs:()=>now});
  try {
    db.createInstance(f.m,"s",{});
    for (let i=1;i<=3;i++) {
      const [{kind,attemptId,claimGen}]=db.claimPendingOutbox("s",now,f.m.protocol.command);
      const [{timerId,dueAtMs}]=db.findDueTimers("s",++now);
      const fired = db.dispatchEvent(f.m,"s",{kind:"RetryNow",timerId,payload:{at:dueAtMs}});
      assert.equal(fired.deferred,true);
      const step = db.dispatchEvent(f.m,"s",{kind:kind+"::TimedOut",attemptId,claimGen});
      assert.equal(step.state.tag,"Calling");
      assert.equal(db.db.prepare("SELECT count(*) AS n FROM outbox").get().n,i+1);
    }
    assert.equal(now,103);
  } finally { db.close(); }
});

test("decline duplicate issues, stays on issue, zero delays and a new cutoff on retry",async t=>{
  const stay=shelf.replace("      enter Calling","      stay Waiting").replace("on RetryNow",
    "ignore Shelf.reserve::Booked, Shelf.reserve::Expired, Shelf.reserve::TimedOut, Shelf.reserve::UncertainCrash\n    on RetryNow");
  for (const source of [shelf.replaceAll(send,send+" "+send),stay,shelf.replace("after 5ms","after 0ms"),
    shelf.replace("      "+send,"      "+send.replace("until: end","until: end + 1ms"))]) {
    const f=await fixture(t,source);
    assert.equal(f.row,undefined);
  }
});

test("reject stale proofs, missing guards and inflated alarm delays",async t=>{
  const f=await fixture(t,shelf);
  assert.equal(f.row.upperBound,3);
  for (const edit of [
    (p,r)=>r.status="disagreement",(p,r)=>r.program.digest="other",(p,r)=>r.windows.digest="other",
    (p,r)=>r.windows.rows[0].offsetMs++,(p,r)=>r.windows.rows[0].proof.expected[1]="sat",
    (p,r)=>r.sends.pop(),(p,r)=>r.sends.at(-1).relations[0].check=0,
    (p,r)=>r.proof.expected[r.sends.at(-1).relations[0].check+2]="unknown",
    (p,r)=>r.sends.at(-1).relations[0].possible.push("after"),
    (p,r)=>r.traces.pop(),(p,r)=>r.traces.at(-1).at(-1).event.payload.at--,
    p=>p.timers[0].delayMs++,p=>p.timers[0].absolute=true,p=>p.callers.push("RetryNow"),
    p=>p.entryTimers[0].delayMs++,p=>p.entryTimers.pop(),
  ]) {
    const plan=structuredClone(f.plan), report=structuredClone(f.report);
    edit(plan,report);
    assert.equal(timedCounts(plan,f.p,report).elapsed,undefined,edit.toString());
  }
});
