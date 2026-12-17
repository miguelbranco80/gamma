import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {join} from "node:path";
import {test} from "node:test";
import {SqliteGammaStore} from "@gamma/runtime";
import {enforcedProgram} from "../../compiler/bin/model/compare-rules.mjs";
import {proveCases} from "../../compiler/bin/model/event-rules.mjs";
import {inductionPlan} from "../../compiler/bin/model/induction.mjs";
import {readSafety} from "../../compiler/bin/model/read-safety.mjs";
import {remoteBranches} from "../../compiler/bin/model/remote-rule-text.mjs";
import {checkedRemoteCoverage,remoteRules} from "../../compiler/bin/model/remote-rules.mjs";
import {countReplies} from "../../compiler/bin/model/reply-coverage.mjs";
import {fixture,gamma,rerunProof} from "../automatic/choice-cases.mjs";
import {programs} from "./edits.mjs";

const original=readFileSync(new URL("./original.gamma",import.meta.url),"utf8");
const event="Fleet.inspect::Open";
const start={job:"route-6",dock:"dock-8",van:"van-3",target:4};
const {job,dock,van}=start;
const match={dock,van}, wrong={dock:"other",van};
const racks={ready:12,floor:3,spaces:2,revision:71};
const empty={...racks,ready:3};
const spare={...racks,ready:4};

// These inputs, intermediate states, expected writes and clocks are
// independent of the generated examples and proposed decision rule.
function inspect(p,path,queue,supply) {
  const m=p.machine, trace=[];
  let now=100;
  const open=bootId=>new SqliteGammaStore({dbPath:path,bootId,nowMs:()=>now,
    onTrace:e=>trace.push([e.phase,e.stateTag])});
  let db=open("initial");
  const send=e=>db.dispatchEvent(m,"id",e);
  const claim=()=>{
    const claims=db.claimPendingOutbox("id",now,m.protocol.command);
    assert.equal(claims.length,1);
    const [{kind,attemptId,claimGen,payload}]=claims;
    assert.equal(kind,"Fleet.inspect");
    assert.deepEqual(payload,match);
    return {attemptId,claimGen};
  };
  try {
    db.createInstance(m,"id",start);
    const first=claim();
    for (const payload of queue) assert.ok(send({kind:"Scan",payload,eventId:String(++now)}).accepted);
    now=5100;
    assert.ok(send({...first,kind:"Fleet.inspect::TimedOut"}).accepted);
    db.close();
    db=open("retry");
    assert.equal(db.getState("id").state.tag,"Checking");
    const second=claim();
    assert.equal(second.attemptId,first.attemptId+1);
    now=5270;
    const answer={kind:event,payload:supply};
    assert.ok(!send({...answer,...first}).accepted);
    trace.length=0;
    assert.ok(send({...answer,...second}).accepted);
    db.close();
    db=open("committed");
    const state=db.getState("id").state;
    const inbox=db.db.prepare("SELECT event_json FROM deferred_inbox ORDER BY seq").all()
      .map(x=>JSON.parse(x.event_json).payload);
    const timers=db.db.prepare("SELECT name,due_at_ms,status FROM timers ORDER BY timer_id").all()
      .map(x=>[x.name,x.due_at_ms,x.status]);
    const pending=db.db.prepare("SELECT * FROM outbox WHERE status='Pending'").all()
      .map(x=>[x.kind,JSON.parse(x.payload_json),x.timeout_ms,x.safe_until_ms]);
    return {state,view:p.views.v1(state),inbox,timers,pending,trace};
  } finally { db.close(); }
}

function expected(tag,bikes,queue,prior,{revision=71,renew=false,terminal="No capacity"}={}) {
  const order={job,dock,van,bikes,revision}, deadline=95270;
  const view={status:tag==="Finished"?terminal:tag==="Scanning"?"Scan":"Reserving",bikes,code:""};
  const value=tag==="Scanning"?{order,deadline}:tag==="Finished"?view:order;
  const timer=status=>["WindowClosed",deadline,status];
  const timers=tag==="Finished"?[]:[...renew?prior.map(()=>timer("Cancelled")):[],
    timer(tag==="Scanning"?"Active":"Cancelled")];
  const pending=tag==="Reserving"?[["Fleet.hold",{order},5000,deadline]]:[];
  const inbox=tag==="Finished"?queue:[];
  const trace=[["Step",tag==="Finished"?"Finished":"Scanning"]];
  if (tag!=="Finished") for (const [i] of queue.entries()) trace.push(["Replay",i<prior.length?"Scanning":tag]);
  return {state:{tag,value},view,inbox,timers,pending,trace};
}

for (const {id,source} of programs(original)) test(id+" · the reply, replay and all three public fields",async t=>{
  const {dir,file}=fixture(t,source), p=await enforcedProgram(gamma,file);
  const plan=inductionPlan(gamma,file,p.info.digest);
  const remote=JSON.parse(JSON.stringify(await remoteRules(gamma,file,plan.digest,dir)));
  assert.ok(checkedRemoteCoverage(remote,plan.digest),remote.error);
  assert.equal(remote.totals.complete,remote.totals.handlers);
  const row=remote.rows.find(x=>x.event===event);
  assert.equal(row.status,"proved",row.reason);
  assert.deepEqual(row.claim.cells.map(c=>c.to).sort(),["Finished","Scanning"]);
  // The two outcomes of a single return can assign different fields.
  // A full matching permit can justify either copy, a refusal neither.
  for (const name of ["Fleet.hold::Issued","Fleet.lookup::Found"]) {
    const receipt=remote.rows.find(r=>r.event===name);
    const bikes=c=>c.values.find(v=>v.field==="saved.bikes");
    assert.deepEqual(receipt.claim.cells.map(c=>bikes(c).value),
      [{key:id==="m05"?"input.order.bikes":"saved.bikes"},{literal:0}]);
    if (id==="original") {
      const full=inductionPlan(gamma,file,plan.digest,{events:true});
      const cells=structuredClone(receipt.claim.cells);
      bikes(cells[1]).value={key:"saved.bikes"};
      assert.throws(()=>proveCases(full,full.handlers.find(h=>h.event===name),cells),/conflicting/);
      rerunProof(receipt,dir,["sat","sat","unsat"]);
    }
  }
  const readSafetyReport=await readSafety(gamma,file,plan.digest);
  const coverage=countReplies(plan,p,{remoteRules:remote,readSafety:readSafetyReport});
  assert.equal(coverage.totals.open,0);
  const fields=coverage.answers.filter(r=>r.event===event);
  assert.deepEqual(fields.map(r=>r.field).sort(),["v1.bikes","v1.code","v1.status"]);
  assert.ok(fields.every(r=>r.method==="composed"));
  const answer=coverage.commits.values.find(x=>x.event===event);
  if (id==="original") {
    const text=remoteBranches(event,row).join("\n");
    assert.match(text,/next.order.bikes = min\(/);
    assert.doesNotMatch(text,/next.order.bikes = \(0 if/);
  }
  const early=id!=="m02";
  const states=early?["Finished","Reserving","Scanning"]:["Finished","Scanning"];
  assert.deepEqual(answer.cases.map(c=>c.state).sort(),states);
  assert.equal(answer.method,early?"clock":"direct");
  rerunProof(row,dir,early?["sat","sat","unsat","sat","sat","sat","unsat","sat","unsat"]:["sat","sat","unsat"]);
  if (early) {
    assert.equal(row.commit.status,"proved",row.commit.reason);
    rerunProof(row.commit,dir,row.commit.proof.expected);
    const [{rule,excluded}]=row.fifoExclusions.clock.steps;
    assert.equal(rule.state,"Scanning");
    assert.deepEqual(excluded,["Finished"]);
    assert.deepEqual(row.buffered.map(t=>t.state.tag).sort(),states);
    const text=remoteBranches(event,row,{compact:true}).join("\n");
    assert.match(text,/Replay from Scanning cannot enter Finished/);
    assert.match(text,/Finished · no replay → commit Finished · all inputs stay buffered/);
    assert.match(text,/first Scan to enter Reserving → commit Reserving/);
    assert.equal(text.includes("each re-entry replaces WindowClosed at the same due time"),id==="m12");
    assert.equal(text.includes("safe_until = now + 90s"),id==="m07");
  } else {
    assert.equal(row.buffered,undefined);
    assert.equal(row.claim.fifo,undefined);
  }

  const queue=[wrong,match,{dock,van:"other"}];
  const retained=early?queue:[];
  const run=(name,q,stock)=>inspect(p,join(dir,name+".db"),q,stock);
  const tag=id==="m09"?"Finished":early?"Reserving":"Scanning";
  const count=id==="m08"?4:id==="m09"?0:2;
  assert.deepEqual(run("partial",queue,racks),expected(tag,count,retained,
    early && id!=="m03"?[wrong]:[],{renew:id==="m12"}));
  assert.deepEqual(run("empty",queue,empty),expected("Finished",0,retained,[]));
  const loaded=id!=="m09" && id!=="m15";
  assert.deepEqual(run("spare",[],spare),expected(loaded?"Scanning":"Finished",Number(loaded),[],[]));
});

test("an altered rejection and an altered outgoing order both reach the proved decisions",async t=>{
  const text=original.replace('display("No capacity", 0)','display("No room", 3)')
    .replace("revision: s.revision","revision: s.ready");
  const {dir,file}=fixture(t,text), p=await enforcedProgram(gamma,file);
  const report=await remoteRules(gamma,file);
  assert.ok(checkedRemoteCoverage(report,p.info.digest),report.error);
  const row=report.rows.find(r=>r.event===event);
  const shown=remoteBranches(event,row).join("\n");
  assert.match(shown,/next.order.revision = input.ready/);
  assert.match(shown,/next.bikes = 3 · next.code = "" · next.status = "No room"/);
  assert.deepEqual(inspect(p,join(dir,"accepted.db"),[match],racks),
    expected("Reserving",2,[match],[],{revision:12}));
  assert.deepEqual(inspect(p,join(dir,"refused.db"),[match],empty),
    expected("Finished",3,[match],[],{terminal:"No room"}));
});

test("corrupting just the order from a buffered caller invalidates the report",async t=>{
  const {file}=fixture(t,original), proto=SqliteGammaStore.prototype, dispatch=proto.dispatchEvent;
  let edits=0;
  t.mock.method(proto,"dispatchEvent",function(m,id,e,...args) {
    const buffered=e.kind===event && this.db.prepare("SELECT 1 FROM deferred_inbox").get();
    const result=dispatch.call(this,m,id,e,...args);
    if (buffered) edits+=this.db.prepare(
      "UPDATE outbox SET payload_json=json_set(payload_json,'$.order.revision',999) WHERE kind='Fleet.hold'"
    ).run().changes;
    return result;
  });
  const report=await remoteRules(gamma,file);
  assert.ok(edits);
  assert.equal(report.status,"disagreement",report.error);
  assert.equal(checkedRemoteCoverage(report,report.digest),undefined);
});
