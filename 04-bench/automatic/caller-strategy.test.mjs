import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {readFileSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {test} from "node:test";
import {ArithmeticError,ContractError,RefinementError,SqliteGammaStore} from "@gamma/runtime";
import {brief} from "../../compiler/bin/model/brief.mjs";
import {callerConflict,callerStrategies,callerStrategyCertificate,callerStrategyLines,checkedCallerStrategies} from "../../compiler/bin/model/caller-strategy.mjs";
import {enforcedProgram} from "../../compiler/bin/model/compare-rules.mjs";
import {requestChecks} from "../../compiler/bin/model/event-admission.mjs";
import {inductionPlan} from "../../compiler/bin/model/induction.mjs";
import {liveWork} from "../../compiler/bin/model/live-work.mjs";
import {hash} from "../../compiler/bin/model/load.mjs";
import {fixture,gamma} from "./choice-cases.mjs";

const read=name=>readFileSync(join(import.meta.dirname,name+".gamma"),"utf8");
const archive=x=>JSON.parse(JSON.stringify(x));
const max=Number.MAX_SAFE_INTEGER;
const later=`module Later version 1
type Key = String where self != ""
event { Claim { key: Key } }
states v1 { Waiting { key: Key, deadline: Instant } terminal Done(Key) }
machine Later(ticket: Key, due: Instant) {
  init() => enter Waiting { key: ticket, deadline: due }
  state Waiting(w) {
    on Claim(e) => if now >= w.deadline && e.key == w.key {
      enter Done(e.key)
    } else { stay Waiting(w) }
  }
}`;
const ready=`module Queue version 1
type Key = String where self != ""
event { Send { key: Key } }
external Box {
  send readonly open(key: Key, timeout: Duration) -> Good | TimedOut
  send write(key: Key, timeout: Duration) -> Saved | TimedOut | UncertainCrash
}
states v1 { Ready Busy terminal Done }
machine Desk(token: Key) uses Box {
  init() => enter Ready
  state Ready {
    on Send(e) => if e.key == token && now >= 17 {
      send Box.open(e.key, timeout: 1s)
      send Box.write(e.key, timeout: 2s)
      enter Busy
    } else { stay Ready }
  }
  state Busy {
    ignore Send
    on Box.open::{Good | TimedOut} | Box.write::{Saved | TimedOut | UncertainCrash} => enter Done
  }
}
contract {
  enforce first on Box.open(x) => x == token
  enforce second on Box.write(x) => x == token
}`;
const alarm=`module Alarm version 1
event { Start }
states v1 { Idle Waiting terminal Done }
machine Alarm {
  init() => enter Idle
  state Idle { on Start => enter Waiting }
  state Waiting after 10ms => Ring { ignore Start on Ring => enter Done }
}`;
const counter=`module Count version 1
event { Stop }
states v1 { Wait(Int) terminal Done }
machine Counter(n: Int) {
  init() => enter Wait(n)
  state Wait(x) {
    on Stop => if x + 1 > x { enter Done } else { stay Wait(x) }
  }
}`;

async function inspect(t,source,status="proved") {
  const {file,dir}=fixture(t,source);
  const p=await enforcedProgram(gamma,file), {digest}=p.info, {machine}=await enforcedProgram(gamma,file,p);
  const live=liveWork(gamma,p), prior=archive(live);
  assert.equal(live.coverage,"caller");
  const r=archive(await callerStrategies(gamma,file,digest,prior,dir));
  assert.deepEqual(prior,archive(live));
  assert.equal(r.status,status,JSON.stringify(r));
  if (status!=="proved") assert.equal(checkedCallerStrategies(r,digest),undefined);
  const rebuild=claim=>{
    const plan=inductionPlan(gamma,file,digest), events=inductionPlan(gamma,file,digest,{events:true});
    return callerStrategyCertificate(p,plan,events,()=>requestChecks(gamma,file,events,{allRequests:true}),claim);
  };
  if (status==="proved") {
    assert.equal(checkedCallerStrategies(r,digest),r);
    const {proof}=r, script=readFileSync(join(dir,proof.file),"utf8");
    assert.equal(hash(script),proof.digest);
    assert.deepEqual(rebuild(r),{script,expected:proof.expected});
    assert.deepEqual(proof.expected,["unsat",...r.rows.flatMap(()=>["sat","unsat","sat"])]);
    const answers=execFileSync("z3",["-in","-smt2"],{input:script,encoding:"utf8"}).trim().split(/\s+/);
    assert.deepEqual(answers,proof.expected);
  }
  return {r,p,live,machine,dir,file,digest,rebuild};
}

function open(dir,nowMs,bootId="one") {
  return new SqliteGammaStore({dbPath:join(dir,"test.sqlite"),bootId,nowMs});
}
const snapshot=db=>["envelopes","outbox","timers","consumed_events","deferred_inbox"].map(table=>
  db.db.prepare("SELECT * FROM "+table+" ORDER BY rowid").all());

test("choose a nonempty key from the saved state and wait until its deadline",async t=>{
  const {r,machine,dir}=await inspect(t,later);
  const [{rule}]=r.rows;
  assert.deepEqual(rule.values,[{field:"input.key",from:"saved.key"}]);
  assert.equal(rule.clock.waitFor,"saved.deadline");
  assert.equal(rule.effect.kind,"terminal");
  assert.match(callerStrategyLines(r,r.digest).join("\n"),/Claim\(key = saved.key\) at or after saved.deadline → terminal Done/);
  let now=11, db=open(dir,()=>now);
  const ticket="☕-never-sampled", call=key=>db.dispatchEvent(machine,"s",{kind:"Claim",payload:{key}});
  try {
    db.createInstance(machine,"s",{ticket,due:max});
    assert.throws(()=>call(""),RefinementError);
    const accepted=call(ticket);
    assert.ok(accepted.accepted && !accepted.deferred);
    assert.equal(accepted.state.tag,"Waiting");
    db.close();
    now=max;
    db=open(dir,()=>now,"two");
    assert.equal(call("another").state.tag,"Waiting");
    assert.deepEqual(call(ticket).state,{tag:"Done",value:ticket});
    assert.equal(db.db.prepare("SELECT is_terminal FROM envelopes").get().is_terminal,1);
  } finally { db.close(); }
  await inspect(t,later.replace(">=",">"),"open");
});

test("a fresh caller enables two guarded commands together at any decision time from 17",async t=>{
  const {r,machine,dir}=await inspect(t,ready);
  const [{rule,example}]=r.rows;
  assert.equal(rule.clock.min,17);
  assert.deepEqual(rule.values,[{field:"input.key",from:"start.token"}]);
  assert.deepEqual(example.commands.map(c=>[c.kind,c.readonly,c.status,c.timeoutMs]),
    [["Box.open",true,"Pending",1000],["Box.write",false,"Pending",2000]]);
  assert.deepEqual(example.calls,[]);
  const token="rare-☕", send={kind:"Send",payload:{key:token}};
  let now=16, db=open(dir,()=>now);
  try {
    db.createInstance(machine,"s",{token});
    assert.equal(db.dispatchEvent(machine,"s",send).state.tag,"Ready");
    now=17;
    assert.equal(db.dispatchEvent(machine,"s",send).state.tag,"Busy");
    db.close();
    db=open(dir,()=>now,"two");
    const rows=db.db.prepare("SELECT * FROM outbox ORDER BY attempt_id").all();
    assert.deepEqual(rows.map(c=>[c.kind,JSON.parse(c.payload_json).key,c.status,c.claim_gen]),
      [["Box.open",token,"Pending",0],["Box.write",token,"Pending",0]]);
  } finally { db.close(); }
  const negative=await inspect(t,ready.replace("second on Box.write(x) => x == token",
    'second on Box.write(x) => x != "rare-☕"'),"open");
  const d=open(negative.dir,()=>now);
  try {
    d.createInstance(negative.machine,"s",{token});
    const before=snapshot(d);
    assert.throws(()=>d.dispatchEvent(negative.machine,"s",send),ContractError);
    assert.deepEqual(snapshot(d),before);
    assert.equal(d.getState("s").state.tag,"Ready");
    d.createInstance(negative.machine,"other",{token:"works"});
    assert.equal(d.dispatchEvent(negative.machine,"other",{kind:"Send",payload:{key:"works"}}).state.tag,"Busy");
  } finally { d.close(); }
  await inspect(t,ready.replace("2s","now - 0"),"open");
  await inspect(t,ready.replace("token: Key","token: String"),"open");
  await inspect(t,ready.replace("token: Key","token: Key, amount: Int")
    .replace("x == token","x == token && amount + 1 > amount"),"open");
});

test("timer arithmetic needs headroom and the last representable deadline is legal",async t=>{
  const {r,machine,dir}=await inspect(t,alarm);
  const [{rule}]=r.rows;
  assert.deepEqual(rule.effect.timer,{event:"Ring",delayMs:10});
  assert.equal(rule.clock.max,max-10);
  assert.match(callerStrategyLines(r,r.digest).join("\n"),/10 ms left.*arm Ring/);
  let now=max-10;
  const db=open(dir,()=>now);
  try {
    for (const name of ["fits","overflows"]) db.createInstance(machine,name,{});
    assert.equal(db.dispatchEvent(machine,"fits",{kind:"Start"}).state.tag,"Waiting");
    assert.equal(db.findDueTimers("fits",max)[0].dueAtMs,max);
    now++;
    const before=snapshot(db);
    assert.throws(()=>db.dispatchEvent(machine,"overflows",{kind:"Start"}),ArithmeticError);
    assert.deepEqual(snapshot(db),before);
  } finally { db.close(); }
});

test("rearming a spent timer starts work even though the state is unchanged",async t=>{
  const source=`module Reset version 1
event { Restart }
states v1 { Waiting }
machine Reset {
  init() => enter Waiting
  state Waiting after 3ms => Bell {
    on Bell => stay Waiting
    on Restart => enter Waiting
  }
}`;
  const {r}=await inspect(t,source);
  const [{example,rule}]=r.rows;
  assert.deepEqual(example.after,example.before.state);
  assert.equal(rule.effect.kind,"work");
  assert.deepEqual(example.inputs.map(i=>[i.atMs,i.event?.kind]),[[0,undefined],[3,"Bell"],[3,"Restart"]]);
  assert.deepEqual(example.timers,[{name:"Bell",due:6}]);
});

test("a matching destination and a passing example cannot hide an earlier arithmetic error",async t=>{
  const {machine,dir}=await inspect(t,counter,"open");
  const db=open(dir,()=>0);
  try {
    for (const n of [3,max]) db.createInstance(machine,String(n),{n});
    assert.equal(db.dispatchEvent(machine,"3",{kind:"Stop"}).state.tag,"Done");
    const before=snapshot(db);
    assert.throws(()=>db.dispatchEvent(machine,String(max),{kind:"Stop"}),ArithmeticError);
    assert.deepEqual(snapshot(db),before);
  } finally { db.close(); }
  await inspect(t,counter.replace("x + 1 > x","x < 0 || x >= 0"));
  await inspect(t,counter.replace("x + 1 > x","x >= 0"),"open");
  await inspect(t,counter.replace("x + 1 > x","n == n")
    .replace("on Stop => if","on Stop => { let discarded = x + 1 if")
    .replace("stay Wait(x) }","stay Wait(x) } }"),"open");
  await inspect(t,counter.replace("x + 1 > x","x == x").replace("enter Done","enter Wait(x)"),"open");
});

test("successive caller moves can finish or continue cycling",async t=>{
  const repairs=await inspect(t,read("../exp6-first-use/repairs/main"));
  const first=repairs.r.rows.find(row=>row.rule.state==="Open");
  assert.equal(first.rule.effect.kind,"move");
  assert.equal(first.example.after.tag,"AwaitingApproval");
  assert.deepEqual(first.sequence.states,["Open","AwaitingApproval"]);
  assert.equal(first.sequence.kind,"terminal");
  assert.equal(first.example.continuation[0].state.tag,"Declined");
  const library=await inspect(t,read("../exp6-first-use/library/main"));
  const rows=library.r.rows;
  assert.deepEqual(rows.map(x=>[x.rule.event,x.rule.effect.to,x.sequence.kind]),
    [["Hold","Held","move"],["Issue","Issued","move"],["Checkin","Available","move"]]);
  assert.deepEqual(rows[1].rule.values,[{field:"input.patron",from:"saved.patron"}]);
  const shortened=archive(library.r);
  shortened.rows.pop();
  assert.throws(()=>library.rebuild(shortened),/Missing state/);
  assert.equal(checkedCallerStrategies(shortened,library.digest),undefined);
});

test("both timeout deliveries consume one original batch before Stop",async t=>{
  const {r}=await inspect(t,read("lanes/race"));
  const [{example}]=r.rows;
  assert.deepEqual(example.inputs.map(i=>i.atMs),[0,10000,10000,10000]);
  assert.deepEqual(example.calls.map(c=>[c.kind,c.atMs]),[["Api.read.left",0],["Api.read.right",0]]);
  assert.equal(example.inputs.at(-1).event.kind,"Stop");
  assert.equal(example.after.tag,"Stopped");
  assert.deepEqual(example.pending,[]);
});

test("a real Recheck can be enough for one payout but impossible for another",async t=>{
  const source=read("../exp2-payout/intro/review");
  const {r}=await inspect(t,source);
  assert.equal(r.rows[0].rule.event,"Recheck");
  assert.equal(r.rows[0].rule.effect.kind,"work");
  assert.deepEqual(r.rows[0].example.commands.map(c=>c.kind),["Bank.lookup"]);
  const odd=source.replace("event { Recheck }","event { Recheck { cents: Cents } }")
    .replace(/on Recheck => \{([^}]+)\}/,
      "on Recheck(e) => { if e.cents == cents - e.cents { $1 } else { stay NeedsReview } }");
  await inspect(t,odd,"open");
  const noStart=await inspect(t,source+"\ncontract { enforce reject on Bank.pay(dest,amount) => false }","open");
  assert.match(noStart.r.reason,/idle SQLite/);
});

test("missing or changed proof, input, terminal and source cannot release a claim",async t=>{
  const {r,p,live,file,digest,rebuild}=await inspect(t,later);
  for (const mutate of [x=>delete x.proof,x=>x.proof.expected.pop(),x=>x.rows[0].example.inputs.pop(),
      x=>x.rows[0].rule.values[0].from="start.ticket",x=>x.rows[0].rule.effect.to="Waiting"]) {
    const copy=archive(r);
    mutate(copy);
    assert.equal(checkedCallerStrategies(copy,digest),undefined);
    assert.deepEqual(callerStrategyLines(copy,digest),[]);
  }
  assert.equal(checkedCallerStrategies(r,"other"),undefined);
  const wrong=archive(r);
  // The sample happens to have equal keys. Their equality is no premise
  // of the theorem over arbitrary validated checkpoints.
  wrong.rows[0].rule.values[0].from="start.ticket";
  assert.throws(()=>rebuild(wrong),/disagree/);
  const changed=archive(live);
  changed.proof.digest="different";
  assert.equal((await callerStrategies(gamma,file,digest,changed)).status,"disagreement");
  writeFileSync(file,later.replace(">=",">"));
  assert.equal((await callerStrategies(gamma,file,p.info.digest,live)).status,"unverified");
});

test("real store mutations prevent a strategy result",async t=>{
  const {file}=fixture(t,ready), p=await enforcedProgram(gamma,file), work=liveWork(gamma,p);
  const proto=SqliteGammaStore.prototype;
  for (const [action,change] of [
    ["createInstance","UPDATE machine_owners SET machine_name='another'"],
    ["dispatchEvent","UPDATE outbox SET timeout_ms=19 WHERE attempt_id=2"],
    ["dispatchEvent","UPDATE envelopes SET is_terminal=1"],
    ["dispatchEvent","UPDATE outbox SET status='Cancelled' WHERE attempt_id=1"],
  ]) {
    const original=proto[action];
    proto[action]=function(...args) {
      const result=original.apply(this,args);
      this.db.exec(change);
      return result;
    };
    try {
      const r=await callerStrategies(gamma,file,p.info.digest,work);
      assert.equal(r.status,"disagreement",JSON.stringify(r));
      assert.equal(checkedCallerStrategies(r,p.info.digest),undefined);
    } finally { proto[action]=original; }
  }
});

test("a path that only moves around the library is compatible with a closed group, not an inescapable tag",async t=>{
  const {r,digest}=await inspect(t,read("../exp6-first-use/library/main"));
  const callerExits={status:"sampled",rows:[],cycle:{tags:["Available","Held","Issued"]}};
  const conflict=()=>callerConflict(r,digest,{callerExits});
  assert.equal(conflict(),undefined);
  callerExits.cycle.tags.pop();
  assert.equal(conflict(),"Held");
  callerExits.rows=[{tag:"Available",closed:{}}];
  assert.equal(conflict(),"Available");
});

test("review prints an actual call and records the certificate without upgrading the verdict",t=>{
  const {file,dir}=fixture(t,read("../exp2-payout/intro/review"));
  const out=join(dir,"review");
  const full=execFileSync(gamma,["review",file,"--out",out],{encoding:"utf8",timeout:180000});
  const report=JSON.parse(readFileSync(join(out,"report.json")));
  assert.equal(report.status,"analyzed");
  const e=report.evidence, result=checkedCallerStrategies(e.callerStrategies,e.currentInduction.digest);
  const certificate=join(out,"current",result.proof.file);
  assert.equal(hash(readFileSync(certificate)),result.proof.digest);
  assert.deepEqual(execFileSync("z3",[certificate],{encoding:"utf8"}).trim().split(/\s+/),result.proof.expected);
  const choice=/NeedsReview · Recheck → Checking, queue Bank\.lookup/;
  assert.match(full,choice);
  assert.match(full,/Callers may never act/);
  assert.match(brief(report),choice);
  result.rows[0].rule.event="Other";
  assert.doesNotMatch(brief(report),choice);
});
