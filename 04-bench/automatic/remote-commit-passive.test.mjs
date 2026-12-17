import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {readFileSync} from "node:fs";
import {join} from "node:path";
import {test} from "node:test";
import {setImmediate} from "node:timers/promises";
import {createRunner,SqliteGammaStore} from "../../runtime/src/index.ts";
import {compile,hash} from "../../compiler/bin/model/load.mjs";
import {replyCoverage} from "../../compiler/bin/model/reply-coverage.mjs";
import {readSafety} from "../../compiler/bin/model/read-safety.mjs";
import {prefixProof} from "../../compiler/bin/model/remote-prefix-proof.mjs";
import {checkPrefix} from "../../compiler/bin/model/remote-prefix-run.mjs";
import {checkCommit} from "../../compiler/bin/model/remote-commit.mjs";
import {remoteBranches} from "../../compiler/bin/model/remote-rule-text.mjs";
import {checkedRemoteRules,remoteRules} from "../../compiler/bin/model/remote-rules.mjs";
import {sources} from "../exp9-field-recalls/recipe.mjs";
import {fixture,gamma} from "./choice-cases.mjs";

const solve=input=>execFileSync("z3",["-in","-smt2"],{input,encoding:"utf8"}).trim().split(/\s+/);
const recall=sources["8db1"];
async function inspect(t,text) {
  const {dir,file}=fixture(t,text), report=JSON.parse(JSON.stringify(await remoteRules(gamma,file,undefined,dir)));
  assert.equal(report.status,"analyzed",report.error);
  return {dir,file,report,rows:checkedRemoteRules(report,report.digest)};
}

test("a marked notice stays queued anywhere, but a marked move never does",async t=>{
  const {dir,report,rows}=await inspect(t,recall);
  for (const reply of ["TimedOut","UncertainCrash"]) {
    const row=rows.find(r=>r.event==="Crew.dispatch::"+reply);
    const {status,reason,graph,proof}=row.commit;
    assert.equal(status,"proved",reason);
    assert.deepEqual(graph[0].passive,[{caller:"Notice",action:"defer"}]);
    assert.deepEqual(graph[0].routes.map(r=>[r.caller,r.entered,r.requests]),[["Move",false,[]]]);
    const script=readFileSync(join(dir,proof.file),"utf8");
    assert.equal(hash(script),proof.digest);
    const queue=["sat","unsat","sat","unsat","sat","unsat","unsat"];
    assert.deepEqual(proof.expected,[...queue,"sat","unsat","sat","unsat"]);
    const terms=remoteBranches(row.event,row,{compact:true}).join(" ");
    assert.match(terms,/Notice inputs stay buffered/);
    assert.match(terms,/Crew.find pending/);
    assert.match(terms,/next.yard = last Move.yard \(otherwise saved.yard\)/);
    assert.doesNotMatch(terms,/all inputs consumed|no new requests/);
    assert.deepEqual(solve(script),proof.expected);
    // Keep the invariant but change the transition at the marked position.
    for (const bit of [0,1]) {
      const fault=script.replace("(ite (= mark (+ taken 1)) "+bit+" held)",
        "(ite (= mark (+ taken 1)) "+(1-bit)+" held)");
      assert.notEqual(fault,script);
      assert.ok(solve(fault).some((x,i)=>x==="sat" && proof.expected[i]==="unsat"));
    }
    for (const change of [
      r=>r.commit.graph[0].passive.pop(),
      r=>r.commit.graph[0].passive[0].action="ignore",
      r=>r.buffered.at(-1).batch.inbox.pop(),
      r=>r.buffered.at(-1).batch.order[1].deferred=false,
    ]) {
      const copy=structuredClone(row);
      change(copy);
      assert.throws(()=>checkCommit(copy,report.digest));
    }
  }
});

// Independent shop history. Keep the lookup live while changing the yard
// again. Its original dispatch and its later reply have different saved data.
for (const answer of ["Found","Missing"]) test("move during a live lookup after a long inbox · "+answer,async t=>{
  const {dir,file}=fixture(t,recall), {bindings:{recallMachine:m}}=await compile(gamma,file);
  const dbPath=join(dir,"shop.db"), id="P17";
  const open=bootId=>new SqliteGammaStore({dbPath,bootId,nowMs:()=>40});
  const move=yard=>({kind:"Move",payload:{yard}});
  const notice=number=>({kind:"Notice",payload:{number}});
  const events=Array.from({length:55},(_,i)=>i%3?move("Yard "+i):notice(i/3+1));
  events.push(notice(50),notice(60),move("East"),notice(81),move("West"));
  const notices=events.filter(x=>x.kind==="Notice");
  const prior=open("before");
  try {
    prior.createInstance(m,id,{serial:"A4",firstYard:"River"});
    prior.dispatchEvent(m,id,notice(50));
    const [write]=prior.claimPendingOutbox(id,40,m.protocol.command);
    assert.deepEqual(write.payload.order,{yard:"River",notice:50});
    for (const [i,event] of events.entries())
      assert.ok(prior.dispatchEvent(m,id,{...event,eventId:"push-"+i}).deferred);
  } finally { prior.close(); }

  const db=open("after"), held=Promise.withResolvers(), calls=[];
  const runner=createRunner(m,db,{execSend(q) { calls.push(q); return held.promise; }});
  const queue=()=>db.db.prepare("SELECT event_json FROM deferred_inbox ORDER BY seq").all()
    .map(x=>JSON.parse(x.event_json));
  const pumping=runner.pump(id);
  try {
    await setImmediate();
    assert.deepEqual(calls.map(q=>[q.kind,q.payload]),[["Crew.find",{serial:"A4",notice:50}]]);
    assert.deepEqual(queue(),notices);
    assert.deepEqual(runner.getState(id).state,{tag:"Checking",value:{notice:50,yard:"West"}});
    assert.equal(runner.dispatch(id,move("Depot")).deferred,false);
    held.resolve(answer==="Found"?{tag:answer,value:"T50"}:{tag:answer});
    await pumping;
    const next=answer==="Found"?60:50;
    assert.deepEqual(queue(),answer==="Found"?[notice(81)]:notices);
    assert.deepEqual(runner.getState(id).state,{tag:"Sending",value:{notice:next,yard:"Depot"}});
    const [order]=db.claimPendingOutbox(id,40,m.protocol.command);
    assert.deepEqual(order.payload,{serial:"A4",order:{notice:next,yard:"Depot"}});
  } finally {
    held.resolve({tag:"TimedOut"});
    await pumping.finally(()=>db.close());
  }
});

const radio=`module Radio
version 1
event { Tune { channel: Nat } Label { name: String } }
external Receiver {
  send readonly open(key: String, timeout: Duration) -> Connected | TimedOut
  send readonly poll(key: String, timeout: Duration) -> Found | TimedOut
}
states v1 { Connecting Listening(Nat) terminal Off }
machine Radio(key: String) uses Receiver {
  init() => { send Receiver.open(key, timeout: 1s) enter Connecting }
  state Connecting {
    defer Label
    defer Tune
    on Receiver.open::Connected => {
      send Receiver.poll(key, timeout: 2s)
      enter Listening(0)
    }
    on Receiver.open::TimedOut => enter Off
  }
  state Listening(channel) after 3s => Stop {
    on Tune(e) => { stay Listening(e.channel) }
    ignore Label
    on Receiver.poll::{Found | TimedOut} | Stop => enter Off
  }
}
`;
const connected="Receiver.open::Connected";

test("a receiver ignores labels while tuning, keeping its poll and alarm",async t=>{
  const {rows}=await inspect(t,radio), row=rows.find(r=>r.event===connected);
  assert.equal(row.commit.status,"proved",row.commit.reason);
  assert.deepEqual(row.commit.graph[0].passive,[{caller:"Label",action:"ignore"}]);
  assert.ok(row.commit.prefix,row.commit.valueLimit);
  const text=remoteBranches(row.event,row,{compact:true}).join(" ");
  assert.match(text,/Label inputs ignored/);
  assert.match(text,/Receiver.poll pending/);
  assert.match(text,/Stop active/);
  assert.match(text,/next = last Tune.channel \(otherwise 0\)/);
  for (const {batch,state,timers,outbox} of row.buffered) {
    const channel=batch.before.findLast(x=>x.kind==="Tune")?.payload.channel??0;
    assert.deepEqual(state,{tag:"Listening",value:channel});
    assert.deepEqual(batch.inbox,[]);
    assert.deepEqual(timers,[{name:"Stop",due:3000}]);
    assert.equal(outbox[1].status,"Pending");
  }
});

for (const [replacement,reason] of [
  ["send Receiver.poll(key, timeout: 4s) stay Listening(e.channel)",/induction did not hold/],
  ["enter Off",/Passive caller before another entry/],
]) test("keep the reply but leave the final commit open · "+replacement,async t=>{
  const {rows}=await inspect(t,radio.replace("stay Listening(e.channel)",replacement));
  const row=rows.find(r=>r.event===connected);
  assert.equal(row.commit.status,"open");
  assert.match(row.commit.reason,reason);
  assert.equal(row.commit.proof,undefined);
  assert.doesNotMatch(remoteBranches(connected,row).join("\n"),/for any number/);
});

test("a deferred prefix and another entry remain outside the single-pass proof",async t=>{
  const input=radio.replace("ignore Label","defer Label").replace("stay Listening(e.channel)","enter Off");
  const {report,rows}=await inspect(t,input);
  assert.ok(!rows.some(r=>r.event===connected));
  assert.match(report.rows.find(r=>r.event===connected).reason,/retried after entry/);
});

const withYard=recall.replace("find(serial: String, notice: Nat, timeout:",
  "find(serial: String, notice: Nat, yard: String, timeout:").replaceAll(
    "Crew.find(serial, order.notice, timeout:", "Crew.find(serial, order.notice, order.yard, timeout:");

async function checked(t,text) {
  const {file,report,rows}=await inspect(t,text);
  const {digest}=report;
  const reads=JSON.parse(JSON.stringify(await readSafety(gamma,file,digest)));
  const coverage=await replyCoverage(gamma,file,digest,{remoteRules:report,readSafety:reads});
  assert.equal(coverage.status,"counted",coverage.error);
  return {rows,coverage,digest};
}

test("a pending lookup keeps the old yard when the next screen has already moved",async t=>{
  const {rows,coverage,digest}=await checked(t,withYard);
  assert.equal(coverage.totals.open,0);
  for (const tag of ["TimedOut","UncertainCrash"]) {
    const event="Crew.dispatch::"+tag;
    const row=rows.find(r=>r.event===event);
    const {graph,prefix}=row.commit;
    const a=coverage.commits.values.find(x=>x.event===event);
    assert.equal(a.method,"prefix");
    assert.deepEqual(a.cases.map(c=>c.formula),[{join:[{literal:"Checking "},{from:"saved.yard"}]}]);
    assert.equal(prefix.sent.find(x=>x.field==="sent.yard").value.key,"saved.yard");
    const mixed=row.buffered.find(t=>t.batch.before.some(x=>x.kind==="Notice") &&
      t.batch.before.some(x=>x.kind==="Move" && x.payload.yard!==t.outbox.at(-1).payload.yard));
    assert.ok(mixed);
    const next=mixed.batch.before.find(x=>x.kind==="Move").payload.yard;
    const initial=row.examples[mixed.example].prior.value;
    assert.equal(mixed.outbox.at(-1).payload.yard,initial.yard);
    assert.equal(mixed.state.value.yard,next);
    assert.equal(mixed.views.v1,"Checking "+next);
    const damaged=structuredClone(row);
    damaged.buffered[row.buffered.indexOf(mixed)].outbox.at(-1).payload.yard=next;
    assert.throws(()=>checkPrefix(damaged),/Different FIFO value for sent.yard/);

    // Keep the proposed reply and prefix consistent with each other.
    // The emitted assignment must still refute this pre-move claim.
    const claim=structuredClone(row.claim), changed=structuredClone(prefix);
    for (const fields of [claim.cells[0].values,changed.sent])
      fields.find(x=>x.field==="sent.yard").value.key="start.firstYard";
    const {script,expected}=prefixProof(digest,claim,graph,changed);
    assert.equal(expected[1],"unsat");
    assert.equal(solve(script)[1],"sat");
  }
});

test("a proof of the final tag without a payload proof leaves the display open",async t=>{
  const conditional=withYard.replace("stay Checking(order with { yard: m.yard })",
    'if m.yard == "West" { stay Checking(order) } else { stay Checking(order with { yard: m.yard }) }');
  const {rows,coverage}=await checked(t,conditional);
  const affected=rows.filter(r=>["Crew.dispatch::TimedOut","Crew.dispatch::UncertainCrash"].includes(r.event));
  assert.equal(affected.length,2);
  for (const r of affected) {
    assert.equal(r.commit.status,"proved");
    assert.equal(r.commit.prefix,undefined);
    assert.equal(coverage.answers.find(x=>x.event===r.event).method,"open");
  }
});

test("the alarm must actually fit before a receiver can publish the new channel",async t=>{
  const {file,report,rows}=await inspect(t,radio), row=rows.find(r=>r.event===connected);
  const {bindings:{radioMachine:m}}=await compile(gamma,file);
  const {graph,prefix}=row.commit;
  const terms=remoteBranches(connected,row,{compact:true}).join(" ");
  assert.match(terms,/representable due time/);
  // Pretending the alarm needs one ms less leaves a concrete error.
  const shorter=structuredClone(row.claim);
  shorter.cells[0].arm.delayMs--;
  const wrong=prefixProof(report.digest,shorter,graph,prefix);
  assert.equal(solve(wrong.script)[1],"sat");

  const max=Number.MAX_SAFE_INTEGER;
  for (const now of [max-3000,max-2999]) {
    // A short lease lets both runs claim the command at the same
    // instant as the reply, without overflowing the lease first.
    const db=new SqliteGammaStore({dbPath:":memory:",bootId:"live",leaseDurationMs:2000,nowMs:()=>now});
    try {
      db.createInstance(m,"radio",{key:"night"});
      const [{attemptId,claimGen}]=db.claimPendingOutbox("radio",now,m.protocol.command);
      db.dispatchEvent(m,"radio",{kind:"Tune",payload:{channel:9},eventId:"listen"});
      const reply=()=>db.dispatchEvent(m,"radio",{kind:connected,attemptId,claimGen});
      if (now===max-3000) {
        reply();
        assert.deepEqual(db.getState("radio").state,{tag:"Listening",value:9});
        assert.deepEqual(db.findDueTimers("radio",max).map(t=>t.dueAtMs),[max]);
      } else {
        assert.throws(reply,/safe integer range/);
        assert.deepEqual(db.getState("radio").state,{tag:"Connecting"});
        assert.equal(db.findDueTimers("radio",max).length,0);
        assert.equal(db.db.prepare("SELECT count(*) AS n FROM deferred_inbox").get().n,1);
      }
    } finally {db.close();}
  }
});
