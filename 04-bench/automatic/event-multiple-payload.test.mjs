import assert from "node:assert/strict";
import {execFileSync,spawnSync} from "node:child_process";
import {readFileSync} from "node:fs";
import {join} from "node:path";
import {test} from "node:test";
import {createRunner,RefinementError,SqliteGammaStore} from "@gamma/runtime";
import {checkedJointRefusals,checkedMultiple,eventMultiple} from "../../compiler/bin/model/event-multiple.mjs";
import {enforcedProgram} from "../../compiler/bin/model/compare-rules.mjs";
import {guardCoverage} from "../../compiler/bin/model/guard-evidence.mjs";
import {guardPlan,requestPlan} from "../../compiler/bin/model/guard-provenance.mjs";
import {brief} from "../../compiler/bin/model/brief.mjs";
import {multipleLines} from "../../compiler/bin/model/event-multiple-text.mjs";
import {compile,hash} from "../../compiler/bin/model/load.mjs";
import {fixture,gamma} from "./choice-cases.mjs";

// Identical operation, guard and line. Only the ordinal and argument
// separate the sends. Replaying Open would cancel an existing timer.
const source=`module Printer version 1
type Allowed = Int where self != 713
event { Open Send { first: Int, second: Int } }
external Recorder {
  send readonly mark(label: Allowed, timeout: Duration) -> Done | TimedOut
}
states v1 { Idle Ready Busy terminal Finished }
machine Printer uses Recorder {
  init() => enter Idle
  state Idle after 1h => Stop {
    defer Send
    on Open => enter Ready
    on Stop => enter Finished
  }
  state Ready {
    ignore Open
    on Send(n) => {
      send Recorder.mark(n.first, timeout: 1s) send Recorder.mark(n.second, timeout: 1s)
      enter Busy
    }
  }
  state Busy {
    ignore Send, Open
    on Recorder.mark::{Done | TimedOut} => enter Finished
  }
}
contract { enforce allowed on Recorder.mark(y) => y == y }`;

async function inspect(t,text=source) {
  const {file,dir}=fixture(t,text),{digest,bindings}=await compile(gamma,file);
  const report=JSON.parse(JSON.stringify(await eventMultiple(gamma,file,digest,dir)));
  assert.equal(report.status,"analyzed",report.error);
  const [row]=checkedMultiple(report,digest);
  assert.ok(row,report.rows[0]?.reason);
  const refusals=checkedJointRefusals(report,digest).map(x=>x.refusal);
  for (const {proof,rule} of refusals) {
    const path=join(dir,proof.file);
    assert.equal(hash(readFileSync(path)),proof.digest);
    assert.deepEqual(proof.expected,rule.error==="RefinementError"?["sat","unsat","sat"]:["sat"]);
    assert.deepEqual(execFileSync("z3",[path],{encoding:"utf8"}).trim().split(/\s+/),proof.expected);
  }
  return {refusals,m:bindings.printerMachine,report,row,digest};
}

// Fixed inputs and ordinary generated machine, independent of path
// search, solver, refusal observer and scripted runner.
function oracle(machine,payload,early,expected) {
  const trace=[],ids=[];
  const db=new SqliteGammaStore({dbPath:":memory:",bootId:"oracle",nowMs:()=>37,onTrace:x=>trace.push(x)});
  const m={...machine,step(state,event,allocate,...args) {
    return machine.step(state,event,()=>{
      const id=allocate();
      ids.push(id);
      return id;
    },...args);
  }};
  const send=e=>db.dispatchEvent(m,"test",e);
  const snapshot=()=>["envelopes","timers","outbox","deferred_inbox","consumed_events","machine_owners"]
    .map(table=>db.db.prepare("SELECT * FROM "+table+" ORDER BY rowid").all());
  try {
    db.createInstance(m,"test",{});
    const entry={kind:"Open",eventId:"release"}, bad={kind:"Send",payload,eventId:"job"};
    if (!early) send(entry);
    if (early && expected.length) assert.ok(send(bad).deferred);
    const before=snapshot(), n=trace.length;
    assert.throws(()=>send(early && expected.length?entry:bad),e=>
      e instanceof RefinementError && e.typeName==="Allowed" && e.value===713);
    assert.deepEqual(ids,expected);
    assert.deepEqual(snapshot(),before);
    assert.equal(trace.length,n);
    assert.equal(db.getState("test").state.tag,early?"Idle":"Ready");
    assert.equal(before[2].length,0);
    assert.equal(before[3].length,Number(early && !!expected.length));
  } finally { db.close(); }
}

test("a legal input can fail while building either request, directly and during FIFO replay",async t=>{
  const {m,refusals,report,digest}=await inspect(t);
  assert.deepEqual(refusals.map(r=>r.site),[0,1]);
  for (const [i,r] of refusals.entries()) {
    assert.equal(r.rule.error,"RefinementError");
    assert.equal(r.rule.operation,"Recorder.mark");
    assert.equal(r.rule.line,source.split("\n").findIndex(s=>s.includes("send Recorder.mark"))+1);
    assert.equal(r.rule.name,"Allowed");
    assert.equal(r.rule.value,713);
    assert.equal(r.field,"sent.label");
    assert.equal(r.inputs.at(-1).event.payload[i?"second":"first"],713);
    assert.deepEqual(r.allocated,i?[1,2]:[1]);
    assert.equal(r.commands,undefined);
    assert.deepEqual(r.replay.inputs.map(x=>x.event?.kind??"init"),["init","Send","Open"]);
    assert.equal(r.replay.decision,1);
    assert.deepEqual(r.replay.event.payload,r.inputs.at(-1).event.payload);
    assert.equal(r.replay.prior.tag,"Idle");
    for (const early of [false,true]) oracle(m,i?{first:2,second:713}:{first:713,second:2},early,i?[1,2]:[1]);
  }
  const text=multipleLines(report,digest).join("\n");
  assert.match(text,/request 2 Recorder.mark L\d+ failed the Allowed check on sent.label/);
  assert.match(text,/Open rolled back and left it buffered/);
  for (const edit of [r=>r.site++,r=>r.rule.value++,r=>r.allocated.pop(),r=>r.replay.inputs.reverse(),r=>r.field="other"]) {
    const stale=structuredClone(report);
    edit(stale.rows[0].admission.refusals[0]);
    assert.deepEqual(checkedJointRefusals(stale,digest),[]);
  }
});

test("one failed execution in the CLI keeps both independently replayed sites visible",t=>{
  const {file,dir}=fixture(t,source),out=join(dir,"review");
  const job=spawnSync(gamma,["review",file,"--out",out],{encoding:"utf8",timeout:120000});
  assert.ifError(job.error);
  assert.equal(job.status,1,job.stderr);
  const report=JSON.parse(readFileSync(join(out,"report.json")));
  assert.equal(report.status,"failed");
  const summary=brief(report);
  for (const site of [1,2]) {
    const label="request "+site+" Recorder.mark";
    assert.ok(summary.includes(label+" (Allowed)"),summary);
    assert.ok(job.stdout.includes(label+" L"),job.stdout);
  }
  assert.equal(job.stdout.match(/Open rolled back and left it buffered/g)?.length,2);
});

test("a rejected inbound caller never reaches the outbound assertion",async t=>{
  const {m,refusals,row}=await inspect(t,source.replace("first: Int, second: Int","first: Allowed, second: Allowed"));
  assert.equal(row.admission.status,"proved");
  assert.deepEqual(refusals,[]);
  for (const early of [false,true]) oracle(m,{first:4,second:713},early,[]);
});

test("an inactive send does not consume the next request ID",async t=>{
  const conditional=source.replace("first: Int","first: Option<Int>")
    .replace("send Recorder.mark(n.first, timeout: 1s)","if let Some(a) = n.first { send Recorder.mark(a, timeout: 1s) }")
    .replace("send Recorder.mark(n.second, timeout: 1s)","if let None = n.first { send Recorder.mark(n.second, timeout: 1s) }");
  const {m,refusals}=await inspect(t,conditional);
  const r=refusals.find(x=>x.mask===2);
  assert.equal(r.site,1);
  assert.deepEqual(r.active,[1]);
  assert.deepEqual(r.allocated,[1]);
  assert.equal(r.replay.event.payload.first.tag,"None");
  for (const early of [false,true]) oracle(m,{first:{tag:"None"},second:713},early,[1]);
});

test("the second failing send requires a legal first argument even when only one value works",async t=>{
  const {row,refusals}=await inspect(t,source.replace("!= 713","== 713"));
  assert.deepEqual(row.examples[0].requests.map(q=>q.payload.label),[713,713]);
  assert.deepEqual(refusals.map(r=>r.site),[0,1]);
  const second=refusals[1];
  assert.equal(second.inputs.at(-1).event.payload.first,713);
  assert.notEqual(second.rule.value,713);
  assert.deepEqual(second.replay.event.payload,second.inputs.at(-1).event.payload);
});

test("only the first failure can identify a request, even when two values would fail",async t=>{
  const both=await inspect(t,source.replace("n.second","n.first"));
  assert.deepEqual(both.refusals.map(r=>r.site),[0]);
  const helper=source.replace("event {","fn narrow(x: Allowed) -> Int { x }\nevent {")
    .replace("on Send(n) => {","on Send(n) => { let v = narrow(n.first)");
  const earlier=await inspect(t,helper);
  assert.deepEqual(earlier.refusals.map(r=>r.site),[1]);
  const changed=await inspect(t,source.replace("713","717"));
  assert.deepEqual(changed.refusals.map(r=>r.rule.value),[717,717]);
});

test("typed guard failures and refinement failures on the same site have distinct evidence",async t=>{
  const {refusals,report,digest}=await inspect(t,source.replace("y == y","y != 714"));
  const text=multipleLines(report,digest).join("\n");
  for (const site of [0,1]) {
    const [guard,refinement]=refusals.filter(r=>r.site===site);
    assert.equal(guard.rule.name,"allowed");
    assert.equal(guard.commands[site].payload.label,714);
    assert.ok(text.includes("rejected Recorder.mark (request "+(site+1)+")"));
    assert.equal(refinement.rule.name,"Allowed");
    assert.equal(refinement.rule.value,713);
    assert.equal(refinement.commands,undefined);
  }
});

const bare=source.split("contract")[0];

test("removing a tautological guard keeps both sites and both replay failures",async t=>{
  const {refusals,m}=await inspect(t,bare);
  assert.deepEqual(refusals.map(x=>[x.site,x.rule.value,!!x.replay]),[[0,713,true],[1,713,true]]);
  oracle(m,{first:2,second:713},true,[1,2]);
  const {report,row,digest}=await inspect(t,bare.replace("first: Int, second: Int","first: Allowed, second: Allowed"));
  assert.equal(row.admission.status,"proved",row.admission.reason);
  assert.deepEqual(row.admission.sites.map(s=>s.rules),[[],[]]);
  const text=multipleLines(report,digest).join("\n");
  assert.match(text,/all active requests pass payload validation together/);
  assert.doesNotMatch(text,/context-dependent guards/);
});

test("one guarded site cannot hide the next unguarded one or change the release inventory",async t=>{
  const mixed=source.replace("external Recorder {","external Recorder {\n  send readonly note(label: Allowed, timeout: Duration) -> Done | TimedOut")
    .replace("send Recorder.mark(n.second","send Recorder.note(n.second")
    .replace("on Recorder.mark::","on Recorder.note::{Done | TimedOut} => enter Finished\n    on Recorder.mark::")
    .replace("y == y","y != 714");
  const {file}=fixture(t,mixed),p=await enforcedProgram(gamma,file);
  const {checks}=requestPlan(gamma,file), old=guardPlan(gamma,[file,file]).checks;
  assert.deepEqual(old.map(x=>x.operation),["Recorder.mark"]);
  assert.deepEqual(checks.map(x=>x.operation),["Recorder.note","Recorder.mark"]);
  guardCoverage([p,p],old);
  guardCoverage([p,p],checks,{allRequests:true});
  for (const partial of [old,[old[0],old[0]],[checks[0]]])
    assert.throws(()=>guardCoverage([p,p],partial,{allRequests:true}));
  assert.throws(()=>guardCoverage([p,p],checks));
  const {refusals}=await inspect(t,mixed);
  assert.deepEqual(refusals.map(r=>[r.site,r.rule.operation,r.rule.error]),[
    [0,"Recorder.mark","ContractError"],[0,"Recorder.mark","RefinementError"],[1,"Recorder.note","RefinementError"]]);
});

test("a host skipping the unguarded payload checks invalidates otherwise correct rows",async t=>{
  const {file}=fixture(t,bare), proto=SqliteGammaStore.prototype, dispatch=proto.dispatchEvent;
  let skipped=0;
  t.mock.method(proto,"dispatchEvent",function(m,...args) {
    const protocol={...m.protocol,decision(version,out,...rest) {
      if (out.outboxCmds.length===2) { skipped++; return; }
      return m.protocol.decision(version,out,...rest);
    }};
    return dispatch.call(this,{...m,protocol},...args);
  });
  const report=await eventMultiple(gamma,file);
  assert.ok(skipped);
  assert.equal(report.status,"disagreement");
  assert.match(report.error,/validation/);
  assert.deepEqual(checkedMultiple(report,report.digest),[]);
});

test("a real timer failure records its durable generation and never fabricates caller replay",async t=>{
  const timer=source.replace("machine Printer","machine Printer(number: Int)")
    .replace("state Ready {","state Ready after 1s => Tick {")
    .replace("ignore Open\n    on Send(n)","ignore Open, Send\n    on Tick")
    .replace("n.first","2").replace("n.second","number");
  const {refusals:[r]}=await inspect(t,timer);
  assert.equal(r.inputs[0].init.number,713);
  assert.equal(r.inputs.at(-1).event.timerId,2);
  assert.equal(r.replay,undefined);
});

for (const fault of ["replace error","allocation","skip admission","skip validation","lost inbox","lost timer"])
  test("SQLite must reproduce the exact failed decision and rollback · "+fault,async t=>{
    const {file}=fixture(t,source), proto=SqliteGammaStore.prototype, dispatch=proto.dispatchEvent;
    let hits=0;
    t.mock.method(proto,"dispatchEvent",function(m,id,event,...args){
      const deferred=this.db.prepare("SELECT event_json FROM deferred_inbox ORDER BY seq LIMIT 1").get();
      const direct=event.kind==="Send" && event.payload.second===713 && this.getState(id).state.tag==="Ready";
      const replay=event.kind==="Open" && deferred && JSON.parse(deferred.event_json).payload.second===713;
      if ((fault==="allocation" || fault==="replace error")?!direct:!replay)
        return dispatch.call(this,m,id,event,...args);
      hits++;
      const changed={...m};
      if (fault==="allocation") changed.step=(s,e,allocate,...rest)=>m.step(s,e,()=>allocate()+1,...rest);
      if (fault==="skip admission") changed.protocol={...m.protocol,event(){}};
      if (fault==="skip validation") changed.protocol={...m.protocol,decision(){}};
      try { return dispatch.call(this,changed,id,event,...args); }
      catch (e) {
        if (fault==="replace error") throw new RefinementError(e.typeName,e.predicate,e.value);
        if (fault==="lost inbox") this.db.exec("DELETE FROM deferred_inbox");
        if (fault==="lost timer") this.db.exec("DELETE FROM timers");
        throw e;
      }
    });
    const report=await eventMultiple(gamma,file);
    assert.ok(hits);
    assert.equal(report.status,"disagreement",report.error);
    assert.deepEqual(checkedJointRefusals(report,report.digest),[]);
    assert.deepEqual(checkedMultiple(report,report.digest),[]);
  });

const delayed=`module Printer version 1
type Allowed = Instant where self != 7531
external Recorder {
  send readonly mark(label: Allowed, timeout: Duration) -> Done | TimedOut
}
states v1 { Ready Busy terminal Finished }
machine Printer uses Recorder {
  init() => enter Ready
  state Ready after 3s => Tick {
    on Tick => {
      send Recorder.mark(now, timeout: 1s)
      send Recorder.mark(now, timeout: 1s)
      enter Busy
    }
  }
  state Busy {
    on Recorder.mark::{Done | TimedOut} => enter Finished
  }
}`;

test("a timer due at 3000 can fail only at 7531, or only pass then",async t=>{
  const event={kind:"Tick",timerId:1,payload:{at:3000}};
  const {row,refusals,m}=await inspect(t,delayed);
  assert.deepEqual(row.examples[0].inputs.at(-1),{atMs:3000,event});
  assert.deepEqual(refusals.map(r=>r.inputs.at(-1)),[{atMs:7531,event}]);
  const exact=await inspect(t,delayed.replace("!= 7531","== 7531"));
  assert.deepEqual(exact.row.examples[0].inputs.at(-1),{atMs:7531,event});
  assert.deepEqual(exact.refusals[0].inputs.at(-1),{atMs:3000,event});
  const early=await inspect(t,delayed.replace("7531","2999"));
  assert.equal(early.row.admission.status,"open");
  assert.deepEqual(early.refusals,[]);
  const late=await inspect(t,delayed.replace("7531","3000"));
  assert.deepEqual(late.row.examples[0].inputs.at(-1),{atMs:3001,event});
  for (const at of [7530,7531,7532]) {
    let now=0;
    const calls=[],db=new SqliteGammaStore({dbPath:":memory:",bootId:"actual",nowMs:()=>now});
    try {
      const run=createRunner(m,db,{async execSend(q){calls.push(q.payload.label);return {tag:"Done"};},execEmit:assert.fail});
      run.create("item",{});
      now=at;
      if (at===7531) {
        await assert.rejects(run.pump("item"),e=>e instanceof RefinementError && e.value===7531);
        assert.equal(db.findDueTimers("item",now)[0].dueAtMs,3000);
        assert.equal(db.getState("item").state.tag,"Ready");
        assert.deepEqual(calls,[]);
      } else {
        await run.pump("item");
        assert.deepEqual(calls,[at,at]);
        assert.equal(db.getState("item").state.tag,"Finished");
      }
    } finally { db.close(); }
  }
});
