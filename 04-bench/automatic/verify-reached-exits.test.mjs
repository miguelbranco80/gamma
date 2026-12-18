// A closed local question and a real prefix have different jobs. Recheck
// the proof script, then exercise the application directly in SQLite.
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {readFileSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import test from "node:test";
import {ArithmeticError,SqliteGammaStore} from "../../runtime/src/index.ts";
import {reachedExit,checkedClosure} from "../../compiler/bin/model/blocked-exits.mjs";
import {inductionPlan} from "../../compiler/bin/model/induction.mjs";
import {compile} from "../../compiler/bin/model/load.mjs";
import {fixture,gamma,rerunProof} from "./choice-cases.mjs";

const caller=`module Tariff
version 1
event { Order(Int) }
type Quantity = Int where self >= 1 && self <= 100
states v1 { Draft Holding(Int) terminal Closed(Int) }
machine Tariff(limit: Quantity) {
  init() => enter Draft
  state Draft {
    on Order(amount) => {
      if amount == limit && amount > 12 {
        enter Holding(0)
      } else { enter Closed(1) }
    }
  }
  state Holding(n) after 31d => Close {
    ignore Order
    on Close => enter Closed(420 / n)
  }
}
contract { liveness finishes: always (in Holding ~> in Closed) }`;
const branches=`module Tariff
version 1
type Quantity = Int where self >= 1 && self <= 100
states v1 { Holding(Int) terminal Closed(Int) }
machine Tariff(limit: Quantity) {
  init() => {
    if limit * 3 == 120 { enter Holding(0) }
    else { enter Closed(1) }
  }
  state Holding(n) after 31d => Close {
    on Close => enter Closed(420 / n)
  }
}`;
const blocked=["sat","unsat","sat","unsat","sat"];
const duration=31*86400000;

function verify(t,source,exit,policy) {
  const {file,dir}=fixture(t,source);
  const args=["verify",file,"--json","--require","Live_finishes","--out","evidence"];
  if (policy) {
    writeFileSync(join(dir,"owner.policy"),policy);
    args.push("--policy","owner.policy");
  }
  const r=spawnSync(gamma,args,{cwd:dir,encoding:"utf8",timeout:90000});
  assert.ifError(r.error);
  assert.equal(r.status,exit,r.stderr+r.stdout);
  const report=JSON.parse(r.stdout);
  assert.equal(report.claims[0].status,"bounded");
  const archive=join(dir,"evidence","evaluations");
  const {summary,reached}=JSON.parse(readFileSync(join(archive,"checks.json")));
  assert.deepEqual(summary,report.evaluations);
  return {file,report,reached,archive};
}

// No use of solver inputs or generated counterexamples. Dispatch by hand,
// verify the due date and check rollback or the actual terminal result.
async function outcome(file,limit,order,remaining=0,schedule=[]) {
  const {bindings:{tariffMachine:m}}=await compile(gamma,file);
  let now=0;
  const db=new SqliteGammaStore({dbPath:":memory:",bootId:"direct",nowMs:()=>now});
  const state=()=>db.getState("x").state;
  const fire=(kind,delay,fail=false)=>{
    now+=delay;
    const [timer]=db.findDueTimers("x",now);
    assert.equal(timer.name,kind);
    assert.equal(timer.dueAtMs,now);
    const send=()=>db.dispatchEvent(m,"x",{kind,timerId:timer.timerId,payload:{at:now}});
    if (fail) {
      assert.throws(send,ArithmeticError);
      assert.deepEqual(db.findDueTimers("x",now),[timer]);
    } else assert.ok(send().accepted);
  };
  try {
    db.createInstance(m,"x",{limit});
    if (order!==undefined) assert.ok(db.dispatchEvent(m,"x",{kind:"Order",payload:order}).accepted);
    for (const [kind,delay] of schedule) fire(kind,delay);
    if (state().tag==="Holding") {
      assert.equal(state().value,remaining);
      fire("Close",duration,remaining===0);
    }
    return state();
  } finally {db.close();}
}

test("an actual caller or one alternative launch can reach a required but impossible exit",async t=>{
  const policy="contract { liveness finishes: always (!is_terminal ~> is_terminal) }";
  for (const viaCaller of [true,false]) {
    const {file,report:r,reached,archive}=verify(t,viaCaller?caller:branches,1,viaCaller?undefined:policy);
    assert.deepEqual(r.diagnostics.map(d=>d.code),["E0832"]);
    assert.match(r.diagnostics[0].message,/A fresh SQLite run reaches Holding/);
    assert.equal(r.controlStatus,"bounded");
    assert.equal(r.evaluations.status,"incomplete");
    assert.equal(r.evaluations.failure,undefined);
    assert.deepEqual(r.evaluations.blockedExit,{state:"Holding",proof:reached.proof.digest,
      prefix:reached.prefix.digest,states:viaCaller?["Draft","Holding"]:["Holding"]});
    assert.equal(checkedClosure(reached,r.evaluations.digest),undefined);
    assert.equal(checkedClosure(reached,r.evaluations.digest,true).state,"Holding");
    const trace=reached.prefix.trace;
    if (viaCaller) {
      assert.equal(trace.length,2);
      assert.equal(trace[0].state.tag,"Draft");
      assert.ok(trace[0].init.limit>12 && trace[0].init.limit<=100);
      assert.deepEqual(trace[1].event,{kind:"Order",payload:trace[0].init.limit});
    } else {
      assert.equal(trace.length,1);
      assert.deepEqual(trace[0].init,{limit:40});
    }
    assert.deepEqual(trace.at(-1).state,{tag:"Holding",value:0});
    assert.equal(reached.observations[0].launch,undefined);
    assert.equal(reached.observations[0].synthetic.name,"ArithmeticError");
    rerunProof(reached,archive,blocked);
    for (const change of [p=>p.prefix.trace.pop(),p=>p.prefix.trace[0].init.limit=1,
      p=>delete p.prefix,p=>p.proof.expected[1]="sat"]) {
      const bad=structuredClone(reached);
      change(bad);
      assert.equal(checkedClosure(bad,r.evaluations.digest,true),undefined);
    }
    assert.deepEqual(await outcome(file,40,viaCaller?40:undefined),{tag:"Holding",value:0});
    assert.deepEqual(await outcome(file,3,viaCaller?3:undefined),{tag:"Closed",value:1});
  }
});

test("leave an observation or an informal restriction alone and prefer a reproduced failure",t=>{
  for (const code of [caller.replace("~> in Closed","~> seen(Order)"),
    caller.replace("contract {","contract { assumes small: \"At most twelve\"")]) {
    const {report:r,reached}=verify(t,code,0);
    assert.equal(r.status,"bounded");
    assert.equal(r.evaluations.blockedExit,undefined);
    assert.equal(reached,undefined);
  }
  const {report:r}=verify(t,caller.replace("31d","30d"),1);
  assert.deepEqual(r.diagnostics.map(d=>d.code),["E0830"]);
  assert.equal(r.evaluations.failure.replayed,true);
  assert.equal(r.evaluations.blockedExit,undefined);
});

const timer=caller.replace("Draft Holding","Draft Checking(Instant) Holding")
  .replace("enter Holding(0)","enter Checking(now + 2s)")
  .replace("state Holding",`state Checking(cutoff) after 2s => Release {
    ignore Order
    on Release => { if now >= cutoff { enter Holding(0) } else { enter Closed(1) } }
  }
  state Holding`);

test("the trigger can be earlier, but a completed obligation must stay discharged",async t=>{
  // An even shorter path reaches the same trap without triggering either
  // promise. The other route commits two distinct timers before arrival.
  const chain=timer.replace("Draft Checking", "Draft Accepted Checking")
    .replace("enter Checking(now + 2s)","enter Accepted")
    .replace("} else { enter Closed(1) }","} else { enter Holding(0) }")
    .replace("state Checking",`state Accepted after 1s => Prepare {
      ignore Order
      on Prepare => enter Checking(now + 2s)
    }
    state Checking`)
    .replace("in Holding ~> in Closed","in Accepted ~> in Closed");
  const mixed=chain.replace("contract {","contract { liveness handoff: always (in Accepted ~> in Checking)");
  const {file,report:r,reached}=verify(t,mixed,1);
  assert.equal(r.claims.length,2);
  assert.deepEqual(r.diagnostics.map(d=>d.code),["E0832"]);
  assert.match(r.diagnostics[0].message,/Live_finishes requires leaving Holding.*reaches Accepted/);
  assert.deepEqual(r.evaluations.blockedExit.states,["Draft","Accepted","Checking","Holding"]);
  assert.deepEqual(reached.prefix.trace.map(s=>s.event?.kind),[undefined,"Order","Prepare","Release"]);
  const holding={tag:"Holding",value:0};
  assert.deepEqual(await outcome(file,3,3),holding);
  assert.deepEqual(await outcome(file,40,40,0,[["Prepare",1000],["Release",2000]]),holding);
  const fulfilled=verify(t,chain.replace("~> in Closed","~> in Checking"),0);
  assert.equal(fulfilled.report.evaluations.blockedExit,undefined);
  assert.equal(fulfilled.reached,undefined);
});

async function inspect(t,code) {
  const {file}=fixture(t,code);
  const plan=inductionPlan(gamma,file,undefined,{keepAssignmentSource:true,keepGuardSource:true});
  const report=await reachedExit(gamma,file,plan,"Holding");
  if (report.status==="unverified") assert.match(report.error,/No committed prefix/);
  const reached=checkedClosure(report,plan.digest,true) && report;
  return {file,reached,answers:report.proof.expected};
}

test("a locally blocked exit is harmless when entry itself rolls back",async t=>{
  const failure=await inspect(t,caller.replace("enter Holding(0)",
    "let fee = 420 / (amount - limit) enter Holding(fee - fee)"));
  assert.deepEqual(failure.answers,blocked);
  assert.equal(failure.reached,undefined);
  const {bindings:{tariffMachine:m}}=await compile(gamma,failure.file);
  const db=new SqliteGammaStore({dbPath:":memory:",bootId:"rollback",nowMs:()=>0});
  try {
    db.createInstance(m,"x",{limit:13});
    assert.throws(()=>db.dispatchEvent(m,"x",{kind:"Order",payload:13}),ArithmeticError);
    assert.deepEqual(db.getState("x").state,{tag:"Draft"});
    assert.deepEqual(db.findDueTimers("x",duration),[]);
  } finally {db.close();}
});

test("a locally selectable predecessor can require an impossible firing time",async t=>{
  const due=await inspect(t,timer);
  const early=await inspect(t,timer.replace("now >= cutoff","now < cutoff"));
  for (const x of [due,early]) assert.deepEqual(x.answers,blocked);
  const step=due.reached.prefix.trace[2];
  assert.equal(step.event.kind,"Release");
  assert.equal(step.event.payload.at,due.reached.prefix.trace[1].atMs+2000);
  assert.ok(step.atMs>=step.event.payload.at);
  assert.equal(early.reached,undefined);
  assert.deepEqual(await outcome(due.file,50,50,0,[["Release",2000]]),{tag:"Holding",value:0});
  assert.deepEqual(await outcome(early.file,50,50,0,[["Release",2000]]),{tag:"Closed",value:1});
});

test("a typed reply still needs a real handoff with the same live attempt",async t=>{
  const reply=caller.replace("states v1","external Stock { send readonly quote(timeout: Duration) -> Read | TimedOut }\nstates v1")
    .replace("Draft Holding","Draft Waiting Holding")
    .replace("machine Tariff(limit: Quantity)","machine Tariff(limit: Quantity) uses Stock")
    .replace("enter Holding(0)","send Stock.quote(timeout: 3s) enter Waiting")
    .replace("state Holding",`state Waiting {
      ignore Order
      on Stock.quote::Read => enter Holding(0)
      on Stock.quote::TimedOut => enter Closed(3)
    }
    state Holding`);
  const live=await inspect(t,reply);
  const absent=await inspect(t,reply.replace("send Stock.quote(timeout: 3s)",""));
  for (const x of [live,absent]) assert.deepEqual(x.answers,blocked);
  const {calls,trace}=live.reached.prefix;
  assert.equal(calls.length,1);
  assert.equal(calls[0].kind,"Stock.quote");
  assert.deepEqual(trace[2].event,{kind:"Stock.quote::Read",attemptId:calls[0].attemptId,claimGen:calls[0].claimGen});
  assert.equal(absent.reached,undefined);
  const {bindings:{tariffMachine:m}}=await compile(gamma,live.file);
  const db=new SqliteGammaStore({dbPath:":memory:",bootId:"reply",nowMs:()=>0});
  try {
    db.createInstance(m,"x",{limit:42});
    assert.ok(db.dispatchEvent(m,"x",{kind:"Order",payload:42}).accepted);
    const [{attemptId,claimGen}]=db.claimPendingOutbox("x",0,m.protocol.command);
    const read=generation=>db.dispatchEvent(m,"x",{kind:"Stock.quote::Read",attemptId,claimGen:generation});
    assert.equal(read(claimGen+1).accepted,false);
    assert.equal(db.getState("x").state.tag,"Waiting");
    assert.ok(read(claimGen).accepted);
    assert.equal(read(claimGen).accepted,false);
    assert.deepEqual(db.getState("x").state,{tag:"Holding",value:0});
  } finally {db.close();}
});

test("another entry or a second handler can still lead to a real exit",async t=>{
  for (const source of [caller,branches]) {
    const {file,reached,answers}=await inspect(t,source.replace("enter Closed(1)","enter Holding(6)"));
    assert.deepEqual(answers,Array(5).fill("sat"));
    assert.equal(reached,undefined);
    assert.deepEqual(await outcome(file,3,source===caller?3:undefined,6),{tag:"Closed",value:70});
    assert.deepEqual(await outcome(file,40,source===caller?40:undefined),{tag:"Holding",value:0});
  }
  const escape=await inspect(t,caller.replace("ignore Order","on Order(more) => enter Closed(more)"));
  assert.deepEqual(escape.answers,[...Array(5).fill("sat"),...blocked]);
  assert.equal(escape.reached,undefined);
});
