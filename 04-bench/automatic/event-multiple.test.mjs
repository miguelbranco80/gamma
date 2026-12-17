// Check the independent source walk, re-run each persisted query, and
// exercise the application as well as the host with altered behavior.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {readFileSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {test} from "node:test";
import {ArithmeticError,ContractError,SqliteGammaStore} from "@gamma/runtime";
import {enforcedProgram} from "../../compiler/bin/model/compare-rules.mjs";
import {multipleProof} from "../../compiler/bin/model/event-multiple-proof.mjs";
import {multipleLines} from "../../compiler/bin/model/event-multiple-text.mjs";
import {checkedMultiple,eventMultiple} from "../../compiler/bin/model/event-multiple.mjs";
import {inductionPlan} from "../../compiler/bin/model/induction.mjs";
import {hash} from "../../compiler/bin/model/load.mjs";
import {fixture,gamma} from "./choice-cases.mjs";

const read=path=>readFileSync(join(import.meta.dirname,"..",path),"utf8");
const dispatch=read("auto-holdout/dispatch/dispatch.gamma"), payout=read("exp2-payout/payout.gamma");
const approval=read("exp2-payout/approval.gamma");
async function inspect(t,source) {
  const {file,dir}=fixture(t,source);
  writeFileSync(join(dir,"approval.gamma"),approval);
  const raw=JSON.parse(execFileSync(gamma,["__induction-plan",file],{encoding:"utf8",maxBuffer:16<<20}));
  const digest=hash(raw.source), report=JSON.parse(JSON.stringify(await eventMultiple(gamma,file,digest,dir)));
  const rows=checkedMultiple(report,digest), text=multipleLines(report,digest).join("\n");
  const sites=raw.coverage.filter(([state,event,,,,rs])=>rs.length===1 && rs[0][3].length>1 &&
    (raw.callers.includes(event) || raw.timers.some(x=>x.state===state && x.event===event)));
  assert.deepEqual(report.rows.map(r=>[r.state,r.event,r.line]),sites.map(x=>x.slice(0,3)));
  for (const {claim,proof,examples,targets,replays} of rows) {
    const {state,event,timer,delayMs,activations,freshExcluded,cells:[c]}=claim;
    const exit=sites.find(([s,e])=>s===state && e===event)[5][0];
    const trigger=raw.timers.find(x=>x.state===state && x.event===event);
    assert.equal(timer,!!trigger);
    assert.equal(delayMs,trigger?.delayMs);
    assert.deepEqual([c.to,c.entered,c.line,c.requests.map(q=>[q.operation,q.kind,q.line,!!q.when]),
      [],c.arm ? [c.arm.event,c.arm.delayMs] : null],exit);
    const script=join(dir,proof.file);
    assert.equal(hash(readFileSync(script)),proof.digest);
    const run=execFileSync("z3",[script],{encoding:"utf8"}).trim().split("\n");
    assert.deepEqual(run,proof.expected);
    assert.equal(run[0],"sat");
    assert.equal(run.at(-1),"unsat");
    assert.equal(activations.length,2**exit[3].length);
    for (const [mask,a] of activations.entries()) {
      assert.equal(a.mask,mask);
      assert.deepEqual(a.sites,exit[3].flatMap((_,i)=>mask&(1<<i)?[i]:[]));
    }
    const wanted=activations.filter(x=>x.typed && !freshExcluded.includes(x.mask)).map(x=>x.mask);
    assert.equal(targets,wanted.length);
    assert.deepEqual(examples.map(x=>x.mask).sort((a,b)=>a-b),wanted);
    for (const e of [...examples,...(replays??[])]) {
      assert.deepEqual(e.requests.map(x=>x.kind),activations[e.mask].sites.map(i=>exit[3][i][0]));
      assert.deepEqual(e.requests.map(x=>x.attemptId),e.batch.order[e.decision].queued);
    }
  }
  return {file,digest,report,rows,text};
}

test("Revise changes both requests, replaces the timer and retires the old attempts",async t=>{
  const {file,rows,text}=await inspect(t,dispatch);
  assert.equal(rows.length,1);
  const [{claim,examples:[e]}]=rows;
  assert.deepEqual(claim.activations.map(a=>a.typed),[false,false,false,true]);
  assert.deepEqual(claim.freshExcluded,[]);
  assert.match(text,/caller Revise/);
  assert.match(text,/next.closes = now \+ 10s/);
  assert.match(text,/sent.press = "Hill"/);
  assert.ok(text.split("\n").every(s=>s.length<=126));
  const {atMs,event}=e.inputs.at(-1), {run}=event.payload;
  assert.ok(atMs>0);
  assert.notEqual(run.artwork,e.prior.value.run.artwork);
  assert.notEqual(run.copies,e.prior.value.run.copies);
  assert.deepEqual(e.requests.map(q=>[q.kind,q.payload,q.timeoutMs,q.safeUntilMs,q.readonly]),
    ["Pier","Hill"].map(press=>["Press.quote."+press.toLowerCase(),{press,run},12000,null,true]));
  assert.deepEqual(e.batch.attempts.map(a=>a.status),["Cancelled","Cancelled","Pending","Pending"]);
  assert.deepEqual(e.batch.alarms.map(a=>[a.name,a.due,a.status]),
    [["Select",10000,"Cancelled"],["Select",atMs+10000,"Active"]]);

  // A trial with two present offers distinguishes reset from retention.
  const {machine:m}=await enforcedProgram(gamma,file);
  let now=50;
  const store=new SqliteGammaStore({dbPath:":memory:",bootId:"review",nowMs:()=>now});
  t.after(()=>store.close());
  const old={artwork:"old",copies:12}, fresh={artwork:"new",copies:7};
  store.createInstance(m,"shop",{order:"invoice",due:30000,run:old,budget:54});
  for (const q of store.claimPendingOutbox("shop",now,m.protocol.command)) {
    const payload={press:q.payload.press,run:old,ticket:"ticket",cents:52,ready:16000,expires:19000};
    store.dispatchEvent(m,"shop",{kind:q.kind+"::Offered",attemptId:q.attemptId,claimGen:q.claimGen,payload});
  }
  const saved=store.getState("shop").state.value;
  assert.deepEqual([saved.pier.tag,saved.hill.tag],["Some","Some"]);
  now=204;
  store.dispatchEvent(m,"shop",{kind:"Revise",eventId:"replacement",payload:{run:fresh}});
  assert.deepEqual(store.getState("shop").state,{tag:"Collecting",
    value:{run:fresh,closes:10204,budget:54,pier:{tag:"None"},hill:{tag:"None"}}});
  assert.deepEqual(store.claimPendingOutbox("shop",now,m.protocol.command).map(q=>q.payload),
    ["Pier","Hill"].map(press=>({press,run:fresh})));
});

test("Payout certifies every typed subset and excludes only zero from fresh executions",async t=>{
  const {rows,text,report}=await inspect(t,payout);
  assert.deepEqual(rows.map(x=>x.event),["CheckTimedOut","Cancel"],JSON.stringify(report.rows.map(r=>r.reason)));
  assert.match(text,/alarm CheckTimedOut after 30s/);
  assert.match(text,/if saved.compliance is present/);
  assert.match(text,/next.target.value = "checks_timed_out"/);
  assert.match(text,/without migration or restoration.*no requests/);
  assert.ok(text.split("\n").every(s=>s.length<=126));
  for (const {event,claim,examples,replays,proof} of rows) {
    const timer=event==="CheckTimedOut";
    assert.equal(claim.timer,timer);
    assert.deepEqual(claim.activations.map(x=>x.typed),[true,true,true,true]);
    assert.deepEqual(claim.freshExcluded,[0]);
    assert.deepEqual(proof.expected,["sat","sat","unsat","sat","sat","sat","sat","sat","sat","unsat"]);
    assert.equal(replays.length,3);
    for (const {mask,context:{req},prior,batch,requests,state} of [...examples,...replays]) {
      const expected=["budget","compliance"].filter((k,i)=>mask&(1<<i));
      assert.deepEqual(expected,["budget","compliance"].filter(k=>prior.value[k].tag==="Some"));
      assert.deepEqual(requests.map(q=>[q.kind,q.payload,q.timeoutMs,q.status,q.readonly]),
        expected.map(k=>["Checks.cancel_"+k,{req,checkId:req+":"+k},5000,timer?"Dispatched":"Pending",false]));
      assert.deepEqual(batch.attempts.slice(0,2).map(a=>a.status),
        ["budget","compliance"].map(k=>expected.includes(k)?"Cancelled":"Settled"));
      assert.deepEqual(batch.alarms.map(a=>[a.due,a.status]),[[30000,timer?"Fired":"Cancelled"]]);
      const target=timer?{tag:"ToRejected",value:"checks_timed_out"}:{tag:"ToCancelled"};
      assert.deepEqual(state,{tag:"Draining",value:{...prior.value,target}});
      assert.deepEqual(batch.emits,[{kind:"Host.log",payload:{event:timer?"checks_timed_out_draining":"payout_cancelling",req}}]);
    }
    for (const {batch} of replays) {
      assert.equal(batch.before.length,2);
      assert.deepEqual(batch.order.slice(1).map(x=>x.input),batch.before);
      assert.ok(batch.order.slice(1).every(x=>x.ignored));
      assert.deepEqual(batch.inbox,[]);
    }
  }
});

test("changing one site cannot be hidden by the other site's fields or by a matching timeout",async t=>{
  const {rows:[original]}=await inspect(t,dispatch);
  const changed=dispatch.replace('hill("Hill", change.run','hill("Hill", round.run');
  const {file,digest,rows:[row]}=await inspect(t,changed);
  const [e]=row.examples;
  assert.deepEqual(e.requests[1].payload.run,e.prior.value.run);
  assert.notDeepEqual(e.requests[0].payload.run,e.requests[1].payload.run);
  const plan=inductionPlan(gamma,file,digest,{events:true}), p=await enforcedProgram(gamma,file);
  const h=plan.handlers.find(h=>h.event==="Revise");
  assert.throws(()=>multipleProof(plan,p,h,original.claim.cells[0]),/conflicting/);
});

test("a blocked pair on one handler cannot use accepted subsets as joint evidence",async t=>{
  const i=payout.indexOf("on Cancel => {");
  assert.ok(i>0);
  const changed=payout.slice(0,i)+payout.slice(i).replace("Checks.cancel_compliance(req, ch.check_id,",
    "Checks.cancel_compliance(req, req,");
  const {rows,report}=await inspect(t,changed);
  assert.deepEqual(rows.map(x=>x.event),["CheckTimedOut"]);
  const bad=report.rows.find(x=>x.event==="Cancel");
  assert.equal(bad.status,"open");
  assert.ok(bad.gaps.includes("ContractError"));
  assert.match(bad.reason,/No joint SQLite commit/);
});

test("edited propositions and incomplete schema projections fail before playback",async t=>{
  const {file,digest,rows:[timeout]}=await inspect(t,payout);
  const plan=inductionPlan(gamma,file,digest,{events:true}), p=await enforcedProgram(gamma,file);
  const handler=x=>x.handlers.find(h=>h.event==="CheckTimedOut");
  for (const edit of [
    c=>c.requests.reverse(),c=>c.requests.pop(),c=>c.requests[0].values.pop(),
    c=>c.requests[1].values.at(-1).value.literal++,
    c=>c.requests[0].values[0].value.key="saved.compliance.#Some.check_id",
    c=>c.requests[1].when=c.requests[0].when,
    c=>c.options.pop(),c=>c.tags[0].tag="ToCancelled",c=>c.values[0].value.literal="approval_expired"
  ]) {
    const c=structuredClone(timeout.claim.cells[0]);
    edit(c);
    assert.throws(()=>multipleProof(plan,p,handler(plan),c));
  }
  for (const edit of [
    m=>delete m.states.find(s=>s.tag==="Draining").slots["saved.target.#as_ToRejected"],
    m=>delete handler(m).routes[0].updates["saved.target.#as_ToRejected"],
    m=>delete handler(m).routes[0].sends[1].fields["sent.check_id"],
    m=>delete handler(m).vars["saved.budget.#isSome"]
  ]) {
    const m=structuredClone(plan);
    edit(m);
    assert.throws(()=>multipleProof(m,p,handler(m)));
  }
  // The very same decision equations survive a weaker init. The
  // separate exclusion no longer follows once that state can be empty.
  const init=plan.handlers.find(k=>k.from===null).routes[0].updates;
  init["saved.budget.#isSome"]=init["saved.compliance.#isSome"]="false";
  const other=multipleProof(plan,p,handler(plan));
  assert.deepEqual(other.claim.cells,timeout.claim.cells);
  assert.ok(!other.claim.freshExcluded.includes(0));
});

test("a changed SQLite timeout in just the second pending request invalidates the report",async t=>{
  const proto=SqliteGammaStore.prototype, dispatchEvent=proto.dispatchEvent;
  let hit=0;
  t.mock.method(proto,"dispatchEvent",function(m,id,event,...rest) {
    const result=dispatchEvent.call(this,m,id,event,...rest);
    if (event.kind==="Revise") hit+=this.db.prepare(
      "UPDATE outbox SET timeout_ms=11000 WHERE kind='Press.quote.hill' AND status='Pending'").run().changes;
    return result;
  });
  const {report,rows,text}=await inspect(t,dispatch);
  assert.equal(hit,1);
  assert.equal(report.status,"disagreement");
  assert.match(report.error,/SQLite queue/);
  assert.deepEqual(rows,[]);
  assert.equal(text,"");
});

test("evidence binds the exact scope, proof, activations, commits and FIFO orders",async t=>{
  const {digest,report}=await inspect(t,payout);
  assert.deepEqual(checkedMultiple(report,"another build"),[]);
  for (const edit of [
    r=>r.claim.freshExcluded.pop(),r=>r.claim.activations[3].sites.reverse(),r=>r.claim.timer=false,
    r=>r.proof.expected.pop(),r=>r.claim.cells[0].requests[0].values.pop(),r=>r.examples.pop(),
    r=>r.examples[0].requests.reverse(),r=>r.replays[0].batch.before.pop(),r=>r.replays[0].batch.order.reverse()
  ]) {
    const changed=structuredClone(report);
    edit(changed.rows[0]);
    assert.deepEqual(checkedMultiple(changed,digest).map(r=>r.event),["Cancel"]);
    assert.doesNotMatch(multipleLines(changed,digest).join("\n"),/CheckTimedOut/);
  }
});

const pairs=`module Pair version 1
event { Submit { left: Option<Int>, right: Option<Int>, n: Int } }
external Register {
  send first(n: Int, timeout: Duration, safe_until: Instant) -> Done | TimedOut | Expired | UncertainCrash
  send second(n: Int, timeout: Duration, safe_until: Instant) -> Done | TimedOut | Expired | UncertainCrash
}
states v1 { Ready Waiting terminal Finished }
machine Pair uses Register {
  init() => enter Ready
  state Ready {
    on Submit(e) => {
      if let Some(a) = e.left { send Register.first(e.n, timeout: 1s, safe_until: now + 4s) }
      if let Some(b) = e.right { send Register.second(e.n, timeout: 2s, safe_until: now + 7s) }
      enter Waiting
    }
  }
  state Waiting {
    ignore Submit
    on Register.first::{Done | TimedOut | Expired | UncertainCrash} |
       Register.second::{Done | TimedOut | Expired | UncertainCrash} => enter Finished
  }
}`;

test("empty, either and both selected include a distinct absolute cutoff per site",async t=>{
  const {rows,text,report}=await inspect(t,pairs);
  assert.equal(rows.length,1,JSON.stringify(report));
  const [{claim,examples}]=rows;
  assert.deepEqual(claim.freshExcluded,[]);
  assert.deepEqual(examples.map(e=>e.mask).sort(),[0,1,2,3]);
  for (const {mask,inputs,requests} of examples) {
    const {atMs,event:{payload}}=inputs.at(-1);
    assert.equal(mask,Number(payload.left.tag==="Some")+2*Number(payload.right.tag==="Some"));
    const expected=[[1000,4000],[2000,7000]].flatMap(([timeout,cutoff],i)=>
      mask&(1<<i)?[[timeout,atMs+cutoff,payload.n]]:[]);
    assert.deepEqual(requests.map(q=>[q.timeoutMs,q.safeUntilMs,q.payload.n]),expected);
  }
  assert.match(text,/safe_until = now \+ 7s/);
});

test("overflow in the second cutoff rolls back the first request and caller receipt",async t=>{
  const {file}=fixture(t,pairs), {machine:m}=await enforcedProgram(gamma,file);
  const clock=Number.MAX_SAFE_INTEGER-6999;
  const store=new SqliteGammaStore({dbPath:":memory:",bootId:"clock",nowMs:()=>clock});
  t.after(()=>store.close());
  const left={tag:"Some",value:9};
  store.createInstance(m,"clock",{});
  const send=right=>store.dispatchEvent(m,"clock",{kind:"Submit",eventId:"once",payload:{left,right,n:3}});
  assert.throws(()=>send(left),ArithmeticError);
  assert.equal(store.getState("clock").state.tag,"Ready");
  assert.deepEqual(store.db.prepare("SELECT * FROM outbox").all(),[]);
  assert.ok(send({tag:"None"}).accepted);
  const rows=store.db.prepare("SELECT kind,safe_until_ms AS cutoff FROM outbox").all();
  assert.deepEqual(rows.map(q=>[q.kind,q.cutoff]),[["Register.first",clock+4000]]);
});

test("two separately admissible guards can exclude only the joint activation",async t=>{
  const {rows,file,report}=await inspect(t,pairs+`
contract {
  enforce small on Register.first(n) => n <= 0
  enforce large on Register.second(n) => n > 0
}`);
  assert.deepEqual(rows,[]);
  assert.equal(report.rows[0].status,"open");
  assert.ok(report.rows[0].gaps.includes("ContractError"));
  const {machine:m}=await enforcedProgram(gamma,file);
  const store=new SqliteGammaStore({dbPath:":memory:",bootId:"manual",nowMs:()=>97});
  t.after(()=>store.close());
  const some={tag:"Some",value:4}, none={tag:"None"};
  for (const n of [-1,1]) {
    const id=String(n);
    store.createInstance(m,id,{});
    const send=(left,right)=>store.dispatchEvent(m,id,{kind:"Submit",eventId:"submit",payload:{left,right,n}});
    assert.throws(()=>send(some,some),ContractError);
    assert.equal(store.getState(id).state.tag,"Ready");
    assert.deepEqual(store.claimPendingOutbox(id,97,m.protocol.command),[]);
    assert.ok(send(n<0?some:none,n>0?some:none).accepted);
    const [q]=store.claimPendingOutbox(id,97,m.protocol.command);
    assert.equal(q.kind,n<0?"Register.first":"Register.second");
    assert.equal(q.safeUntilMs,n<0?4097:7097);
  }
});
