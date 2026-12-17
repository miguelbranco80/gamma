// Independently exercise both trigger channels, zero/partial/joint work,
// non-inductive launch fields, payload validation and host mutations.
import assert from "node:assert/strict";
import {execFileSync,spawnSync} from "node:child_process";
import {readFileSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {test} from "node:test";
import {ContractError,RefinementError,SqliteGammaStore} from "@gamma/runtime";
import {enforcedProgram} from "../../compiler/bin/model/compare-rules.mjs";
import {multipleLines} from "../../compiler/bin/model/event-multiple-text.mjs";
import {checkedJointRefusals,checkedMultiple,eventMultiple} from "../../compiler/bin/model/event-multiple.mjs";
import {hash} from "../../compiler/bin/model/load.mjs";
import {fixture,gamma} from "./choice-cases.mjs";

const read=name=>readFileSync(join(import.meta.dirname,"../exp2-payout",name+".gamma"),"utf8");
const payout=read("payout");
const solve=text=>execFileSync("z3",["-in","-smt2"],{input:text,encoding:"utf8"}).trim().split("\n");

async function inspect(t,source=payout) {
  const {file,dir}=fixture(t,source);
  writeFileSync(join(dir,"approval.gamma"),read("approval"));
  const raw=JSON.parse(execFileSync(gamma,["__event-plan",file],{encoding:"utf8",maxBuffer:16<<20}));
  const digest=hash(raw.source);
  const report=JSON.parse(JSON.stringify(await eventMultiple(gamma,file,digest,dir)));
  const rows=checkedMultiple(report,digest), text=multipleLines(report,digest).join("\n");
  for (const row of rows) {
    const {admission,state,event,examples,replays=[]}=row;
    if (admission?.status==="refused") {
      assert.ok(admission.refusals.length);
      for (const {proof,inputs,commands,active,mask,rule,allocated,site} of admission.refusals) {
        const script=readFileSync(join(dir,proof.file),"utf8");
        assert.equal(hash(script),proof.digest);
        assert.deepEqual(solve(script),rule.error==="RefinementError"?["sat","unsat","sat"]:["sat"]);
        assert.equal(inputs.at(-1).event.kind,event);
        if (rule.error==="RefinementError") {
          assert.equal(commands,undefined);
          assert.equal(active[allocated.length-1],site);
        } else assert.equal(active.length,commands.length);
        assert.equal(mask,active.reduce((a,i)=>a|(1<<i),0));
      }
    }
    if (admission?.status!=="proved") continue;
    const {proof,incoming,fields,sites}=admission;
    const script=readFileSync(join(dir,proof.file),"utf8");
    assert.equal(hash(script),proof.digest);
    assert.deepEqual(solve(script),proof.expected);
    assert.deepEqual(proof.expected,[...(fields.length ? ["sat","unsat"] : []),"sat","unsat",
      ...[...examples,...replays].map(()=>"sat")]);
    if (fields.length) assert.deepEqual(incoming,raw.coverage.flatMap(([from,event,,,,routes])=>
      routes.filter(r=>r[0]===state).map(r=>({from,event,line:r[2]}))));
    const [[,,,ordered]]=raw.coverage.find(([s,e])=>s===state && e===event)[5];
    assert.deepEqual(sites.map(q=>[q.operation,q.line]),ordered.map(([op,,line])=>[op,line]));
    assert.match(script,/; SQLite mask/);
    // The proof questions precede every pinned trial.
    assert.deepEqual(solve(script.split("; SQLite mask")[0]),proof.expected.slice(0,-examples.length-replays.length));
  }
  return {file,dir,rows,digest,report,text};
}

function storeFor(machine,init,run) {
  let now=7;
  const db=new SqliteGammaStore({dbPath:":memory:",bootId:"test",nowMs:()=>now});
  const rows=table=>db.db.prepare("SELECT * FROM "+table+" ORDER BY rowid").all();
  const snapshot=()=>["envelopes","outbox","timers","consumed_events","deferred_inbox","machine_owners"].map(rows);
  const fire=()=>{
    now=31000;
    const [timer]=db.findDueTimers("desk",now);
    return {kind:timer.name,timerId:timer.timerId,payload:{at:timer.dueAtMs}};
  };
  try {
    db.createInstance(machine,"desk",init);
    run({db,rows,snapshot,fire,send:e=>db.dispatchEvent(machine,"desk",e)});
  } finally { db.close(); }
}

function cancellations(machine,req,restricted) {
  const kinds=["budget","compliance"];
  for (const timer of [false,true]) for (const mask of [1,2,3]) {
    storeFor(machine,{req,amount:53},({db,fire,rows,snapshot,send})=>{
      if (mask!==3) {
        const claim=db.claimPendingOutbox("desk",7,machine.protocol.command)[mask===1?1:0];
        const {kind,attemptId,claimGen}=claim;
        send({kind:kind+"::Pass",attemptId,claimGen});
      }
      assert.ok(send({kind:"Approve",eventId:"early",payload:{who:"A",sig:"",epoch:1}}).deferred);
      const event=timer ? fire() : {kind:"Cancel",eventId:"cancel"};
      const before=snapshot();
      if (restricted && mask!==1) {
        assert.throws(()=>send(event),e=>e instanceof ContractError && /compliance_target/.test(e.message));
        assert.deepEqual(snapshot(),before);
        return;
      }
      const {state}=send(event);
      assert.equal(state.tag,"Draining");
      assert.equal(state.value.target.tag,timer?"ToRejected":"ToCancelled");
      assert.equal(rows("timers")[0].status,timer?"Fired":"Cancelled");
      assert.equal(rows("deferred_inbox").length,0);
      assert.deepEqual(rows("outbox").slice(2).map(q=>[q.kind,JSON.parse(q.payload_json)]),
        kinds.flatMap((k,i)=>mask&(1<<i)?[["Checks.cancel_"+k,{req,checkId:req+":"+k}]]:[]));
    });
  }
}

test("payout proves fresh payload and guard admission for both triggers after either reply",async t=>{
  const {file,dir,rows,digest,report,text}=await inspect(t);
  assert.deepEqual(rows.map(r=>r.event),["CheckTimedOut","Cancel"]);
  assert.match(text,/without migration or restoration/);
  assert.match(text,/saved.budget.value.check_id = start.req \+ ":budget"/);
  assert.match(text,/saved.compliance.value.check_id = start.req \+ ":compliance"/);
  assert.ok(text.split("\n").every(line=>line.length<=126));
  for (const row of rows) {
    const {fields,incoming,sites}=row.admission;
    assert.equal(row.admission.status,"proved",row.admission.reason);
    assert.equal(incoming.length,7);
    assert.deepEqual(fields.map(f=>f.present),["saved.budget.#isSome","saved.compliance.#isSome"]);
    assert.deepEqual(sites.map(q=>q.rules.map(g=>g.name)),[["budget_target"],["compliance_target"]]);
    for (const site of sites) assert.deepEqual(site.linked,["context.req","context.amount","request.req","request.checkId"]);
    for (const runs of [row.examples,row.replays]) assert.deepEqual(runs.map(e=>e.mask).sort(),[1,2,3]);
    // Without the observed launch appends, even a syntactically
    // identical guard append is allowed to fail in the abstract model.
    const proof=readFileSync(join(dir,row.admission.proof.file),"utf8").split("; SQLite mask")[0];
    const unlinked=proof.replaceAll(/^\(assert \(=> \(and \(= \(wordAtom_[^\n]+\n/gm,"");
    assert.deepEqual(solve(unlinked),["sat","unsat","sat","sat"]);
  }
  cancellations((await enforcedProgram(gamma,file)).machine,"a:雪📦",false);
  for (const edit of [a=>a.fields.pop(),a=>a.sites.reverse(),a=>a.proof.expected.pop(),
    a=>a.incoming.pop(),a=>a.fields[0].value.word[2].reverse()]) {
    const changed=structuredClone(report);
    edit(changed.rows[0].admission);
    assert.deepEqual(checkedMultiple(changed,digest).map(r=>r.event),["Cancel"]);
    assert.doesNotMatch(multipleLines(changed,digest).join("\n"),/CheckTimedOut/);
  }
});

test("a rare failing guard can leave all the original joint examples intact",async t=>{
  const mutant=payout.replace('job == req + ":compliance"','job == req + ":compliance" && owner != "rare-☕"');
  const {file,rows,text,digest,report}=await inspect(t,mutant);
  assert.equal(rows.length,2);
  for (const r of rows) {
    assert.equal(r.admission.status,"refused",r.admission.reason);
    assert.deepEqual(r.admission.refusals.map(x=>x.mask).sort(),[2,3]);
    for (const {inputs,rule,commands,mask} of r.admission.refusals) {
      assert.equal(rule.name,"compliance_target");
      assert.equal(inputs[0].init.req,"rare-☕");
      assert.equal(commands.at(-1).kind,"Checks.cancel_compliance");
      assert.equal(commands.at(-1).payload.checkId,"rare-☕:compliance");
      const last=inputs.at(-1);
      if (r.event==="CheckTimedOut") {
        assert.equal(last.atMs,30000);
        assert.equal(last.event.payload.at,30000);
        assert.ok(last.event.timerId);
      } else assert.ok(last.event.eventId);
      if (mask===2) assert.equal(inputs.at(-2).event.kind,"Checks.run_budget::Pass");
      else assert.equal(commands[0].kind,"Checks.cancel_budget");
    }
    assert.match(r.admission.reason,/permits a request to fail/);
    assert.equal(r.examples.length+r.replays.length,6);
  }
  assert.match(text,/compliance_target L\d+ rejected Checks\.cancel_compliance/);
  assert.match(text,/At 30000 ms · CheckTimedOut/);
  assert.match(text,/At 0 ms · start .*rare-☕/);
  assert.doesNotMatch(text,/all active requests pass/);
  assert.equal(checkedJointRefusals(report,digest).length,4);
  assert.deepEqual(checkedJointRefusals(report,"old"),[]);
  for (const edit of [x=>x.inputs.pop(),x=>x.rule.name="other",x=>x.commands.pop(),x=>x.mask=0,x=>x.proof.digest="stale"]) {
    const changed=structuredClone(report);
    edit(changed.rows[0].admission.refusals[0]);
    assert.deepEqual(checkedJointRefusals(changed,digest).map(x=>x.event),["Cancel","Cancel"]);
  }
  cancellations((await enforcedProgram(gamma,file)).machine,"rare-☕",true);
});

test("a different send to the same operation cannot invalidate these two handlers",async t=>{
  const source=payout.replace("Checks.cancel_budget(req, bh.check_id,", "Checks.cancel_budget(req, req,");
  const {file,rows}=await inspect(t,source);
  assert.deepEqual(rows.map(r=>r.admission.status),["proved","proved"]);
  const {machine}=await enforcedProgram(gamma,file);
  storeFor(machine,{req:"q",amount:3},({db,send,snapshot})=>{
    const [,other]=db.claimPendingOutbox("desk",7,machine.protocol.command);
    const before=snapshot();
    assert.throws(()=>send({kind:other.kind+"::Fail",payload:"invalid",attemptId:other.attemptId,
      claimGen:other.claimGen}),/budget_target/);
    assert.deepEqual(snapshot(),before);
    assert.equal(send({kind:"Cancel",eventId:"cancel"}).state.tag,"Draining");
  });
});

const parcel=`module Parcel version 1
event { DropLeft DropRight Change(String) Dispatch }
external Recorder {
  send readonly scan(label: String, timeout: Duration) -> Done | TimedOut
  send readonly mark(label: String, timeout: Duration) -> Done | TimedOut
}
states v1 { Ready { left: Option<String>, right: Option<String> } Busy terminal Finished }
machine Parcel(batch: String) uses Recorder {
  init() => enter Ready { left: Some("📦:" + batch), right: Some(batch + ":雪") }
  state Ready(s) after 3s => LastCall {
    on DropLeft => stay Ready { left: None, right: s.right }
    on DropRight => stay Ready { left: s.left, right: None }
    on Change(n) => if n == "bad" {
      stay Ready { left: s.left, right: s.right }
    } else { stay Ready(s) }
    on Dispatch | LastCall => {
      if let Some(x) = s.left { send Recorder.scan(x, timeout: 1s) }
      if let Some(y) = s.right { send Recorder.mark(y, timeout: 1s) }
      enter Busy
    }
  }
  state Busy {
    ignore DropLeft, DropRight, Change, Dispatch
    on Recorder.scan::{Done | TimedOut} | Recorder.mark::{Done | TimedOut} => enter Finished
  }
}
contract {
  enforce scan_ok on Recorder.scan(x) => x == "📦:" + batch
  enforce mark_ok on Recorder.mark(y) => y == batch + ":雪"
}`;

test("induction includes a rarely taken stay even when all four subsets have SQLite examples",async t=>{
  for (const changed of [false,true]) {
    const source=changed ? parcel.replace("left: s.left, right: s.right","left: s.left, right: Some(n)") : parcel;
    const {rows,file}=await inspect(t,source);
    assert.equal(rows.length,2);
    for (const r of rows) {
      assert.equal(r.admission.status,changed?"refused":"proved",r.admission.reason);
      if (changed) {
        assert.match(r.admission.reason,/incoming route/);
        assert.deepEqual(r.admission.refusals.map(x=>x.mask).sort(),[2,3]);
        for (const {inputs,rule} of r.admission.refusals) {
          assert.ok(inputs.some(x=>x.event?.kind==="Change" && x.event.payload==="bad"));
          assert.equal(rule.name,"mark_ok");
        }
      }
      assert.deepEqual(r.examples.map(e=>e.mask).sort(),[0,1,2,3]);
    }
    const {machine}=await enforcedProgram(gamma,file);
    for (const timer of [false,true]) storeFor(machine,{batch:"x"},({send,rows,fire,snapshot})=>{
      send({kind:"DropRight",eventId:"drop"});
      send({kind:"Change",payload:"bad",eventId:"change"});
      const event=timer?fire():{kind:"Dispatch",eventId:"go"};
      const before=snapshot();
      if (changed) {
        assert.throws(()=>send(event),/mark_ok/);
        assert.deepEqual(snapshot(),before);
      } else {
        send(event);
        assert.deepEqual(rows("outbox").map(x=>JSON.parse(x.payload_json)),[{label:"📦:x"}]);
      }
    });
  }
});

test("a stored append justifies each of its subexpressions, with their original grouping",async t=>{
  const nested=parcel.replaceAll('"📦:" + batch','("📦:" + batch) + "!"');
  const regrouped=nested.replace('x == ("📦:" + batch) + "!"','x == "📦:" + (batch + "!")');
  for (const [source,status] of [[nested,"proved"],[regrouped,"open"]]) {
    const {rows}=await inspect(t,source);
    assert.deepEqual(rows.map(r=>r.admission.status),[status,status]);
    assert.ok(rows.every(r=>r.examples.length===4));
  }
});

const dual=`module Dual version 1
type Allowed = Int where self != 713
event { Open Send(Int) }
external Recorder {
  send readonly scan(label: Int, timeout: Duration) -> Done | TimedOut
  send readonly mark(label: Allowed, timeout: Duration) -> Done | TimedOut
}
states v1 { Idle Ready Busy terminal Finished }
machine Dual uses Recorder {
  init() => enter Idle
  state Idle { defer Send on Open => enter Ready }
  state Ready {
    ignore Open
    on Send(n) => {
      send Recorder.scan(n, timeout: 1s)
      send Recorder.mark(n, timeout: 1s)
      enter Busy
    }
  }
  state Busy {
    ignore Send, Open
    on Recorder.scan::{Done | TimedOut} | Recorder.mark::{Done | TimedOut} => enter Finished
  }
}
contract {
  enforce scan_ok on Recorder.scan(x) => x == x
  enforce mark_ok on Recorder.mark(y) => y == y
}`;

test("a payload refinement is an obligation, including on a replayed caller",async t=>{
  for (const typed of [true,false]) {
    const {file,rows}=await inspect(t,typed?dual.replace("Send(Int)","Send(Allowed)"):dual);
    const [row]=rows;
    assert.equal(row.admission.status,typed?"proved":"refused",row.admission.reason);
    assert.equal(row.replays[0].decision,1);
    const {machine}=await enforcedProgram(gamma,file);
    storeFor(machine,{},({send,rows,snapshot})=>{
      const event={kind:"Send",eventId:"test",payload:713};
      if (typed) assert.throws(()=>send(event),RefinementError);
      else {
        assert.ok(send(event).deferred);
        const before=snapshot();
        assert.throws(()=>send({kind:"Open",eventId:"open"}),RefinementError);
        assert.deepEqual(snapshot(),before);
      }
      assert.deepEqual(rows("outbox"),[]);
    });
  }
});

test("two calls to one guarded operation use independent request values",async t=>{
  const pair=dual.replace("send Recorder.scan(n,","send Recorder.mark(2,");
  for (const typed of [true,false]) {
    const {rows:[row]}=await inspect(t,typed?pair.replace("Send(Int)","Send(Allowed)"):pair);
    assert.equal(row.admission.status,typed?"proved":"refused",row.admission.reason);
    const {requests,batch,decision}=row.replays[0];
    assert.deepEqual(requests.map(q=>[q.kind,q.payload.label]),
      [["Recorder.mark",2],["Recorder.mark",batch.order[decision].input.payload]]);
  }
});

for (const fault of ["omit","skip","database"]) test("reject a host mutation · "+fault,async t=>{
  const proto=SqliteGammaStore.prototype, dispatch=proto.dispatchEvent;
  let hits=0;
  t.mock.method(proto,"dispatchEvent",function(m,id,event,...rest) {
    if (event.kind!==(fault==="database"?"Cancel":"CheckTimedOut")) return dispatch.call(this,m,id,event,...rest);
    if (fault==="database") {
      const result=dispatch.call(this,m,id,event,...rest);
      hits+=this.db.prepare("UPDATE outbox SET payload_json='{}' WHERE kind='Checks.cancel_compliance'").run().changes;
      return result;
    }
    const protocol={...m.protocol,decision(version,out,...other) {
      if (out.outboxCmds.length===2) {
        hits++;
        if (fault==="skip") return;
        out={...out,outboxCmds:out.outboxCmds.slice(0,1)};
      }
      return m.protocol.decision(version,out,...other);
    }};
    return dispatch.call(this,{...m,protocol},id,event,...rest);
  });
  const {report,rows,text}=await inspect(t);
  assert.ok(hits>0);
  assert.equal(report.status,"disagreement",report.error);
  assert.match(report.error,fault==="database"?/SQLite queue/:/validation/);
  assert.ok(report.rows.every(r=>r.admission?.status!=="proved"));
  assert.deepEqual(rows,[]);
  assert.equal(text,"");
});

for (const channel of ["Cancel","CheckTimedOut"]) test("a refusal must leave the whole store alone · "+channel,async t=>{
  const proto=SqliteGammaStore.prototype, dispatch=proto.dispatchEvent;
  let hits=0;
  t.mock.method(proto,"dispatchEvent",function(m,id,event,...rest) {
    try { return dispatch.call(this,m,id,event,...rest); }
    catch (e) {
      if (event.kind===channel && e instanceof ContractError && /compliance_target/.test(e.message))
        hits+=this.db.prepare("DELETE FROM timers").run().changes;
      throw e;
    }
  });
  const source=payout.replace('job == req + ":compliance"','job == req + ":compliance" && owner != "rare-☕"');
  const {report,text}=await inspect(t,source);
  assert.ok(hits>0);
  assert.equal(report.status,"disagreement",report.error);
  assert.match(report.error,/changed durable work/);
  assert.equal(text,"");
});

test("one replayed rollback takes priority over the passing examples",t=>{
  const source=payout.replace('job == req + ":compliance"','job == req + ":compliance" && owner != "rare-☕"');
  const {file,dir}=fixture(t,source);
  writeFileSync(join(dir,"approval.gamma"),read("approval"));
  const job=spawnSync(gamma,["review",file,"--brief"],{encoding:"utf8",timeout:120000});
  assert.ifError(job.error);
  assert.equal(job.stderr,"");
  assert.equal(job.status,1,job.stdout);
  assert.match(job.stdout,/^REVIEW /);
  assert.match(job.stdout,/Checking \+ CheckTimedOut rolled back at compliance_target/);
  assert.match(job.stdout,/Checking \+ Cancel rolled back at compliance_target/);
});
