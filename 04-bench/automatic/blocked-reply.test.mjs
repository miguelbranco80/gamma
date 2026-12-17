import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {readFileSync} from "node:fs";
import {join} from "node:path";
import {test} from "node:test";
import {ContractError,createRunner,SqliteGammaStore} from "../../runtime/src/index.ts";
import {blockedReplies,blockedReplyLines,checkedBlockedReplies} from "../../compiler/bin/model/blocked-reply.mjs";
import {guardsAtSource} from "../../compiler/bin/model/guard-at-source.mjs";
import {compile,hash} from "../../compiler/bin/model/load.mjs";
import {fixture,gamma} from "./choice-cases.mjs";

const source=`module Counter version 1
event { Cancel }
external Meter {
  send readonly read(n: Int, timeout: Duration) -> Value(Int) | Empty | TimedOut
  send readonly store(n: Int, timeout: Duration) -> Recorded | TimedOut
}
states v1 { Reading(Int) Saving terminal Done }
machine Counter(expected: Int) uses Meter {
  init() => { send Meter.read(expected, timeout: 5s) enter Reading(expected) }
  state Reading(old) after 10s => Stop {
    on Meter.read::Value(x) => {
      send Meter.store(x, timeout: 3s)
      enter Saving
    }
    on Meter.read::{Empty | TimedOut} | Cancel | Stop => enter Done
  }
  state Saving {
    ignore Cancel
    on Meter.store::{Recorded | TimedOut} => enter Done
  }
}
contract {
  enforce echo on Meter.read::Value(n,x) => x == n
  enforce different on Meter.store(x) => x != expected
}`;
const write=source.replace("send readonly read","send read").replace("Empty | TimedOut","Empty | TimedOut | UncertainCrash")
  .replace("| Cancel | Stop","| Meter.read::UncertainCrash | Cancel | Stop");
const crash=body=>write.replace(" | Meter.read::UncertainCrash | Cancel | Stop"," | Cancel | Stop")
  .replace("on Meter.read::Value","on Meter.read::UncertainCrash => { "+body+" }\n    on Meter.read::Value");
const unguarded=source.replace("  enforce echo on Meter.read::Value(n,x) => x == n\n","").replace("store(x,","store(old,");
const denied=e=>e instanceof ContractError && /different/.test(e.message);
const solve=script=>execFileSync("z3",["-in","-smt2"],{input:script,encoding:"utf8"}).trim().split(/\s+/);

async function inspect(t,text) {
  const {dir,file}=fixture(t,text), {bindings,digest}=await compile(gamma,file);
  const report=JSON.parse(JSON.stringify(await blockedReplies(gamma,file,digest,dir)));
  assert.equal(report.status,"analyzed",report.error);
  const rows=checkedBlockedReplies(report,digest);
  assert.equal(rows.length,report.rows.length);
  for (const row of rows) {
    const script=readFileSync(join(dir,row.proof.file),"utf8");
    assert.equal(hash(script),row.proof.digest);
    assert.deepEqual(row.proof.expected,["sat","unsat","unsat"]);
    assert.deepEqual(solve(script),row.proof.expected);
    assert.equal(row.image,row.after);
  }
  return {dir,file,digest,report,rows,m:bindings.counterMachine,text:blockedReplyLines(report,digest).join("\n")};
}

// Real clocks are controlled by this test. Generate independent data
// and inspect database rows directly before and after each pump.
function oracle(dir,m) {
  let now=91,store,runner;
  const calls=[],trace=[];
  const open=(bootId,reply)=>{
    store=new SqliteGammaStore({dbPath:join(dir,"manual.db"),bootId,nowMs:()=>now,onTrace:t=>trace.push(t.eventKind)});
    runner=createRunner(m,store,{execEmit(){},async execSend(q) { calls.push(q); return reply(q); }});
    if (bootId==="A") runner.create("job",{expected:817});
  };
  return {calls,trace,open,close:()=>store.close(),clock:t=>now=t,
    pump:()=>runner.pump("job"),send:e=>runner.dispatch("job",e),wake:()=>runner.wake("job"),
    state:()=>runner.getState("job").state,
    work:()=>store.db.prepare("SELECT attempt_id,claim_gen,kind,status,boot_id FROM outbox ORDER BY attempt_id").all().map(Object.values),
    timers:()=>store.db.prepare("SELECT name,due_at_ms,status FROM timers ORDER BY timer_id").all().map(Object.values)};
}

test("an admitted echo can never issue its mandatory next request at this checkpoint",async t=>{
  const {file,dir,digest,report,rows:[r],m,text}=await inspect(t,source);
  // Ordinary incoming admission and outbound admission each permit
  // some values. Empty is unguarded, so this is a distinct question.
  const guards=await guardsAtSource(gamma,file,{digest,ignoredEnforcements:2});
  assert.deepEqual(guards.checks.map(x=>x.status),["open","open"]);
  assert.equal(guards.refusedReplies,undefined);
  assert.equal(r.event,"Meter.read::Value");
  assert.equal(r.rule.name,"different");
  assert.equal(r.answer.value,r.claim.payload.n);
  assert.equal(r.reopened.kind,"reissued");
  assert.equal(r.reopened.claim.claimGen,2);
  assert.equal(r.reopened.duplicate,true);
  assert.match(text,/Generation 2 also rolled back/);
  assert.doesNotMatch(text,/permanent|deadlock|never finish/i);
  const script=readFileSync(join(dir,r.proof.file),"utf8");
  // Let the incoming value vary independently of the stored subject.
  assert.deepEqual(solve(script.replaceAll(" in_oldAccepts (and"," true (and")),["sat","unsat","sat"]);
  for (const edit of [r=>r.claim.claimGen++,r=>r.input.event.payload++,r=>r.timers.pop(),r=>r.rule.line++,
    r=>r.after="different",r=>r.reopened.claim.claimGen--,r=>delete r.proof]) {
    const changed=structuredClone(report);
    edit(changed.rows[0]);
    assert.deepEqual(checkedBlockedReplies(changed,digest),[]);
  }
  const db=oracle(dir,m);
  for (const [i,boot] of ["A","B"].entries()) {
    db.open(boot,q=>({tag:"Value",value:q.payload.n}));
    try {
      await assert.rejects(db.pump(),denied);
      assert.deepEqual(db.work(),[[1,i+1,"Meter.read","Dispatched",boot]]);
      assert.deepEqual(db.state(),{tag:"Reading",value:817});
      assert.deepEqual(db.timers(),[["Stop",10091,"Active"]]);
      if (i) {
        const empty={kind:"Meter.read::Empty",attemptId:1,claimGen:1};
        assert.ok(db.send(empty).duplicate);
        assert.equal(db.send({...empty,claimGen:2}).state.tag,"Done");
      }
    } finally { db.close(); }
  }
  assert.deepEqual(db.calls.map(q=>[q.attemptId,q.claimGen]),[[1,1],[1,2]]);
});

test("a rare value, later clock, rejected incoming exchange or guard repair removes the claim",async t=>{
  for (const text of [
    unguarded.replace("::Value(x) => {","::Value(x) => if x == 91721 { enter Done } else {"),
    unguarded.replace("::Value(x) => {","::Value(x) => if now >= 91721 { enter Done } else {"),
    source.replace("x == n","x != x"),source.replace("x != expected","x == expected")
  ]) {
    const {rows}=await inspect(t,text);
    assert.deepEqual(rows,[]);
  }
  const fixed=await inspect(t,unguarded.replace("::Value(x) => {","::Value(x) => if old == 91721 { enter Done } else {"));
  assert.notEqual(fixed.rows[0].prior.value,91721);
});

test("the failed site is the second request, even on one line after a caller prefix",async t=>{
  const queued=source.replace("event { Cancel }","event { Cancel Begin }").replace("states v1 {","states v1 { Idle")
    .replace("init() => {","init() => enter Idle\n state Idle { ignore Cancel on Begin => {")
    .replace("enter Reading(expected) }","enter Reading(expected) }}")
    .replace("=> Stop {","=> Stop { ignore Begin").replace("state Saving {","state Saving { ignore Begin")
    .replace("send Meter.store(x,","send Meter.store(expected + 1, timeout: 4s) send Meter.store(x,");
  const {rows:[r]}=await inspect(t,queued);
  assert.equal(r.inputs[1].event.kind,"Begin");
  assert.equal(r.site,1);
  assert.deepEqual(r.decision.outboxCmds.map(q=>q.attemptId),[2,3]);
});

test("a different error at the retry clock does not imply a repeated guard refusal",async t=>{
  const changed=unguarded.replace("::Value(x) => {","::Value(x) => if now == 1 { "+
    "let y = 1 / (old - old) send Meter.store(old, timeout: 1s) enter Saving } else {");
  const {rows:[r],text}=await inspect(t,changed);
  assert.equal(r.rule.name,"different");
  assert.equal(r.reopened.kind,"retry-open");
  assert.doesNotMatch(text,/Generation 2 also rolled back/);
});

test("a change to a timer before the adapter runs cannot hide behind a perfect rollback",async t=>{
  const {file}=fixture(t,source), proto=SqliteGammaStore.prototype, claim=proto.claimPendingOutbox;
  let hits=0;
  t.mock.method(proto,"claimPendingOutbox",function(...args) {
    const result=claim.apply(this,args);
    if (result.length) hits+=this.db.prepare("DELETE FROM timers").run().changes;
    return result;
  });
  const report=await blockedReplies(gamma,file);
  assert.ok(hits);
  assert.equal(report.status,"disagreement");
  assert.deepEqual(checkedBlockedReplies(report,report.digest),[]);
});

test("a timer can cancel a read on reopening before the worker can issue it again",async t=>{
  const {rows:[r],m,dir}=await inspect(t,source.replace("after 10s","after 1ms"));
  assert.equal(r.reopened.kind,"timer-due");
  const db=oracle(dir,m);
  db.open("A",()=>({tag:"Value",value:817}));
  try { await assert.rejects(db.pump(),denied); } finally { db.close(); }
  db.clock(92);
  db.open("B",()=>assert.fail("unexpected second read"));
  try {
    const result=await db.pump();
    assert.equal(result.abandonedRecovered,1);
    assert.equal(result.timersFired,1);
    assert.equal(db.state().tag,"Done");
    assert.equal(db.calls.length,1);
    assert.equal(db.work()[0][3],"Cancelled");
  } finally { db.close(); }
});

test("a timeout uses each actual handoff clock independently",async t=>{
  const timed=source.replace("Empty | TimedOut} | Cancel","Empty} | Cancel")
    .replace("on Meter.read::Value","on Meter.read::TimedOut => { send Meter.store(old, timeout: 5s) enter Saving }\n    on Meter.read::Value");
  const {rows}=await inspect(t,timed);
  const r=rows.find(x=>x.event==="Meter.read::TimedOut");
  assert.equal(r.input.atMs-r.handedAtMs,5000);
  assert.equal(r.reopened.atMs-r.reopened.handedAtMs,5000);
  assert.equal(r.reopened.claim.claimGen,2);
});

test("interrupted write recovery can itself roll back ahead of a due timer",async t=>{
  const {rows,m,dir,text}=await inspect(t,crash("send Meter.store(old, timeout: 2s) enter Saving"));
  const r=rows.find(x=>x.event.endsWith("::UncertainCrash"));
  assert.equal(r.reopened.kind,"interrupted");
  assert.equal(r.reopened.atMs,r.timers[0].due);
  assert.equal(r.final,r.image);
  assert.match(text,/Recovery rolled back twice/);
  const db=oracle(dir,m), lost=new Error("lost after handoff");
  db.open("A",()=>{throw lost;});
  try { await assert.rejects(db.pump(),e=>e===lost); } finally { db.close(); }
  db.open("B",()=>assert.fail("writes recover without reissuing the old attempt"));
  try {
    for (const at of [92,10091,81567]) {
      db.clock(at);
      await assert.rejects(db.pump(),denied);
      assert.equal(db.wake().reason,"abandoned_dispatched");
      assert.deepEqual(db.work(),[[1,1,"Meter.read","Dispatched","A"]]);
      assert.deepEqual(db.timers(),[["Stop",10091,"Active"]]);
    }
    assert.equal(db.calls.length,1);
    assert.equal(db.send({kind:"Cancel",eventId:"stop"}).state.tag,"Done");
    assert.equal(db.work()[0][3],"Cancelled");
  } finally { db.close(); }
});

test("write recovery may settle or queue a distinct new attempt",async t=>{
  const done=await inspect(t,write);
  assert.equal(done.rows[0].reopened.state.tag,"Done");
  const again=await inspect(t,crash("send Meter.read(old, timeout: 5s) stay Reading(old)"));
  const {retry}=again.rows[0].reopened;
  assert.deepEqual([retry.attemptId,retry.claimGen,retry.readonly],[2,1,false]);
  assert.match(again.text,/handed off new attempt #2/);
});
