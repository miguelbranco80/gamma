import assert from "node:assert/strict";
import { mkdtempSync,readFileSync,rmSync,writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join,resolve } from "node:path";
import { test } from "node:test";
import { SqliteGammaStore } from "../../runtime/src/index.ts";
import { earlyInputs,earlyInputLines } from "../../compiler/bin/model/early-inputs.mjs";

const bin=resolve(import.meta.dirname,"../../compiler/bin/gamma");
const cleanup=readFileSync(resolve(import.meta.dirname,"../litter/cleanup.gamma"),"utf8");
const saved=cleanup.replace("ignore Choose","defer Choose");
const lights=`
module Lights
version 1
event { Switch { watts: Int } Connect(Int) }
external Grid {
  send reserve(zone: Int, timeout: Duration) -> Yes | TimedOut | UncertainCrash
  send power(watts: Int, time: Instant, timeout: Duration) -> On | TimedOut | UncertainCrash
}
states v1 { Offline Ready Sending terminal Done terminal Lost }
machine Lights uses Grid {
  init() => enter Offline
  state Offline {
    defer Switch
    on Connect(n) => if n == 73125 {
      send Grid.reserve(n, timeout: 1s)
      enter Ready
    } else { enter Lost }
  }
  state Ready {
    ignore Connect
    on Grid.reserve::{Yes | TimedOut | UncertainCrash} => enter Lost
    on Switch(s) => if s.watts == 5577 {
      send Grid.power(s.watts, now, timeout: 1s)
      enter Sending
    } else { stay Ready }
  }
  state Sending {
    ignore Connect, Switch
    on Grid.power::{On | TimedOut | UncertainCrash} => enter Done
  }
}
`;
const stage=`
module Stage
version 1
event { Announce Begin }
states v1 { Dark Open terminal Done }
machine Stage {
  init() => enter Dark
  state Dark {
    defer Announce
    on Begin => enter Open
  }
  state Open {
    ignore Begin
    on Announce => enter Done
  }
}
`;

function program(t,text) {
  const dir=mkdtempSync(join(tmpdir(),"gamma-early-"));
  t.after(()=>rmSync(dir,{force:true,recursive:true}));
  const file=join(dir,"main.gamma");
  writeFileSync(file,text);
  return file;
}

async function trial(t,text) {
  const file=program(t,text);
  const r=await earlyInputs(bin,file);
  assert.equal(r.status,"sampled",r.error??JSON.stringify(r.gaps));
  const lines=earlyInputLines(r,r.digest);
  assert.equal(lines.length,1);
  assert.ok(lines[0].length<=126);
  return {r,file,line:lines[0],...r.rows[0].sample};
}

test("an ignored choice requires another submission. Replay queues a write in the reply's commit",async t=>{
  for (const source of [cleanup,saved]) {
    const deferred=source===saved;
    const {r,line,early,late}=await trial(t,source);
    assert.equal(r.rows[0].disposition,deferred?"deferred":"ignored");
    const [start,choice,reply]=early.commits;
    const [other,ready,later]=late.commits;
    assert.deepEqual(start,other);
    assert.deepEqual(ready.input,reply.input);
    assert.deepEqual(later.input.event,choice.input.event);
    assert.deepEqual(choice.views.v1,{message:"Counting",teams:0});
    assert.deepEqual(choice.decisions.map(d=>[d.ignored,d.deferred]),[[!deferred,deferred]]);
    assert.deepEqual(choice.inbox,deferred?[{kind:"Choose",payload:choice.input.event.payload}]:[]);
    assert.deepEqual(choice.attempts,[{attemptId:1,status:"Dispatched"}]);
    assert.ok(choice.input.atMs<reply.input.atMs);
    assert.equal(reply.input.atMs,later.input.atMs);
    const count=reply.input.event.payload;
    assert.ok(count>0 && count<=120);
    const teams=Math.ceil(count/(choice.input.event.payload.narrow?2:4));
    assert.deepEqual(ready.views.v1,{message:"Choose route",teams:0});
    assert.deepEqual(later.views.v1,{message:"Texting",teams});
    assert.deepEqual(reply.views,deferred?later.views:ready.views);
    assert.deepEqual(reply.inbox,[]);
    assert.deepEqual(reply.decisions.map(d=>[d.phase,d.event,d.state.tag,d.queued]),[
      ["Step","Desk.count::SignedUp","Choosing",[]],...(deferred?[["Replay","Choose","Texting",[2]]]:[])]);
    assert.deepEqual(early.calls,late.calls);
    assert.deepEqual(early.calls.map(c=>[c.kind,c.attemptId,c.claimGen]),[["Desk.count",1,1]]);
    const {site,date,captain}=start.input.init;
    assert.deepEqual(early.calls[0].payload,{site,date});
    assert.deepEqual(early.requests,deferred?late.requests:late.requests.slice(0,1));
    assert.deepEqual(late.requests.map(c=>[c.status,c.kind,c.claimGen]),[
      ["Settled","Desk.count",1],["Pending","Phone.text",0]]);
    assert.deepEqual(late.requests[1].payload,{to:captain,site,date,teams});
    assert.match(line,deferred?/saved Choose.*SignedUp\(\d+\) replayed.*queued write Phone.text in one commit/:
      /ignored Choose.*another run.*after Desk.count::SignedUp.*queued write Phone.text/);
    assert.doesNotMatch(line,/delivered|sent|reached the phone/i);
  }
});

test("a second caller enables an input. Its own queued request is cancelled by the replay",async t=>{
  const {early,late,line}=await trial(t,lights);
  const [,arrival,entry]=early.commits;
  assert.deepEqual(early.calls,[]);
  assert.deepEqual(late.calls,[]);
  assert.deepEqual(arrival.inbox,[{kind:"Switch",payload:{watts:5577}}]);
  assert.deepEqual(entry.input.event.payload,73125);
  assert.deepEqual(entry.decisions.map(d=>d.queued),[[1],[2]]);
  assert.deepEqual(early.requests.map(r=>[r.kind,r.status]),[["Grid.reserve","Cancelled"],["Grid.power","Pending"]]);
  assert.deepEqual(early.requests[1].payload,{watts:5577,time:entry.input.atMs});
  assert.ok(entry.input.atMs>arrival.input.atMs);
  assert.deepEqual(early.requests,late.requests);
  assert.match(line,/saved Switch.*Connect\(73125\).*queued write Grid.power/);
  assert.doesNotMatch(line,/Grid.reserve/);
});

test("a payload-free event can replay to a terminal. An explicit stay is a handled input",async t=>{
  for (const text of [stage,stage.replace("defer Announce","ignore Announce")]) {
    const {early,late,line}=await trial(t,text);
    assert.equal(early.commits.at(-1).state.tag,text===stage?"Done":"Open");
    assert.equal(late.commits.at(-1).state.tag,"Done");
    assert.match(line,/state Done/);
    assert.doesNotMatch(line,/queued/);
  }
  const handled=stage.replace("defer Announce","on Announce => stay Dark");
  assert.equal(await earlyInputs(bin,program(t,handled)),undefined);
});

test("a refused reply or impossible transition supplies no example",async t=>{
  const refused=saved+"\ncontract { enforce never on Desk.count::SignedUp(s,d,n) => n != n }";
  const impossible=saved.replace("people == 0","people >= 0");
  for (const text of [refused,impossible]) {
    const r=await earlyInputs(bin,program(t,text));
    assert.equal(r.status,"open",r.error);
    assert.equal(r.rows[0].sample,undefined);
    assert.equal(r.explored.stores,0);
    if (text===refused) assert.ok(r.gaps.includes("ContractError"));
    else assert.equal(r.explored.satisfiable,0);
    assert.deepEqual(earlyInputLines(r,r.digest),[]);
    assert.match(earlyInputLines(r,r.digest,false)[0],/remains open/);
  }
});

test("both orders of the payout checks use the deferred approval at the last pass",async()=>{
  const r=await earlyInputs(bin,resolve(import.meta.dirname,"../exp2-payout/payout.gamma"));
  assert.equal(r.status,"sampled",r.error);
  assert.deepEqual(r.rows.map(x=>x.trigger).sort(),["Checks.run_budget::Pass","Checks.run_compliance::Pass"]);
  for (const {sample:{early,late}} of r.rows) {
    const [start,first,choice,last]=early.commits;
    assert.notEqual(first.input.event.attemptId,last.input.event.attemptId);
    assert.equal(choice.input.event.kind,"Approve");
    assert.deepEqual(choice.timers.map(t=>t.due),[30000]);
    const {who,sig,epoch}=choice.input.event.payload;
    assert.ok(epoch>0 && who);
    assert.equal(sig,"sig:"+start.input.init.req+":"+who);
    assert.deepEqual(last.decisions.map(d=>[d.phase,d.state.tag]),[["Step","WaitingApproval"],["Replay","Paying"]]);
    assert.deepEqual(last.timers,[]);
    assert.deepEqual(early.requests,late.requests);
    assert.deepEqual(early.requests.map(c=>c.status),["Settled","Settled","Pending"]);
    assert.equal(early.requests[2].kind,"Bank.bank_payout");
    assert.equal(early.requests[2].safeUntilMs,last.input.atMs+6*86400000);
    assert.deepEqual(early.calls.map(c=>c.attemptId),[1,2]);
  }
});

test("stale builds and incomplete examples cannot support the brief",async t=>{
  const {file,r}=await trial(t,saved);
  assert.equal((await earlyInputs(bin,file,r.digest+"x")).status,"unverified");
  assert.deepEqual(earlyInputLines(r,"stale"),[]);
  r.rows[0].sample.early.commits.at(-1).decisions.pop();
  assert.deepEqual(earlyInputLines(r,r.digest),[]);
});

for (const [name,change] of [
  ["enqueueDeferredInTx",()=>function(){}],
  ["shouldReplayDeferred",()=>()=>false],
  ["claimPendingOutbox",original=>function(...args){
    const claims=original.apply(this,args);
    if (claims.length) claims[0].payload.site="changed";
    return claims;
  }],
  ["persistTransitionInTx",original=>function(...args){
    original.apply(this,args);
    this.db.exec("UPDATE outbox SET status='Cancelled' WHERE attempt_id=2");
  }],
]) test("a SQLite mismatch fails the analysis · "+name,async t=>{
  const store=SqliteGammaStore.prototype;
  t.mock.method(store,name,change(store[name]));
  const r=await earlyInputs(bin,program(t,saved));
  assert.equal(r.status,"disagreement",JSON.stringify(r.gaps));
  assert.deepEqual(earlyInputLines(r,r.digest),[]);
});

test("a saved scan can be deliberate. The assigned bay, cutoff and queued command must match",async t=>{
  const pickup=readFileSync(resolve(import.meta.dirname,"../auto-holdout/field/pickup/app.gamma"),"utf8");
  const {early,late,line}=await trial(t,pickup.replace("ignore Scan","defer Scan"));
  const [start,scan,assigned]=early.commits;
  const slot=assigned.input.event.payload;
  assert.equal(slot.parcel,start.input.init.parcel);
  assert.equal(slot.station,start.input.init.station);
  assert.equal(slot.bay,scan.input.event.payload.bay);
  assert.equal(assigned.views.v1.label,"Working");
  assert.equal(late.commits[1].views.v1.label,"Scan");
  assert.equal(early.requests[1].safeUntilMs,assigned.input.atMs+60000);
  assert.deepEqual(early.requests[1].payload,{slot});
  assert.deepEqual(early.calls.map(c=>c.kind),["Directory.locate"]);
  assert.match(line,/saved Scan.*queued write Locker.release/);
});

test("a second occurrence gets a fresh caller ID and a timeout spends its full interval",async()=>{
  const source=resolve(import.meta.dirname,"handoff/browse.gamma");
  const r=await earlyInputs(bin,source);
  const row=r.rows.find(row=>row.event==="Preview" && row.trigger==="BoxOffice.peek::TimedOut");
  const {early,late}=row.sample;
  const [,first,again,timeout]=early.commits;
  assert.equal(first.input.event.kind,"Preview");
  assert.equal(again.input.event.kind,"Preview");
  assert.notEqual(first.input.event.eventId,again.input.event.eventId);
  assert.equal(again.decisions[0].ignored,true);
  assert.equal(timeout.input.atMs-early.calls[0].atMs,3);
  assert.deepEqual(early.requests.map(c=>c.status),["Settled"]);
  assert.deepEqual(late.requests.map(c=>c.status),["Settled","Pending"]);
  assert.deepEqual(early.calls,late.calls);
});
