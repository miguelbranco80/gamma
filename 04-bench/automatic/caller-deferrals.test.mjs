import assert from "node:assert/strict";
import {resolve} from "node:path";
import {execFileSync} from "node:child_process";
import {readFileSync} from "node:fs";
import {decisions} from "../../compiler/bin/model/decisions.mjs";
import test from "node:test";
import {SqliteGammaStore} from "../../runtime/src/index.ts";
import {callerTable} from "../../compiler/bin/model/caller-actions.mjs";
import {callerDeferrals,checkedDeferrals,deferralRows} from "../../compiler/bin/model/caller-deferrals.mjs";
import {deferralInventory} from "../../compiler/bin/model/caller-deferrals-source.mjs";
import {enforcedProgram} from "../../compiler/bin/model/compare-rules.mjs";
import {eventCoverage} from "../../compiler/bin/model/event-coverage.mjs";
import {eventRules} from "../../compiler/bin/model/event-replay.mjs";
import {inductionPlan} from "../../compiler/bin/model/induction.mjs";
import {sources,verify} from "../exp9-field-recalls/recipe.mjs";
import {fixture,gamma} from "./choice-cases.mjs";

const recall=resolve(import.meta.dirname,"../exp9-field-recalls/main.gamma");
const inbox=s=>s.db.prepare("SELECT event_json FROM deferred_inbox ORDER BY seq").all().map(x=>JSON.parse(x.event_json));
const kind=(table,state,event)=>table.rows.find(r=>r.state===state && r.event===event)?.kind;

async function tableFor(file,size) {
  const report=await callerDeferrals(gamma,file);
  assert.equal(report.status,"analyzed",report.error);
  const table=deferralRows(JSON.parse(JSON.stringify(report)),report.digest);
  assert.equal(report.samples.length,size);
  assert.equal(table.rows.length,size);
  return {report,table};
}

// Independent caller and worker schedule. Follow the timeout with its
// actual generation. Use neither search's candidates nor its checkpoint.
function dispatch(m,state,event,expected) {
  let now=50;
  const s=new SqliteGammaStore({dbPath:":memory:",bootId:"worker",nowMs:()=>now});
  const send=e=>s.dispatchEvent(m,"job",e);
  try {
    s.createInstance(m,"job",{serial:"C-1",firstYard:"River"});
    send({kind:"Notice",payload:{number:7},eventId:"first"});
    if (state==="Checking") {
      const [{attemptId,claimGen,timeoutMs}]=s.claimPendingOutbox("job",now,m.protocol.command);
      assert.equal(timeoutMs,5000);
      now+=timeoutMs;
      send({kind:"Crew.dispatch::TimedOut",attemptId,claimGen});
    }
    const input={kind:event,payload:event==="Move"?{yard:"Hill"}:{number:13}};
    const request=()=>s.db.prepare("SELECT * FROM outbox ORDER BY attempt_id").all();
    const old=request(), before=s.getState("job");
    assert.deepEqual(before.state,{tag:state,value:{notice:7,yard:"River"}});
    assert.equal(old.at(-1).kind,state==="Sending"?"Crew.dispatch":"Crew.find");
    const eventWithId={...input,eventId:"second"};
    const result=send(eventWithId), deferred=expected==="defer";
    assert.equal(result.accepted,true);
    assert.equal(result.deferred,deferred);
    assert.equal(result.version,before.version+Number(!deferred));
    assert.deepEqual(result.state,{tag:state,value:{notice:7,yard:expected==="handler"?"Hill":"River"}});
    assert.equal(send(eventWithId).duplicate,true);
    assert.deepEqual(inbox(s),deferred?[input]:[]);
    assert.deepEqual(request(),old);
    assert.deepEqual(s.db.prepare("SELECT event_id FROM consumed_events ORDER BY rowid").all()
      .map(r=>r.event_id),["first","second"]);
  } finally { s.close(); }
}

test("the four changes to waiting callers each alter exactly one field recall decision",async t=>{
  verify();
  for (const [id,changedState,changedEvent,disposition] of [
    ["original"],["48bf","Sending","Notice","ignore"],["65c1","Checking","Notice","ignore"],
    ["f9ad","Sending","Move","ignore"],["8db1","Checking","Move","handler"],
  ]) {
    const {file}=fixture(t,sources[id]), {report,table}=await tableFor(file,6);
    const {machine}=await enforcedProgram(gamma,file);
    assert.deepEqual(table.open,[]);
    for (const event of ["Move","Notice"]) assert.equal(kind(table,"Ready",event),"handler");
    for (const state of ["Sending","Checking"]) {
      const lines=state!==changedState?["  Move, Notice → deferred until entry"]:
        [changedEvent==="Move"?"  Notice → deferred until entry":"  Move → deferred until entry"];
      if (state===changedState && disposition==="ignore") lines.push("  "+changedEvent+" → ignored");
      assert.deepEqual(table.byState.get(state),lines);
      for (const event of ["Move","Notice"]) {
        const expected=state===changedState && event===changedEvent?disposition:"defer";
        assert.equal(kind(table,state,event),expected);
        dispatch(machine,state,event,expected);
        const s=report.samples.find(x=>x.prior.tag===state && x.inputs.at(-1).event.kind===event);
        if (expected==="handler") assert.notEqual(s.prior.value.yard,s.state.value.yard);
        else {
          assert.equal(s.before.length,1);
          assert.deepEqual(s.inbox.slice(0,1),s.before);
          if (event==="Notice") assert.ok(s.inputs.at(-1).event.payload.number>s.prior.value.notice);
        }
      }
    }
    if (id==="8db1") {
      const e={eventRules:await eventRules(gamma,file,report.digest,undefined,{direct:true})};
      const coverage=await eventCoverage(gamma,file,report.digest,e);
      assert.equal(coverage.rows.find(x=>x.state==="Checking" && x.event==="Move").status,"complete");
    }
  }
});

test("all six direct caller decisions across every sealed recall source",async t=>{
  verify();
  const changed={};
  const {table:base}=await tableFor(recall,6);
  assert.equal(Object.keys(sources).length,23);
  for (const [id,source] of Object.entries(sources)) {
    const {file}=fixture(t,source), {table}=await tableFor(file,6);
    assert.deepEqual(table.open,[],id);
    for (const {state,event,kind:before} of base.rows) {
      const after=kind(table,state,event);
      assert.ok(after,id+" "+state+" "+event);
      if (before!==after) (changed[id]??=[]).push([state,event,before,after]);
    }
  }
  assert.deepEqual(changed,{
    "48bf":[["Sending","Notice","defer","ignore"]],
    "65c1":[["Checking","Notice","defer","ignore"]],
    f9ad:[["Sending","Move","defer","ignore"]],
    "8db1":[["Checking","Move","defer","handler"]],
  });
});

test("scheduler and payout expose all direct inputs, preserving the stricter caller proof",async()=>{
  for (const [app,waiting] of [["exp1-scheduler/scheduler","Running"],["exp2-payout/payout","Checking"]]) {
    const file=resolve(import.meta.dirname,"../"+app+".gamma");
    const {table,report}=await tableFor(file,12);
    assert.deepEqual(table.open,[]);
    assert.deepEqual(table.byState.get(waiting),["  Approve → deferred until entry"]);
    for (const event of table.callers) assert.equal(kind(table,"Draining",event),"ignore");
    assert.equal(kind(table,"WaitingApproval","Approve"),"handler");
    assert.equal(kind(table,"WaitingApproval","Cancel"),"handler");
    const plan=inductionPlan(gamma,file,report.digest,{events:true});
    const p=await enforcedProgram(gamma,file);
    assert.throws(()=>callerTable(plan,p),/deferred replay/);
  }
});

const desk=`module Desk
version 1
event { Hold(String) Skip Quiet Finish }
states v1 { Here Elsewhere terminal Done }
machine Desk {
 init() => enter Here
 state Here after 1s => Wake {
   defer Wake defer Hold
   ignore Skip
   on Quiet => stay Here
   on Finish => enter Done
 }
 state Elsewhere { defer Hold ignore Skip, Quiet, Finish }
}
`;

test("an explicit stay is handled, an alarm is not a caller and missing histories are left open",async t=>{
  const {file}=fixture(t,desk),{table}=await tableFor(file,4);
  assert.deepEqual(table.finals,["Done"]);
  assert.deepEqual(table.byState.get("Here"),["  Hold → deferred until entry","  Skip → ignored"]);
  assert.equal(kind(table,"Here","Quiet"),"handler");
  assert.equal(kind(table,"Here","Wake"),undefined);
  assert.equal(table.byState.has("Elsewhere"),false);
  assert.equal(table.open.length,4);
  const {machine:m}=await enforcedProgram(gamma,file);
  const store=new SqliteGammaStore({dbPath:":memory:",bootId:"run",nowMs:()=>0});
  try {
    store.createInstance(m,"desk",{});
    const hold={kind:"Hold",payload:"first"};
    store.dispatchEvent(m,"desk",{...hold,eventId:"one"});
    assert.equal(store.dispatchEvent(m,"desk",{kind:"Finish",eventId:"two"}).state.tag,"Done");
    assert.deepEqual(inbox(store),[hold]);
  } finally { store.close(); }
  assert.equal(await callerDeferrals(gamma,fixture(t,desk.replaceAll("defer ","ignore ")).file),undefined);
});

test("an empty payload type gives no caller sample even with a definite dispatch case",async t=>{
  const source=desk.replace("event { Hold(String)", "type Empty = Int where self != self\nevent { Hold(Empty)")
    .replace("Here Elsewhere","Here Elsewhere Third")
    .replace("state Elsewhere {","state Third { ignore Hold, Skip, Quiet, Finish }\n state Elsewhere after 2s => Wake { ignore Wake");
  const {table}=await tableFor(fixture(t,source).file,3);
  assert.deepEqual(table.byState.get("Here"),["  Skip → ignored"]);
  assert.equal(kind(table,"Here","Hold"),undefined);
  assert.equal(table.open.length,9);
});

test("an incomplete plan, changed switch metadata or stale sample cannot close a caller cell",async()=>{
  const {report:r}=await tableFor(recall,6);
  const plan=inductionPlan(gamma,recall,r.digest,{events:true});
  const p=await enforcedProgram(gamma,recall), fresh=await enforcedProgram(gamma,recall,p);
  assert.throws(()=>deferralInventory({...plan,handlers:plan.handlers.slice(1)},p,fresh),/handler inventory/);
  assert.throws(()=>deferralInventory({...plan,callers:["Move"]},p,fresh),/caller alphabet/);
  for (const x of [p,fresh]) x.machine.source.states.Sending.defer.pop();
  assert.throws(()=>deferralInventory(plan,p,fresh),/Sending \+ Notice/);
  assert.equal(checkedDeferrals(r,"different"),undefined);
  for (const corrupt of [x=>x.samples.pop(),x=>x.claim.rows.pop(),x=>x.claim.dispatcher="bad",
    x=>x.samples.find(s=>s.deferred).inbox.reverse(),x=>x.samples[0].duplicate=false]) {
    const edited=structuredClone(r);
    corrupt(edited);
    assert.equal(deferralRows(edited,r.digest),undefined);
  }
});

for (const [fault,change] of [
  ["missing guard",(s,m)=>({...m,protocol:{...m.protocol,event(){}}})],
  ["lost earlier arrival",s=>s.db.exec("DELETE FROM deferred_inbox WHERE seq=1")],
  ["lost caller ID",s=>s.db.exec("DELETE FROM consumed_events")],
  ["retired request",s=>s.db.exec("UPDATE outbox SET status='Cancelled'")],
  ["changed payload",s=>s.db.exec("UPDATE deferred_inbox SET event_json='{}' WHERE seq=2")],
  ["false acknowledgement",(s,m,result)=>result.deferred=false],
  ["duplicate accepted",(s,m,result)=>result.duplicate=false],
]) test("disagreement when the host changes "+fault,async t=>{
  const store=SqliteGammaStore.prototype, original=store.dispatchEvent;
  let hits=0;
  t.mock.method(store,"dispatchEvent",function(m,id,event) {
    const target=event.kind==="Notice" && this.getState(id)?.state.tag==="Sending" && inbox(this).length;
    if (target && fault==="missing guard") { hits++; m=change(this,m); }
    const result=original.call(this,m,id,event);
    if (target && fault!=="missing guard" && result.duplicate===(fault==="duplicate accepted")) {
      hits++;
      change(this,m,result);
    }
    return result;
  });
  const r=await callerDeferrals(gamma,recall);
  assert.ok(hits);
  assert.equal(r.status,"disagreement",r.error);
  assert.equal(deferralRows(r,r.digest),undefined);
});

test("the public reports distinguish waiting inputs even after reload",t=>{
  const {file,dir}=fixture(t,sources["65c1"]);
  const full=execFileSync(gamma,["review",file,"--out","proof"],{cwd:dir,encoding:"utf8",timeout:120000});
  const r=JSON.parse(readFileSync(resolve(dir,"proof/report.json")));
  assert.match(full,/Sending · Move, Notice → deferred until entry/);
  assert.match(full,/Checking · Notice → ignored/);
  const text=decisions(r);
  assert.match(text,/Sending · v1[^\n]*\n    Move, Notice → deferred until entry/);
  assert.match(text,/Checking · v1[^\n]*\n    Move → deferred until entry\n    Notice → ignored/);
  assert.match(text,/Entry can defer an input again/);
  assert.doesNotMatch(text,/implicit ignores and deferrals/);
  const q=r.evidence.callerDeferrals;
  assert.equal(q.samples.length,6);
  q.samples.pop();
  assert.match(decisions(r),/implicit ignores and deferrals/);
  assert.doesNotMatch(decisions(r),/deferred until entry|Notice → ignored/);
});
